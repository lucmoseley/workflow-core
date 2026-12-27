// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile, seenFrom } from "./lib/core-path-testkit.ts";
import { markersDir } from "./lib/marker-root.js";
import { readRuleText } from "./lib/rule-text.js";
import {
	claim,
	dir,
	PAST_TRIPWIRE,
	PAST_TURN_BAND,
	PAST_WIND_UP,
	readOutcomes,
	run,
	sid,
	writeTranscript,
	writeTurns,
} from "./lib/session-ceiling-testkit.ts";

const fromDir = <T>(read: () => T) => seenFrom(dir, read);

const WIND_UP = 200_000;
const TRIPWIRE = 300_000;

describe("a reading under the wind-up notice", () => {
	it("says nothing, and still exits 0", () => {
		writeTranscript([120_000, 180_000]);
		const seen = run();
		expect(seen.blocked).toBe(false);
	});

	it("is silent one token below the notice", () => {
		writeTranscript([WIND_UP - 1]);
		expect(run().blocked).toBe(false);
	});
});

describe("the 200,000-token wind-up notice (mantahostels#1548, the policy; mantahostels#1731, the reader)", () => {
	it("speaks at the threshold itself, not one token past it", () => {
		writeTranscript([WIND_UP]);
		expect(run().reason).toContain("WIND-UP NOTICE");
	});

	it("gives the reading and the command that reproduces it", () => {
		writeTranscript([214_500]);
		const reason = run().reason;
		expect(reason).toContain("214,500");
		expect(reason).toContain(`node ${coreFile("scripts/session-context.js")}`);
	});

	it("blocks at every Stop past it, not once — the whole of mantahostels#2601's (D)", () => {
		writeTranscript([120_000, PAST_WIND_UP]);
		for (let i = 0; i < 6; i++) expect(run().blocked).toBe(true);
	});

	it("says in its own text that it repeats, and at what rate", () => {
		writeTranscript([PAST_WIND_UP]);
		const reason = run().reason;
		expect(reason).toContain("This can fire again, with no limit");
		expect(reason).toContain("every other Stop");
	});

	it("never goes dark with hook-block's last-block notice, having no cap to spend", () => {
		writeTranscript([PAST_WIND_UP]);
		for (let i = 0; i < 4; i++)
			expect(run().reason).not.toContain("last Stop block");
	});

	it("stands down for a turn any Stop guard blocked, and speaks again on the next", () => {
		writeTranscript([PAST_WIND_UP]);
		expect(run({ payload: { stop_hook_active: true } }).blocked).toBe(false);
		expect(run().reason).toContain("WIND-UP NOTICE");
	});

	it("lands on every other Stop under the harness's own alternation", () => {
		writeTranscript([PAST_WIND_UP]);
		const seen = [
			run().blocked,
			run({ payload: { stop_hook_active: true } }).blocked,
			run().blocked,
			run({ payload: { stop_hook_active: true } }).blocked,
			run().blocked,
		];
		expect(seen).toEqual([true, false, true, false, true]);
	});

	it("passes `waiting:`, `needs input:` and no message with no claim held, and refuses `result:` and an unmarked turn (#919)", () => {
		writeTranscript([PAST_WIND_UP]);
		expect(
			run({ message: "waiting: the suite in the background" }).blocked,
		).toBe(false);
		expect(
			run({ message: "❓ **Q1** which?\n\nneeds input: pick one" }).blocked,
		).toBe(false);
		expect(run({ message: "" }).blocked).toBe(false);
		expect(run().blocked).toBe(true);
		expect(run({ message: "All finished." }).blocked).toBe(true);
	});
});

