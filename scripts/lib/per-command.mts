export function perCommand<K extends object, V>(
	compute: (key: K) => V,
): (key: K) => V {
	const memo = new WeakMap<K, { value: V }>();
	return (key) => {
		const hit = memo.get(key);
		if (hit) return hit.value;
		const entry = { value: compute(key) };
		memo.set(key, entry);
		return entry.value;
	};
}
