import difflib
import sys
from pathlib import Path

from sheet import answer, blanked, read

KEPT = Path("/trial/reference/sheet.css")

if "--reference" in sys.argv:
    KEPT.write_text(blanked(read("/trial/start")), encoding="utf-8")
    raise SystemExit
want = KEPT.read_text(encoding="utf-8").splitlines()
try:
    got = blanked(read("/trial/work")).splitlines()
except SystemExit as err:
    answer(1, [str(err)])
    raise SystemExit from None
changed = [
    line
    for line in difflib.unified_diff(want, got, "start", "now", lineterm="", n=0)
    if line[:1] in "+-" and line[:3] not in ("+++", "---")
]
answer(
    len(want),
    ["more than the named colours' values changed:\n" + "\n".join(changed[:20])]
    if changed
    else [],
)
