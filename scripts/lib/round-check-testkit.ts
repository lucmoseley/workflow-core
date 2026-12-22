import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { readJsonl } from "./jsonl.js";
import { ROUND_CHECK_LOG } from "./priced-options-limbs.js";
import { sessionCounters } from "./priced-options-testkit.ts";
import { logPath } from "./refusal-log.js";
import type { RoundLogKind } from "./round-check.js";
import { readStopGuardReason } from "./stop-guard-testkit.ts";
import {
	buildBashCall,
	LATER,
	researchCalls,
	transcriptRecords,
} from "./transcript-testkit.ts";

// code-edges loads: ./jsonl.js
// code-edges loads: ./priced-options-limbs.js
// code-edges loads: ./refusal-log.js

export const GUARD = path.join(__dirname, "../guard-priced-options.js");

export const { reset, founder, notification, buildSiblingBlock, stopFeedback } =
	transcriptRecords("2026-09-27T10:00:00Z");

export let dir: string;

export let file: string;

export let config: string;

export let sid: string;

export const stop = (message: string) =>
	readStopGuardReason(GUARD, { dir, sid, message, transcript: file });

export const buildCalls = (n: number) =>
	researchCalls(n).map((call) => JSON.stringify(call));

export const buildCallAfter = (name = "Bash") =>
	JSON.stringify({
		...buildBashCall("ls", "t-after", {
			timestamp: new Date(Date.now() + LATER).toISOString(),
		}),
		message: {
			role: "assistant",
			content: [{ type: "tool_use", id: "t-after", name, input: {} }],
		},
	});

export const append = (...lines: string[]) =>
	fs.appendFileSync(file, `${lines.join("\n")}\n`);

export const buildRound = (n = 1, { close = false, relation = true } = {}) =>
	`❓ **Q${n}** — Which?\n\n${relation ? "Relation: rivals for one slot\n\n" : ""}` +
	`(A) option A\nConfidence: ${close ? "55% (45% - 65%)" : "80% (75% - 85%)"}. why\n\n` +
	`(B) option B\nConfidence: ${close ? "45% (35% - 55%)" : "20% (15% - 25%)"}. why\n\n` +
	"➡ (A).";

export const UNDER = "before the session has researched it";
export const RESENT = "re-sent with no tool call since this check refused it";

export const { counter, seed } = sessionCounters(() => ({ dir, sid }));

const ROUND_LOG_KINDS: ReadonlySet<unknown> = new Set<RoundLogKind>([
	"refused",
	"refused-misshapen",
	"passed-after-refusal",
	"passed-at-cap",
	"passed-unrefused",
]);

type RoundLogRow = Record<string, unknown> & {
	session: string;
	at: string;
	kind: RoundLogKind;
	round: string;
	callsBefore?: number | null;
	firstSent?: string;
};

const isRoundLogRow = (r: Record<string, unknown>): r is RoundLogRow =>
	typeof r.session === "string" &&
	typeof r.at === "string" &&
	ROUND_LOG_KINDS.has(r.kind) &&
	typeof r.round === "string" &&
	(r.callsBefore == null || typeof r.callsBefore === "number") &&
	(r.firstSent === undefined || typeof r.firstSent === "string");

export const readLog = (): RoundLogRow[] =>
	(readJsonl(logPath(dir, ROUND_CHECK_LOG))?.rows ?? []).map((r) => {
		if (!isRoundLogRow(r))
			throw new Error(`a misshapen round-check log row: ${JSON.stringify(r)}`);
		return r;
	});

export const buildLine = (fields: Record<string, unknown>) => ({
	at: expect.any(String),
	session: sid,
	repo: path.basename(dir),
	round: "1",
	...fields,
});

export function setUpRoundCheck(): void {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "round-check-"));
		file = path.join(dir, "transcript.jsonl");
		config = path.join(dir, "config");
		sid = `round-check-${Math.random().toString(36).slice(2)}`;
		reset();
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
