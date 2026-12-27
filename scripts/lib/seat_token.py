import json
import os
import subprocess
import time

from config_dir import config_dir
from fail_open import expected, fail_open

SETTLER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "seat-token.mts")
# guess, workflow-core#8421
NEAR_MS = 600_000


def is_near_expiry():
    try:
        with open(os.path.join(config_dir(), ".credentials.json")) as f:
            expires_at = json.load(f)["claudeAiOauth"]["expiresAt"]
        return expires_at - time.time() * 1000 < NEAR_MS
    except (FileNotFoundError, ValueError, KeyError, TypeError) as error:
        expected(error, "a seat with no login to read has no token to settle")
        return False
    except OSError as error:
        fail_open(error, "the settler left to read the seat's credentials")
        return True


def settle_seat_token():
    if not is_near_expiry():
        return
    try:
        # guess, workflow-core#8421
        subprocess.run(["node", SETTLER], stdin=subprocess.DEVNULL, timeout=40)
    except (OSError, subprocess.SubprocessError) as e:
        fail_open(e, "the seat's token left as it stands")
