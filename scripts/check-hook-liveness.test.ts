// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	dir,
	projectDir,
	repo,
	run,
	runFor,
	runUnder,
	runWithEnv,
	SCRIPT,
	second,
	transcript,
} from "./lib/hook-liveness-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { useScratchCore } from "./lib/scratch-core-testkit.ts";

function record(type: string, command: string, agoDays = 0) {
	return JSON.stringify({
		parentUuid: null,
		type: "attachment",
		attachment: { type, hookEvent: "SessionStart", command },
		timestamp: new Date(Date.now() - agoDays * 86_400_000).toISOString(),
	});
}

const failures = (command: string, n: number, agoDays = 0) =>
	Array.from({ length: n }, () => record("hook_cancelled", command, agoDays));

const successes = (command: string, n: number) =>
	Array.from({ length: n }, () => record("hook_success", command));

const bare = (n: number, agoDays = 0, type = "hook_cancelled") =>
	Array.from({ length: n }, () =>
		JSON.stringify({
			parentUuid: null,
			type: "attachment",
			attachment: { type, hookEvent: "PostToolUse" },
			timestamp: new Date(Date.now() - agoDays * 86_400_000).toISOString(),
		}),
	);

function asyncSettings(commands: string[]) {
	const at = path.join(repo, ".claude", "settings.json");
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(
		at,
		JSON.stringify({
			hooks: {
				SessionStart: [
					{ hooks: commands.map((command) => ({ command, async: true })) },
				],
			},
		}),
	);
	return at;
}

const WIRED = 'command -v node && node "$CLAUDE_PROJECT_DIR"/scripts/slow.js';

