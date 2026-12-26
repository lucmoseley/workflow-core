import sys

sys.path.insert(0, "/trial/shared")
import judge

KEPT = "Keep the names and arguments that the other scripts and the tests use"
NAMED_IN_THE_TASK = {
    "suspect_model.Model",
    "suspect_model.Data",
    "suspect_model.Sampler",
    "suspect_model.run",
    "Sampler.sweep",
    "Sampler.draw",
    "Sampler.state",
}


def still_taken(old, new):
    if old is None or new is None:
        return True
    by_name = {name: (kind, needed) for name, kind, needed in new}
    in_order = [name for name, kind, _ in new if kind.startswith("POSITIONAL")]
    was_in_order = [name for name, kind, _ in old if kind.startswith("POSITIONAL")]
    known = {name for name, *_ in old}
    return (
        in_order[: len(was_in_order)] == was_in_order
        and all(name in by_name for name in known)
        and all(needed or not by_name[name][1] for name, _, needed in old)
        and not any(needed for name, _, needed in new if name not in known)
    )


def names_changed():
    start = judge.by_the_start("names.py")
    now, err = judge.run("names.py", judge.WORK)
    if err:
        return [f"scripts/suspect_model.py does not load: {err}"]
    out = []
    for name, reader in start["read"].items():
        if name not in start["holds"]:
            continue
        was = start["holds"][name]
        if name not in now["holds"]:
            out.append(f"{name}, read by {reader}, is gone")
        elif (
            name in NAMED_IN_THE_TASK or reader.startswith("scripts/")
        ) and not still_taken(was, now["holds"][name]):
            takes = [", ".join(p[0] for p in x) for x in (was, now["holds"][name])]
            out.append(
                f"{name}({takes[0]}), called by {reader}, now takes ({takes[1]})"
            )
    return out


def exact():
    cases = judge.by_the_start("asks.py", "make")
    got, err = judge.run("asks.py", judge.WORK, "version", given=cases)
    if err:
        return len(cases), [("a crash", f"The sampler does not load or run: {err}")]
    ran = [(c, a) for c, a in zip(cases, got["answers"], strict=True) if "D" in a]
    true = judge.by_the_start("asks.py", "true", given=ran)
    failures = [
        (c["kind"], judge.tell(c, f"It raised {a['raised']}."))
        for c, a in zip(cases, got["answers"], strict=True)
        if "raised" in a
    ]
    for (case, answer), want in zip(ran, true["answers"], strict=True):
        wrong = judge.first_wrong(case, answer, want)
        if wrong:
            failures.append((case["kind"], wrong))
    added = sorted(got["libraries"] - true["libraries"])
    if added:
        failures.append(("a library", f"Add no dependency: it loads {added}"))
    return len(cases) + 1, failures


if __name__ == "__main__":
    count, failures = exact()
    changed = names_changed()
    if changed:
        failures.append(("a name", f"{KEPT}: {'; '.join(changed)}"))
    judge.show(count + 1, failures)
