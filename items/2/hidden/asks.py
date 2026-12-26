import os
import pickle
import re
import sys
import tempfile
from importlib import metadata
from pathlib import Path

sys.path.insert(0, f"{sys.argv[1]}/tests")
sys.path.insert(0, f"{sys.argv[1]}/scripts")
import numpy as np
import suspect_model as sm

ROLE, GIVEN, OUT = sys.argv[2:5]
HERE = Path(__file__).resolve().parent
np.seterr(all="ignore")
SCORED = ("post", "marg", "pair", "ll", "assigned")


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


def scored(model, par):
    s = sm.Sampler(model, np.random.default_rng(0))
    s.par = {k: np.copy(par[k])[()] for k in s.par}
    s.serv = model.servings(s.par["z"])
    s.cache = s._cache_for(s.par)
    drawn = s.draw()
    return {k: drawn[k] for k in SCORED}


def answer(case):
    scope = {}
    exec(case["setup"] + case["steps"], scope)
    return {k: scope[k] for k in ("D", "E", "draws") if k in scope}


def truth(case, got):
    if case["true"] is None:
        return got["E"]
    scope = {"scored": scored}
    exec(case["setup"], scope)
    scope |= got
    exec(case["true"], scope)
    return scope["E"]


def main():
    if ROLE == "make":
        sys.path[:0] = ["/trial/shared", str(HERE)]
        import cases

        return cases.named()
    given, out = pickle.loads(Path(GIVEN).read_bytes()), []
    for ask in given:
        try:
            out.append(answer(ask) if ROLE == "version" else truth(*ask))
        except Exception as err:
            if ROLE != "version":
                raise
            out.append({"raised": f"{type(err).__name__}: {err}"[:120]})
    libraries = loaded() | (declared() if ROLE == "true" else set())
    return {"answers": out, "libraries": libraries}


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as locks:
        os.environ["XDG_CACHE_HOME"] = locks
        Path(OUT).write_bytes(pickle.dumps(main()))
