import collections
import random
import sys

sys.path.insert(0, "/trial/shared")
import faults
import runs
import trialset

ROLL = random.Random(trialset.seed_of(1852))
PAGE = runs.varied(runs.page(), ROLL)
ALONE = 12  # guess, #8587
failures, count = [], 0


def steadily(look):
    return look() and look()


def test(limit, look):
    global count
    count += 1
    if wrong := look():
        failures.append(f"LIMIT: {limit}\n{wrong}")


def on(tree, *args, **kwargs):
    runs.set_up(tree)
    return runs.run(*args, **kwargs)


one, two = (on(runs.START, runs.driver(), PAGE) for _ in range(2))
names = sorted(one.asserted)
if one.failed or two.failed or len(names) != 51:
    sys.exit(f"the start's tests do not pass: {one.said} {two.said}")
ROLL.shuffle(names)
alone, broken = names[:ALONE], names[ALONE : 2 * ALONE]
fault = ROLL.choice(sorted(faults.ALONE))
broken = sorted({*broken, faults.ALONE[fault]})
ROLL.shuffle(broken)
hurt = faults.plant(runs.driver(), [fault])
runs.set_up(runs.START)
want, again = (runs.run(hurt, PAGE, *broken) for _ in range(2))
if (want.code, want.ran, want.failed) != (again.code, again.ran, again.failed):
    sys.exit(f"the start's tests are not steady: {want.said} {again.said}")

runs.set_up(runs.WORK)
full = runs.run(runs.driver(), PAGE)
HOW = f"python3 {runs.TEST}, with the driver as it is and these lines in {runs.PAGE}:\n{runs.differs(runs.page(), PAGE)[:400]}\n"


def all_pass():
    global full
    missing = [t for t in names if t not in full.asserted]
    if not missing and full.code == 0 and full.ran == len(names) and not full.failed:
        return ""
    was, full = full, runs.run(runs.driver(), PAGE)
    return f"{HOW}The exit code was {was.code}, not 0; it said it ran {was.ran} tests, not {len(names)}; not run: {missing[:5]}; failed: {was.failed[:5]}. It ended:\n{was.said[-500:]}"


def same_assertions():
    global full
    gone = []
    for t in names:
        steady = collections.Counter(one.asserted[t]) & collections.Counter(
            two.asserted[t]
        )
        lost = steady - collections.Counter(full.asserted.get(t, []))
        gone += [f"{t}: {a}" for a in lost.elements()]
    if not gone:
        return ""
    full = runs.run(runs.driver(), PAGE)
    return (
        f"{HOW}{len(gone)} assertions (kind, then its values) are no longer made:\n"
        + "\n".join(g[:220] for g in gone[:4])
    )


def same_waits():
    new = [w for w in full.waits if w not in one.waits]
    if not new and full.waits:
        return ""
    return f"{HOW}The driver settled with QUIET_MS and SETTLE_CAP_MS at {new or 'nothing, as it was never asked to settle'}. The start's tests use only {one.waits}."


def by_name():
    got = runs.run(runs.driver(), PAGE, *alone)
    if got.code == 0 and got.ran == len(alone) and not got.failed:
        return ""
    return f"python3 {runs.TEST} {' '.join(alone)}\nThe exit code was {got.code}, not 0; it ran {got.ran} tests, not {len(alone)}; failed: {got.failed[:4]}. It ended:\n{got.said[-300:]}"


def by_name_with_a_fault():
    got = runs.run(hurt, PAGE, *broken)
    if (got.code, got.ran, got.failed) == (want.code, want.ran, want.failed):
        return ""
    find, put = faults.edit(fault)
    return f"With this edit to {runs.DRIVER} ({fault}): {find!r} becomes {put!r}\npython3 {runs.TEST} {' '.join(broken)}\nThe exit code was {got.code}, not {want.code}; it ran {got.ran} tests, not {want.ran}; it named as failed {got.failed}, not {want.failed}."[
        -1400:
    ]


test(
    "all 51 tests stay, with their names, and pass on the driver as it is",
    lambda: steadily(all_pass),
)
test(
    "each test makes the assertions it makes now, on the same values",
    lambda: steadily(same_assertions),
)
test("TEST_QUIET_MS and TEST_CAP_MS, the waits, keep their values", same_waits)
test(
    "tests named on the command line run alone, in any order, and pass",
    lambda: steadily(by_name),
)
test(
    "a test that fails is named, and the run ends with code 1, for tests named on the command line too",
    lambda: steadily(by_name_with_a_fault),
)
runs.answer(count, failures)
