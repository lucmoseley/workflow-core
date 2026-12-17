// @vitest-environment node

import { describe, expect, it } from "vitest";
import { agentStem, hasStemEnding, scratchStem } from "./scratch-stem.mts";

const SID = "66a5e2ef-1111-2222-3333-444444444444";

describe("the scratch stem (#7432)", () => {
	it("is the session's first eight id characters and a tag", () => {
		expect(scratchStem(SID, "3fa9c1")).toBe("66a5e2ef-3fa9c1");
		expect(scratchStem(SID)).toMatch(/^66a5e2ef-[0-9a-f]{6}$/);
	});

	it("differs between two draws of one session", () => {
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

describe("an agent's stem (#8236)", () => {
	it("is the session's eight characters and a tag its agent id alone sets", () => {
		expect(agentStem(SID, "ac356be82b9154267")).toMatch(
			/^66a5e2ef-[0-9a-f]{6}$/,
		);
		expect(agentStem(SID, "ac356be82b9154267")).toBe(
			agentStem(SID, "ac356be82b9154267"),
		);
	});

	it("differs between two agents of one session", () => {
		expect(agentStem(SID, "ac356be82b9154267")).not.toBe(
			agentStem(SID, "a5283911a92a80d4d"),
		);
	});

	it.each([
		["no agent id", SID, ""],
		["no session id", "", "ac356be82b9154267"],
	])("is none with %s", (_n, session, agent) => {
		expect(agentStem(session, agent)).toBeNull();
	});
});

describe("a name ending in a stem", () => {
	it.each(["notes-66a5e2ef", "notes-66a5e2ef-3fa9c1"])(
		"counts %s as ending in this session's stem",
		(name) => {
			expect(hasStemEnding(name, SID, null)).toBe(true);
		},
	);

	it.each([
		"notes-66a5e2ef-old",
		"notes-66a5e2ef-3fa9c1x",
		"notes-bbbbbbbb-3fa9c1",
		"66a5e2ef-3fa9c1",
		"notes",
	])("does not count %s", (name) => {
		expect(hasStemEnding(name, SID, null)).toBe(false);
	});

	it("counts, for an agent, only its own stem (#8236)", () => {
		const own = `notes-${agentStem(SID, "a1")}`;
		expect(hasStemEnding(own, SID, "a1")).toBe(true);
		expect(hasStemEnding(own, SID, "a2")).toBe(false);
		expect(hasStemEnding("notes-66a5e2ef", SID, "a1")).toBe(false);
	});
});
