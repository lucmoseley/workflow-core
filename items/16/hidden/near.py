RELATIVE, ABSOLUTE = 1e-9, 1e-12  # guess, #8587


def most(true):
    return max(ABSOLUTE, RELATIVE * abs(true))


def slack(a, b):
    return most(float(a)) + most(float(b))


def close(a, b):
    return abs(a - b) <= slack(a, b)
