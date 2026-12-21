import { handOffIn } from "./hand-off.js";
import { entryAt } from "./list-entry.mts";

export const buildThread = (bodies: string[]) =>
	bodies.map((body, i) => ({ body, createdAt: String(i).padStart(4, "0") }));

export const readFirstHandOff = (...bodies: string[]) => {
	const thread = buildThread(bodies);
	return handOffIn(thread, entryAt(thread, 0, "thread comment"), undefined);
};
