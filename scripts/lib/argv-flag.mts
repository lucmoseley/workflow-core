export interface FoundFlag {
	at: number;
	width: 1 | 2;
	value: string;
}

export function parseFlag(flags: string[], name: string): FoundFlag | null {
	const at = flags.findIndex((f) => f === name || f.startsWith(`${name}=`));
	const flag = flags[at];
	if (flag === undefined) return null;
	if (flag !== name)
		return { at, width: 1, value: flag.slice(name.length + 1) };
	const value = flags[at + 1];
	return value === undefined ? null : { at, width: 2, value };
}
