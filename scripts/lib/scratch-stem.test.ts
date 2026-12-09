// @vitest-environment node

import { describe, expect, it } from "vitest";
import { endsInStem, scratchStem, withStem } from "./scratch-stem.js";

const SID = "66a5e2ef-1111-2222-3333-444444444444";

describe("the scratch stem (#7432)", () => {
	it("is the session's first eight id characters and a per-dispatch tag", () => {
		expect(scratchStem(SID, "3fa9c1")).toBe("66a5e2ef-3fa9c1");
		expect(scratchStem(SID)).toMatch(/^66a5e2ef-[0-9a-f]{6}$/);
	});

	it("differs between two dispatches of one session", () => {
		const stems = new Set(Array.from({ length: 20 }, () => scratchStem(SID)));
		expect(stems.size).toBe(20);
	});

	it("is none with no session id", () => {
		expect(scratchStem("")).toBeNull();
	});

	it("keeps a session id that is no safe filename to filename characters", () => {
		expect(scratchStem("ab.cd:e+fgh", "000000")).toBe("ab_cd_e_-000000");
	});
});

describe("the stem line", () => {
	it("is appended once, naming the stem and the name it shapes", () => {
		const out = withStem("Do it.\n", "66a5e2ef-3fa9c1");
		expect(out.startsWith("Do it.\n\nScratch stem: `66a5e2ef-3fa9c1`.")).toBe(
			true,
		);
		expect(out).toContain("`notes-66a5e2ef-3fa9c1.md`");
		expect(out).toContain("its `-66a5e2ef` ending is not yours alone");
		expect(withStem(out, "66a5e2ef-000000")).toBe(out);
	});
});

describe("a name ending in a stem", () => {
	it.each([
		["notes-66a5e2ef", true],
		["notes-66a5e2ef-3fa9c1", true],
		["notes-66a5e2ef-old", false],
		["notes-66a5e2ef-3fa9c1x", false],
		["notes-bbbbbbbb-3fa9c1", false],
		["66a5e2ef-3fa9c1", false],
		["notes", false],
	])("%s → %s", (name, ends) => {
		expect(endsInStem(name, SID)).toBe(ends);
	});
});
