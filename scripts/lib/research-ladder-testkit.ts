import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { readJsonl } from "./jsonl.js";
import { CLOSE_CHECK_LOG } from "./priced-options-limbs.js";
import { sessionCounters } from "./priced-options-testkit.ts";
import { logPath } from "./refusal-log.js";
import { readStopGuardReason } from "./stop-guard-testkit.ts";
import {
	buildToolCall,
	LATER,
	researchCalls,
	transcriptRecords,
	writeTranscript,
} from "./transcript-testkit.ts";

export const GUARD = path.join(__dirname, "..", "guard-priced-options.js");

export const { reset, founder } = transcriptRecords("2026-09-27T10:00:00Z");

export const CORPUS = ["acme/core", "acme/inherited"];
export const CLOSE = "so the recommendation could flip";
export const RUNG = {
	rulings: "rung 1, past rulings",
	web: "rung 2, web or vendor docs",
	subagent: "rung 3, a fresh subagent",
};
export type Rung = keyof typeof RUNG;

export let dir: string;
export let file: string;
export let sid: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "research-ladder-"));
	file = path.join(dir, "transcript.jsonl");
	sid = `research-ladder-${Math.random().toString(36).slice(2)}`;
	fs.mkdirSync(path.join(dir, ".claude"));
	fs.writeFileSync(
		path.join(dir, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "F", corpus: CORPUS }),
	);
	reset();
	writeTranscript(
		file,
		founder(),
		...researchCalls().map((c) => JSON.stringify(c)),
	);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export const stop = (message: string) =>
	readStopGuardReason(GUARD, {
		dir,
		sid,
		message,
		job: false,
		transcript: file,
	});

export const CLOSE_ROUND =
	"❓ **Q1** — Which?\n\nRelation: rivals for one slot\n\n" +
	"(A) option A\nConfidence: 55% (45% - 65%). why\n\n" +
	"(B) option B\nConfidence: 45% (35% - 55%). why\n\n➡ (A).";
export const CLEAR_ROUND =
	"❓ **Q1** — Which?\n\nRelation: rivals for one slot\n\n" +
	"(A) option A\nConfidence: 85% (80% - 90%). a fact found\n\n" +
	"(B) option B\nConfidence: 15% (10% - 20%). why\n\n➡ (A).";

let seq = 0;
export const call = (name: string, input: Record<string, unknown>) => {
	seq++;
	return JSON.stringify(
		buildToolCall(name, input, `c${seq}`, {
			timestamp: new Date(Date.now() + LATER + seq).toISOString(),
		}),
	);
};
export const bash = (command: string) => call("Bash", { command });
export const append = (...lines: string[]) =>
	fs.appendFileSync(file, `${lines.join("\n")}\n`);

export const QUALIFYING: Record<Rung, string> = {
	rulings: bash('gh search issues --repo acme/core "retry limit"'),
	web: call("WebSearch", { query: "retry limit" }),
	subagent: call("Agent", { prompt: "find the fact", description: "x" }),
};

export const refuseOnce = () => expect(stop(CLOSE_ROUND)).toContain(CLOSE);

export const closeLog = () =>
	readJsonl(logPath(dir, CLOSE_CHECK_LOG))?.rows ?? [];
export const { counter, seed } = sessionCounters(() => ({ dir, sid }));

export const others = (rung: Rung) =>
	(Object.keys(QUALIFYING) as Rung[])
		.filter((r) => r !== rung)
		.map((r) => QUALIFYING[r]);
