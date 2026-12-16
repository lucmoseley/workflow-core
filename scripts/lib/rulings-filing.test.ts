// @vitest-environment node

import { describe, expect, it } from "vitest";
import { filingRead } from "./rulings.mts";
import { buildEntry, buildRegister } from "./rulings-testkit.ts";

describe("the synonym advisory reads the body, not its declaration lines (#8152)", () => {
	const reg = buildRegister(
		[
			buildEntry("R1", { keys: ["tracker"] }),
			buildEntry("R2", { keys: ["rulings-register"] }),
		],
		{ tracker: [], "rulings-register": ["ruling"], guides: ["page"] },
	);

	it("finds no ruling in a Rulings: line, nor a page in a Paths: line", () => {
		const v = filingRead(
			reg,
			"Q.\n\nKeys: tracker\nPaths: guides/page.html\nRulings: R1\n",
		);
		expect(v.advisories).toEqual([]);
	});

	it("still advises on the word in the body's prose", () => {
		const v = filingRead(reg, "A ruling.\n\nKeys: tracker\nRulings: R1\n");
		expect(v.advisories.join("\n")).toContain('says "ruling"');
	});
});
