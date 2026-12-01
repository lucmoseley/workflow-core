export function shellQuote(s: string): string {
	return /^(?!~)(?!.*[=:]~)[\w@%+=:,./~-]+$/.test(s)
		? s
		: `'${s.replace(/'/g, `'\\''`)}'`;
}
