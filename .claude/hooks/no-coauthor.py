#!/usr/bin/env python3
"""PreToolUse hook (matcher: Bash): blocks `git commit`, `git tag`, `gh pr create|edit` and
`gh release create|edit` whose command contains a co-author trailer or the "Generated with Claude Code" signature
(case-insensitive); only the segment of that command is checked (split on `&&`, `||`, `;`, `|`). If the command reads its text from a file (`-F`, `--file`, `--body-file`, `--notes-file`),
the file content is checked too when readable.
Exit 2 with the reason on stderr; any internal error allows the command. No parameters."""
import json
import re
import shlex
import sys

COVERED = re.compile(r"\bgit\b(?:\s+(?:-C|-c)\s+\S+)*\s+(?:commit|tag)\b|\bgh\s+(?:pr|release)\s+(?:create|edit)\b")
FORBIDDEN = re.compile(r"co-authored-by|generated with claude code", re.I)
FILE_FLAGS = ("-F", "--file", "--body-file", "--notes-file")


def segments(cmd):
    """Token lists of the commands joined by `&&`, `||`, `;`, `|`, newline (quotes respected).
    With a heredoc the text is not split: its body could hide the trailer from the segment that reads it."""
    if "<<" in cmd:
        return [cmd.split()]
    try:
        lex = shlex.shlex(cmd.replace("\n", " ; "), posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        tok = list(lex)
    except ValueError:
        return [cmd.split()]
    out, cur = [], []
    for t in tok:
        if t and set(t) <= set(";&|()"):
            out.append(cur)
            cur = []
        else:
            cur.append(t)
    return out + [cur]


def referenced_files(tok):
    for i, t in enumerate(tok):
        if t in FILE_FLAGS and i + 1 < len(tok):
            yield tok[i + 1]
        elif t.startswith(("--file=", "--body-file=", "--notes-file=")):
            yield t.split("=", 1)[1]
        elif t.startswith("-F") and len(t) > 2 and not t.startswith("--"):
            yield t[2:]


def violates(cmd):
    for tok in segments(cmd):
        text = " ".join(tok)
        if not COVERED.search(text):
            continue  # e.g. `git log --grep ...` before a commit: only the commit/PR segment is checked
        if FORBIDDEN.search(text):
            return True
        for f in referenced_files(tok):
            if f == "-":
                continue
            try:
                with open(f, encoding="utf-8", errors="replace") as fh:
                    if FORBIDDEN.search(fh.read()):
                        return True
            except OSError:
                pass
    return False


if __name__ == "__main__":
    try:
        bad = violates(json.loads(sys.stdin.buffer.read()).get("tool_input", {}).get("command", ""))
    except Exception:
        sys.exit(0)
    if bad:
        print("blocked: commit/tag/PR/release text must not carry a co-author trailer or the "
              "'Generated with Claude Code' signature; remove it and retry", file=sys.stderr)
        sys.exit(2)
