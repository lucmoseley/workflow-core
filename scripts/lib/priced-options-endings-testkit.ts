import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { GOOD, GOOD_B, pricedGuard } from "./priced-options-guard-testkit.ts";

export let dir: string;
export let sid: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "priced-options-"));
	sid = `test-session-${Math.random().toString(36).slice(2)}`;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

export const { transcriptWith, run, runInJob } = pricedGuard(() => ({
	dir,
	sid,
}));

// The turns the bucket-deciding checks spend their budgets on (mantahostels#2544).
export const unpriced = `${GOOD.replace(`${GOOD_B} `, "")}\n\nneeds input: the expiry period.`;
export const noMarker =
	"Both commits are in, #2532 is closed. Nothing else ran.";

export function spendShared(text: string) {
	const transcript = transcriptWith(text);
	for (let i = 0; i < 3; i++) expect(runInJob(transcript)).not.toBeNull();
	expect(runInJob(transcript)).toBeNull();
}

export const bucket: [string, string, string][] = [
	[
		"a result: with the report below it",
		"result: assessed.\n\nMore report below.",
		"still running",
	],
	[
		"a result: that still asks for approval",
		"result: assessed.\n\nSay the word and I'll wire it in.",
		"say the word",
	],
	[
		"a needs input: trailed by promised work",
		`${GOOD}\n\nneeds input: the expiry period. I'll then wire it in.`,
		"promises to keep working",
	],
	[
		"a round carrying no needs input: line",
		GOOD,
		"nothing but a human will wake this session",
	],
	[
		"a status marker with nothing after its colon",
		`${GOOD}\n\nneeds input:`,
		"carrying nothing after the colon",
	],
	[
		"a needs input: with the round below it (#228)",
		`needs input: the expiry period.\n\n${GOOD}`,
		"characters sit below it",
	],
];
