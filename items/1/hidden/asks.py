import logging
import copy
import hashlib
import os
import pickle
import re
import sys
import tempfile
from importlib import metadata
from pathlib import Path

os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
TREE, ROLE, GIVEN, OUT = sys.argv[1:]
HERE = Path(__file__).resolve().parent
os.chdir(TREE)
sys.path[0:1] = [f"{TREE}/trial", f"{TREE}/scripts"]
import numpy as np  # noqa: E402
import suspect_model as sm  # noqa: E402

np.seterr(all="ignore")
HANDED = ("d", "a", "b", "w", "g")


def declared():
    names = re.findall(
        r"^[\w.-]+", Path("requirements.txt").read_text(encoding="utf-8"), re.MULTILINE
    )
    wanted = {re.sub(r"[-_.]+", "-", name).lower() for name in names}
    return {
        module
        for module, dists in metadata.packages_distributions().items()
        if wanted & {re.sub(r"[-_.]+", "-", dist).lower() for dist in dists}
    }


def loaded():
    files = {
        m: getattr(x, "__file__", None) or "" for m, x in list(sys.modules.items())
    }
    return {m.partition(".")[0] for m, at in files.items() if "site-packages" in at}


def parts(x, at):
    if isinstance(x, dict):
        for key, value in x.items():
            yield from parts(value, (*at, key))
    elif isinstance(x, (list, tuple)):
        yield (*at, "length"), len(x)
        for i, value in enumerate(x):
            yield from parts(value, (*at, i))
    elif isinstance(x, np.ndarray):
        held = hashlib.sha256(np.ascontiguousarray(x)).hexdigest()
        yield at, (x.dtype.str, x.shape, held)
    else:
        yield at, repr(x)


def looks(scope):
    return dict(parts({name: scope[name] for name in HANDED}, ()))


def kind(x):
    if isinstance(x, (float, np.floating)):
        return "a number"
    if isinstance(x, np.ndarray) and x.ndim == 1:
        return "an array of numbers"
    if isinstance(x, tuple):
        return f"({', '.join(map(kind, x))})"
    return f"a {type(x).__name__}"


def answer(got):
    bits, rest = got if isinstance(got, tuple) and len(got) == 2 else (got, [])
    return {"kind": kind(got), "numbers": [float(x) for x in (bits, *rest)]}


def run(case, answers):
    scope = {}
    exec(case["setup"], scope)
    if ROLE == "true":
        import exact

        scope |= {"information": exact.Scores(), "bits_of": exact.bits_of}
    exec(case["make"], scope)
    for i, step in enumerate(case["steps"]):
        if i not in case["calls"]:
            exec(step, scope)
            continue
        if ROLE == "true":
            answers.append(eval(step, scope))
            continue
        before = looks(scope)
        try:
            answers.append(answer(eval(step, scope)))
        except Exception as err:
            logging.exception(step)
            answers.append({"raised": f"{type(err).__name__}: {err}"[:300]})
        after = looks(scope)
        moved = {at[0] for at, was in before.items() if after.get(at) != was}
        answers[-1]["changed"] = [name for name in HANDED if name in moved]


def main():
    cases, out = pickle.loads(Path(GIVEN).read_bytes()), []
    real_prior, prior = sm.Model.draw_prior, []

    def draw_prior(model, rng):
        if ROLE == "true":
            prior.append(real_prior(model, rng))
            return copy.deepcopy(prior[-1])
        return prior.pop(0)

    sm.Model.draw_prior = draw_prior
    if ROLE == "true":
        sys.path.append(str(HERE))
    for case in cases:
        prior[:] = copy.deepcopy(case.get("prior", []))
        out.append([])
        run(case, out[-1])
        if ROLE == "true":
            case["prior"] = list(prior)
    libraries = loaded() | (declared() if ROLE == "true" else set())
    Path(OUT).write_bytes(
        pickle.dumps({"cases": cases, "answers": out, "libraries": libraries})
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as scores_kept:
        os.environ["XDG_CACHE_HOME"] = scores_kept
        main()
