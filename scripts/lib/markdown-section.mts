export function sectionRange(
	lines: readonly string[],
	heading: RegExp,
): { start: number; end: number } | null {
	const start = lines.findIndex((l) => heading.test(l));
	if (start === -1) return null;
	const rest = lines.slice(start + 1).findIndex((l) => /^## /.test(l));
	return { start, end: rest === -1 ? lines.length : start + 1 + rest };
}