describe("the 300,000-token tripwire (#1178 Q3 (B), which made the ceiling one)", () => {
	it("speaks at the threshold itself", () => {
		writeTranscript([TRIPWIRE]);
		expect(run().reason).toContain(
			`TRIPWIRE in ${coreFile("docs/effort-guide.md")}`,
		);
	});

	it("says compaction did not fire and names the setting to check", () => {
		writeTranscript([PAST_TRIPWIRE]);
		const reason = run().reason;
		expect(reason).toContain("autocompaction did not fire");
		expect(reason).toContain("`autoCompactWindow`");
		expect(reason).toContain(".claude/settings.json");
	});

	it("tells the session to commit and end its turn, and names no successor launch", () => {
		claim(17);
		writeTranscript([PAST_TRIPWIRE]);
		const reason = run().reason;
		expect(reason).toContain("Commit what exists");
		expect(reason).toContain("end your turn");
		expect(reason).not.toContain("successor");
		const rule = fromDir(() => readRuleText("founder-deliverable")).trim();
		expect(reason).toContain(rule);
		expect(reason.replace(rule, "")).not.toContain("hand");
	});

	it("speaks once: the next session-ending Stop hears the wind-up band, and a `waiting:` one passes", () => {
		writeTranscript([PAST_TRIPWIRE]);
		expect(run().reason).toContain("TRIPWIRE");
		for (let i = 0; i < 3; i++) {
			const reason = run().reason;
			expect(reason).not.toContain("TRIPWIRE");
			expect(reason).toContain("WIND-UP NOTICE");
			expect(reason).toContain(PAST_TRIPWIRE.toLocaleString("en-GB"));
		}
		expect(run({ message: "waiting: the suite" }).blocked).toBe(false);
	});

	it("refuses a `waiting:` turn on its one block, as the TRIPWIRE band that reads no marker (#919)", () => {
		writeTranscript([TRIPWIRE]);
		expect(run({ message: "waiting: the suite" }).reason).toContain("TRIPWIRE");
		expect(run({ message: "waiting: the suite" }).blocked).toBe(false);
	});

	it("still speaks after the wind-up notice has been spent", () => {
		writeTranscript([PAST_WIND_UP]);
		expect(run().reason).toContain("WIND-UP NOTICE");
		writeTranscript([PAST_WIND_UP, PAST_TRIPWIRE]);
		expect(run().reason).toContain("TRIPWIRE");
	});

	it("skips straight past the notice where the first reading is already over it", () => {
		writeTranscript([482_576]);
		const reason = run().reason;
		expect(reason).toContain("TRIPWIRE");
		expect(reason).toContain("482,576");
	});

	it("speaks to a session that ran park-blocked.sh too, which the wind-up band never does", () => {
		writeTranscript([PAST_TRIPWIRE]);
		fs.writeFileSync(
			path.join(markersDir(dir), `.parked-blocked-${sid}`),
			"{}",
		);
		expect(run().reason).toContain("TRIPWIRE");
		expect(run().blocked).toBe(false);
	});

	it("writes each band its own counter, so neither spends the other's allowance", () => {
		writeTranscript([PAST_WIND_UP]);
		run();
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.session-ceiling-nagged-windup-${sid}`),
			),
		).toBe(true);
		writeTranscript([PAST_WIND_UP, PAST_TRIPWIRE]);
		run();
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.session-ceiling-nagged-hard-${sid}`),
			),
		).toBe(true);
	});
});

describe("in a plugin install (#1452)", () => {
	const bands: [string, () => void][] = [
		["wind-up", () => writeTranscript([PAST_WIND_UP])],
		["turns", () => writeTurns(PAST_TURN_BAND)],
		["tripwire", () => writeTranscript([TRIPWIRE])],
	];

	it.each(bands)(
		"the %s block names effort-guide.md at the plugin root",
		(_, set) => {
			const root = path.join(dir, "plugin");
			fs.mkdirSync(path.join(root, "docs"), { recursive: true });
			fs.writeFileSync(path.join(root, "docs", "effort-guide.md"), "");
			set();
			const { reason } = run({
				env: { WFC_DISPATCH_ROOT: dir, WFC_SCRIPT_ROOT: root },
			});
			expect(reason).toContain(`in ${root}/docs/effort-guide.md`);
			expect(reason).not.toMatch(/(?<!\/)docs\/effort-guide\.md/);
		},
	);
});

