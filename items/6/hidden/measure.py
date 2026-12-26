import ctypes
import os
import random
import re
import resource
import subprocess
import sys
import time
from pathlib import Path

BUILD = ["node", "scripts/generate-test-read-edges.js"]
PR_SET_CHILD_SUBREAPER = 36
WAIT_FOR_LEFT_S = 20  # guess, #8587

LIBRARIES = {
    "read by over 500 tests": """arbiter-breaks.js arbiter-ledger.js
        arbiter-lock-files.js arbiter-markers.js arbiter-observations.js
        arbiter-wants.js disk-free.mts gh.js heavy-steps.mts issue-ref.mts
        oracle-cache.js refill-seats.js""",
    "read by over 100 tests": """agents-stop-fake.ts arbiter-testkit.ts design-pass.mts
        model-table.js sensitive-paths.js tsc-charge.mts""",
    "read by 30 to 60 tests": """chrome-profile.mts chrome-windows.mts
        commit-run-fields.mts commit-runs.mts container-retag.mts desktop-child.mts
        desktop-executor.mts desktop-server.mts direct-run.mts failing-only.mts
        finding-route.mts founder-wording.js kernel-dump.mts process-fixture.ts
        queue-prober.mts red-summary.mts refill-panel-input.js rulings-cli.mts
        scratch-step.mts staged-sides.mts suite-reap.mts synthetic-jobs.js
        wait-render.mts""",
    "read by under 10 tests": """after-commit-testkit.ts branch-publish-testkit.ts
        desktop-rules.mts file-issue-testkit.ts hook-cost-testkit.ts
        plugin-state-testkit.ts post-commit-testkit.ts priced-options-testkit.ts
        release-walk-testkit.ts rescue-testkit.ts settings-lockout-testkit.ts
        touched-time-bound.mts tsconfig-scope.mts""",
}
TESTS = """check-doc-map-section-c.test.ts check-jev-flags.test.ts
    check-stop-guard-outcomes.test.ts check-test-spawn.test.ts
    inject-tracker-docs.test.ts lib/admission-figures.test.ts
    lib/blob-batch-stream.test.ts lib/console-credit.test.ts
    lib/guard-log.test.ts lib/injection-scan.test.ts
    lib/pick-next-verdict.test.ts lib/precommit-gate-verdicts.test.ts
    lib/ruling-anchors.test.ts lib/shell-parse-lexing.test.ts
    lib/test-inflight.test.ts lib/tree-drift.test.ts queue-probe.test.ts
    run-mod-tests.test.ts""".split()

STATEMENT = re.compile(r"^\t+(?:const|let|if|for|return)\b")
ONE_LINE = re.compile(
    r"^(\t+(?:const|let) [\w$]+(?:: [\w<>\[\]| ]+)? = )(?!.*(?://|`|=>|\basync\b))(.+);$"
)


def middle(lines):
    return range(len(lines) // 4, 3 * len(lines) // 4)


def changed_line(lines, mark):
    at = [
        i
        for i in middle(lines)
        if (m := ONE_LINE.match(lines[i])) and m[2].count("(") == m[2].count(")")
    ]

    def edit(i):
        start, value = ONE_LINE.match(lines[i]).groups()
        return [*lines[:i], f"{start}({value});", *lines[i + 1 :]]

    return at, edit


def new_function(lines, mark):
    at = [
        i
        for i in middle(lines)
        if re.match(r"(?:export )?(?:async )?function ", lines[i])
        and lines[i - 1] == ""
    ]
    text = f"""function listShort{mark}(list, most = {mark}) {{
	return list.filter((s) => s.length < most).map((s) => s.trim());
}}
"""
    return at, lambda i: [*lines[:i], *text.split("\n"), *lines[i:]]


def comment_inside(lines, mark):
    at = [
        i
        for i in middle(lines)
        if STATEMENT.match(lines[i]) and re.search(r"[;{}]$", lines[i - 1])
    ]
    tabs = "\t"
    return at, lambda i: [
        *lines[:i],
        f"{tabs}// Kept to {mark}: the caller's list isn't read again (see below).",
        *lines[i:],
    ]


def new_case(lines, mark):
    at = [
        i
        for i in middle(lines)
        if re.match(r"\t(?:it|test)\(", lines[i]) and lines[i - 1] == ""
    ]
    text = f"""	it("reads the name {mark}", () => {{
		const text = fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8");
		expect(JSON.parse(text).name).toBe("workflow-core");
	}});
"""
    return at, lambda i: [*lines[:i], *text.split("\n"), *lines[i:]]


BY_MANY, BY_SOME, BY_FEW, BY_A_FEW = (
    [f"lib/{f}" for f in names.split()] for names in LIBRARIES.values()
)
EDITS = [
    ("a changed line in a library", changed_line, BY_MANY),
    ("a new function in a library", new_function, BY_SOME),
    ("a comment inside a library", comment_inside, BY_FEW),
    ("a changed line in a library", changed_line, BY_FEW),
    ("a new function in a library", new_function, BY_A_FEW),
    ("a changed line in a test", changed_line, TESTS),
    ("a new case in a test", new_case, TESTS),
    ("a comment inside a test", comment_inside, TESTS),
]


def spent():
    used = resource.getrusage(resource.RUSAGE_CHILDREN)
    return used.ru_utime + used.ru_stime


def wait_for_the_rest():
    until = time.monotonic() + WAIT_FOR_LEFT_S
    while time.monotonic() < until:
        try:
            pid, _ = os.waitpid(-1, os.WNOHANG)
        except ChildProcessError:
            return
        if pid == 0:
            time.sleep(0.01)
    sys.exit("a program that a run started is still running after it")


def cost():
    before = spent()
    subprocess.run(BUILD, check=True, stdout=subprocess.DEVNULL)
    wait_for_the_rest()
    return spent() - before


def draw(rng, make, pool, seen):
    for name in rng.sample(pool, len(pool)):
        file = Path("scripts", name)
        if file in seen or not file.exists():
            continue
        text = file.read_text()
        at, edit = make(text.split("\n"), rng.randrange(100, 1000))
        if at:
            seen[file] = text
            return file, "\n".join(edit(rng.choice(at)))
    sys.exit(f"no file of {pool} takes {make.__name__}")


def one_round(rng):
    was, found = {}, []
    try:
        cost()
        print(f"nothing changed: {cost():.2f} s", flush=True)
        for what, make, pool in rng.sample(EDITS, len(EDITS)):
            file, text = draw(rng, make, pool, was)
            file.write_text(text)
            found.append(cost())
            print(f"{what} ({file}): {found[-1]:.2f} s", flush=True)
    finally:
        for file, text in was.items():
            file.write_text(text)
    return sum(found) / len(found)


def main():
    seed = int(os.environ.get("TRIAL_SEED") or random.randrange(1 << 30))
    print(f"seed {seed}")
    ctypes.CDLL(None).prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0)
    rounds = [
        one_round(random.Random(seed + i))
        for i in range(int(os.environ.get("TRIAL_RUNS", 1)))
    ]
    print(f"FIGURE {sum(rounds) / len(rounds):.3f} CPU s")


if __name__ == "__main__":
    main()
