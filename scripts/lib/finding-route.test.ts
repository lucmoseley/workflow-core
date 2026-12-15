// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isRankedBug, isReachAdded, reachRefusal } from "./finding-route.mts";

const FOUND = "origin:found-in-passing";
const SESSION = "0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0";
const REACHED = `Repro.\n\n**Reached by:** \`git -C ../x status\` in session ${SESSION}\n`;

describe("isRankedBug", () => {
	it("ranks a found-in-passing, code-review or promoted bug only with a well-formed Reached by line", () => {
		const cases = [
			{ labels: ["bug", FOUND], body: "a corner" },
			{ labels: ["bug", "origin:code-review"], body: "" },
			{ labels: ["bug", FOUND], body: REACHED },
			{ labels: ["bug", FOUND], body: "**Reached by:** n/a" },
			{ labels: ["bug", FOUND], body: "**Reached by:** <command>" },
			{
				labels: ["bug", FOUND],
				body: `**Reached by:** \`<command>\` in session ${SESSION}`,
			},
			{ labels: ["bug", FOUND], body: "**Reached by:** `git status`" },
			{ labels: ["bug", "origin:triage"], body: "" },
			{ labels: ["bug"], body: "" },
			{ labels: [FOUND], body: REACHED },
			{ labels: ["bug", "origin:findings-log-script"], body: "seen 3 times" },
			{ labels: ["bug", "origin:findings-log-script"], body: REACHED },
		];
		expect(cases.map(isRankedBug)).toEqual([
			false,
			false,
			true,
			false,
			false,
			false,
			false,
			true,
			true,
			false,
			false,
			true,
		]);
	});
});

describe("reachRefusal", () => {
	const finding = { title: "shell-parse: a corner", body: REACHED };
	const typed =
		(commands: string[], edited: string[] = []) =>
		() => ({
			commands,
			edited,
		});

	it("passes a finding with no Reached by line, or one its session's transcript bears out", () => {
		expect(reachRefusal({ ...finding, body: "x" }, () => null)).toBeNull();
		expect(
			reachRefusal(
				finding,
				typed(["cd y && git -C ../x status"], ["/r/README.md"]),
			),
		).toBeNull();
	});

	it("refuses a placeholder, a line with no backticked command or no session", () => {
		for (const body of [
			"**Reached by:** n/a",
			"**Reached by:** <command>",
			`**Reached by:** \`<command>\` in session ${SESSION}`,
			"**Reached by:** `git status`",
		])
			expect(reachRefusal({ ...finding, body }, typed([]))).toContain(
				"not in its form",
			);
	});

	it("reads an upper-case session id as the lower-case id its transcript is keyed by (#7398)", () => {
		const asked: string[] = [];
		const body = REACHED.replace(SESSION, SESSION.toUpperCase());
		expect(
			reachRefusal({ ...finding, body }, (session) => {
				asked.push(session);
				return { commands: ["git -C ../x status"], edited: [] };
			}),
		).toBeNull();
		expect(asked).toEqual([SESSION]);
	});

	it("refuses a session with no transcript, one that never typed the command, or one editing the area", () => {
		expect(reachRefusal(finding, () => null)).toContain("no transcript");
		expect(reachRefusal(finding, typed(["git status"]))).toContain(
			"typed no Bash command",
		);
		expect(
			reachRefusal(
				finding,
				typed(["git -C ../x status"], ["/r/scripts/lib/shell-parse.js"]),
			),
		).toContain("edited /r/scripts/lib/shell-parse.js");
		expect(
			reachRefusal(
				{ ...finding, title: "Keep .claude/settings.json whole" },
				typed(["git -C ../x status"], ["/r/.claude/settings.json"]),
			),
		).toContain("edited /r/.claude/settings.json");
	});
});

describe("isReachAdded (#7262)", () => {
	it("is true only where the edit writes a first Reached by line the body did not hold", () => {
		expect(isReachAdded("Repro.\n", REACHED)).toBe(true);
		expect(isReachAdded("Repro.\n", "Repro.\n\nMore.\n")).toBe(false);
		expect(isReachAdded(REACHED, `${REACHED}\nMore.\n`)).toBe(false);
		expect(
			isReachAdded(REACHED, REACHED.replace("../x status", "../y status")),
		).toBe(true);
	});
});