describe("what the reading is taken from", () => {
	it("reads the last turn rather than the peak, so a compacted session is under again", () => {
		writeTranscript([PAST_TRIPWIRE, 15_000]);
		expect(run().blocked).toBe(false);
	});

	it("ignores a sidechain turn, a subagent's context being its own and not this session's", () => {
		writeTranscript(
			[120_000],
			[
				{
					type: "assistant",
					isSidechain: true,
					message: { usage: { cache_read_input_tokens: 900_000 } },
				},
			],
		);
		expect(run().blocked).toBe(false);
	});

	it("survives a half-written final line", () => {
		const file = writeTranscript([PAST_TRIPWIRE]);
		fs.appendFileSync(file, '{"type":"assistant","message":{"usa');
		expect(run().blocked).toBe(true);
	});

	it("finds the last usage record in a file too large to read whole", () => {
		const file = path.join(dir, `${sid}.jsonl`);
		const filler = `${JSON.stringify({ type: "user", pad: "x".repeat(4096) })}\n`;
		const chunk = filler.repeat(400);
		for (let i = 0; i < 11; i++) fs.appendFileSync(file, chunk);
		expect(fs.statSync(file).size).toBeGreaterThan(16 * 1024 * 1024);
		fs.appendFileSync(
			file,
			`${JSON.stringify({ type: "assistant", message: { usage: { input_tokens: PAST_TRIPWIRE } } })}\n`,
		);
		expect(run().reason).toContain(PAST_TRIPWIRE.toLocaleString("en-GB"));
	});
});

describe("every path that cannot read a figure (mantahostels#103 §6, the fail-open rule)", () => {
	it("stays out of a block loop another Stop guard opened", () => {
		writeTranscript([PAST_TRIPWIRE]);
		expect(run({ payload: { stop_hook_active: true } }).blocked).toBe(false);
	});

	it("is silent on a transcript holding no usage record, which is not a low reading", () => {
		fs.writeFileSync(
			path.join(dir, `${sid}.jsonl`),
			`${JSON.stringify({ type: "user", message: { content: "hi" } })}\n`,
		);
		expect(run().blocked).toBe(false);
	});

	it("is silent, exit 0, on a payload that is not JSON", () => {
		const seen = run({ stdin: "not json" });
		expect(seen.blocked).toBe(false);
	});

	it("is silent on a payload carrying no session id", () => {
		expect(
			run({ stdin: JSON.stringify({ hook_event_name: "Stop" }) }).blocked,
		).toBe(false);
	});

	it("is silent where the named transcript is absent and none can be found", () => {
		writeTranscript([PAST_TRIPWIRE]);
		expect(run({ transcript: path.join(dir, "absent.jsonl") }).blocked).toBe(
			false,
		);
	});

	it("leaves a breadcrumb on every invocation, so going blind is visible (mantahostels#872)", () => {
		writeTranscript([PAST_TRIPWIRE]);
		run();
		run({ stdin: "not json" });
		expect(readOutcomes()).toContain("message");
		expect(readOutcomes()).toContain("no-payload");
	});
});

