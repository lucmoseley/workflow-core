import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, vi } from "vitest";
import { appendConsoleRow } from "./console-credit.js";
import { writeCostTable } from "./cost-table-testkit.ts";
import { readRecentEntries } from "./dispatch-ledger.js";
import { dispatchFixture, SCRIPT } from "./dispatch-sessions-testkit.ts";
import type { HeadlessCall } from "./headless-run-fake.ts";
import { readRun, readStoredRuns, stop } from "./headless-runs.js";
import { dispatchCall, launchBatch } from "./refill-batch.js";
import { isTestKind } from "./test-kind.mts";
import { waitUntil } from "./wait-for.ts";

export const KEY_VAR = "WFC_TEST_OVERFLOW_KEY";
const JOB = "0a0b0c0d";
const SCRIPTS_DIR = path.resolve(__dirname, "..");

export const prompts = ["/implement 341", "/implement 353", "/wayfinder 1114"];

const copyScripts = (root: string) =>
	fs.cpSync(SCRIPTS_DIR, path.join(root, "scripts"), {
		recursive: true,
		filter: (src) => !isTestKind(path.relative(SCRIPTS_DIR, src)),
	});

// Registers the dispatch fixture and then the teardown that stops every run a
// case launched, so the teardown runs before the fixture removes its dir.
export function overflowFixture() {
	const fx = dispatchFixture();
	const { stubClaude, buildBaseEnv, readArgvLines, readFakeCalls } = fx;

	const seat = () => path.join(fx.dir, ".claude2");
	const label = () => `${seat()} key=${KEY_VAR}`;
	const secrets = () =>
		path.join(fx.dir, "config", "workflow-core", "secrets.env");

	function overflowEnv(
		grant: number,
		{ key = true }: { key?: boolean } = {},
	): Record<string, string> {
		fs.mkdirSync(path.join(fx.dir, ".claude"), { recursive: true });
		fs.mkdirSync(seat(), { recursive: true });
		fs.writeFileSync(
			path.join(fx.dir, ".claude", "refill-seats"),
			`~/.claude2\n~/.claude2 api key=${KEY_VAR} grant=${grant} cycle-day=20\n`,
		);
		fs.mkdirSync(path.dirname(secrets()), { recursive: true });
		fs.writeFileSync(
			secrets(),
			key ? `${KEY_VAR}=sk-fake-overflow\n` : "OTHER=1\n",
		);
		const table = writeCostTable(fx.dir, {
			n: 1,
			meanUsd: 10,
			quantilesUsd: [1, 10, 30],
			tailRemainderUsd: 20,
		});
		return {
			CLAUDE_CONFIG_DIR: seat(),
			WFC_SEAT_KEY: KEY_VAR,
			WFC_REFILL_DIR: path.join(fx.dir, "refill"),
			WFC_SECRETS_FILE: secrets(),
			WFC_SESSION_COST_TABLE: table,
			CLAUDE_PROJECT_DIR: fx.dir,
		};
	}

	function stub(opts: Parameters<typeof stubClaude>[0] = {}) {
		stubClaude({ launch: "named", jobId: JOB, ...opts });
	}

	function batchOf(n: number) {
		return prompts.slice(0, n).map((prompt) => ({
			root: fx.dir,
			issues: [],
			prompt,
			model: "opus" as const,
			seat: seat(),
			keyVar: KEY_VAR,
			reason: "overflow" as const,
		}));
	}

	async function dispatch(
		n: number,
		env: Record<string, string>,
		flags: string[] = [],
	) {
		const call = dispatchCall(batchOf(n), SCRIPT, buildBaseEnv(env));
		const r = await fx.runCoreUnder([...flags, ...call.args], {
			cwd: call.cwd,
			env: call.env,
		});
		return {
			failed: r.code === 0 ? null : `exit ${r.code}`,
			out: `${r.stdout}${r.stderr}`.trim(),
		};
	}

	function throughLoop(
		n: number,
		env: Record<string, string>,
		flags: string[] = [],
		dispatcher = SCRIPT,
	) {
		return launchBatch(batchOf(n), {
			dispatcher,
			env: buildBaseEnv(env),
			run: (call) => {
				const r = spawnSync(call.file, [...flags, ...call.args], {
					cwd: call.cwd,
					env: call.env,
					encoding: "utf8",
				});
				return {
					failed: r.status === 0 ? null : `exit ${r.status}`,
					out: `${r.stdout}${r.stderr}`.trim(),
				};
			},
			entriesOf: (root) => readRecentEntries(root, 1).entries,
			sessionOf: (jobId) => storedRun(jobId)?.sessionId,
			now: Date.now,
		});
	}

	const refill = () => path.join(fx.dir, "refill");

	const readFixtureStore = () => vi.stubEnv("WFC_REFILL_DIR", refill());

	function storedRun(jobId: string) {
		readFixtureStore();
		return readRun(jobId);
	}

	function endLaunchedRuns() {
		readFixtureStore();
		const failed: unknown[] = [];
		for (const r of readStoredRuns())
			try {
				stop(r.jobId);
			} catch (err) {
				failed.push(err);
			}
		if (failed.length > 0)
			throw new AggregateError(failed, "a run would not stop");
	}
	afterEach(() => {
		try {
			endLaunchedRuns();
		} catch (err) {
			fs.rmSync(fx.dir, { recursive: true, force: true });
			throw err;
		}
	});

	function writeConsoleReading(remainingUsd: number, at: number) {
		readFixtureStore();
		appendConsoleRow(
			{ keyVar: KEY_VAR } as Parameters<typeof appendConsoleRow>[0],
			{
				at,
				credits: [
					{
						remainingUsd,
						grantUsd: 200,
						grantedOn: "2026-10-28",
						expiresOn: "2099-12-01",
					},
				],
			},
		);
	}

	const readStoredJobIds = () => {
		const store = path.join(refill(), ".headless-runs");
		return fs.existsSync(store) ? fs.readdirSync(store).sort() : [];
	};

	async function readHeadlessLaunches(expected = readStoredJobIds().length) {
		await waitUntil(
			`${expected} headless launches`,
			() => readFakeCalls().length >= expected,
		);
		return readFakeCalls();
	}
	const budgetsOf = (calls: HeadlessCall[]) =>
		calls.map((c) => c.flags["--max-budget-usd"]);
	const readBgLaunches = () =>
		readArgvLines().filter((l) => l.startsWith("--bg"));
	const readAnyLaunches = () => [...readBgLaunches(), ...readStoredJobIds()];

	const readAllowances = () =>
		readRecentEntries(fx.dir, 1).entries.map(
			(e) => (e as { allowanceUsd?: number }).allowanceUsd,
		);
	function loopCodeTip(env: Record<string, string>) {
		const codeDir = path.join(String(env.WFC_REFILL_DIR), ".refill-loop-code");
		const tip = path.join(codeDir, "0123456789ab");
		copyScripts(tip);
		return {
			codeDir,
			tip,
			dispatcher: path.join(tip, "scripts", "dispatch-sessions.js"),
		};
	}

	const helperOf = (launch: HeadlessCall | undefined) =>
		JSON.parse(String(launch?.flags["--settings"])).apiKeyHelper;

	function expectHelperPrintsKey(helper: string) {
		const h = spawnSync("sh", ["-c", helper], { encoding: "utf8" });
		expect(h.stderr).toBe("");
		expect(h.stdout).toBe("sk-fake-overflow\n");
	}

	function sessionWorktree({ mainCopy = true }: { mainCopy?: boolean } = {}) {
		const main = path.join(fx.dir, "main");
		const worktree = path.join(main, ".claude", "worktrees", "implement-1");
		const registration = path.join(main, ".git", "worktrees", "implement-1");
		fs.mkdirSync(registration, { recursive: true });
		fs.mkdirSync(worktree, { recursive: true });
		fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${registration}\n`);
		if (mainCopy) fs.symlinkSync(SCRIPTS_DIR, path.join(main, "scripts"));
		copyScripts(worktree);
		return {
			main,
			worktree,
			dispatcher: path.join(worktree, "scripts", "dispatch-sessions.js"),
		};
	}

	return {
		fx,
		seat,
		label,
		secrets,
		overflowEnv,
		stub,
		batchOf,
		dispatch,
		throughLoop,
		storedRun,
		readFixtureStore,
		writeConsoleReading,
		readStoredJobIds,
		readHeadlessLaunches,
		budgetsOf,
		readBgLaunches,
		readAnyLaunches,
		readAllowances,
		loopCodeTip,
		helperOf,
		expectHelperPrintsKey,
		sessionWorktree,
	};
}
