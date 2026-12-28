import HUMAN_BODIES from "../fixtures/takes-human-bodies.json" with {
	type: "json",
};
import { readJudgeCalls } from "./gate-judge-fake.ts";
import { HUMAN_FAULTS } from "./takes-label.js";

export const ROUTE_BODIES = [
	"pass",
	"NO-OUTSIDE-ACT",
	"SESSION-STEP",
	"SEAT-SIGN-IN",
].flatMap((verdict) => HUMAN_BODIES.find((b) => b.verdict === verdict) ?? []);

export const buildReadingPlan = (reading: object | null) => ({
	reading: { waits: [], bases: [], ...reading },
});

export const readFounderActCalls = (log: string) =>
	readJudgeCalls(log).filter(({ stdin }) =>
		stdin.includes('"whose" is one of'),
	);

export const readFaultsSaid = (text: string): string[] =>
	Object.entries(HUMAN_FAULTS)
		.filter(([, { says }]) => text.includes(says))
		.map(([fault]) => fault);
