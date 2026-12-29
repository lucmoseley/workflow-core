import { sum } from "./throughput-readout.js";

// measured 6e-11 largest error of the series from here, workflow-core#8647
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
	let before = 0;
	for (let n = 1; total !== before; n++) {
		term *= x / (shape + n);
		before = total;
		total += term;
	}
	return total * Math.exp(shape * Math.log(x) - x - logGamma(shape));
}

function gammaQuantile(p: number, shape: number): number {
	let lo = 0;
	let hi = shape;
	while (gammaBelow(shape, hi) < p) hi *= 2;
	while (true) {
		const mid = (lo + hi) / 2;
		if (mid === lo || mid === hi) return mid;
		if (gammaBelow(shape, mid) < p) lo = mid;
		else hi = mid;
	}
}

interface WeightedCount {
	weight: number;
	count: number;
}

export const sumWeighted = (parts: WeightedCount[]) =>
	sum(parts.map((p) => p.weight * p.count));

export function fayFeuerInterval(parts: WeightedCount[]): {
	low: number;
	high: number;
} {
	const widest = Math.max(0, ...parts.map((p) => p.weight));
	if (widest === 0) return { low: 0, high: 0 };
	const rate = sumWeighted(parts);
	const variance = sum(parts.map((p) => p.weight ** 2 * p.count));
	const boundAt = (p: number, mean: number, spread: number) =>
		(spread / mean) * gammaQuantile(p, mean ** 2 / spread);
	return {
		low: rate === 0 ? 0 : boundAt(LOWER_TAIL, rate, variance),
		high: boundAt(UPPER_TAIL, rate + widest, variance + widest ** 2),
	};
}
