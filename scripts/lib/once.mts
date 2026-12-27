export function once<T>(read: () => T): () => T {
	let held: { value: T } | undefined;
	return () => {
		held ??= { value: read() };
		return held.value;
	};
}

export function oncePer<K, T>(read: (key: K) => T): (key: K) => T {
	const held = new Map<K, { value: T }>();
	return (key) => {
		let kept = held.get(key);
		if (kept === undefined) {
			kept = { value: read(key) };
			held.set(key, kept);
		}
		return kept.value;
	};
}
