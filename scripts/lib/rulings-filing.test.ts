// @vitest-environment node

import { describe, expect, it } from "vitest";
import { filingVerdict } from "./rulings.mts";
import { buildBodyWithRulingsLine } from "./rulings-filing.mts";
import { buildEntry, buildRegister } from "./rulings-testkit.ts";

const REGISTER = buildRegister(
	[
		buildEntry("R1", { keys: ["tracker"] }),
		buildEntry("R2", { keys: ["sessions"] }),
	],
	{ tracker: ["ticket"], sessions: ["session"] },
);

describe("a machine draft's Rulings: line, read from the register (#8152)", () => {
	it("names the entries on its declared keys", () => {
		expect(buildBodyWithRulingsLine("Q.\n\nKeys: tracker\n", REGISTER)).toMatch(
			/^Rulings: R1$/m,
		);
	});

	it("drops a declared key the register lacks rather than file a refused body", () => {
		const body = buildBodyWithRulingsLine(
			"Q.\n\nKeys: oldkey, tracker\n",
			REGISTER,
		);
		expect(body).not.toContain("oldkey");
		expect(body).toMatch(/^Keys: tracker$/m);
		expect(body).toMatch(/^Rulings: R1$/m);
	});

	it("declares a key its words hit, never claiming that key checked while its entries go unnamed", () => {
		const body = buildBodyWithRulingsLine("Q about a session.\n", REGISTER);
		expect(body).toMatch(/^Keys: sessions$/m);
		expect(body).toMatch(/^Rulings: R2$/m);
	});

	it("says none, every key checked, where no key is declared or hit", () => {
		expect(buildBodyWithRulingsLine("Q.\n", REGISTER)).toMatch(
			/^Rulings: none — keys checked: tracker, sessions$/m,
		);
	});
});

describe("the synonym advisory reads the body, not its declaration lines (#8152)", () => {
	const reg = buildRegister(
		[
			buildEntry("R1", { keys: ["tracker"] }),
			buildEntry("R2", { keys: ["rulings-register"] }),
		],
		{ tracker: [], "rulings-register": ["ruling"], guides: ["page"] },
	);

	it("finds no ruling in a Rulings: line, nor a page in a Paths: line", () => {
		const v = filingVerdict(
			reg,
			"Q.\n\nKeys: tracker\nPaths: guides/page.html\nRulings: R1\n",
		);
		expect(v.advisories).toEqual([]);
	});

	it("still advises on the word in the body's prose", () => {
		const v = filingVerdict(reg, "A ruling.\n\nKeys: tracker\nRulings: R1\n");
		expect(v.advisories.join("\n")).toContain('says "ruling"');
	});
});
