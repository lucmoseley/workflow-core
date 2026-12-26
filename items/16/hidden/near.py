"""How near a score must be. The start code's own rounding error is under a tenth of this on every input here."""

RELATIVE, ABSOLUTE = 1e-9, 1e-12  # guess, #8587


def most(true):
    return max(ABSOLUTE, RELATIVE * abs(true))


def slack(a, b):
    """The furthest apart two true scores can be for sound arithmetic to rank them either way."""
    return most(float(a)) + most(float(b))


def close(a, b):
    return abs(a - b) <= slack(a, b)
