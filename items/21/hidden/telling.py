import itertools
import json
import os
import re

import runs
import trialset

FINDING = re.compile(
    r"^(\S.*): (red-suite|unreported-suite|no-interpreter|stale-script|leaking-copy)$"
)
OF_ONE_SUITE = (
    ("every suite runs whole, in every run", "ran"),
    ("each suite runs in a process of its own", "shares its process with"),
    ("each suite finds what a program started by itself finds", "found"),
)


def on_disk(case, step):
    files = {}
    later = (s.get("edits", {}) for s in case["steps"][: step + 1])
    for part in (*case["commits"], case["disk"], *later):
        files.update(part)
    return {path: text for path, text in files.items() if text is not None}


def findings(text):
    try:
        return {
            f["file"]: f"{f['rule']}: {f['message']}"
            for f in json.loads("\n".join(text))
        }
    except (ValueError, TypeError, KeyError):
        return {
            m[1]: f"{m[2]}: {after.strip()}"
            for line, after in itertools.pairwise([*text, ""])
            if (m := FINDING.match(line))
        }


def shown(value):
    return "nothing" if value is None else json.dumps(value)


def with_what_differs(a, b, most=300):
    same, before = len(os.path.commonprefix([a, b])), most // 3
    skipped = same - before if same > most - before else 0
    return tuple(f"{'…' * bool(skipped)}{x[skipped:][:most]}" for x in (a, b))


def unlike(a, b):
    if not (isinstance(a, list) and isinstance(b, list)):
        return a, b
    only = [x for x in a if x not in b], [x for x in b if x not in a]
    return only if any(only) else (a, b)


def of_one_suite(want, got):
    parts = [findings(x["text"]) for x in (want, got)]
    for name in [*parts[0], *parts[1]]:
        if parts[0].get(name) != parts[1].get(name):
            said = (p.get(name, "nothing about it") for p in reversed(parts))
            return (
                "the same suites are named, with the same line",
                name,
                *with_what_differs(*said),
            )
    for limit, part in OF_ONE_SUITE:
        for name in sorted({**want[part], **got[part]}):
            a, b, what = want[part].get(name), got[part].get(name), part
            if a == b:
                continue
            a, b = unlike(a, b)
            if part == "found" and a and b and a[0] != b[0]:
                place, (a, b) = next(iter(runs.differences(a[0], b[0]).items()))
                a, b = unlike(a, b)
                what = " ".join(map(str, place))
            it_is, should_be = with_what_differs(shown(b), shown(a))
            return (
                limit,
                f"scripts/{name}",
                f"{what}, where it differs: {it_is}",
                f"{what}, where it differs: {should_be}",
            )
    return None


def of_the_whole(want, got):
    for part in ("exit code", "stderr", "new files", "text"):
        a, b = want[part], got[part]
        if a == b:
            continue
        if part == "text":
            i = next(
                (i for i, (x, y) in enumerate(zip(a, b, strict=False)) if x != y),
                min(len(a), len(b)),
            )
            a, b = (x[i] if i < len(x) else "no more lines" for x in (a, b))
            part = f"line {i + 1} of the text"
        said = with_what_differs(json.dumps(b), json.dumps(a), 400)
        return f"the same {part}", *(f"{part}: {x}" for x in said)
    return "the same answers", "", ""


def ended(want, got, told_already):
    said = [" / ".join(x for x in run["stderr"] if x.strip()) for run in (got, want)]
    codes = [run["exit code"] for run in (got, want)]
    lines = []
    if codes[0] != codes[1] and told_already != "the same exit code":
        lines.append(f"Its exit code is {codes[0]} and should be {codes[1]}")
    if said[0] != said[1] and told_already != "the same stderr":
        it_is, should_be = (
            x[:n] or "nothing" for x, n in zip(said, (360, 90), strict=True)
        )
        lines.append(f"On stderr it printed: {it_is}. It should be: {should_be}")
    return lines


def told(case, want, got, limit=None):
    pairs = enumerate(zip(want, got, strict=False))
    step = next(i for i, (a, b) in pairs if a != b)
    want, got, files, now = (
        want[step],
        got[step],
        on_disk(case, step),
        case["steps"][step],
    )
    general, name, it_is, should_be = of_one_suite(want, got) or ("", None, "", "")
    if not name:
        general, it_is, should_be = of_the_whole(want, got)
    lines = [
        f"LIMIT: {limit or general}. In {case['name']}{f', {name}' if name else ''}",
        f"It is: {it_is}",
        f"It should be: {should_be}",
        *ended(want, got, general),
    ]
    if step:
        what = [
            f"{p} was deleted" if t is None else f"{p} became {t!r}"[:260]
            for p, t in now.get("edits", {}).items()
        ]
        what += ["a commit was made"] * bool(now.get("commit"))
        lines.append(
            f"This was run {step + 1} in one repository. Since the run before it: {'; '.join(what) or 'nothing changed'}"
        )
    if case.get("git"):
        lines.append(f"The repository is {case['git']}")
    said = " ".join(["node", runs.CHECKER, *now.get("arguments", [])])
    lines.append(f"Command: {said}, with {json.dumps(now.get('variables', {}))}")
    if name in files:
        lines.append(f"{name}:\n{files[name]}")
        for path in re.findall(r'"\./([^"]+)"', files[name]):
            if f"scripts/{path}" in files and path != "seen.js":
                lines.append(f"scripts/{path}:\n{files[f'scripts/{path}']}")
    else:
        lines.append(
            f"Its suites: {', '.join(sorted(p for p in files if '.test.' in p))}"
        )
    return "\n".join(lines)[: trialset.MOST_CHARS]
