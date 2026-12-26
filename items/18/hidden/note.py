import functools
import json
import os
import unittest

NOTES = os.environ.get("TRIAL_NOTES")
KINDS = (
    "Equal",
    "NotEqual",
    "True",
    "False",
    "IsNone",
    "IsNotNone",
    "In",
    "Greater",
    "GreaterEqual",
    "RaisesRegex",
    "Raises",
)
inside = []


def write(row):
    with open(NOTES, "a", encoding="utf-8") as f:
        f.write(json.dumps(row) + "\n")


def said(v):
    if isinstance(v, float):
        return repr(round(v, 3))
    if isinstance(v, int) and not isinstance(v, bool):
        return repr(float(v))
    if isinstance(v, type):
        return v.__name__
    if isinstance(v, (tuple, list)):
        return "(" + ", ".join(map(said, v)) + ")"
    return repr(v)


def values(kind, args):
    if kind in ("True", "False"):
        return [str(bool(args[0]))]
    if kind.startswith("Greater"):
        return [said(args[1])]
    if kind.endswith("Equal"):
        return sorted(map(said, args[:2]))
    return [said(a) for a in args[:2]]


def name_of(case):
    return case.id().split(".", 1)[-1]


def noting(kind, real):
    @functools.wraps(real)
    def one(self, *args, **kwargs):
        if inside:
            return real(self, *args, **kwargs)
        write(["asserts", name_of(self), kind, *values(kind, args)])
        inside.append(kind)
        try:
            return real(self, *args, **kwargs)
        finally:
            inside.pop()

    return one


if NOTES:
    for k in KINDS:
        setattr(
            unittest.TestCase,
            f"assert{k}",
            noting(k, getattr(unittest.TestCase, f"assert{k}")),
        )
    run = unittest.TestCase.run

    def run_noted(self, result=None):
        write(["runs", name_of(self)])
        return run(self, result)

    unittest.TestCase.run = run_noted
