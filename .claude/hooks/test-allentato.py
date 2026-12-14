#!/usr/bin/env python3
"""PreToolUse hook (matcher: Bash, optionally with `if: "Bash(git commit*)"`), optional: rejects a commit whose
message declares a loosened test (a flag trailer) without the reviewer's approval trailer.
Looks in -m, heredocs and -F/--file content. Exit 2 with the reason on stderr; any internal error allows.
Parameters (section "test-allentato"): flag_trailer (default "Loosened-test"),
approval_trailer (default "Reviewer-approved")."""
import json
import os
import re
import shlex
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _kitconf  # noqa: E402

H = "test-allentato"


def is_commit(cmd):
    return re.search(r"(^|[\s;&|(])git(\s+-C\s+\S+|\s+-c\s+\S+)*\s+commit\b", cmd) is not None


def message_text(cmd):
    text = cmd  # -m "..." and heredocs are already inside the command
    try:
        tok = shlex.split(cmd.replace("\n", " \n "), posix=True)
    except ValueError:
        tok = cmd.split()
    for i, t in enumerate(tok):
        f = None
        if t in ("-F", "--file") and i + 1 < len(tok):
            f = tok[i + 1]
        elif t.startswith("--file="):
            f = t.split("=", 1)[1]
        elif t.startswith("-F") and len(t) > 2 and not t.startswith("--"):
            f = t[2:]
        if f and f != "-":
            try:
                with open(f, encoding="utf-8", errors="replace") as fh:
                    text += "\n" + fh.read()
            except OSError:
                pass
    return text


if __name__ == "__main__":
    try:
        cmd = json.loads(sys.stdin.buffer.read()).get("tool_input", {}).get("command", "")
        if not is_commit(cmd):
            sys.exit(0)
        flag = str(_kitconf.get(H, "flag_trailer", "Loosened-test"))
        ok = str(_kitconf.get(H, "approval_trailer", "Reviewer-approved"))
        msg = message_text(cmd)
        blocked = re.search(re.escape(flag), msg, re.I) and not re.search(re.escape(ok), msg, re.I)
    except Exception:
        sys.exit(0)
    if blocked:
        print(f"commit rejected: the message has `{flag}` without `{ok}`. A loosened test is committed only after "
              f"the reviewer approves it: have it judged, then add the line `{ok}: <who/what was seen>` to the "
              "message (or do not loosen the test and fix the code).", file=sys.stderr)
        sys.exit(2)
