import numpy as np

DRAWS, GROUPS, GAPS = 128, 32, 37
A_DISH_HOLDS = 5
BELIEFS_APART = 1.5  # guess, #8587
DRAWS_APART = 0.5  # guess, #8587


def by_draw(rng, foods, n):
    usual = rng.uniform(0.5, 3, len(foods))
    for _ in range(DRAWS):
        serv = np.zeros(n)
        serv[foods] = usual * rng.lognormal(0, 0.3, len(foods))
        yield serv


def like_the_sampler(model, seed):
    rng, d = np.random.default_rng(seed), model.d
    foods = rng.permutation(d.n)
    draws, believed = [], rng.normal(0, BELIEFS_APART, d.n)
    for _ in range(DRAWS):
        par = model.draw_prior(rng)
        told = d.trig_sets @ (believed + rng.normal(0, DRAWS_APART, d.n))
        weigh = d.log_prior_sets + told + rng.normal(0, 0.1, len(d.trig_sets))
        weigh = np.exp(weigh - weigh.max())
        draws.append({**par, "post": weigh / weigh.sum(), "chain": 0})
    minutes = rng.integers(0, 15, GAPS)
    return draws, {
        "spread": [(2.0 + i / 4 + m / 60, 1 / GAPS) for i, m in enumerate(minutes)],
        "first": list(by_draw(rng, foods[:A_DISH_HOLDS], d.n)),
        "meals": list(by_draw(rng, foods[3 : 3 + A_DISH_HOLDS], d.n)),
        "groups": np.array_split(np.arange(DRAWS), GROUPS),
    }
