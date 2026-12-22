#!/usr/bin/env python3
"""PostToolUseFailure hook (matcher: Read|Bash): after "No such file or directory" / "does not exist" it looks for
tracked files and folders with the same name (`git ls-files`) in the current worktree, in the worktree of the missing
path and in the main one, and gives the closest ones back as `additionalContext`, so the next call uses the right path.
Silent when there is nothing to suggest; it never blocks. A Bash command that hides the failure (`cat x | head`, which
exits 0) does not raise the event.
No parameters."""
import json
import os
import re
import subprocess
import sys
from pathlib import Path

MAX_NAMES, MAX_SHOWN = 3, 5
MISSING = [re.compile(p, re.I | re.M) for p in (
    r"([^:\n]+): No such file or directory",
    r"No such file or directory: (.+)$",
    r"no such file or directory, \w+ ('[^'\n]+')",
    r"can't open file ('[^'\n]+')",
    r"('[^'\n]+'|\"[^\"\n]+\") does not exist",
)]


def missing_paths(event):
    if event.get("tool_name") == "Read":
        if "does not exist" in event["error"] or "no such file" in event["error"].lower():
            return [event["tool_input"]["file_path"]]
        return []
    found = []
    for rx in MISSING:
        for m in rx.finditer(event["error"]):
            path = re.sub(r"^cannot \w+ ", "", m.group(1).strip()).strip("'\"")
            if Path(path).name and path not in found:
                found.append(path)
    return found[:MAX_NAMES]


def git(folder, *args):
    p = subprocess.run(["git", "-C", str(folder), *args], capture_output=True, timeout=10)
    return p.stdout.decode("utf-8", "replace") if p.returncode == 0 else ""


def roots(cwd, path):
    """Worktree of the current folder, worktree of the missing path, main worktree of each."""
    near = Path(cwd, path).parent
    while not near.is_dir():
        near = near.parent
    tops = [git(folder, "rev-parse", "--show-toplevel").strip() for folder in dict.fromkeys((Path(cwd), near))]
    mains = [git(top, "worktree", "list", "--porcelain").split("\n")[0][len("worktree "):] for top in tops if top]
    return list(dict.fromkeys(os.path.normpath(r) for r in tops + mains if r))


def common_tail(a, b):
    n = 0
    for x, y in zip(reversed(a), reversed(b)):
        if x != y:
            break
        n += 1
    return n


def candidates(cwd, path):
    wanted, seen, found = Path(path).parts, set(), []
    for order, root in enumerate(roots(cwd, path)):
        matches = set()
        for rel in git(root, "ls-files", "-z").split("\0"):
            parts = tuple(rel.split("/"))
            matches.update(parts[:k + 1] for k, name in enumerate(parts) if name == wanted[-1])
        for parts in sorted(matches - seen):
            full = os.path.join(root, *parts)
            if os.path.exists(full):
                seen.add(parts)
                found.append((-common_tail(wanted, parts), order, len(parts), full))
    return [full for *_, full in sorted(found)]


def shown(path, cwd):
    base = os.path.join(os.path.realpath(cwd), "")
    real = os.path.realpath(path)
    return real[len(base):] if real.startswith(base) else path


def main():
    event = json.loads(sys.stdin.buffer.read())
    cwd = event.get("cwd") or os.getcwd()
    lines = []
    for path in missing_paths(event):
        found = candidates(cwd, path)
        if found:
            more = f" (first {MAX_SHOWN} of {len(found)})" if len(found) > MAX_SHOWN else ""
            lines.append(f"{path} does not exist; tracked in git with the same name{more}: "
                         + ", ".join(shown(f, cwd) for f in found[:MAX_SHOWN]))
    if lines:
        text = "\n".join(lines) + f"\n(relative paths start from {cwd})"
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUseFailure", "additionalContext": text}}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