describe("autocompactions (#1032)", () => {
	const buildBoundary = (uuid: string, trigger = "auto") => ({
		type: "system",
		subtype: "compact_boundary",
		uuid,
		isSidechain: false,
		compactMetadata: { trigger, preTokens: 288_000, postTokens: 28_000 },
	});
	const compactionSet = () =>
		path.join(markersDir(dir), `.session-ceiling-compactions-${sid}`);
	const setKeys = () =>
		fs.readFileSync(compactionSet(), "utf8").trim().split("\n");

	it("counts them below every band, blocking nothing and saying nothing", () => {
		writeTranscript([28_000], [buildBoundary("c1"), buildBoundary("c2")]);
		const seen = run();
		expect(seen.blocked).toBe(false);
		expect(seen.notice).toBe("");
		expect(setKeys()).toEqual(["c1", "c2"]);
	});

	it("settles the pending key the compact-time hook wrote with the boundary it stood for", () => {
		fs.writeFileSync(compactionSet(), "c1\npending:2026-10-10T00:00:00Z\n");
		writeTranscript([28_000], [buildBoundary("c1"), buildBoundary("c2")]);
		run();
		expect(setKeys()).toEqual(["c1", "c2"]);
	});

	it("keeps a boundary counted after it scrolls out of the tail", () => {
		const file = writeTranscript([28_000], [buildBoundary("c1")]);
		run();
		const filler = `${JSON.stringify({ type: "user", pad: "x".repeat(4096) })}\n`;
		const chunk = filler.repeat(400);
		for (let i = 0; i < 11; i++) fs.appendFileSync(file, chunk);
		expect(fs.statSync(file).size).toBeGreaterThan(16 * 1024 * 1024);
		fs.appendFileSync(
			file,
			[
				buildBoundary("c2"),
				{ type: "assistant", message: { usage: { input_tokens: 28_000 } } },
			]
				.map((r) => `${JSON.stringify(r)}\n`)
				.join(""),
		);
		run();
		expect(setKeys()).toEqual(["c1", "c2"]);
	});

	it("records a boundary on a Stop it cannot otherwise judge", () => {
		fs.writeFileSync(
			path.join(dir, `${sid}.jsonl`),
			`${JSON.stringify(buildBoundary("c1"))}\n`,
		);
		expect(run().blocked).toBe(false);
		expect(fs.readFileSync(compactionSet(), "utf8")).toBe("c1\n");
	});

	it("never counts the same boundary twice, and says nothing new on a re-read", () => {
		writeTranscript([28_000], [buildBoundary("c1"), buildBoundary("c2")]);
		run();
		const again = run();
		expect(again.notice).toBe("");
		expect(setKeys()).toEqual(["c1", "c2"]);
	});

	it("rides a band's block with the count, opening no block of its own", () => {
		writeTurns(PAST_TURN_BAND);
		fs.appendFileSync(
			path.join(dir, `${sid}.jsonl`),
			`${JSON.stringify(buildBoundary("c1"))}\n`,
		);
		const seen = run();
		expect(seen.reason).toContain("TURN NOTICE");
		expect(seen.reason).toContain("autocompacted 1 time.");
		expect(seen.notice).toBe("");
		expect(run({ message: "waiting: the suite" }).blocked).toBe(false);
	});

	it("counts a subagent's own boundaries without writing them into its parent's set (#1785)", () => {
		fs.writeFileSync(compactionSet(), "c1\npending:2026-10-10T00:00:00Z\n");
		const sub = path.join(dir, "subagents");
		fs.mkdirSync(sub);
		const file = path.join(sub, "agent-a1.jsonl");
		fs.writeFileSync(
			file,
			[
				{ ...buildBoundary("s1"), isSidechain: true },
				{
					type: "assistant",
					isSidechain: true,
					message: { usage: { input_tokens: 28_000 } },
				},
			]
				.map((r) => `${JSON.stringify(r)}\n`)
				.join(""),
		);
		run({ transcript: file });
		expect(setKeys()).toEqual(["c1", "pending:2026-10-10T00:00:00Z"]);
	});

	it("leaves a manual /compact uncounted", () => {
		writeTranscript([28_000], [buildBoundary("m1", "manual")]);
		run();
		expect(fs.existsSync(compactionSet())).toBe(false);
	});

	it("says nothing of compaction where the session made none", () => {
		writeTurns(PAST_TURN_BAND);
		const seen = run();
		expect(seen.reason).not.toContain("autocompacted");
		expect(seen.notice).toBe("");
		expect(fs.existsSync(compactionSet())).toBe(false);
	});
});
