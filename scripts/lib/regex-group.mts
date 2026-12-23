class RegexGroupMissingError extends Error {
	readonly group: number;
	readonly pattern: string;

	constructor(group: number, pattern: string) {
		super(
			`capture group ${group} did not participate in a match of /${pattern}/`,
		);
		this.name = "RegexGroupMissingError";
		this.group = group;
		this.pattern = pattern;
	}
}

export function requiredGroup(
	m: RegExpMatchArray | RegExpExecArray,
	n: number,
	re: RegExp,
): string {
	const g = m[n];
	if (g === undefined) throw new RegexGroupMissingError(n, re.source);
	return g;
}

export function isPattern(v: unknown): v is string {
	if (typeof v !== "string") return false;
	try {
		return Boolean(new RegExp(v));
	} catch {
		return false;
	}
}

export const escapeRe = (s: string): string =>
	s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
