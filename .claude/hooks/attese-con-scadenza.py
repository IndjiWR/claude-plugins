#!/usr/bin/env python3
"""PreToolUse hook (matcher: Bash): rejects
1) until/while loops without a deadline (no `timeout N` / `alarm N`, and no `$((...))` counter that leaves with
   exit/break); `while read ...` passes;
2) `\\|` in sed/grep without -E: the BSD sed/grep of macOS does not understand it, so the condition never becomes true.
Check 2 runs only on macOS (sys.platform == "darwin") unless forced.
Parameters (section "attese-con-scadenza"): check_bsd_alternation = "auto" (default) | true | false.
Exit 2 with the reason on stderr; any internal error allows the command."""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _kitconf  # noqa: E402

LOOP = re.compile(r"(?:^|[;&|(\n]|\bdo|\bthen)\s*(until|while)\s+(?!(?:IFS=\S*\s+)?read\b)")
DEADLINE = re.compile(r"\b(?:g?timeout\s+\d|alarm\s+\d)")
COUNTER = re.compile(r"\$\(\(")
LEAVE = re.compile(r"\b(exit|break)\b")
ALTERNATION = re.compile(r"\b(sed|grep)\b([^;&\n]*?)\\\|")


QUOTED = re.compile(r"\"(?:\\.|[^\"\\])*\"|'[^']*'")
SCRIPT_ARG = re.compile(r"(?:\s-\w*[ce]|\beval)\s+$")  # quoted text that is itself a script: sh -c '...'


def blank_quotes(cmd):
    """Replace quoted strings (commit messages, echo text...) with `Q`, but keep the ones run as a script."""
    def repl(m):
        return m.group(0) if SCRIPT_ARG.search(cmd[:m.start()]) else "Q"
    return QUOTED.sub(repl, cmd)


def loop_without_deadline(cmd):
    if not LOOP.search(blank_quotes(cmd)) or DEADLINE.search(cmd):
        return False
    return not (COUNTER.search(cmd) and LEAVE.search(cmd))


def bsd_alternation(cmd):
    for m in ALTERNATION.finditer(cmd):
        if not re.search(r"(?:^|\s)(?:-[a-zA-Z]*E|--extended-regexp\b)", m.group(2)):
            return True
    return False


def bsd_check_enabled():
    mode = _kitconf.get("attese-con-scadenza", "check_bsd_alternation", "auto")
    if isinstance(mode, bool):
        return mode
    platform = os.environ.get("KIT_FORCE_PLATFORM") or sys.platform  # env override: tests only
    return platform == "darwin"


MSG_LOOP = ("until/while loop without a deadline: use a counter that exits with an error "
            "(e.g. `n=0; until grep -qE 'passed|failed' f; do n=$((n+1)); [ $n -ge 200 ] && exit 1; sleep 3; done`) "
            "or `perl -e 'alarm 600; exec @ARGV' sh -c '...'` (`timeout` does not exist on macOS); "
            "better still Monitor or run_in_background with a notification")
MSG_ALT = ("`\\|` in sed/grep without -E does not work with the BSD sed/grep of macOS: "
           "use `grep -E 'a|b'` (or `sed -E '/a|b/p'`)")

if __name__ == "__main__":
    try:
        cmd = json.loads(sys.stdin.buffer.read()).get("tool_input", {}).get("command", "")
        if bsd_check_enabled() and bsd_alternation(cmd):
            msg = MSG_ALT
        elif loop_without_deadline(cmd):
            msg = MSG_LOOP
        else:
            sys.exit(0)
    except Exception:
        sys.exit(0)
    print(msg, file=sys.stderr)
    sys.exit(2)
