// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	artefactFile,
	buildWatchNote,
	missingArtefact,
} from "./dispatch-artefact.js";

const FILE = "/repo/.claude/tmp/agents/do-a-thing-0badf00d.md";
const watch = (f: string, job = false) => `watch ${f}${job ? " --job" : ""}`;
const READ_LINE =
	"Save a long fetched or local source to disk and search it, rather than reading it whole into your context.";
const ARTEFACT_INSTRUCTIONS = `Append your findings to that file as each one lands; never hold them back for the final report.\n${READ_LINE}`;

const given = (prompt: string) => missingArtefact({ prompt }, FILE);

const kept = (prompt: string) => given(prompt) === null;

describe("a usable marker — the shapes that comply", () => {
	it("accepts the plain form", () => {
		expect(kept("Artefact: docs/research/x.md")).toBe(true);
	});

	it("accepts it anywhere in a multi-line prompt", () => {
		const prompt = [
			"Search the tracker for prior art on rate limits.",
			"",
			"Artefact: .claude/tmp/findings.md",
			"",
			"Append each finding as it lands.",
		].join("\n");
		expect(kept(prompt)).toBe(true);
	});

	it("accepts markdown bold, which is how the repo's own prompts read", () => {
		expect(kept("**Artefact:** /tmp/a.md")).toBe(true);
		expect(kept("**Artefact**: /tmp/a.md")).toBe(true);
	});

	it("accepts a list bullet", () => {
		expect(kept("- Artefact: /tmp/a.md")).toBe(true);
		expect(kept("* Artefact: /tmp/a.md")).toBe(true);
	});

	it("accepts a backticked path", () => {
		expect(kept("Artefact: `docs/notes/a.md`")).toBe(true);
	});

	it("accepts indentation", () => {
		expect(kept("    Artefact: docs/a.md")).toBe(true);
	});

	it("accepts the US spelling and any case", () => {
		expect(kept("Artifact: docs/a.md")).toBe(true);
		expect(kept("artefact: docs/a.md")).toBe(true);
		expect(kept("ARTEFACT: docs/a.md")).toBe(true);
	});

	it("accepts a CRLF transcript", () => {
		expect(kept("do the thing\r\nArtefact: docs/a.md\r\n")).toBe(true);
	});

	it("accepts a bare filename carrying an extension", () => {
		expect(kept("Artefact: findings.md")).toBe(true);
	});
});

describe("a usable marker — the shapes that do not", () => {
	it("refuses a prompt with no marker at all", () => {
		expect(kept("Review the diff at docs/a.md and report back.")).toBe(false);
	});

	it("refuses the word mid-sentence", () => {
		expect(kept("Write the Artefact: docs/a.md when done")).toBe(false);
	});

	it("refuses an empty value", () => {
		expect(kept("Artefact:")).toBe(false);
		expect(kept("Artefact:   ")).toBe(false);
	});

	it("refuses an unfilled placeholder", () => {
		expect(kept("Artefact: <path>")).toBe(false);
		expect(kept("Artefact: <artefact>")).toBe(false);
		expect(kept("Artefact: TBD")).toBe(false);
		expect(kept("Artefact: none")).toBe(false);
		expect(kept("Artefact: N/A")).toBe(false);
	});

	it("refuses a value that is not path-like", () => {
		expect(kept("Artefact: a report of the findings")).toBe(false);
	});
});

describe("the marker's value", () => {
	it("may be backticked, quoted or bold", () => {
		expect(kept("Artefact: `docs/a.md`")).toBe(true);
		expect(kept('Artefact: "docs/a.md"')).toBe(true);
		expect(kept("**Artefact:** docs/a.md")).toBe(true);
	});

	it("is the path up to a trailing clause", () => {
		expect(kept("Artefact: /tmp/a.md, appended as you go")).toBe(true);
	});
});

