export const present = <T>(value: T | null | undefined): T => {
	if (value === null || value === undefined)
		throw new Error(`read ${String(value)} where a value was expected`);
	return value;
};

type Outcome = { ok: true } | { ok: false; error: string };

const isOk = <R extends Outcome>(read: R): read is Extract<R, { ok: true }> =>
	read.ok;

export const okOf = <R extends Outcome>(read: R): Extract<R, { ok: true }> => {
	if (isOk(read)) return read;
	const failed: Outcome = read;
	throw new Error(failed.ok ? "an ok read failed its own guard" : failed.error);
};
