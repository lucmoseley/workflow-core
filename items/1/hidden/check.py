import pickle
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = ["/trial/shared", str(HERE)]
import cases  # noqa: E402
import judge  # noqa: E402

KEPT = Path("/trial/reference/scores.pkl")


def main():
    if "--reference" in sys.argv:
        true = judge.exactly(cases.many())
        KEPT.write_bytes(pickle.dumps(true))
        print(f"{sum(map(len, true['answers']))} calls scored exactly")
        return
    true = pickle.loads(KEPT.read_bytes())
    got, err = judge.ask(judge.WORK, "version", true["cases"])
    if got is None:
        judge.show(1, [(cases.SAME, f"{cases.SAME}. The scores do not run: {err}")])
    else:
        judge.show(*judge.judge(true, got))


main()
