// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ADMISSION_VERDICT } from "./lib/admission-verdict-fake.ts";
import { ledgerPath } from "./lib/dispatch-ledger.js";
import { LIMIT_PROMPT } from "./lib/loop-prompts.js";
import {
	arbiterAs,
	at,
	fakeResumeClaude,
	LISTED,
	launchState,
	oneTick,
	readGhActs,
	readLines,
	readStopped,
	refillSandbox,
	repo,
	seat,
	weekAt,
	writesWokenRecord,
} from "./lib/refill-loop-run-testkit.ts";
import {
	jobFile,
	LIMIT_HELD_JOB,
	LIMIT_HELD_RUN,
	seedLimitHeld,
} from "./lib/refill-seat-limit-testkit.ts";

refillSandbox();

describe("a session held on its seat's limit (#3735)", () => {
	const Admitted = ADMISSION_VERDICT.memory.live.count;

	const concurrencyRow = () =>
		JSON.parse(readLines(at("concurrency.jsonl"))[0]);

	it("resumes under its own seat once a fresh reading reads open, takes its slot, comments, counts it live, its claim kept (#3778, #2968)", async () => {
		seedLimitHeld();
		weekAt(10);
		arbiterAs("s-job7", "claim-issue", "7");
		fakeResumeClaude(
			LIMIT_HELD_JOB,
			[LISTED],
			`echo "dir $CLAUDE_CONFIG_DIR" >> "$calls"; ${writesWokenRecord(jobFile(), "s-job7")}`,
			{ resumeAs: "woke" },
		);
		const r = await oneTick(LIMIT_HELD_RUN, 1);
		expect(r.status).toBe(0);
		expect(readLines(at("calls"))).toEqual([
			`--bg --resume s-job7 ${LIMIT_PROMPT}`,
			`dir ${seat}`,
		]);
		expect(launchState()).toMatchObject({
			jobId: LIMIT_HELD_JOB,
			finishedAt: null,
			relaunchedAt: expect.any(Number),
		});
		expect(readGhActs().join("\n")).toMatch(
			/^issue comment 7 --repo o\/r --body Refill loop: resumed this session after its weekly limit \(reset 2026-11-01T00:00:00.000Z\): same seat, .*Lost: /,
		);
		expect(r.stdout).toContain("no free slot");
		expect(concurrencyRow()).toMatchObject({
			live: Admitted + 1,
			ceiling: Admitted + 1,
		});
		expect(arbiterAs("s-job7", "issue-claims")).toContain("s-job7");
	});

	it("writes a dispatch-ledger hold past the run, and its stop names the session and seat (#3785)", async () => {
		seedLimitHeld();
		weekAt(100);
		fakeResumeClaude(LIMIT_HELD_JOB, [LISTED], "", { resumeAs: "woke" });
		await oneTick(LIMIT_HELD_RUN, 1);
		const { ledgerHeldUntil } = launchState().limitHeld;
		const heldUntil = new Date(ledgerHeldUntil).toISOString();
		const rows = readLines(ledgerPath(repo)).map((l) => JSON.parse(l));
		expect(rows).toEqual([
			expect.objectContaining({
				issues: [7],
				jobId: LIMIT_HELD_JOB,
				heldUntil,
			}),
		]);
		expect(readStopped()).toMatchObject({ reason: "explicit" });
		for (const named of [
			LIMIT_HELD_JOB,
			`on ~/${path.basename(seat)},`,
			`held from dispatch until ${heldUntil}`,
		])
			expect(readStopped().detail).toContain(named);
	});

	it("swaps its dispatch-ledger hold for an ordinary row once it resumes (#3785)", async () => {
		seedLimitHeld();
		const state = JSON.parse(
			fs.readFileSync(at(".refill-loop-state.json"), "utf8"),
		);
		state.launches[0].limitHeld.ledgerHeldUntil = Date.now() + 60 * 60 * 1000;
		fs.writeFileSync(at(".refill-loop-state.json"), JSON.stringify(state));
		weekAt(10);
		fakeResumeClaude(
			LIMIT_HELD_JOB,
			[LISTED],
			writesWokenRecord(jobFile(), "s-job7"),
			{
				resumeAs: "woke",
			},
		);
		await oneTick(LIMIT_HELD_RUN, 1);
		const rows = readLines(ledgerPath(repo)).map((l) => JSON.parse(l));
		expect(rows).toEqual([
			expect.objectContaining({ released: LIMIT_HELD_JOB }),
			expect.objectContaining({ issues: [7], jobId: LIMIT_HELD_JOB }),
		]);
		expect(rows[1]).not.toHaveProperty("heldUntil");
	});
});