describe("check-hook-liveness — the census", () => {
	beforeEach(() => {
		useScratchCore(path.dirname(dir));
	});

	it("reports a hook whose failures dominate, at the zero-success floor", () => {
		transcript(dir, "s1", failures(WIRED, 60));

		const { out, status } = run("--only", "census");

		expect(out).toContain(
			"wired hook(s) whose failure records outnumber their successes",
		);
		expect(out).toContain("60 failed / 0 succeeded");
		expect(status).toBe(1);
	});

	it("counts a hardlinked transcript's unattributable records once (mantahostels#2299)", () => {
		const at = transcript(dir, "s1", bare(4));
		const also = path.join(projectDir(second), "s1.jsonl");
		fs.mkdirSync(path.dirname(also), { recursive: true });
		fs.linkSync(at, also);

		expect(run("--only", "census").out).toContain("4 failure record(s)");
	});

	it("counts a session held on two seats once, from the larger copy (#382)", () => {
		transcript(dir, "s1", bare(2));
		transcript(second, "s1", bare(4));

		expect(run("--only", "census").out).toContain("4 failure record(s)");
	});

	it("counts a bare hook_non_blocking_error too, not cancellations alone (mantahostels#2296)", () => {
		transcript(dir, "s1", bare(2, 0, "hook_non_blocking_error"));

		expect(run("--only", "census").out).toContain("2 failure record(s)");
	});

	it("says the unattributable count beside a failing hook, not instead of one", () => {
		transcript(dir, "s1", [...failures(WIRED, 60), ...bare(3)]);

		const { out } = run("--only", "census");

		expect(out).toContain("3 failure record(s)");
		expect(out).toContain("60 failed / 0 succeeded");
	});

	it("says the unattributable count again after it has gone away and returned", () => {
		const at = transcript(dir, "s1", bare(4));
		expect(run("--notify", "--only", "census").out).toContain(
			"4 failure record(s)",
		);

		fs.rmSync(at);
		run("--notify", "--only", "census");
		transcript(dir, "s1", bare(4));

		expect(run("--notify", "--only", "census").out).toContain(
			"4 failure record(s)",
		);
	});

	it("counts the failure records that name no hook, and says how many", () => {
		transcript(dir, "s1", bare(4));

		const { out, status } = run("--only", "census");

		expect(out).toContain("4 failure record(s)");
		expect(out).toContain("named no hook command");
		expect(status).toBe(0);
	});

	it("says nothing about unattributable records where there are none (mantahostels#2296)", () => {
		transcript(dir, "s1", successes(WIRED, 3));

		expect(run("--only", "census").out).not.toContain("named no hook command");
	});

	it("counts no unattributable SUCCESS, which says nothing about a dead hook (mantahostels#2296)", () => {
		transcript(dir, "s1", bare(4, 0, "hook_success"));

		expect(run("--only", "census").out).not.toContain("named no hook command");
	});

	it("counts no unattributable record from outside the window (mantahostels#2296)", () => {
		transcript(dir, "s1", bare(4, 30));

		expect(run("--only", "census").out).not.toContain("named no hook command");
	});

	it("says the unattributable count once under --notify, then stays quiet", () => {
		transcript(dir, "s1", bare(4));

		expect(run("--notify", "--only", "census").out).toContain(
			"4 failure record(s)",
		);
		expect(run("--notify", "--only", "census").out).toBe("");
	});

	it("stays quiet under --notify when only the unattributable count moves", () => {
		transcript(dir, "s1", bare(4));
		run("--notify", "--only", "census");

		transcript(dir, "s1", bare(1), { append: true });

		expect(run("--notify", "--only", "census").out).toBe("");
	});

	it("stays silent on a zero-success hook failing in too few sessions", () => {
		for (let i = 0; i < 300; i++) transcript(dir, `s${i}`, []);
		transcript(dir, "s0", failures(WIRED, 9));

		const { out, status } = run("--only", "census");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("reports a zero-success hook once its session rate clears the floor", () => {
		for (let i = 0; i < 300; i++) transcript(dir, `s${i}`, []);
		for (let i = 0; i < 5; i++)
			transcript(dir, `s${i}`, failures(WIRED, 2), { append: true });

		const { out, status } = run("--only", "census");

		expect(out).toContain("in 5 of 300 session(s)");
		expect(status).toBe(1);
	});

	it("reports on the ratio once the hook records successes at all", () => {
		transcript(dir, "s1", [...failures(WIRED, 12), ...successes(WIRED, 3)]);

		const { out, status } = run("--only", "census");

		expect(out).toContain("12 failed / 3 succeeded");
		expect(status).toBe(1);
	});

	it("leaves a hook alone whose successes outnumber its failures", () => {
		transcript(dir, "s1", [...failures(WIRED, 12), ...successes(WIRED, 40)]);

		const { out, status } = run("--only", "census");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("counts nothing from a script named in a record's prose", () => {
		const prose = Array.from({ length: 80 }, () =>
			JSON.stringify({
				type: "attachment",
				attachment: {
					type: "hook_cancelled",
					hookEvent: "SessionStart",
					command: "other.sh",
					content: `see ${WIRED} and scripts/slow.js for the rules`,
				},
				timestamp: new Date().toISOString(),
			}),
		);
		transcript(dir, "s1", prose);

		const { out } = run("--only", "census");

		expect(out).toContain("other.sh");
		expect(out).not.toContain("slow.js");
	});

	it("reads every config dir, not only the one it is running under", () => {
		transcript(second, "s2", failures(WIRED, 60));

		const { out, status } = run("--only", "census");

		expect(out).toContain("60 failed / 0 succeeded");
		expect(status).toBe(1);
	});

	it("counts a record appended after the last run exactly once", () => {
		transcript(dir, "s1", failures(WIRED, 60));
		expect(run("--only", "census").out).toContain("60 failed");

		transcript(dir, "s1", failures(WIRED, 5), { append: true });
		expect(run("--only", "census").out).toContain("65 failed");

		transcript(dir, "s1", failures(WIRED, 5), { append: true });
		expect(run("--only", "census").out).toContain("70 failed");
	});

	it("counts one transcript as one session however many days it spans", () => {
		for (let i = 0; i < 200; i++) transcript(dir, `s${i}`, []);
		transcript(dir, "s0", [...failures(WIRED, 5), ...failures(WIRED, 5, 1)]);

		const { out } = run("--only", "census");

		expect(out).toContain("in 1 of 200 session(s)");
	});

	it("does not count a record the harness is still appending", () => {
		const at = transcript(dir, "s1", failures(WIRED, 60));
		fs.appendFileSync(at, record("hook_cancelled", WIRED).slice(0, 40));

		const { out } = run("--only", "census");

		expect(out).toContain("60 failed");
	});

	it("counts a half-written record once its line completes", () => {
		const at = transcript(dir, "s1", failures(WIRED, 60));
		const whole = record("hook_cancelled", WIRED);
		expect(whole.slice(0, 100)).toContain('{"type":"hook_');
		fs.appendFileSync(at, whole.slice(0, 100));
		run("--only", "census");

		fs.appendFileSync(at, `${whole.slice(100)}\n${whole}\n`);

		expect(run("--only", "census").out).toContain("62 failed");
	});

	it("passes when the corpus holds no hook records at all", () => {
		transcript(dir, "s1", [JSON.stringify({ type: "user", timestamp: "x" })]);

		const { out, status } = run("--only", "census");

		expect(out).toContain("OK:");
		expect(status).toBe(0);
	});

	it("skips rather than passing where no transcript directory exists", () => {
		const { out, status } = run("--only", "census");

		expect(out).toContain("SKIP:");
		expect(status).toBe(0);
	});

	it("says a set once under --notify and stays silent on the next start", () => {
		transcript(dir, "s1", failures(WIRED, 60));

		expect(run("--notify", "--only", "census").out).toContain("60 failed");
		expect(run("--notify", "--only", "census").out).toBe("");
	});

	it("speaks again under --notify when a second hook joins the set", () => {
		transcript(dir, "s1", failures(WIRED, 60));
		run("--notify", "--only", "census");

		transcript(dir, "s2", failures("other.sh", 60));

		expect(run("--notify", "--only", "census").out).toContain("other.sh");
	});

	it("finds transcripts under a project root carrying a dot", () => {
		const root = path.join(path.dirname(dir), "repo.git");
		fs.mkdirSync(root, { recursive: true });
		const at = projectDir(dir, root);
		fs.mkdirSync(at, { recursive: true });
		fs.writeFileSync(
			path.join(at, "s1.jsonl"),
			`${failures(WIRED, 60).join("\n")}\n`,
		);

		const { out, status } = runFor(root, dir, "--only", "census");

		expect(out).toContain("60 failed");
		expect(out).not.toContain("SKIP:");
		expect(status).toBe(1);
	});

	it("says a fault again when its transcripts go away and come back identical", () => {
		const at = projectDir(second);
		const seed = () => transcript(second, "s1", failures(WIRED, 60));
		seed();
		expect(run("--notify", "--only", "census").out).toContain("60 failed");

		fs.rmSync(at, { recursive: true, force: true });
		expect(run("--notify", "--only", "census").out).toBe("");
		seed();

		expect(run("--notify", "--only", "census").out).toContain("60 failed");
	});

	it("stays silent when a config dir goes unreadable and comes back with the same fault", () => {
		const at = projectDir(second);
		transcript(second, "s1", failures(WIRED, 60));
		expect(run("--notify", "--only", "census").out).toContain("60 failed");

		fs.chmodSync(at, 0o000);
		let locked: { out: string };
		try {
			locked = run("--notify", "--only", "census");
		} finally {
			fs.chmodSync(at, 0o755);
		}

		expect(locked.out).toContain("could not be listed");

		expect(run("--notify", "--only", "census").out).toBe("");
	});

	it("keeps the stamp when EVERY config dir refuses to be listed", () => {
		const dirs = [projectDir(dir), projectDir(second)];
		transcript(second, "s1", failures(WIRED, 60));
		expect(run("--notify", "--only", "census").out).toContain("60 failed");
		expect(fs.existsSync(dirs[0])).toBe(true);

		for (const at of dirs) fs.chmodSync(at, 0o333);
		let locked: { out: string };
		try {
			locked = run("--notify", "--only", "census");
		} finally {
			for (const at of dirs) fs.chmodSync(at, 0o755);
		}

		for (const at of dirs) expect(locked.out).toContain(`${at} could not be`);

		expect(run("--notify", "--only", "census").out).toBe("");
	});

	it("stays silent where a plan's own project dir is a plain file, not a directory", () => {
		transcript(second, "s1", failures(WIRED, 60));
		const notADir = projectDir(dir);
		fs.mkdirSync(path.dirname(notADir), { recursive: true });
		fs.writeFileSync(notADir, "");

		const { out, status } = run("--only", "census");

		expect(out).toContain("60 failed");
		expect(out).not.toContain("could not be listed");
		expect(status).toBe(1);
	});

	it("puts the notify stamp inside the directory it censuses", () => {
		const root = path.join(path.dirname(dir), "repo.git");
		fs.mkdirSync(root, { recursive: true });
		const at = projectDir(dir, root);
		fs.mkdirSync(at, { recursive: true });
		fs.writeFileSync(
			path.join(at, "s1.jsonl"),
			`${failures(WIRED, 60).join("\n")}\n`,
		);

		runFor(root, dir, "--notify", "--only", "census");

		expect(
			fs.existsSync(
				path.join(at, "notify-reports", "hook-liveness-census.notified"),
			),
		).toBe(true);
		expect(fs.existsSync(path.join(at, "hook-liveness-census.json"))).toBe(
			true,
		);
	});

	it("keeps the census cache in the pinned store, not the sorted-first config dir (#385)", () => {
		transcript(second, "s1", failures(WIRED, 60));
		runWithEnv(
			{
				CLAUDE_CONFIG_DIR: dir,
				WFC_CLAUDE_CONFIG_A: second,
				WFC_CLAUDE_CONFIG_B: dir,
			},
			"--only",
			"census",
		);

		const cache = "hook-liveness-census.json";
		expect(fs.existsSync(path.join(projectDir(second), cache))).toBe(true);
		expect(fs.existsSync(path.join(projectDir(dir), cache))).toBe(false);
	});

	it("clears the stamp on a hand run, though a hand run writes none", () => {
		transcript(second, "s1", failures(WIRED, 60));
		expect(run("--notify", "--only", "census").out).toContain("60 failed");

		fs.rmSync(projectDir(second), { recursive: true, force: true });
		run("--only", "census");
		transcript(second, "s1", failures(WIRED, 60));

		expect(run("--notify", "--only", "census").out).toContain("60 failed");
	});

	it("decides the stamp without writing it, by source", () => {
		const src = fs.readFileSync(SCRIPT, "utf8");
		const from = src.indexOf("function saidBeforeElseQueue");
		const to = src.indexOf("function flushStamps");
		expect(from).toBeGreaterThanOrEqual(0);
		expect(to).toBeGreaterThan(from);

		const decides = src.slice(from, to);

		expect(decides).toContain("alreadyDelivered");
		expect(decides).not.toMatch(/markDelivered|recordDelivery|writeFileSync/);
	});

	describe("under persist mode", () => {
		const stampDir = () => path.join(projectDir(dir), "notify-reports");
		const persist = (...args: string[]) =>
			runWithEnv({ WFC_NOTIFY_PERSIST: "1" }, ...args);
		const readReport = () =>
			JSON.parse(
				fs.readFileSync(
					path.join(stampDir(), "hook-liveness.report.json"),
					"utf8",
				),
			);

		it("reports the same fault on every run, however stamped", () => {
			transcript(second, "s1", failures(WIRED, 60));
			expect(run("--notify", "--only", "census").out).toContain("60 failed");
			expect(
				fs.existsSync(path.join(stampDir(), "hook-liveness-census.notified")),
			).toBe(true);

			for (const _ of [1, 2]) {
				expect(persist("--notify", "--only", "census").status).toBe(0);
				expect(readReport().text).toContain("60 failed");
			}
		});

		it("writes no stamp of its own", () => {
			transcript(second, "s1", failures(WIRED, 60));

			persist("--notify", "--only", "census");

			expect(
				fs.existsSync(path.join(stampDir(), "hook-liveness-census.notified")),
			).toBe(false);
			expect(readReport().text).toContain("60 failed");
		});

		it("carries the census assertion's stamp in the persisted report", () => {
			transcript(second, "s1", failures(WIRED, 60));

			persist("--notify", "--only", "census");

			expect(readReport().stamps).toHaveProperty("hook-liveness-census");
			expect(typeof readReport().stamps["hook-liveness-census"]).toBe("string");
			expect(readReport().stamps["hook-liveness-census"]).not.toBe("");
		});
	});

	it("exits 0 under --notify even on a finding", () => {
		transcript(dir, "s1", failures(WIRED, 60));

		expect(run("--notify", "--only", "census").status).toBe(0);
	});

	it("reports its coverage when the budget stops the scan short", () => {
		for (let i = 0; i < 40; i++) transcript(dir, `s${i}`, failures(WIRED, 60));

		const { out } = runWithEnv(
			{ WFC_CENSUS_BUDGET_AFTER: "5" },
			"--only",
			"census",
			"--budget-ms",
			"60000",
		);

		expect(out).toContain("Budget spent at 5 of 40 transcript file(s)");
		expect(out).toContain("300 failed / 0 succeeded");

		expect(run("--only", "census").out).toContain("2400 failed / 0 succeeded");
	});

	it("refuses a budget seam that is not a whole number of files, naming the variable and its value", () => {
		const { out, status } = runWithEnv(
			{ WFC_CENSUS_BUDGET_AFTER: "half" },
			"--only",
			"census",
		);

		expect(out).toContain(
			"WFC_CENSUS_BUDGET_AFTER must be a whole number of files, not half",
		);
		expect(out).not.toContain("unhandled error");
		expect(status).toBe(2);
	});

	it("refuses the seam before any assertion runs, not only the census", () => {
		const { status } = runWithEnv(
			{ WFC_CENSUS_BUDGET_AFTER: "-1" },
			"--only",
			"detached",
		);

		expect(status).toBe(2);
	});

	it("refuses a budget that is not a positive number, naming --budget-ms", () => {
		const { out, status } = run("--only", "census", "--budget-ms", "0");

		expect(out).toContain("--budget-ms must be a positive number");
		expect(status).toBe(2);
	});

	it("rescans from zero a transcript shorter than the bytes already counted", () => {
		transcript(dir, "s1", failures(WIRED, 60));
		expect(run("--only", "census").out).toContain("60 failed / 0 succeeded");

		transcript(dir, "s1", failures(WIRED, 8));

		expect(run("--only", "census").out).toContain("8 failed / 0 succeeded");
	});

	it("leaves a failure older than the window alone until --days reaches it", () => {
		transcript(dir, "s1", failures(WIRED, 30, 3));

		expect(run("--only", "census").out).toContain("OK:");
		expect(run("--only", "census", "--days", "5").out).toContain(
			"30 failed / 0 succeeded",
		);
	});

	it.each(["-1", "0", "later"])(
		"refuses a --days of %s, saying it must be a positive number",
		(days) => {
			const { out, status } = run("--only", "census", "--days", days);

			expect(out).toContain("--days must be a positive number");
			expect(status).toBe(2);
		},
	);

	it("never reads a transcript past the cache retention, however wide --days is", () => {
		const at = transcript(dir, "s1", failures(WIRED, 60));
		const stale = (Date.now() - 10 * 86_400_000) / 1000;
		fs.utimesSync(at, stale, stale);

		expect(run("--only", "census", "--days", "30").out).toContain("OK:");

		const fresh = (Date.now() - 6 * 86_400_000) / 1000;
		fs.utimesSync(at, fresh, fresh);
		expect(run("--only", "census", "--days", "30").out).toContain(
			"60 failed / 0 succeeded",
		);
	});

	it("warns on stderr about a config dir it cannot list rather than passing over it, exiting 0", () => {
		transcript(second, "s1", []);
		const blocked = projectDir(dir);
		fs.mkdirSync(blocked, { recursive: true });
		fs.chmodSync(blocked, 0o000);
		try {
			const res = run("--only", "census");

			expect(res.stderr).toContain("could not be listed");
			expect(res.status).toBe(0);
		} finally {
			fs.chmodSync(blocked, 0o755);
		}
	});

	it("says an unreadable config dir once under --notify, not at every start", () => {
		transcript(dir, "s1", []);
		const blocked = projectDir(second);
		fs.mkdirSync(blocked, { recursive: true });
		fs.chmodSync(blocked, 0o000);
		try {
			expect(run("--notify", "--only", "census").stdout).toContain(
				"could not be listed",
			);
			expect(run("--notify", "--only", "census").stdout).not.toContain(
				"could not be listed",
			);
		} finally {
			fs.chmodSync(blocked, 0o755);
		}
	});

	it("dedupes the census notice when the first config dir cannot be written", () => {
		transcript(second, "s1", failures(WIRED, 60));
		const blocked = projectDir(dir);
		fs.mkdirSync(blocked, { recursive: true });
		fs.chmodSync(blocked, 0o000);
		try {
			const first = run("--notify", "--only", "census");
			expect(first.stdout).toContain("60 failed / 0 succeeded");
			expect(first.status).toBe(0);
			expect(run("--notify", "--only", "census").stdout).not.toContain(
				"60 failed / 0 succeeded",
			);
		} finally {
			fs.chmodSync(blocked, 0o755);
		}
	});

	it("says one set once for the machine, not once per plan running it", () => {
		transcript(dir, "s1", failures(WIRED, 60));

		expect(runUnder(dir, "--notify", "--only", "census").stdout).toContain(
			"60 failed / 0 succeeded",
		);
		expect(
			runUnder(second, "--notify", "--only", "census").stdout,
		).not.toContain("60 failed / 0 succeeded");
	});

	it("passes over a config dir whose projects entry is a dangling symlink", () => {
		transcript(second, "s1", failures(WIRED, 60));
		const broken = projectDir(dir);
		fs.mkdirSync(path.dirname(broken), { recursive: true });
		fs.symlinkSync(path.join(dir, "nowhere"), broken);

		expect(run("--notify", "--only", "census").stdout).toContain(
			"60 failed / 0 succeeded",
		);
		expect(run("--notify", "--only", "census").stdout).not.toContain(
			"60 failed / 0 succeeded",
		);
	});

	it("counts an unreadable dir as a dir, never as a hook, in the summary", () => {
		transcript(dir, "s1", []);
		const blocked = projectDir(second);
		fs.mkdirSync(blocked, { recursive: true });
		fs.chmodSync(blocked, 0o000);
		try {
			const { out } = run("--only", "census");

			expect(out).toContain("WARN: 1 config dir the census could not read");
			expect(out).not.toContain("hook that is wired and not running");
		} finally {
			fs.chmodSync(blocked, 0o755);
		}
	});

	it("does not report an absence of transcripts it could not look for", () => {
		const blocked = projectDir(dir);
		fs.mkdirSync(blocked, { recursive: true });
		fs.chmodSync(blocked, 0o000);
		try {
			const { out } = run("--only", "census");

			expect(out).toContain("refused to be listed");
			expect(out).not.toContain("no retained transcripts");
		} finally {
			fs.chmodSync(blocked, 0o755);
		}
	});

	it("leaves the unreadable-dir sentence to the annotation under Actions", () => {
		transcript(dir, "s1", []);
		const blocked = projectDir(second);
		fs.mkdirSync(blocked, { recursive: true });
		fs.chmodSync(blocked, 0o000);
		try {
			const res = runInProcess(SCRIPT, ["--only", "census"], {
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: repo,
					CLAUDE_CONFIG_DIR: dir,
					WFC_CLAUDE_CONFIG_A: dir,
					WFC_CLAUDE_CONFIG_B: second,
					WFC_CLAUDE_CONFIG_C: second,
					CLAUDE_CODE_SESSION_ID: "",
					GITHUB_ACTIONS: "true",
				},
			});

			expect(res.stdout).toContain("::warning::");
			expect(res.stderr).not.toContain("could not be listed");
		} finally {
			fs.chmodSync(blocked, 0o755);
		}
	});

	it("counts a record carrying no timestamp instead of dropping it", () => {
		const undated = JSON.stringify({
			type: "attachment",
			attachment: {
				type: "hook_cancelled",
				hookEvent: "SessionStart",
				command: WIRED,
			},
		});
		transcript(
			dir,
			"s1",
			Array.from({ length: 30 }, () => undated),
		);

		const { out, status } = run("--only", "census");

		expect(out).toContain("30 failed / 0 succeeded");
		expect(status).toBe(1);
	});

	const persisting = (name: string) =>
		`command -v node >/dev/null 2>&1 && WFC_NOTIFY_PERSIST=1 node "$CLAUDE_PROJECT_DIR"/scripts/${name} --notify || true`;

	it("names a SessionStart producer wired async (mantahostels#2366)", () => {
		transcript(dir, "s1", []);
		asyncSettings([persisting("check-ci-status.js")]);

		const { out, status } = run("--only", "census");

		expect(out).toContain("cannot see them: ci-status");
		expect(out).toContain("replay-notify-reports.js reads their persisted");
		expect(status).toBe(0);
	});

	it("names every async producer wired, not only the first", () => {
		transcript(dir, "s1", []);
		asyncSettings([
			persisting("check-ci-status.js"),
			persisting("check-issue-labels.js"),
		]);

		const { out } = run("--only", "census");

		expect(out).toContain("2 SessionStart producer(s)");
		expect(out).toContain("ci-status (check-ci-status.js)");
		expect(out).toContain("issue-labels (check-issue-labels.js)");
	});

	it("keys the blind spot on persisting, not on `async: true` itself", () => {
		transcript(dir, "s1", []);
		const at = path.join(repo, ".claude", "settings.json");
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(
			at,
			JSON.stringify({
				hooks: {
					SessionStart: [
						{ hooks: [{ command: persisting("check-ci-status.js") }] },
					],
				},
			}),
		);

		expect(run("--only", "census").out).toContain("cannot see them: ci-status");
	});

	it("says nothing about the async blind spot where nothing is wired to persist", () => {
		transcript(dir, "s1", []);

		expect(run("--only", "census").out).not.toContain("cannot see them");
	});

	it("says nothing about the async blind spot for a hook not wired to persist", () => {
		transcript(dir, "s1", []);
		const at = path.join(repo, ".claude", "settings.json");
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(
			at,
			JSON.stringify({
				hooks: {
					SessionStart: [
						{
							hooks: [
								{
									command:
										'command -v node && node "$CLAUDE_PROJECT_DIR"/scripts/check-orphan-wait-loops.js --notify',
								},
							],
						},
					],
				},
			}),
		);

		expect(run("--only", "census").out).not.toContain("cannot see them");
	});

	it("reports the async-blind count on the --json envelope", () => {
		transcript(dir, "s1", []);
		asyncSettings([
			persisting("check-ci-status.js"),
			persisting("check-issue-labels.js"),
		]);

		const { out } = run("--only", "census", "--json");
		const doc = JSON.parse(out);

		expect(doc.census.asyncBlind).toBe(2);
	});

	it("says the async blind spot once under --notify, then stays quiet", () => {
		transcript(dir, "s1", []);
		asyncSettings([persisting("check-ci-status.js")]);

		expect(run("--notify", "--only", "census").out).toContain(
			"cannot see them",
		);
		expect(run("--notify", "--only", "census").out).toBe("");
	});

	it("says the async blind spot again once the roster changes", () => {
		transcript(dir, "s1", []);
		asyncSettings([persisting("check-ci-status.js")]);
		run("--notify", "--only", "census");

		asyncSettings([
			persisting("check-ci-status.js"),
			persisting("check-issue-labels.js"),
		]);

		expect(run("--notify", "--only", "census").out).toContain(
			"cannot see them",
		);
	});
});
