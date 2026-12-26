import json
import os
import re
import shutil
import subprocess
import sys
import threading
from pathlib import Path

import trialset

START = Path(os.environ.get("TRIAL_START", "/trial/start"))
WORK = Path(os.environ.get("TRIAL_WORK", "/trial/work"))
CHECKER = "scripts/check-suites-green.js"
HUNG_S = 600  # guess, #8587
HUNG = threading.Event()
ASKED = threading.local()
TOOLS = Path("/tmp/tools")
PACKED = "packed by git gc"
LINKED = "a linked worktree, its HEAD detached, of a repository in ../main"
BASE = {
    "PATH": os.environ["PATH"],
    "HOME": os.environ.get("HOME", "/tmp"),
    "LANG": "C.UTF-8",
    "PYTHONDONTWRITEBYTECODE": "1",
}
DATED = {
    "GIT_AUTHOR_DATE": "2026-01-02T00:00:00Z",
    "GIT_COMMITTER_DATE": "2026-01-02T00:00:00Z",
}


def tools(tree):
    kept = TOOLS / tree.name
    if not kept.exists():
        shutil.copytree(
            tree / "scripts",
            kept,
            ignore=shutil.ignore_patterns("*.test.js", "*.test.py", "__pycache__"),
        )
    return kept


def git(root, *args):
    done = subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *args],
        cwd=root,
        env={**BASE, **DATED},
        capture_output=True,
        text=True,
    )
    if done.returncode:
        raise RuntimeError(f"git {args} in {root}: {done.stderr}")
    return done.stdout


def write(root, files, keeps_times=False):
    for name, text in files.items():
        path = root / name
        if text is None:
            path.unlink()
            continue
        path.parent.mkdir(parents=True, exist_ok=True)
        was = path.stat() if keeps_times and path.exists() else None
        path.write_bytes(text.encode("utf-8", "surrogateescape"))
        if was:
            os.utime(path, ns=(was.st_atime_ns, was.st_mtime_ns))


def commit(root, files, message):
    write(root, files)
    git(root, "add", "--force", "--", *files)
    git(root, "commit", "--quiet", "--allow-empty", f"--message={message}")


def lay(tree, root, case):
    shutil.rmtree(root.parent, ignore_errors=True)
    (root.parent / "tmp").mkdir(parents=True, exist_ok=True)
    shape = case.get("git", "")
    first = root.parent / "main" if LINKED in shape else root
    shutil.copytree(tools(tree), first / "scripts", copy_function=os.link)
    git(first, "init", "--quiet", "--initial-branch=main")
    for i, files in enumerate(case["commits"]):
        commit(first, files, f"Start {i}")
    if PACKED in shape:
        git(first, "gc", "--quiet")
    if first != root:
        git(first, "worktree", "add", "--quiet", "--detach", str(root))
        shutil.copytree(
            tools(tree), root / "scripts", copy_function=os.link, dirs_exist_ok=True
        )
    write(root, case["disk"])
    if case["staged"]:
        git(root, "add", "--", *case["staged"])


def told_by_suites(log):
    lines = (
        [json.loads(line) for line in log.read_text("utf-8").splitlines()]
        if log.exists()
        else []
    )
    log.unlink(missing_ok=True)
    said, found, processes = {}, {}, {}
    for suite, what in lines:
        if isinstance(what, dict):
            processes.setdefault(suite, set()).add(what.pop("process"))
            if what not in found.setdefault(suite, []):
                found[suite].append(what)
        else:
            said.setdefault(suite, set()).add(what)
    return {
        "ran": {suite: sorted(names) for suite, names in said.items()},
        "found": {suite: sorted(each, key=json.dumps) for suite, each in found.items()},
        "shares its process with": {
            suite: sorted(
                other
                for other in processes
                if other != suite and processes[other] & mine
            )
            for suite, mine in processes.items()
        },
    }


def left(root):
    def kinds(folder, skipped=()):
        return {
            re.sub(r"\d+", "N", str(p.relative_to(folder)))
            for p in folder.rglob("*")
            if p.is_file()
            and not any(part in skipped for part in p.relative_to(folder).parts)
        }

    inside = kinds(root, ("objects",))
    if (root.parent / "main").exists():
        main = kinds(root.parent / "main", ("objects",))
        inside |= {f"../main/{name}" for name in main}
    sandboxes = {
        re.sub(r"[^-]{6}$", "", p.name) for p in (root.parent / "tmp").iterdir()
    }
    return inside | {f"$TMPDIR/{name}" for name in sandboxes}


def once(root, step, before):
    outside = root.parent
    env = {**BASE, "TMPDIR": str(outside / "tmp"), **step.get("variables", {})}
    if step.get("from elsewhere"):
        env["CLAUDE_PROJECT_DIR"] = str(root)
    try:
        run = subprocess.run(
            ["node", str(root / CHECKER), *step.get("arguments", [])],
            cwd=outside if step.get("from elsewhere") else root,
            env=env,
            capture_output=True,
            timeout=HUNG_S,
        )
        code, text, errors = run.returncode, run.stdout, run.stderr
    except subprocess.TimeoutExpired:
        hung()
        code, text, errors = f"still running after {HUNG_S} s", b"", b""
    said = text.decode("utf-8", "replace")
    return {
        "exit code": code,
        "text": said.replace(": spawnSync ", ": spawn ").splitlines(),
        "stderr": errors.decode("utf-8", "replace").splitlines(),
        **told_by_suites(outside / "log"),
        "new files": sorted(left(root) - before),
    }


def answers(tree, at, case):
    root = at / "repository"
    lay(tree, root, case)
    before, out = left(root), []
    for step in case["steps"]:
        write(root, step.get("edits", {}), step.get("keeps times", False))
        before |= left(root) if step.get("edits") else set()
        if step.get("commit"):
            git(root, "commit", "--quiet", "--allow-empty", "--message=Second")
        out.append(once(root, step, before))
        if not isinstance(out[-1]["exit code"], int):
            break
    shutil.rmtree(at, ignore_errors=True)
    return out


def differences(want, got, at=()):
    if isinstance(want, dict) and isinstance(got, dict):
        return {
            place: pair
            for k in {**want, **got}
            for place, pair in differences(want.get(k), got.get(k), (*at, k)).items()
        }
    if isinstance(want, list) and isinstance(got, list) and len(want) == len(got):
        return {
            place: pair
            for i, (a, b) in enumerate(zip(want, got, strict=True))
            for place, pair in differences(a, b, (*at, i)).items()
        }
    return {} if want == got else {at: (want, got)}


def hung():
    if getattr(ASKED, "start", False):
        sys.exit("the start's own code never ends")
    HUNG.set()


def of_start(answers):
    ASKED.start = True
    try:
        return answers()
    finally:
        ASKED.start = False


def wrong(want, answers):
    always = None
    for _ in range(trialset.TRIES):
        if HUNG.is_set():
            return None
        got = answers()
        apart = differences(want, got)
        always = {k for k in apart if always is None or k in always}
        if not always:
            return None
        if HUNG.is_set():
            break
    return got


def answer(cases, failures):
    print(
        json.dumps(
            {
                "pass": not failures,
                "cases": cases,
                "failures": failures[: trialset.MOST_TOLD],
            }
        )
    )
