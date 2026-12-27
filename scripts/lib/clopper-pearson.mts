// guess, workflow-core#7307
const BISECTION_STEPS = 64;

function binomialAtLeast(k: number, n: number, p: number): number {
	let below = 0;
	let pmf = (1 - p) ** n;
	for (let i = 0; i < k; i++) {
		below += pmf;
		pmf *= ((n - i) / (i + 1)) * (p / (1 - p));
	}
	return 1 - below;
}

export function clopperPearsonFloor(
	k: number,
	n: number,
	confidence: number,
): number {
	if (k === 0) return 0;
	let lo = 0;
	let hi = 1;
	for (let i = 0; i < BISECTION_STEPS; i++) {
		const mid = (lo + hi) / 2;
		if (binomialAtLeast(k, n, mid) < 1 - confidence) lo = mid;
		else hi = mid;
	}
	return lo;
}

export const clopperPearsonCeiling = (
	k: number,
	n: number,
	confidence: number,
): number => 1 - clopperPearsonFloor(n - k, n, confidence);
