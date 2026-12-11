import { present } from "./present-testkit.ts";
import { readEntry } from "./write-set-cache.js";

export const readProvisional = (root: string, n: number) => {
	const e = present(readEntry(root, n));
	if (!e.provisional) throw new Error(`#${n} was stored as a band read`);
	return e;
};

export const readBandRead = (root: string, n: number) => {
	const e = present(readEntry(root, n));
	if (e.provisional) throw new Error(`#${n} was stored provisional`);
	return e;
};
