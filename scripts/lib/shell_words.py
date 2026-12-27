import atexit
import functools
import json
import os
import re
import subprocess

from fail_open import fail_open

BRIDGE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "shell-bridge.mts")
INTERPRETERS = ("node", "bash")
LAUNCHER = "resolve-core.js"
# guess, workflow-core#7805: a caller reads one command through two or three helpers in a row
READ_CACHE = 4096


class Words(list):
    def __init__(self, record):
        super().__init__(record["words"])
        self.git = record["git"]
        self.redirects = record["redirects"]
        self.launch = record["launch"]
        self.package_script = record["packageScript"]


class BridgeError(Exception):
    pass


@functools.cache
def _bridge():
    proc = subprocess.Popen(
        ["node", BRIDGE],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    atexit.register(proc.kill)
    return proc


@functools.lru_cache(maxsize=READ_CACHE)
def _read(cmd):
    proc = _bridge()
    proc.stdin.write(json.dumps(cmd) + "\n")
    proc.stdin.flush()
    answer = json.loads(proc.stdout.readline())
    if "error" in answer:
        fail_open(BridgeError(answer["error"]), "reading the command as running none")
    return answer


def commands(cmd):
    return [Words(record) for record in _read(cmd)["commands"]]


def heredocs(cmd):
    return list(_read(cmd)["heredocs"])


def git_subcommand(words):
    return words.git


def short_flag_cluster(word, letter):
    return bool(re.fullmatch(rf"-[a-zA-Z]*{letter}[a-zA-Z]*", word))


def script_args(words, name):
    if words[:1] and os.path.basename(words[0]) in INTERPRETERS:
        words = words[1:]
    if words and words[0].endswith(LAUNCHER):
        words = words[1:]
    if words and os.path.basename(words[0]) == name:
        return words[1:]
    return None
