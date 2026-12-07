// #7321
export function perCommand<K extends object, V>(
	compute: (key: K) => V,
): (key: K) => V {
	const memo = new WeakMap<K, V>();
	return (key) => {
		if (!memo.has(key)) memo.set(key, compute(key));
		return memo.get(key) as V;
	};
}
