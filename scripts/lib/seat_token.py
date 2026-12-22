import os
import subprocess

from fail_open import fail_open

SETTLER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "seat-token.js")


def settle_seat_token():
    try:
        # guess, #8421
        subprocess.run(["node", SETTLER], stdin=subprocess.DEVNULL, timeout=40)
    except (OSError, subprocess.SubprocessError) as e:
        fail_open(e, "the seat's token left as it stands")
