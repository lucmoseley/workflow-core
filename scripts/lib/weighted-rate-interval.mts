// guess, #8647
const BISECTION_STEPS = 64;
const SERIES_TOLERANCE = 1e-15;
const STIRLING_FROM = 10;
const LOWER_TAIL = 0.025;
const UPPER_TAIL = 0.975;

function logGamma(a: number): number {
	let shift = 0;
	let x = a;
	for (; x < STIRLING_FROM; x++) shift += Math.log(x);
	return (
		(x - 0.5) * Math.log(x) -
		x +
		Math.log(2 * Math.PI) / 2 +
		1 / (12 * x) -
		1 / (360 * x ** 3) +
		1 / (1260 * x ** 5) -
		shift
	);
}

function gammaBelow(shape: number, x: number): number {
	let term = 1 / shape;
	let total = term;
	for (let n = 1; term > SERIES_TOLERANCE * total; n++) {
		term *= x / (shape + n);
		total += term;
	}
	return total * Math.exp(shape * Math.log(x) - x - logGamma(shape));
}

function gammaQuantile(p: number, shape: number): number {
	let lo = 0;
	let hi = shape;
	while (gammaBelow(shape, hi) < p) hi *= 2;
	for (let i = 0; i < BISECTION_STEPS; i++) {
		const mid = (lo + hi) / 2;
		if (gammaBelow(shape, mid) < p) lo = mid;
		else hi = mid;
	}
	return (lo + hi) / 2;
}

export interface WeightedCount {
	weight: number;
	count: number;
}

// Fay and Feuer 1997: https://seer.cancer.gov/help/seerstat/equations-and-algorithms/rate-algorithms
export function weightedRateInterval(parts: WeightedCount[]): {
	low: number;
	high: number;
} {
	const widest = Math.max(0, ...parts.map((p) => p.weight));
	if (widest === 0) return { low: 0, high: 0 };
	const rate = parts.reduce((a, p) => a + p.weight * p.count, 0);
	const variance = parts.reduce((a, p) => a + p.weight ** 2 * p.count, 0);
	const boundAt = (p: number, mean: number, spread: number) =>
		(spread / mean) * gammaQuantile(p, mean ** 2 / spread);
	return {
		low: rate === 0 ? 0 : boundAt(LOWER_TAIL, rate, variance),
		high: boundAt(UPPER_TAIL, rate + widest, variance + widest ** 2),
	};
}
