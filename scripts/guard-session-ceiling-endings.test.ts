// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { markersDir } from "./lib/marker-root.js";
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
import { buildBashCall } from "./lib/transcript-testkit.ts";

describe("no hand-off in any band (#1178 Q1 (A) and Q4 (B))", () => {
	const everyBand = () => {
		const seen: string[] = [];
		writeTurns(PAST_TURN_BAND);
		seen.push(run().reason, run().reason);
		writeTranscript([PAST_WIND_UP]);
		seen.push(run().reason, run().reason);
		writeTranscript([PAST_WIND_UP, PAST_TRIPWIRE]);
		seen.push(run().reason, run().reason);
		return seen;
	};

	it("gives a single-claim holder no successor, no 250,000 forecast and no hand-on (#62's limb gone)", () => {
		claim(17);
		const seen = everyBand();
		for (const reason of seen) {
			expect(reason).not.toBe("");
			expect(reason).not.toContain("successor");
			expect(reason).not.toContain("250,000");
			expect(reason).not.toMatch(/hand (it|#17|the member)/);
			expect(reason).not.toContain("handed off");
		}
	});

	it("never tells a session not to compact, or that a compaction means it overran", () => {
		const seen = everyBand();
		for (const reason of seen) {
			expect(reason).not.toMatch(/do not compact/i);
			expect(reason).not.toContain("overran");
			expect(reason).not.toContain("2.25x");
		}
	});

	it("tells the wind-up and turn bands to finish the unit in flight through a compaction, start no new one, and end", () => {
		writeTranscript([PAST_WIND_UP]);
		const windUp = run().reason;
		expect(windUp).toContain("Finish the unit of work in flight");
		expect(windUp).toContain("even if a compaction fires");
		expect(windUp).toContain(
			"one build-unit ticket, however many compactions finishing it takes short of the 10th, where the compaction hook's hand-off governs",
		);
		expect(windUp).toContain("start no new one");
		expect(windUp).toContain(
			"A review's fix-here findings are part of that unit: ticketing one does not finish it",
		);
		expect(windUp).toContain("The next unit goes to a fresh session");
		expect(windUp.match(/\bleave\b[^.]*?\bopen\b/g)).toEqual([
			"leave that parent open",
		]);
		expect(windUp).toContain(
			"A unit with an unticked criterion is not finished, and no ticket comment or body note moves its boundary",
		);
		for (const exit of [
			"scripts/park-blocked.sh",
			"a `needs input:` park with its `**Hand-off:**` block",
			"the 300,000 tripwire",
			"the compaction backstop's hand-off",
		])
			expect(windUp).toContain(exit);
		expect(windUp).toContain(
			"comment its state on a still-open parent of it — spec, map or bundle — and leave that parent open",
		);
		expect(windUp).toContain("the cheap move is to finish and end");
		writeTurns(PAST_TURN_BAND);
		const turnBand = run().reason;
		expect(turnBand).toContain("Finish the ticket in hand");
		expect(turnBand).toContain(
			"the build unit, however many compactions it takes short of the 10th, where the compaction hook's hand-off governs",
		);
		expect(turnBand).toContain("even if a compaction fires");
		expect(turnBand).toContain("then end");
		expect(turnBand).toContain("rules out is STARTING a different ticket");
	});

	it("gives a claim holder the same wind-up text as anyone, refusing `result:` and passing `waiting:`", () => {
		claim(17);
		writeTranscript([PAST_WIND_UP]);
		const seen = run({ message: "Done.\n\nresult: shipped the guard" });
		expect(seen.blocked).toBe(true);
		expect(seen.reason).toContain("Finish the unit of work in flight");
		expect(
			run({ message: "waiting: the suite in the background" }).blocked,
		).toBe(false);
	});

	it("reads the marker that governs, the latest, not one quoted earlier", () => {
		writeTranscript([PAST_WIND_UP]);
		expect(
			run({ message: "waiting: an earlier line\n\nresult: done" }).blocked,
		).toBe(true);
	});

	it("goes quiet on the wind-up band once park-blocked.sh's local record exists", () => {
		writeTranscript([PAST_WIND_UP]);
		fs.writeFileSync(
			path.join(markersDir(dir), `.parked-blocked-${sid}`),
			JSON.stringify({ outcome: "blocked", issue: 17, session: sid }),
		);
		expect(run({ message: "result: blocked" }).blocked).toBe(false);
	});

	it("is not silenced by a neighbour's record", () => {
		writeTranscript([PAST_WIND_UP]);
		fs.writeFileSync(
			path.join(markersDir(dir), ".parked-blocked-someone-else"),
			"{}",
		);
		expect(run({ message: "result: done" }).blocked).toBe(true);
	});

	it("is not silenced by its parent's record on a subagent transcript", () => {
		const sub = path.join(dir, "subagents");
		fs.mkdirSync(sub);
		const file = path.join(sub, "agent-a1.jsonl");
		fs.writeFileSync(
			file,
			`${JSON.stringify({ type: "assistant", isSidechain: true, message: { usage: { input_tokens: PAST_WIND_UP } } })}\n`,
		);
		fs.writeFileSync(
			path.join(markersDir(dir), `.parked-blocked-${sid}`),
			"{}",
		);
		expect(run({ transcript: file }).reason).toContain("WIND-UP NOTICE");
	});
});

describe("waiting for the session's own background work (#1179)", () => {
	const launch = (id: string, description: string, settled = false) => {
		const records = [
			JSON.stringify(
				buildBashCall("sleep 9", id, {
					input: { description, run_in_background: true },
				}),
			),
		];
		if (settled)
			records.push(
				JSON.stringify({
					type: "queue-operation",
					content: `<task-notification>\n<tool-use-id>${id}</tool-use-id>\n<status>completed</status>\n</task-notification>`,
				}),
			);
		fs.appendFileSync(
			path.join(dir, `${sid}.jsonl`),
			`${records.join("\n")}\n`,
		);
	};

	it("lists every launch still out at the wind-up band, by its description, and says to wait for it", () => {
		writeTranscript([PAST_WIND_UP]);
		launch("toolu_a", "Run the suite");
		launch("toolu_b", "Watch the artefact");
		launch("toolu_c", "Already back", true);
		const reason = run().reason;
		expect(reason).toContain("- Run the suite (background command, toolu_a)");
		expect(reason).toContain(
			"- Watch the artefact (background command, toolu_b)",
		);
		expect(reason).not.toContain("Already back");
		expect(reason).toContain(
			"outside a background job end this turn on `waiting:`",
		);
		expect(reason).toContain(
			"A BACKGROUND JOB NEVER ENDS ITS TURN ON `waiting:`",
		);
		expect(reason).toContain("End on `result:` only when nothing is still out");
	});

	it("lists them at the 100-turn band and the tripwire too", () => {
		writeTurns(PAST_TURN_BAND);
		launch("toolu_a", "Run the suite");
		expect(run().reason).toContain(
			"- Run the suite (background command, toolu_a)",
		);
		writeTranscript([PAST_TRIPWIRE]);
		launch("toolu_a", "Run the suite");
		const reason = run().reason;
		expect(reason).toContain("TRIPWIRE");
		expect(reason).toContain("- Run the suite (background command, toolu_a)");
	});

	it("refuses `result:` with a launch out and passes `waiting:`, at the wind-up and turn bands", () => {
		writeTranscript([PAST_WIND_UP]);
		launch("toolu_a", "Run the suite");
		expect(run({ message: "waiting: the suite" }).blocked).toBe(false);
		expect(run().blocked).toBe(true);
		writeTurns(PAST_TURN_BAND);
		launch("toolu_a", "Run the suite");
		expect(run({ message: "waiting: the suite" }).blocked).toBe(false);
		expect(run().blocked).toBe(true);
	});

	it("keeps the turn band's cap of three with a launch out", () => {
		writeTurns(PAST_TURN_BAND);
		launch("toolu_a", "Run the suite");
		expect([run(), run(), run(), run()].map((r) => r.blocked)).toEqual([
			true,
			true,
			true,
			false,
		]);
	});

	it("speaks at the wind-up band despite park-blocked.sh's record while a launch is out", () => {
		writeTranscript([PAST_WIND_UP]);
		launch("toolu_a", "Run the suite");
		fs.writeFileSync(
			path.join(markersDir(dir), `.parked-blocked-${sid}`),
			JSON.stringify({ outcome: "blocked", issue: 17, session: sid }),
		);
		expect(run({ message: "result: blocked" }).reason).toContain(
			"- Run the suite (background command, toolu_a)",
		);
	});

	it("says nothing of background work where none is out, as after #1199", () => {
		writeTranscript([PAST_WIND_UP]);
		launch("toolu_c", "Already back", true);
		const reason = run().reason;
		expect(reason).toContain("WIND-UP NOTICE");
		expect(reason).not.toContain("background work");
		writeTurns(PAST_TURN_BAND);
		expect(run().reason).not.toContain("background work");
	});

	it("reads past a record that is no object, still seeing the launch out", () => {
		writeTranscript([PAST_WIND_UP]);
		launch("toolu_a", "Run the suite");
		fs.appendFileSync(path.join(dir, `${sid}.jsonl`), "null\n");
		expect(run().blocked).toBe(true);
	});

	it("fails open on a transcript it cannot read, with a launch out", () => {
		const file = writeTranscript([PAST_WIND_UP]);
		launch("toolu_a", "Run the suite");
		fs.chmodSync(file, 0o000);
		expect(run().blocked).toBe(false);
	});
});

describe("the inventory step on every band (#985, on #958's spec)", () => {
	const full = "A FOUNDER-FACING ITEM lives in an open issue";
	const pointer = () =>
		`The full rule: \`${coreFile("scripts/lib/rule-text.sh")} founder-deliverable\`.`;

	it("gives the wind-up the full rule on its first block and the pointer on every repeat", () => {
		writeTranscript([PAST_WIND_UP]);
		const first = run().reason;
		expect(first).toContain("take the inventory");
		expect(first).toContain(
			"Then end with the inventory directly above the status line: `waits on you:`, then one `- #N (what to do)` line per item, or the single line `waits on you: nothing`. In a background job, also end the status line with `— waits on you: #N, #M` or `— nothing waits on you`.",
		);
		expect(first).toContain(full);
		for (let i = 0; i < 2; i++) {
			const repeat = run().reason;
			expect(repeat).toContain("take the inventory");
			expect(repeat).toContain(pointer());
			expect(repeat).not.toContain(full);
		}
	});

	it("asks for a state comment only on a finished unit's still-open parent, and says what passes the repeat", () => {
		writeTranscript([PAST_WIND_UP]);
		const reason = run().reason;
		expect(reason).toContain(
			"Only once the unit is finished, comment its state on a still-open parent of it",
		);
		expect(reason).toContain(
			"`waiting:` and `needs input:` pass and spend no block",
		);
	});

	it("gives the 100-turn band the same step, full once and then the pointer", () => {
		writeTurns(PAST_TURN_BAND);
		const first = run().reason;
		expect(first).toContain("take the inventory");
		expect(first).toContain(full);
		const repeat = run().reason;
		expect(repeat).toContain("take the inventory");
		expect(repeat).toContain(pointer());
		expect(repeat).not.toContain(full);
	});

	it("gives the tripwire's one block the full rule, and the wind-up block after it the pointer", () => {
		writeTranscript([PAST_TRIPWIRE]);
		const first = run().reason;
		expect(first).toContain("take the inventory");
		expect(first).toContain(full);
		const after = run().reason;
		expect(after).toContain("take the inventory");
		expect(after).toContain(pointer());
		expect(after).not.toContain(full);
	});

	it("gives a tripwire heard after the wind-up the full rule still, its own block being a first", () => {
		writeTranscript([PAST_WIND_UP]);
		run();
		writeTranscript([PAST_WIND_UP, PAST_TRIPWIRE]);
		expect(run().reason).toContain(full);
	});

	it("prints a short fallback, never nothing, where the rule store cannot be read", () => {
		const empty = path.join(dir, "no-rules");
		fs.mkdirSync(empty);
		writeTranscript([PAST_WIND_UP]);
		const reason = run({
			env: {
				WFC_DISPATCH_ROOT: dir,
				WFC_RULES_DIR: empty,
				WFC_RULES_FALLBACK_DIR: empty,
			},
		}).reason;
		expect(reason).toContain("take the inventory");
		expect(reason).toContain("`**Close when:**`");
		expect(reason).toContain(
			`the rule could not be read from ${coreFile("docs/agents/rules/founder-deliverable.txt")}`,
		);
	});
});

describe("an ending that already carries the inventory (#1786)", () => {
	const inventoried = "Done.\n\nwaits on you: nothing\nresult: done";
	const counter = (band: string) =>
		path.join(markersDir(dir), `.session-ceiling-nagged-${band}-${sid}`);

	it("ends past 100 turns without a block, writing no counter and crumbing the stand-down", () => {
		writeTurns(PAST_TURN_BAND);
		expect(run({ message: inventoried }).blocked).toBe(false);
		expect(fs.existsSync(counter("turns"))).toBe(false);
		expect(readOutcomes()).toEqual(["inventory-stand-down"]);
	});

	it("ends past 200,000 tokens without a block, writing no counter", () => {
		writeTranscript([PAST_WIND_UP]);
		expect(run({ message: inventoried }).blocked).toBe(false);
		expect(fs.existsSync(counter("windup"))).toBe(false);
	});

	it("holds a background job to the status-line tail the inventory guard asks of it", () => {
		writeTurns(PAST_TURN_BAND);
		expect(run({ message: inventoried, job: true }).blocked).toBe(true);
		expect(
			run({
				message: "waits on you: nothing\nresult: done — nothing waits on you",
				job: true,
			}).blocked,
		).toBe(false);
	});

	it("is blocked while a launch of its own is still out", () => {
		writeTurns(PAST_TURN_BAND);
		fs.appendFileSync(
			path.join(dir, `${sid}.jsonl`),
			`${JSON.stringify(
				buildBashCall("sleep 9", "toolu_a", {
					input: { description: "Run the suite", run_in_background: true },
				}),
			)}\n`,
		);
		expect(run({ message: inventoried }).blocked).toBe(true);
	});

	it.each([
		["no inventory", "result: done"],
		["a bold header", "**waits on you:** nothing\nresult: done"],
		["an item on the header line", "waits on you: #12 (send it)\nresult: done"],
		["the block below the status line", "result: done\nwaits on you: nothing"],
		["no status marker", "waits on you: nothing"],
	])("is blocked on %s", (_, message) => {
		writeTurns(PAST_TURN_BAND);
		expect(run({ message }).blocked).toBe(true);
	});

	it("still hears the tripwire's one block", () => {
		writeTranscript([PAST_TRIPWIRE]);
		const first = run({ message: inventoried });
		expect(first.blocked).toBe(true);
		expect(first.reason).toContain(
			`TRIPWIRE in ${coreFile("docs/effort-guide.md")}`,
		);
		expect(run({ message: inventoried }).blocked).toBe(false);
		expect(readOutcomes()).toEqual(["message", "inventory-stand-down"]);
	});
});
