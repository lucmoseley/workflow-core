import json
import os
import sys
import tempfile

TREE, SEED = sys.argv[1:]
WRITES = os.O_WRONLY | os.O_RDWR | os.O_CREAT
os.environ["OPENBLAS_NUM_THREADS"] = os.environ["OMP_NUM_THREADS"] = "1"
os.chdir(TREE)
sys.path[0:1] = [f"{TREE}/trial", f"{TREE}/scripts"]
import information  # noqa: E402
import measure  # noqa: E402
import suspect_model as sm  # noqa: E402
from spent import cpu_s  # noqa: E402

sys.path.append("/trial/items/1/hidden")
import inputs  # noqa: E402

said, watching = tempfile.TemporaryFile(), False


def is_data(name):
    memory = name.startswith("/dev/shm/pym-") or name == os.devnull
    return not memory and not name.endswith((".pyc", ".pyo")) and ".pyc." not in name


def watch(event, args):
    if event == "open" and watching and args[2] and args[2] & WRITES:
        name = os.fsdecode(args[0]) if isinstance(args[0], (str, bytes)) else ""
        if name and is_data(name):
            os.write(said.fileno(), f"{name}\n".encode())


model = sm.Model(measure.CONFIG, sm.Data(measure.CONFIG, measure.LOG))
draws, given = inputs.like_the_sampler(model, int(SEED))
sys.addaudithook(watch)
watching, began = True, cpu_s()
information.gap_bits(model, draws, **given)
spent, watching = cpu_s() - began, False
said.seek(0)
files = sorted(set(said.read().decode().split()))
print(json.dumps({"cpu_s": spent, "files": files}))
