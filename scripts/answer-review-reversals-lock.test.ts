// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildOpenReview,
	buildRunEnv,
	heldGh,
	readCreated,
	refillFile,
	run,
	runFromClone,
	SCRIPT,
	sb,
	seed,
	stub,
	wfc,
} from "./lib/answer-review-reversals-testkit.ts";
import { readEndedPid } from "./lib/arbiter-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { localDate } from "./lib/local-date.js";
import { buildReviewTitle } from "./lib/morning-review.js";
import { morningReviewFixture } from "./lib/morning-review-fixture.ts";
import { exitCodeOf } from "./lib/process-fixture.ts";
import { waitUntil } from "./lib/wait-for.ts";

const FILING = path.resolve(__dirname, "file-morning-review.js");

const { run: runFiling } = morningReviewFixture(sb, FILING);

// guess: a node start and its gh reads on a loaded machine, #3815
const HOLDER_START_MS = 30_000;

const HOLDER_TEST_MS = 2 * HOLDER_START_MS;

const SLEEPER_S = String(HOLDER_TEST_MS / 1000);

const lockFile = () => {
	const file = refillFile("review-reversals-acme__wfc.lock");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	return file;
};

describe("answer-review-reversals.js (#2017)", () => {
	it.each([
		["this checkout", () => run()],
		["another checkout of the tracker (#3829)", runFromClone],
	])(
		"files nothing from %s while a live run holds the reversal lock",
		async (_from, runIt) => {
			seed([buildOpenReview()]);
			const holderScript = path.join(
				sb.dir,
				"holder",
				"answer-review-reversals.js",
			);
			fs.mkdirSync(path.dirname(holderScript), { recursive: true });
			fs.writeFileSync(holderScript, "setInterval(() => {}, 1000);\n");
			const holder = keptSpawn("concurrent").spawn(
				process.execPath,
				[holderScript],
				{
					stdio: "ignore",
				},
			);
			try {
				fs.writeFileSync(lockFile(), String(holder.pid));
				const r = await runIt();
				expect(r.status).toBe(0);
				expect(r.stdout).toContain("another run is answering reversals");
				expect(readCreated()).toHaveLength(0);
			} finally {
				holder.kill();
			}
		},
	);

	it.each([
		["file-morning-review.js", "answer-review-reversals.js", FILING, run],
		["answer-review-reversals.js", "file-morning-review.js", SCRIPT, runFiling],
	])(
		"with %s mid-answer, a run of %s leaves the answering to it (#3815)",
		async (_holder, _other, holderScript, runOther) => {
			seed([
				{
					...buildOpenReview(),
					title: buildReviewTitle(localDate(new Date())),
				},
			]);
			fs.writeFileSync(stub("hold-create"), "");
			const holder = keptSpawn("concurrent").spawn(
				process.execPath,
				[holderScript],
				{
					cwd: wfc(),
					env: { ...buildRunEnv(), ...heldGh() },
					stdio: "ignore",
				},
			);
			const exited = exitCodeOf(holder);
			try {
				await waitUntil(
					"the holder to start",
					() => expect(fs.existsSync(stub("holding"))).toBe(true),
					{ timeoutMs: HOLDER_START_MS },
				);
				const r = await runOther();
				expect(r.status).toBe(0);
				expect(r.stdout).toContain("another run is answering reversals");
				expect(readCreated()).toHaveLength(0);
				fs.writeFileSync(stub("release"), "");
				expect(await exited).toBe(0);
				expect(readCreated()).toHaveLength(1);
			} finally {
				fs.writeFileSync(stub("release"), "");
				holder.kill();
			}
		},
		HOLDER_TEST_MS,
	);

	it("takes a reversal lock whose holder is dead", async () => {
		seed([buildOpenReview()]);
		fs.writeFileSync(lockFile(), readEndedPid());
		expect((await run()).status).toBe(0);
		expect(readCreated()).toHaveLength(1);
		expect(fs.existsSync(lockFile())).toBe(false);
	});

	it("takes over a reversal lock a live process holds that answers no reversals", async () => {
		seed([buildOpenReview()]);
		const sleeper = keptSpawn("concurrent").spawn("sleep", [SLEEPER_S], {
			stdio: "ignore",
		});
		try {
			const pid = sleeper.pid as number;
			expect(pid).toBeGreaterThan(0);
			fs.writeFileSync(lockFile(), String(pid));
			const r = await run();
			expect(() => process.kill(pid, 0)).not.toThrow();
			expect(r.status).toBe(0);
			expect(readCreated()).toHaveLength(1);
			expect(fs.existsSync(lockFile())).toBe(false);
		} finally {
			sleeper.kill();
		}
	});
});
