#!/usr/bin/env python3
"""PreToolUse hook (matcher: Bash):
1) rejects until/while loops without a deadline (no `timeout N` / `alarm N`, and no `$((...))` counter that leaves
   with exit/break); `while read ...` passes. The body of a heredoc that no shell runs (`python3 - <<E`, `cat > f <<E`)
   is ignored; the body of `bash <<E`, `cat <<E | sh` is not;
2) `\\|` in sed/grep without -E, which not every BSD sed/grep understands (the condition then never becomes true):
   rewrites the command with -E and the equivalent extended pattern (`updatedInput`, no permission decision, so the
   normal permission rules still apply). When the rewrite is not certain (variables in the pattern, unusual sed
   commands, nested scripts) it rejects the command.
Check 2 runs only on macOS (sys.platform == "darwin") unless forced.
Parameters (section "attese-con-scadenza"): check_bsd_alternation = "auto" (default) | true | false.
Rejection: exit 2 with the reason on stderr; any internal error allows the command."""
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _kitconf  # noqa: E402
import _shellparse  # noqa: E402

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


# ---- rewrite of `\\|` patterns: basic regular expression -> extended

KEYWORDS = {"if", "then", "else", "elif", "do", "while", "until", "!", "{", "time"}
WRAPPERS = {"xargs", "find", "git", "sudo", "env", "nohup", "nice", "command", "exec", "timeout", "gtimeout", "stdbuf"}
ASSIGNMENT = re.compile(r"\w+\+?=")
GREP_ARG = "ABCDdm"  # short options of grep with an argument (-e and -f are handled apart)
GREP_LONG_ARG = {"--include", "--exclude", "--exclude-dir", "--max-count", "--context", "--after-context",
                 "--before-context", "--label", "--binary-files", "--directories", "--devices"}


class Unsafe(Exception):
    """The command cannot be rewritten with certainty."""


def to_extended(p, i=0, stop=None):
    """Translate the basic regular expression p[i:] up to the unescaped `stop`; returns (pattern, end, alternation)."""
    out, n, start, found = [], len(p), True, False  # start: beginning of a branch, where `*` is literal
    while i < n and p[i] != stop:
        c = p[i]
        if c == "\\":
            if i + 1 >= n:
                raise Unsafe
            d = p[i + 1]
            out.append(d if d in "|+?(){}" else c + d)
            found = found or d == "|"
            start = d in "|("
            i += 2
            continue
        if c == "[":
            j = i + 1 + p.startswith("^", i + 1)
            j += p.startswith("]", j)
            while j < n and p[j] != "]":
                if p[j] == "[" and p[j + 1:j + 2] in (":", ".", "=") and p[j + 1:j + 2]:
                    j = p.find(p[j + 1] + "]", j + 2)
                    if j < 0:
                        raise Unsafe
                    j += 1
                j += 1
            if j >= n:
                raise Unsafe
            out.append(p[i:j + 1])
            i, start = j + 1, False
            continue
        if c == "\n":
            raise Unsafe
        last = i + 1 >= n or p[i + 1] == stop or p[i + 1:i + 3] in ("\\|", "\\)")
        literal = c in "|+?(){}" or (c == "*" and start) or (c == "^" and not start) or (c == "$" and not last)
        out.append("\\" + c if literal else c)
        start = c == "^" and start
        i += 1
    return "".join(out), i, found


def sed_to_extended(p):
    """Translate the patterns of a sed script made of addresses, s, y and one-letter commands."""
    out, i, n, found = [], 0, len(p), False

    def pattern(i, delimiter):
        nonlocal found
        if delimiter not in "/,#@:%!~_;":
            raise Unsafe
        new, i, alt = to_extended(p, i, delimiter)
        if i >= n:
            raise Unsafe
        found = found or alt
        out.append(new + delimiter)
        return i + 1

    def verbatim(i, delimiter):
        j = i
        while j < n and p[j] != delimiter:
            j += 2 if p[j] == "\\" else 1
        if j >= n:
            raise Unsafe
        out.append(p[i:j + 1])
        return j + 1

    while i < n:
        c = p[i]
        if c == "/":
            out.append(c)
            i = pattern(i + 1, c)
            if p[i:i + 1] == "I":
                out.append("I")
                i += 1
        elif c in "sy" and i + 1 < n:
            out.append(p[i:i + 2])
            d = p[i + 1]
            i = verbatim(pattern(i + 2, d) if c == "s" else verbatim(i + 2, d), d)
            m = re.compile(r"[gpIi0-9]*(?=[\s;}]|$)").match(p, i)
            if not m:
                raise Unsafe
            out.append(m.group(0))
            i = m.end()
        elif c in "0123456789$,!;{} \t\n=pdqnNgGhHxDPl":
            out.append(c)
            i += 1
        else:
            raise Unsafe
    return "".join(out), found


