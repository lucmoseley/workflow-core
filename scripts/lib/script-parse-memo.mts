type IsDir = (path: string) => boolean;

interface KeptScript {
	asked: [string, boolean][];
	value: unknown;
}

interface Kept {
	scripts: Map<string, KeptScript[]>;
	commands: Map<string, unknown[]>;
}

let kept: Kept | null = null;

export function withScriptParseMemo<T>(fn: () => T): T {
	const outer = kept;
	kept = outer ?? { scripts: new Map(), commands: new Map() };
	try {
		return fn();
	} finally {
		kept = outer;
	}
}

/** workflow-core#7755 */
export function memoScriptParse<T>(
	inputs: unknown[],
	compute: (isDir: IsDir) => T,
	isDir: IsDir,
): T {
	if (kept === null) return compute(isDir);
	const key = JSON.stringify(inputs);
	const entries = kept.scripts.get(key) ?? [];
	const hit = entries.find((e) => e.asked.every(([p, a]) => isDir(p) === a));
	if (hit) return structuredClone(hit.value as T);
	const asked: [string, boolean][] = [];
	const value = compute((path) => {
		const answer = isDir(path);
		asked.push([path, answer]);
		return answer;
	});
	entries.push({ asked, value });
	kept.scripts.set(key, entries);
	return structuredClone(value);
}

export function memoCommandParse<T>(
	command: string,
	isSame: (value: T) => boolean,
	compute: () => T,
): T {
	if (kept === null) return compute();
	const entries = (kept.commands.get(command) ?? []) as T[];
	const hit = entries.find(isSame);
	if (hit !== undefined) return hit;
	const value = compute();
	kept.commands.set(command, [...entries, value]);
	return value;
}
