// @vitest-environment node

import { describe, expect, it } from "vitest";
import { hasStemEnding, scratchStem, withStem } from "./scratch-stem.mts";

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
	it("ends the prompt, naming the stem, the name it shapes and the rule", () => {
		const out = withStem("Do it.\n", "66a5e2ef-3fa9c1");
		expect(out.startsWith("Do it.\n\nScratch stem: `66a5e2ef-3fa9c1`.")).toBe(
			true,
		);
		expect(out).toContain("`notes-66a5e2ef-3fa9c1.md`");
		expect(
			out.trimEnd().endsWith("(`docs/agents/rules/job-dir-scratch.txt`)."),
		).toBe(true);
	});
});

describe("a prompt copied from an earlier dispatch", () => {
	it("keeps only its own stem line, so no agent takes another's stem", () => {
		const first = withStem("Do it.", "66a5e2ef-aaaaaa");
		const out = withStem(`${first}Then report.\n`, "66a5e2ef-bbbbbb");
		expect(out.match(/^Scratch stem: /gm)).toHaveLength(1);
		expect(out).toContain("`66a5e2ef-bbbbbb`");
		expect(out).not.toContain("aaaaaa");
		expect(out).toContain("Do it.\n\nThen report.");
	});
});

describe("a name ending in a stem", () => {
	it.each(["notes-66a5e2ef", "notes-66a5e2ef-3fa9c1"])(
		"counts %s as ending in this session's stem",
		(name) => {
			expect(hasStemEnding(name, SID)).toBe(true);
		},
	);

	it.each([
		"notes-66a5e2ef-old",
		"notes-66a5e2ef-3fa9c1x",
		"notes-bbbbbbbb-3fa9c1",
		"66a5e2ef-3fa9c1",
		"notes",
	])("does not count %s", (name) => {
		expect(hasStemEnding(name, SID)).toBe(false);
	});
});