def new_pattern(cmd, word, translate):
    """Translate the pattern in `word`; returns (start, end, new text, alternation found)."""
    if len(word.segs) != 1:
        raise Unsafe
    kind, a, b = word.segs[0]
    old = cmd[a:b]
    if kind == "double":
        # the shell itself reads these: the text is not the pattern
        if re.search(r"`|\\[\\$`\n]|\$[\w{(@*#?!$-]", old):
            raise Unsafe
    elif kind == "plain":
        if "\\" in old or translate(old)[0] != old:
            raise Unsafe
    elif kind != "single":
        raise Unsafe
    res = translate(old)
    if kind == "double" and res[0].count("\\$") != 0:
        raise Unsafe
    return a, b, res[0], res[-1]


def patterns(name, args):
    """The words of `args` that hold a pattern (grep) or a script (sed)."""
    given, operands, i = [], [], 0
    while i < len(args):
        text = args[i].text()
        i += 1
        if text == "--":
            operands += args[i:]
            break
        if text.startswith("--"):
            if text in ("--regexp", "--expression", "--file", "--extended-regexp", "--fixed-strings", "--perl-regexp",
                        "--basic-regexp", "--regexp-extended") or text.startswith(("--regexp=", "--expression=", "--file=")):
                raise Unsafe
            i += name == "grep" and text in GREP_LONG_ARG
        elif text.startswith("-") and len(text) > 1:
            for k, o in enumerate(text[1:], 2):
                if o in "EFPGfr" and not (name == "grep" and o == "r"):
                    raise Unsafe
                rest = text[k:]
                if o == "e":
                    if rest or i >= len(args):
                        raise Unsafe
                    given.append(args[i])
                    i += 1
                elif name == "grep" and o in GREP_ARG:
                    i += not rest
                    break
                elif name == "sed" and o == "i":  # BSD: the backup suffix is the next word
                    if not rest:
                        if i >= len(args) or not (args[i].text() == "" or args[i].text().startswith(".")):
                            raise Unsafe
                        i += 1
                    break
        else:
            operands.append(args[i - 1])
    return given or operands[:1]


def rewrite_alternation(script):
    """The command with every translatable grep/sed `\\|` pattern turned into its -E form."""
    cmd, edits = script.cmd, []
    for words in script.commands:
        names = [w.text() for w in words]
        k = 0
        while k < len(words) and (names[k] in KEYWORDS or ASSIGNMENT.match(names[k])):
            k += 1
        if k < len(words) and names[k].rsplit("/", 1)[-1] in WRAPPERS:
            while k < len(words) and names[k].rsplit("/", 1)[-1] not in ("grep", "sed"):
                k += 1
        name = names[k].rsplit("/", 1)[-1] if k < len(words) else ""
        if name not in ("grep", "sed"):
            continue
        try:
            translate = to_extended if name == "grep" else sed_to_extended
            new = [new_pattern(cmd, w, translate) for w in patterns(name, words[k + 1:])]
        except Unsafe:
            continue
        if any(found for _, _, _, found in new):
            edits.append((words[k].end, words[k].end, " -E"))
            edits += [(a, b, text) for a, b, text, _ in new]
    for a, b, text in sorted(edits, reverse=True):
        cmd = cmd[:a] + text + cmd[b:]
    return cmd


def without_heredocs(cmd):
    try:
        return _shellparse.parse(cmd).without_heredocs()
    except ValueError:
        return cmd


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
MSG_ALT = ("`\\|` in sed/grep without -E does not work with every BSD sed/grep of macOS and this pattern cannot be "
           "rewritten automatically: use `grep -E 'a|b'` (or `sed -E '/a|b/p'`)")
MSG_REWRITTEN = "attese-con-scadenza rewrote `\\|` in grep/sed as an extended pattern and ran: %s"


def main():
    """Returns (exit code, stdout, stderr)."""
    tool_input = json.loads(sys.stdin.buffer.read()).get("tool_input", {})
    cmd = tool_input.get("command", "")
    shell_text = without_heredocs(cmd)
    if loop_without_deadline(shell_text):
        return 2, "", MSG_LOOP
    if not (bsd_check_enabled() and bsd_alternation(shell_text)):
        return 0, "", ""
    try:
        new = rewrite_alternation(_shellparse.parse(cmd))
    except ValueError:
        new = cmd
    if new == cmd or bsd_alternation(without_heredocs(new)):
        return 2, "", MSG_ALT
    shown = new if len(new) <= 300 else new[:300] + "..."
    return 0, json.dumps({"hookSpecificOutput": {
        "hookEventName": "PreToolUse", "updatedInput": {**tool_input, "command": new},
        "additionalContext": MSG_REWRITTEN % shown}}), ""


if __name__ == "__main__":
    try:
        code, out, err = main()
    except Exception:
        sys.exit(0)
    if out:
        print(out)
    if err:
        print(err, file=sys.stderr)
    sys.exit(code)
