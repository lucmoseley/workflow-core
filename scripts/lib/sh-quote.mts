export function shellQuote(s: string): string {
	return /^(?!~)(?!.*[=:]~)[\w@%+=:,./~-]+$/.test(s) ? s : shellQuoteAlways(s);
}

export function shellQuoteAlways(s: string): string {
	return `'${s.replace(/'/g, `'\\''`)}'`;
}

export const dollarBrace = (inner: string): string => `$\{${inner}}`;
