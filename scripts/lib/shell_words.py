import os
import re

from fail_open import expected

ASSIGNMENT = re.compile(r"[A-Za-z_]\w*=")
WRAPPER_WORDS = frozenset(
    ("env", "setsid", "nohup", "time", "exec", "command")
    + ("do", "then", "else", "elif", "if", "while", "until", "!", "{")
)
VALUED_FLAGS_OF_WRAPPER = {
    "timeout": ("-k", "-s"),
    "nice": ("-n",),
    "ionice": ("-c", "-n", "-p"),
    "sudo": ("-u", "-g", "-c", "-C", "-D", "-p", "-r", "-t", "-U", "-R", "-T")
    + ("--user", "--group", "--close-from", "--chdir", "--host", "--prompt")
    + ("--role", "--type", "--other-user", "--chroot", "--command-timeout")
    + ("--login-class",),
}
WRAPPERS_WITH_OPERAND = ("timeout",)
SHELLS = ("bash", "sh")
VALUED_SHELL_OPTIONS = ("-o", "+o", "-O", "+O", "--rcfile", "--init-file")
INTERPRETERS = ("node", "bash")
VALUED_GIT_OPTIONS = ("-C", "-c", "--git-dir", "--work-tree", "--namespace") + (
    "--config-env",
    "--attr-source",
    "--shallow-file",
)
BG_RUN = "bg-run.sh"
LAUNCHER = "resolve-core.js"
HEREDOC = re.compile(r"<<-?[ \t]*\\?(['\"]?)([^\s'\"\\;&|()<>]+)\1")
BLANK = " \t\r"
ENDS_COMMAND = ";&|()\n"


class _UnterminatedError(Exception):
    pass


def commands(cmd):
    lexer = _lexed(cmd)
    if lexer is None:
        return []
    return [inner for words in lexer.out for inner in _inline_scripts(words)]


def heredocs(cmd):
    lexer = _lexed(cmd)
    if lexer is None:
        return []
    bodies = list(lexer.bodies)
    for words in lexer.out:
        payload = _inline_payload(words)
        if payload is not None:
            bodies += heredocs(payload)
    return bodies


def _lexed(cmd):
    lexer = _Lexer(cmd)
    try:
        lexer.parse(0, closer=None)
    except _UnterminatedError as error:
        expected(error, "an unterminated quote or substitution runs no command")
        return None
    return lexer


def _inline_scripts(words):
    payload = _inline_payload(words)
    return [words] if payload is None else commands(payload)


def _inline_payload(words):
    run = from_program(words)
    if run[:1] and os.path.basename(run[0]) in SHELLS:
        options = run[1:]
        while options[1:] and options[0].startswith(("-", "+")):
            if short_flag_cluster(options[0], "c"):
                return options[1]
            options = options[2:] if options[0] in VALUED_SHELL_OPTIONS else options[1:]
    return None


def short_flag_cluster(word, letter):
    return bool(re.fullmatch(rf"-[a-zA-Z]*{letter}[a-zA-Z]*", word))


def from_program(words):
    while words:
        head = words[0]
        if ASSIGNMENT.match(head) or head in WRAPPER_WORDS:
            words = words[1:]
        elif (
            os.path.basename(head) in SHELLS
            and words[1:2]
            and words[1].endswith(BG_RUN)
        ):
            words = words[1:]
        elif head.endswith(BG_RUN) and words[1:2] == ["run"]:
            words = words[3:]
        elif head in VALUED_FLAGS_OF_WRAPPER:
            valued = VALUED_FLAGS_OF_WRAPPER[head]
            words = words[1:]
            while words and words[0].startswith("-"):
                words = words[2:] if words[0] in valued else words[1:]
            if head in WRAPPERS_WITH_OPERAND:
                words = words[1:]
        else:
            break
    return words


def git_subcommand(words):
    words = from_program(words)
    if not words or os.path.basename(words[0]) != "git":
        return []
    rest = words[1:]
    while rest and rest[0].startswith("-"):
        rest = rest[2:] if rest[0] in VALUED_GIT_OPTIONS else rest[1:]
    return rest


def script_args(words, name):
    words = from_program(words)
    if words[:1] and os.path.basename(words[0]) in INTERPRETERS:
        words = words[1:]
    if words and words[0].endswith(LAUNCHER):
        words = words[1:]
    if words and os.path.basename(words[0]) == name:
        return words[1:]
    return None


