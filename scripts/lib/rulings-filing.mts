import { describeEntry, filingRead, type Register } from "./rulings.mts";

export interface RulingsPorts {
	readRulings: () => Register;
}
interface RulingsOutcome {
	refusal: string | null;
	said: string;
	warnings: string[];
}

export function checkRulingsFiling(
	{ body }: { body: string },
	ports: RulingsPorts,
): RulingsOutcome {
	const read = filingRead(ports.readRulings(), body);
	return {
		refusal:
			read.refusals.length > 0
				? `the body's declarations do not hold against the rulings register:\n${read.refusals.map((r) => `  - ${r}`).join("\n")}`
				: null,
		said:
			read.entries.length > 0
				? `Rulings in force on this body's keys and paths — the work must not contradict, narrow or carve an exception out of one:\n${read.entries.map((e) => `  ${describeEntry(e)}`).join("\n")}\n`
				: "",
		warnings: [
			...read.advisories,
			...(read.watermark && read.entries.length > 0 ? [read.watermark] : []),
		],
	};
}
