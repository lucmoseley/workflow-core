export const present = <T>(value: T | null): T => {
	if (value === null) throw new Error("read null where a value was expected");
	return value;
};

interface Outcome {
	ok: boolean;
	error?: string;
}

const isOk = <R extends Outcome>(read: R): read is Extract<R, { ok: true }> =>
	read.ok;

export const okOf = <R extends Outcome>(read: R): Extract<R, { ok: true }> => {
	if (isOk(read)) return read;
	throw new Error(read.error);
};
