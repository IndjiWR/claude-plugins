#!/usr/bin/env python3
"""PreToolUse hook (matcher: Bash): rejects `rm` with glob characters and mass commit/add
(`git commit -a`, `git add -A / . / ./ / --all / -u / :/`), which can destroy or sweep in other agents' work in a shared tree.
Exit 2 with the reason on stderr; any internal error allows the command. No parameters."""
import json
import re
import shlex
import sys


def rm_with_glob(cmd):
    for part in re.split(r"&&|\|\||[;|\n&()]", cmd):
        try:
            tok = shlex.split(part, posix=False)
        except ValueError:
            tok = part.split()
        for i, t in enumerate(tok):
            if t.split("/")[-1] == "rm" and any(c in a for a in tok[i + 1:] for c in "*?["):
                return True
    return False


def pieces(cmd):
    try:
        lex = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        tok = list(lex)
    except ValueError:
        tok = cmd.split()
    cur = []
    for t in tok:
        if t and set(t) <= set(";&|()"):
            yield cur
            cur = []
        else:
            cur.append(t)
    yield cur


def mass_git(cmd):
    for tok in pieces(cmd.replace("\n", " ; ")):
        for i, t in enumerate(tok):
            if t.split("/")[-1] != "git":
                continue
            j = i + 1
            while j < len(tok) and tok[j].startswith("-"):  # global options
                j += 2 if tok[j] in ("-C", "-c", "--git-dir", "--work-tree") else 1
            if j >= len(tok):
                continue
            sub, args = tok[j], tok[j + 1:]
            if "--" in args:
                args = args[:args.index("--")]
            if sub == "commit":
                for a in args:
                    if a == "--all":
                        return True
                    if re.fullmatch(r"-[A-Za-z]+", a):
                        for c in a[1:]:
                            if c == "a":
                                return True
                            if c in "mFcCtu":
                                break
            elif sub == "add":
                for a in args:
                    if a in ("--all", "--update", ".", "./", ":/"):
                        return True
                    if re.fullmatch(r"-[A-Za-z]+", a) and re.search("[Au]", a):
                        return True
            break
    return False


if __name__ == "__main__":
    try:
        cmd = json.loads(sys.stdin.buffer.read()).get("tool_input", {}).get("command", "")
        if rm_with_glob(cmd):
            msg = "rm with a glob is forbidden: use the exact path"
        elif mass_git(cmd):
            msg = ("mass commit/add is forbidden: stage only your own files by name "
                   "(git add <file>, git commit -m ... -- <file>)")
        else:
            sys.exit(0)
    except Exception:
        sys.exit(0)
    print(msg, file=sys.stderr)
    sys.exit(2)
