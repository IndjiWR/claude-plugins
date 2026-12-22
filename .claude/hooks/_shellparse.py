"""Small shell scanner shared by the Bash hooks: simple commands, words with their quoting, heredoc bodies.

It is not a full shell grammar. It knows quotes, `$(...)`, backticks, `${...}`, arithmetic, redirections, comments and
heredocs, which is what is needed to tell the text the shell runs from the text it only passes on.
`parse(cmd)` raises ValueError on input it cannot follow (unbalanced quotes...): the caller then falls back.
"""
import re

SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "ssh", "eval", "source"}
HEREDOC = re.compile(r"<<(-?)[ \t]*")
REDIRECT = re.compile(r"&?[<>][<>&|]*")


class Word:
    """A word of a command: `segs` are its pieces (kind, start, end), kind in "plain", "single", "double", "other".
    The offsets of a quoted piece exclude the quotes."""

    def __init__(self, cmd, start, end, segs):
        self.start, self.end, self.segs = start, end, segs
        self.raw = cmd[start:end]

    def text(self):
        """The word without quotes and backslashes (expansions stay as written)."""
        return re.sub(r"['\"\\]", "", self.raw)


class Heredoc:
    def __init__(self, delimiter, strip_tabs, pipeline):
        self.delimiter, self.strip_tabs, self.pipeline = delimiter, strip_tabs, pipeline
        self.start = self.end = None

    def run_by_shell(self):
        """True if a command of its pipeline is a shell (`bash <<E`, `cat <<E | sh`, `ssh host <<E`)."""
        return any(w.text().rsplit("/", 1)[-1] in SHELLS for command in self.pipeline for w in command)


class Script:
    def __init__(self, cmd):
        self.cmd, self.commands, self.heredocs = cmd, [], []
        self._list(0, None)

    def without_heredocs(self):
        """The text with the bodies of the heredocs that no shell runs removed."""
        out, pos = [], 0
        for h in sorted((h for h in self.heredocs if h.start is not None), key=lambda h: h.start):
            if not h.run_by_shell() and h.start >= pos:
                out.append(self.cmd[pos:h.start])
                pos = h.end
        return "".join(out) + self.cmd[pos:]

    # Each method takes the offset where its construct starts and returns the offset just after it.

    def _list(self, i, close):
        s, n = self.cmd, len(self.cmd)
        command, pipeline, pending, depth = [], [], [], 0
        after_pipe = target = False  # target: the next word belongs to a redirection

        def end_command():
            nonlocal command
            if command:
                self.commands.append(command)
                pipeline.append(command)
            command = []

        def end_pipeline():
            nonlocal pipeline
            end_command()
            pipeline = []

        while i < n:
            c = s[i]
            if c == close and depth == 0:
                end_pipeline()
                return i + 1
            if c in " \t\r":
                i += 1
            elif s.startswith("\\\n", i):
                i += 2
            elif c == "\n":
                i += 1
                if not after_pipe:
                    end_pipeline()
                for h in pending:
                    i = self._body(h, i)
                pending = []
            elif c == "#":
                while i < n and s[i] != "\n":
                    i += 1
            elif c == "(" and not command and s.startswith("((", i):
                i = self._balanced(i, "(", ")")
            elif REDIRECT.match(s, i) and s[i:i + 2] not in ("<(", ">("):
                m = HEREDOC.match(s, i)
                if m and not s.startswith("<<<", i):
                    word = self._word(m.end(), close)
                    if word.end == word.start:
                        raise ValueError("heredoc without a delimiter")
                    h = Heredoc(word.text(), bool(m.group(1)), pipeline)
                    # `pipeline` is extended while the line goes on, so the commands after `|` are seen too
                    self.heredocs.append(h)
                    pending.append(h)
                    i = word.end
                else:
                    i = REDIRECT.match(s, i).end()
                    target = True
            elif c in ";&()" or s.startswith("||", i):
                depth += {"(": 1, ")": -1}.get(c, 0)
                depth = max(depth, 0)
                end_pipeline()
                i += 2 if c == "|" else 1
                after_pipe = False
            elif c == "|":
                end_command()
                i += 2 if s.startswith("|&", i) else 1
                after_pipe = True
            else:
                word = self._word(i, close)
                i, after_pipe = word.end, False
                if not target:
                    command.append(word)
                target = False
        if close:
            raise ValueError("unbalanced " + close)
        end_pipeline()
        return i

    def _body(self, h, i):
        h.start = i
        while i < len(self.cmd):
            nl = self.cmd.find("\n", i)
            line = self.cmd[i:nl if nl >= 0 else len(self.cmd)]
            after = nl + 1 if nl >= 0 else len(self.cmd)
            if (line.lstrip("\t") if h.strip_tabs else line) == h.delimiter:
                h.end = i
                return after
            i = after
        h.end = i
        return i

    def _word(self, i, close):
        s, n, start, segs = self.cmd, len(self.cmd), i, []

        def add(kind, a, b):
            if kind == "plain" and segs and segs[-1][0] == "plain":
                a = segs.pop()[1]
            segs.append((kind, a, b))

        while i < n:
            c = s[i]
            if c in " \t\r\n;&|()" or (c in "<>" and not s.startswith("(", i + 1)):
                break
            if c == "`" and close == "`":
                break
            j = i
            if c == "'":
                i = self._find("'", i + 1) + 1
                add("single", j + 1, i - 1)
            elif c == '"':
                i = self._double(i + 1)
                add("double", j + 1, i - 1)
            elif c == "\\":
                i = min(i + 2, n)
                add("plain", j, i)
            elif c in "<>":
                i = self._list(i + 2, ")")
                add("other", j, i)
            elif c in "$`":
                i = self._expansion(i)
                add("plain" if i == j + 1 else "other", j, i)
            else:
                i += 1
                add("plain", j, i)
        return Word(s, start, i, segs)

    def _double(self, i):
        while i < len(self.cmd):
            c = self.cmd[i]
            if c == '"':
                return i + 1
            if c == "\\":
                i += 2
            elif c in "$`":
                i = self._expansion(i)
            else:
                i += 1
        raise ValueError("unbalanced double quote")

    def _expansion(self, i):
        s = self.cmd
        if s[i] == "`":
            return self._list(i + 1, "`")
        if s.startswith("$((", i):
            return self._balanced(i + 1, "(", ")")
        if s.startswith("$(", i):
            return self._list(i + 2, ")")
        if s.startswith("${", i):
            return self._balanced(i + 1, "{", "}")
        if s.startswith("$'", i):
            i += 2
            while i < len(s) and s[i] != "'":
                i += 2 if s[i] == "\\" else 1
            return i + 1
        return i + 1

    def _balanced(self, i, opening, closing):
        depth = 0
        while i < len(self.cmd):
            c = self.cmd[i]
            if c == "\\":
                i += 1
            elif c == opening:
                depth += 1
            elif c == closing:
                depth -= 1
                if depth == 0:
                    return i + 1
            i += 1
        raise ValueError("unbalanced " + opening)

    def _find(self, what, i):
        j = self.cmd.find(what, i)
        if j < 0:
            raise ValueError("unbalanced " + what)
        return j


def parse(cmd):
    try:
        return Script(cmd)
    except RecursionError as e:
        raise ValueError("too deep") from e
