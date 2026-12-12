type IsDir = (path: string) => boolean;

interface Kept {
	asked: [string, boolean][];
	value: unknown;
}

let kept: Map<string, Kept[]> | null = null;

export function withScriptParseMemo<T>(fn: () => T): T {
	const outer = kept;
	kept = outer ?? new Map();
	try {
		return fn();
	} finally {
		kept = outer;
	}
}

const noDirs: IsDir = () => false;

/** #7755 */
export function memoScriptParse<T>(
	inputs: unknown[],
	compute: (isDir: IsDir) => T,
	isDir: IsDir = noDirs,
): T {
	if (kept === null) return compute(isDir);
	const key = JSON.stringify(inputs);
	const entries = kept.get(key) ?? [];
	const hit = entries.find((e) => e.asked.every(([p, a]) => isDir(p) === a));
	if (hit) return structuredClone(hit.value as T);
	const asked: [string, boolean][] = [];
	const value = compute((path) => {
		const answer = isDir(path);
		asked.push([path, answer]);
		return answer;
	});
	entries.push({ asked, value });
	kept.set(key, entries);
	return structuredClone(value);
}
