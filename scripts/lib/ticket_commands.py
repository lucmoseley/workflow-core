import re

from shell_words import from_program, script_args

ISSUE_NUMBER = re.compile(r"#?\d+")
VALUE_FLAGS = ("--comment-file", "--decision", "--reason")


def _issue_arg(args):
    rest = iter(args)
    for a in rest:
        if ISSUE_NUMBER.fullmatch(a):
            return int(a.lstrip("#"))
        if a in VALUE_FLAGS:
            next(rest, None)
    return None


def _gh_issue(words, verb):
    words = from_program(words)
    if words[:3] == ["gh", "issue", verb] and len(words) > 3 and words[3].isdigit():
        return int(words[3])
    return None


def claim_of(words):
    n = _gh_issue(words, "edit")
    if n is not None:
        return n if "--add-assignee" in words and "@me" in words else None
    args = script_args(words, "claim-issue.js")
    return None if args is None else _issue_arg(args)


def close_of(words):
    n = _gh_issue(words, "close")
    if n is not None:
        return n
    args = script_args(words, "resolve-ticket.js")
    return None if args is None else _issue_arg(args)


def _git_subcommand(words):
    words = from_program(words)
    if words[:1] != ["git"]:
        return None
    rest = words[1:]
    while rest and rest[0].startswith("-"):
        rest = rest[2:] if rest[0] in ("-C", "-c") else rest[1:]
    return rest[0] if rest else None


def lands(words):
    checkout = script_args(words, "session-checkout.js")
    return (
        (checkout is not None and checkout[:1] == ["land"])
        or script_args(words, "lander.js") is not None
        or _git_subcommand(words) == "push"
    )
