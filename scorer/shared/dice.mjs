import { seedOf } from "./set.mjs";

export function dice(seed) {
	let a = seedOf(seed) >>> 0;
	const next = () => {
		a = (a + 0x6d_2b_79_f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
	return (n) => Math.floor(next() * n);
}
