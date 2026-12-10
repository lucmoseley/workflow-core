// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	carriesStemLine,
	hasStemEnding,
	namedStem,
	scratchStem,
	stemLine,
} from "./scratch-stem.mts";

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
	it("names the stem, the name it shapes and the rule", () => {
		const line = stemLine("66a5e2ef-3fa9c1", (text) => text);
		expect(line.startsWith("Scratch stem: `66a5e2ef-3fa9c1`.")).toBe(true);
		expect(line).toContain("`notes-66a5e2ef-3fa9c1.md`");
		expect(line.endsWith("(`docs/agents/rules/job-dir-scratch.txt`).")).toBe(
			true,
		);
	});
});

describe("the stem a prompt names (#7369)", () => {
	it("is the prompt's one stem line, where it is this session's", () => {
		const prompt = `Do it.\n${stemLine("66a5e2ef-aaaaaa", (t) => t)}`;
		expect(namedStem(prompt, SID)).toBe("66a5e2ef-aaaaaa");
		expect(carriesStemLine(prompt)).toBe(true);
	});

	it("is none where the prompt carries more than one stem line", () => {
		const prompt =
			"Scratch stem: `66a5e2ef-aaaaaa`.\nScratch stem: `66a5e2ef-bbbbbb`.";
		expect(namedStem(prompt, SID)).toBeNull();
	});

	it.each([
		["another session's", "Scratch stem: `bbbbbbbb-aaaaaa`."],
		["a malformed tag", "Scratch stem: `66a5e2ef-old`."],
		["one mid-line", "Its Scratch stem: `66a5e2ef-aaaaaa`."],
	])("is none for %s", (_n, prompt) => {
		expect(namedStem(prompt, SID)).toBeNull();
	});

	it("is none with no session id", () => {
		expect(namedStem("Scratch stem: `66a5e2ef-aaaaaa`.", "")).toBeNull();
	});

	it("finds no stem line in a prompt without one", () => {
		expect(carriesStemLine("Do it.\nIts Scratch stem: `x`.")).toBe(false);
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
