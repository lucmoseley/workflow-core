import path from "node:path";

export function isUnder(
	p: string,
	roots: readonly string[],
	sep = "/",
): boolean {
	return roots.some((r) => p === r || p.startsWith(`${r}${sep}`));
}

export function relativeUnder(root: string, p: string): string | null {
	const rel = path.relative(root, p);
	return rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
		? null
		: rel;
}
