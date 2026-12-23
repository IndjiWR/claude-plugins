#!/usr/bin/env python3
"""PreToolUse hook (matcher: Bash): rejects `pkill` and `killall` run as a command, also behind `sudo`, `env`,
`xargs`, `timeout`... and inside `bash -c`. They close by name processes that belong to others; on macOS, options after
the first pattern of `pkill` are read as more patterns, so one command can close most of the user's programs.
The two names inside plain text (messages, `grep pkill`, heredocs no shell runs) and scripts that use them pass.
Exit 2 with the reason on stderr; any internal error allows the command. No parameters."""
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _shellparse  # noqa: E402

BANNED = {"pkill", "killall"}
SHELLS = {"sh", "bash", "zsh", "dash", "ksh"}
KEYWORDS = {"if", "then", "elif", "else", "while", "until", "do", "!", "{"}
ASSIGNMENT = re.compile(r"[A-Za-z_]\w*\+?=")
# Commands that run the command in their arguments -> their options that take a value in the next word.
WRAPPERS = {
    "sudo": "-u -g -p -C -h -r -t -U -D -R -T --user --group --prompt --close-from --host --role --type "
            "--other-user --chdir --chroot --command-timeout",
    "env": "-u -C -P --unset --chdir",
    "command": "", "builtin": "", "nohup": "", "setsid": "",
    "exec": "-a",
    "xargs": "-I -J -L -n -P -s -E -a -d -R -S --max-args --max-procs --max-lines --max-chars --arg-file --delimiter",
    "timeout": "-s -k --signal --kill-after",
    "gtimeout": "-s -k --signal --kill-after",
    "nice": "-n --adjustment",
    "time": "-o -f --output --format",
    "stdbuf": "-i -o -e --input --output --error",
    "caffeinate": "-t -w",
}
# Fallback for text the scanner cannot follow: one of the names where a command starts.
AT_COMMAND = re.compile(r"(?:^|[;&|(`])\s*(?:sudo\s+)?(?:[\w./-]*/)?(?:pkill|killall)(?=\s|$)", re.M)
MAX_DEPTH = 5


def unquote(cmd, word):
    """The word as the shell passes it on (expansions stay as written)."""
    out = []
    for kind, a, b in word.segs:
        text = cmd[a:b]
        if kind == "plain":
            text = re.sub(r"\\(.)", r"\1", text)
        elif kind == "double":
            text = re.sub(r'\\(["\\$`])', r"\1", text)
        out.append(text)
    return "".join(out)


def skip_options(args, with_value):
    """Index of the first word that is not an option, nor the value of one."""
    i = 0
    while i < len(args) and args[i].startswith("-") and args[i] != "-":
        a = args[i]
        i += 1
        if a == "--":
            break
        if a.startswith("--"):
            i += a in with_value
        else:  # a cluster: the first letter that takes a value has it attached, or in the next word if it is the last
            for k, c in enumerate(a[1:], 1):
                if "-" + c in with_value:
                    i += k == len(a) - 1
                    break
    return i


def unwrap(words):
    """The words of the command really run: without keywords, assignments and wrappers."""
    while words:
        name = words[0].rsplit("/", 1)[-1]
        if ASSIGNMENT.match(words[0]):
            words = words[1:]
        elif name in WRAPPERS:
            args = words[1:]
            if name == "command" and args and re.fullmatch(r"-p?[vV]", args[0]):  # only looks the name up
                return []
            args = args[skip_options(args, WRAPPERS[name].split()):]
            words = args[1:] if name in ("timeout", "gtimeout") else args  # their first argument is the duration
        elif name in KEYWORDS:
            words = words[1:]
        else:
            break
    return words


def shell_input(words):
    """What a shell command runs: ("text", script) with -c, ("stdin", None) without a script file, else None."""
    name = words[0].rsplit("/", 1)[-1] if words else ""
    if name == "eval":
        return "text", " ".join(words[1:])
    if name not in SHELLS:
        return None
    i, inline, stdin = 1, False, False
    while i < len(words) and re.match(r"[-+].", words[i]):
        a = words[i]
        i += 1
        if a == "--":
            break
        if not a.startswith("--"):
            inline = inline or (a[0] == "-" and "c" in a)
            stdin = stdin or (a[0] == "-" and "s" in a)
            i += a[-1] in "oO"
    if inline:
        return "text", words[i] if i < len(words) else ""
    return ("stdin", None) if stdin or i >= len(words) else None


def kills_by_name(cmd, depth=0):
    if depth > MAX_DEPTH or not any(n in re.sub(r"['\"\\]", "", cmd) for n in BANNED):
        return False
    try:
        script = _shellparse.parse(cmd)
    except ValueError:
        return bool(AT_COMMAND.search(cmd))

    def run(command):
        return unwrap([unquote(cmd, w) for w in command])

    for command in script.commands:
        words = run(command)
        if words and words[0].rsplit("/", 1)[-1] in BANNED:
            return True
        source = shell_input(words)
        if source and source[0] == "text" and kills_by_name(source[1], depth + 1):
            return True
    for h in script.heredocs:
        if h.start is not None and any((shell_input(run(c)) or ("",))[0] == "stdin" for c in h.pipeline):
            if kills_by_name(cmd[h.start:h.end], depth + 1):
                return True
    return False


if __name__ == "__main__":
    try:
        cmd = json.loads(sys.stdin.buffer.read()).get("tool_input", {}).get("command", "")
        if not kills_by_name(cmd):
            sys.exit(0)
    except Exception:
        sys.exit(0)
    print("pkill and killall are forbidden: they close by name processes that are not yours (on macOS, options after the "
          "first pattern of pkill are read as more patterns). Stop only the process you started: `kill <PID>` with its "
          "own PID (`$!` at launch, or `pgrep -fl <name>` and check the list), or TaskStop for a background task.",
          file=sys.stderr)
    sys.exit(2)