describe("missingArtefact — the lines a refused dispatch is told to add (#7369)", () => {
	it("is the line and its instructions where there is no marker", () => {
		expect(given("Do it.\n\n")).toEqual({
			lines: `Artefact: ${FILE}\n${ARTEFACT_INSTRUCTIONS}`,
			unfilled: null,
		});
	});

	it.each([
		["TBD", "Artefact: TBD"],
		["an angle-bracket template", "Artefact: <path>"],
		["none", "Artefact: none"],
		["a multi-word template", "Artefact: <path to file>"],
		["a bulleted bold template", "- **Artefact:** <path>, appended as you go"],
	])("names %s as the line it replaces", (_n, line) => {
		expect(given(`Do it.\n  ${line}\r\nThen report.`)?.unfilled).toBe(line);
	});

	it.each([
		["an empty marker", "Artefacts:\n- a.md\n- b.md"],
		["a marker whose value is prose", "Artifacts: the three files below\n- a"],
	])("names no line to replace on %s", (_n, prompt) => {
		expect(given(prompt)).toMatchObject({ unfilled: null });
	});

	it("gives the reading instruction exactly once (#1789)", () => {
		const lines = given("Do it.\nArtefact: TBD")?.lines ?? "";
		expect(lines.split(READ_LINE)).toHaveLength(2);
	});

	it("gives a fork the line too", () => {
		expect(
			missingArtefact({ prompt: "Do it.", subagent_type: "fork" }, FILE),
		).not.toBeNull();
	});

	it("gives a remote dispatch the line (#5521)", () => {
		expect(
			missingArtefact({ prompt: "Do it.", isolation: "remote" }, FILE),
		).not.toBeNull();
	});

	it.each([
		["a usable marker", { prompt: "Artefact: .claude/tmp/x.md" }],
		[
			"an agent type with no file-writing tool",
			{ prompt: "Do it.", subagent_type: "statusline-setup" },
		],
		[
			"web-fetch, which has no tool that can create a file (#5496)",
			{ prompt: "Do it.", subagent_type: "web-fetch" },
		],
		[
			"Explore, read-only by its own instructions (#565)",
			{ prompt: "Do it.", subagent_type: "Explore" },
		],
		[
			"Plan, read-only by its own instructions (#565)",
			{ prompt: "Do it.", subagent_type: "Plan" },
		],
		["no prompt", { description: "d" }],
		["a blank prompt", { prompt: "  " }],
		["a non-string prompt", { prompt: 42 }],
	])("is null for %s", (_n, call) => {
		expect(missingArtefact(call, FILE)).toBeNull();
	});
});

describe("buildWatchNote — a prompt that names its own artefact (#2013)", () => {
	it("names that file and the watch on it", () => {
		const note = buildWatchNote(
			{ prompt: "Do it.\nArtefact: .claude/tmp/x.md" },
			watch,
		);
		expect(note).toContain(
			"This dispatch names its artefact: .claude/tmp/x.md.",
		);
		expect(note).toContain("`watch .claude/tmp/x.md`");
		expect(note).toContain("then end the turn");
		expect(note).toContain("A `DONE` means the agent has stopped");
	});

	it("holds a background job's turn on the watch, backgrounded while work remains and foreground once idle (#5496, #5554)", () => {
		const note = buildWatchNote(
			{ prompt: "Artefact: .claude/tmp/x.md" },
			watch,
			undefined,
			true,
		);
		expect(note).toContain("hold the turn on `watch .claude/tmp/x.md --job`");
		expect(note).toContain(
			"Run it with `run_in_background` while other work remains, in the foreground once idle, as `rule:job-holds-turn` says (#5554).",
		);
		expect(note).not.toContain("end the turn");
	});

	it("watches a remote dispatch's named artefact (#5521)", () => {
		expect(
			buildWatchNote(
				{ prompt: "Artefact: .claude/tmp/x.md", isolation: "remote" },
				watch,
			),
		).toContain("This dispatch names its artefact: .claude/tmp/x.md.");
	});

	it.each([
		["a prompt naming none", { prompt: "Do it." }],
		["Explore", { prompt: "Artefact: a/b.md", subagent_type: "Explore" }],
	])("is null for %s", (_n, call) => {
		expect(buildWatchNote(call, watch)).toBeNull();
	});
});

describe("artefactFile — where a supplied artefact lives", () => {
	it("is absolute, under .claude/tmp/agents/, named from the description", () => {
		expect(artefactFile("/repo", "Review the PR #12!", "0badf00d")).toBe(
			"/repo/.claude/tmp/agents/review-the-pr-12-0badf00d.md",
		);
	});

	it("falls back to `agent` where the description gives no slug", () => {
		expect(artefactFile("/repo", undefined, "0badf00d")).toBe(
			"/repo/.claude/tmp/agents/agent-0badf00d.md",
		);
	});

	it("draws a different id each call", () => {
		expect(artefactFile("/repo", "d")).not.toBe(artefactFile("/repo", "d"));
	});
});