class _Lexer:
    def __init__(self, cmd):
        self.cmd = cmd
        self.out = []
        self.delims = []
        self.bodies = []
        self.cuts = []

    def parse(self, i, *, closer):
        cmd = self.cmd
        words, word = [], None

        def end_word():
            nonlocal word
            if word is not None:
                words.append(word)
                word = None

        def end_command():
            nonlocal words
            end_word()
            if words:
                self.out.append(words)
                words = []

        while i < len(cmd):
            ch = cmd[i]
            if ch in BLANK:
                end_word()
                i += 1
            elif ch == "\n":
                end_command()
                i = self.past_heredocs(i + 1)
            elif ch == closer:
                end_command()
                return i + 1
            elif cmd.startswith("((", i) and word is None:
                end_command()
                i = self.arith_end(i + 2)
            elif ch == "&" and word and word[-1] in "<>":
                word += ch
                i += 1
            elif cmd.startswith("&>", i):
                end_word()
                word = "&>"
                i += 2
            elif ch in ENDS_COMMAND:
                end_command()
                i += 1
            elif cmd.startswith("<<<", i):
                word = (word or "") + "<<<"
                i += 3
            elif ch == "<" and (m := HEREDOC.match(cmd, i)):
                end_word()
                self.delims.append(m.group(2))
                i = m.end()
            elif ch == "#" and word is None:
                nl = cmd.find("\n", i)
                i = len(cmd) if nl < 0 else nl
            elif cmd.startswith("\\\n", i):
                i += 2
            elif ch == "\\":
                word = (word or "") + cmd[i + 1 : i + 2]
                i += 2
            elif ch == "'":
                j = cmd.find("'", i + 1)
                if j < 0:
                    raise _UnterminatedError
                word = (word or "") + cmd[i + 1 : j]
                i = j + 1
            elif ch == '"':
                text, i = self.double_quoted(i + 1)
                word = (word or "") + text
            elif cmd.startswith("$'", i):
                text, i = self.ansi_quoted(i + 2)
                word = (word or "") + text
            elif ch in "$`" and (found := self.expansion(i, quoted=False)):
                text, i = found
                word = (word or "") + text
            else:
                word = (word or "") + ch
                i += 1
        if closer:
            raise _UnterminatedError
        end_command()
        return i

    def double_quoted(self, i):
        cmd, text = self.cmd, []
        while i < len(cmd):
            ch = cmd[i]
            if ch == '"':
                return "".join(text), i + 1
            if ch == "\\":
                nxt = cmd[i + 1 : i + 2]
                if nxt != "\n":
                    text.append(nxt if nxt in '$`"\\' else ch + nxt)
                i += 2
            elif ch in "$`" and (found := self.expansion(i, quoted=True)):
                piece, i = found
                text.append(piece)
            else:
                text.append(ch)
                i += 1
        raise _UnterminatedError

    def ansi_quoted(self, i):
        cmd, text = self.cmd, []
        while i < len(cmd):
            ch = cmd[i]
            if ch == "'":
                return "".join(text), i + 1
            if ch == "\\":
                nxt = cmd[i + 1 : i + 2]
                text.append(nxt if nxt in "'\\" else ch + nxt)
                i += 2
            else:
                text.append(ch)
                i += 1
        raise _UnterminatedError

    def expansion(self, i, *, quoted):
        cmd = self.cmd
        if cmd.startswith("$((", i):
            j = self.arith_end(i + 3)
            return cmd[i:j], j
        if cmd.startswith("$(", i):
            j = self.parse(i + 2, closer=")")
            return self.without_bodies(i, j), j
        if cmd.startswith("`", i):
            return self.backtick(i + 1, quoted)
        if cmd.startswith("${", i):
            return self.parameter(i + 2, quoted)
        return None

    def backtick(self, i, quoted):
        cmd, body = self.cmd, []
        unescaped = '$`\\"' if quoted else "$`\\"
        while i < len(cmd) and cmd[i] != "`":
            if cmd[i] == "\\" and i + 1 < len(cmd) and cmd[i + 1] in unescaped:
                body.append(cmd[i + 1])
                i += 2
            else:
                body.append(cmd[i])
                i += 1
        if i == len(cmd):
            raise _UnterminatedError
        inner = _Lexer("".join(body))
        inner.parse(0, closer=None)
        self.out += inner.out
        self.bodies += inner.bodies
        return "`" + inner.without_bodies(0, len(inner.cmd)) + "`", i + 1

    def parameter(self, i, quoted):
        cmd, text, single = self.cmd, ["${"], False
        while i < len(cmd):
            ch = cmd[i]
            if ch == "}" and not single:
                text.append(ch)
                return "".join(text), i + 1
            if ch == "'" and not quoted:
                j = cmd.find("'", i + 1)
                if j < 0:
                    raise _UnterminatedError
                text.append(cmd[i : j + 1])
                i = j + 1
            elif ch == "'":
                single = not single
                text.append(ch)
                i += 1
            elif ch in "$`" and (
                found := self.expansion(i, quoted=quoted and ch == "$")
            ):
                piece, i = found
                text.append(piece)
            elif ch == '"' and not single:
                _, j = self.double_quoted(i + 1)
                text.append(self.without_bodies(i, j))
                i = j
            elif ch == "\\" and not single:
                text.append(cmd[i : i + 2])
                i += 2
            else:
                text.append(ch)
                i += 1
        raise _UnterminatedError

    def arith_end(self, i):
        depth, cmd = 2, self.cmd
        while i < len(cmd) and depth:
            depth += {"(": 1, ")": -1}.get(cmd[i], 0)
            i += 1
        return i

    def without_bodies(self, i, j):
        pieces = []
        for start, end in self.cuts:
            if i <= start and end <= j:
                pieces.append(self.cmd[i:start])
                i = end
        pieces.append(self.cmd[i:j])
        return "".join(pieces)

    def past_heredocs(self, i):
        cmd = self.cmd
        for delim in self.delims:
            start = body_end = i
            while i < len(cmd):
                nl = cmd.find("\n", i)
                body_end = i
                line, i = (cmd[i:], len(cmd)) if nl < 0 else (cmd[i:nl], nl + 1)
                if line.strip() == delim:
                    break
            else:
                body_end = i
            self.bodies.append(cmd[start:body_end])
            self.cuts.append((start, i))
        self.delims = []
        return i
