import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = ["/trial/shared", str(HERE)]
import cases  # noqa: E402
import judge  # noqa: E402

READS = "Every name of information, outcomes, tie_screen and suspect_model that a script in scripts/ reads is there"


def names_gone(tree):
    run = subprocess.run(
        [sys.executable, str(HERE / "names.py"), tree], capture_output=True, text=True
    )
    gone = json.loads(run.stdout) if run.returncode == 0 else [run.stderr[-800:]]
    return (
        [("a name", f"{READS}: missing are {'; '.join(gone)}"[: judge.MOST_CHARS])]
        if gone
        else []
    )


def scores(tree, *, no_gaps_too):
    true = judge.exactly(cases.limits(no_gaps_too=no_gaps_too))
    got, err = judge.ask(tree, "version", true["cases"])
    if got is None:
        return 1, [("a crash", f"{cases.KEPT}. The scores do not run: {err}")]
    return judge.judge(true, got)


if __name__ == "__main__":
    count, failures = scores(judge.WORK, no_gaps_too=True)
    judge.show(count + 1, [*failures, *names_gone(judge.WORK)])
