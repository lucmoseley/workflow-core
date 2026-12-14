// @vitest-environment node

import { describe, expect, it } from "vitest";
import { ANSWERS } from "./push-review-fake.js";
import { code, PAST_FLOOR, reviewFixture } from "./push-review-fixture.ts";

const { f, commitBy, writeMarker, declareRls, owed } = reviewFixture();

const verdict = (o: object | null) =>
	o && { ...o, files: "<files>", base: "<base>" };

type Answer = keyof typeof ANSWERS;

const isAnswer = (k: string): k is Answer => Object.hasOwn(ANSWERS, k);

const SITUATIONS: Record<Answer, () => void> = {
	none: () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		writeMarker(`base=${f.base}\nfindings=3\n`);
	},
	standard: () => commitBy("scripts/mine.ts", code(PAST_FLOOR)),
	escalated: () => {
		declareRls();
		commitBy("supabase/migrations/001_rls.sql", "create policy p on t;\n");
	},
	rejected: () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		writeMarker("base=main\nfindings=3\n");
	},
	rejectedEscalated: () => {
		declareRls();
		commitBy("supabase/migrations/001_rls.sql", "create policy p on t;\n");
		writeMarker(`base=${f.base}\nfindings=3\ntier=standard\n`);
	},
};

describe("the fake answers as the adapter does", () => {
	it("names a situation for every answer it serves", () => {
		expect(Object.keys(SITUATIONS).sort()).toEqual(Object.keys(ANSWERS).sort());
	});

	it.each(Object.keys(SITUATIONS).filter(isAnswer))("%s", (answer) => {
		SITUATIONS[answer]();
		expect(verdict(owed())).toEqual(verdict(ANSWERS[answer] ?? null));
	});
});
