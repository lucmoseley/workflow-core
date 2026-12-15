import fs from "node:fs";
import path from "node:path";
import { LOW_TOP } from "./close-rivals.js";
import { runInProcess } from "./run-in-process.js";
import { readStopGuardBlock, type StopBlock } from "./stop-guard-testkit.ts";
import { buildBashCall, researchCalls } from "./transcript-testkit.ts";

export const GUARD = path.join(__dirname, "..", "guard-priced-options.js");

export const LIKELY_TOP = LOW_TOP + 10;

export const priced = (figure: number) =>
	`${figure}% (${figure - 5}% - ${figure + 5}%)`;

export const PENDING_LAUNCH = buildBashCall("sleep 60", "toolu_pending", {
	input: { run_in_background: true },
});

export const GOOD_B = `Confidence: ${priced(100 - LIKELY_TOP)}.`;

export const GOOD = `Two things to settle.

❓ **Q1** - **Expiry period**: How long should a reward code stay redeemable?

(A) Twelve months from issue
Confidence: ${priced(LIKELY_TOP)}. Matches the booking season most members return in.

(B) No expiry at all
${GOOD_B} Simplest to explain, but leaves an open liability.

Relation: (A) and (B) conflict on the expiry date itself — a code cannot both lapse and not lapse.

➡️ (A).`;

export const withRound = (text: string) => `${GOOD}\n\n${text}`;

export function pricedGuard(where: () => { dir: string; sid: string }) {
	const transcriptWith = (text: string, extra: object[] = []): string => {
		const { dir, sid } = where();
		const file = path.join(dir, `${sid}.jsonl`);
		const records = [
			{ type: "user", message: { content: "the founder's question" } },
			...researchCalls(),
			...extra,
			{ type: "assistant", message: { content: [{ type: "text", text }] } },
		];
		fs.writeFileSync(
			file,
			`${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
		);
		return file;
	};
	const runGuardCli = (opts: {
		stdin: string;
		cwd: string;
		env: NodeJS.ProcessEnv;
	}) =>
		runInProcess(GUARD, [], {
			...opts,
			env: { ...opts.env, CLAUDE_CONFIG_DIR: path.join(where().dir, "config") },
		});
	const runGuard = (
		transcript: string,
		jobDir: string | null,
		extra: NodeJS.ProcessEnv = {},
	): StopBlock | null =>
		readStopGuardBlock(GUARD, {
			...where(),
			transcript,
			job: jobDir ?? false,
			env: extra,
		});
	return {
		transcriptWith,
		runGuardCli,
		runGuard,
		run: (transcript: string) => runGuard(transcript, null),
		runInJob: (transcript: string) => runGuard(transcript, where().dir),
		runWithMessage: (message: string) =>
			readStopGuardBlock(GUARD, { ...where(), message }),
		runInJobWithMessage: (message: string) =>
			readStopGuardBlock(GUARD, { ...where(), message, job: where().dir }),
	};
}
