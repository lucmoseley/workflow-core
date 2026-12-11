export function entryAt<T>(list: ArrayLike<T>, at: number, what: string): T {
	const entry = list[at];
	if (entry === undefined) throw new Error(`no ${what} at ${at}`);
	return entry;
}

export const lastEntry = <T,>(list: ArrayLike<T>, what: string): T =>
	entryAt(list, list.length - 1, what);
