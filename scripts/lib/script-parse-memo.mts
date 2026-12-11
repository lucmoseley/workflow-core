let kept: Map<string, unknown> | null = null;

export function withScriptParseMemo<T>(fn: () => T): T {
	const outer = kept;
	kept = outer ?? new Map();
	try {
		return fn();
	} finally {
		kept = outer;
	}
}

export function memoScriptParse<T>(inputs: unknown[], compute: () => T): T {
	if (kept === null) return compute();
	const key = JSON.stringify(inputs);
	if (!kept.has(key)) kept.set(key, compute());
	return structuredClone(kept.get(key) as T);
}
