"""The trial's fixed tests (#8455). No choice here depends on a result."""
import functools
import itertools

import numpy as np
from scipy import stats


@functools.lru_cache(2)
def signs_of(n):
    return np.array(list(itertools.product((1, -1), repeat=n)), float)


def flip_p(d):
    """Exact one-sided sign-flip over items: the chance of a mean this high if each item's sign were a coin toss."""
    d = np.asarray(d, float)
    return float(np.mean(signs_of(len(d)) @ d >= d.sum() - 1e-9))


def flip_interval(d, level=0.95):
    """The mean differences that a two-sided sign-flip test does not reject."""
    d = np.asarray(d, float)
    side = (1 - level) / 2
    signs = signs_of(len(d))
    sums, counts = signs @ d, signs.sum(axis=1)

    def p_above(mid, sign):
        return np.mean(sign * (sums - mid * counts) >= sign * (d.sum() - mid * len(d)) - 1e-9)

    def edge(sign):
        lo, hi = -20.0, 20.0
        for _ in range(60):
            mid = (lo + hi) / 2
            if p_above(mid, sign) > side:
                lo, hi = (lo, mid) if sign > 0 else (mid, hi)
            else:
                lo, hi = (mid, hi) if sign > 0 else (lo, mid)
        return (lo + hi) / 2

    return edge(1), edge(-1)


def mean_interval(item_means, level=0.95):
    """t interval of an arm's average over items."""
    m = np.asarray(item_means, float)
    half = stats.t.ppf((1 + level) / 2, len(m) - 1) * m.std(ddof=1) / len(m) ** 0.5
    return m.mean() - half, m.mean() + half


def best_of(scores, k=3):
    """The expected best of k runs, over every set of k."""
    if len(scores) < k:
        return float("nan")
    return float(np.mean([max(c) for c in itertools.combinations(scores, k)]))


def often(a, b):
    """The share of pairs in which a run of a beats a run of b; a tie counts half."""
    return float(np.mean([(x > y) + 0.5 * (x == y) for x in a for y in b]))


def more_frequent_p(k1, n1, k2, n2):
    """One-sided Fisher: the first group's rate is higher."""
    return float(stats.fisher_exact([[k1, n1 - k1], [k2, n2 - k2]], "greater")[1])
