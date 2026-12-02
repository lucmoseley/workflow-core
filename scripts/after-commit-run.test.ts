// @vitest-environment node
// #6226

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readText } from "./lib/file-read.js";
import { runCore } from "./lib/guard-core-testkit";
import { chargeMb } from "./lib/launch-charge.js";
import { MARKERS_REL } from "./lib/marker-root.js";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./lib/precommit-gate-harness";
import { writePsStub } from "./lib/ps-stub";
import { QUEUE_POLL_MS } from "./lib/queue-poll.js";
import { copyRequireClosure } from "./lib/require-closure-testkit";
import { readStopGuardBlock, spawnStopGuard } from "./lib/stop-guard-testkit";
import { rungMb } from "./lib/suite-ladder.js";
import { CONFIG_PATH } from "./lib/workflow-core-config.js";

const temps = registerTempCleanup();
const ROOT = path.join(__dirname, "..");
const SID = "11111111-2222-3333-4444-555555555555";
const RUN_FILE = "wfc-after-commit.json";
// guess: a loaded machine's worst for the real report steps before the stub, #6226
const SETTLE_MS = 60_000;
// guess, #6226: one run's settle wait and the commit before it
const ONE_RUN_MS = SETTLE_MS + 30_000;
// guess, #6226: two runs' settle waits
const TWO_RUNS_MS = 2 * SETTLE_MS;
// guess, #6226: longer than any case waits before it opens the gate
const GATE_WAIT_MS = 30_000;
// guess, #6226
const GATE_POLL_MS = 50;
// guess, #6226: room past one poll, so the slot is looked at while held
const HELD_MARGIN_MS = 2000;
const HELD_MS = QUEUE_POLL_MS + HELD_MARGIN_MS;
// guess, #6226: room past the rung, so only the held slot can hold the type-check
const AMPLE_MARGIN_MB = 1024;
const TSC_PEAK_MB = chargeMb({ kind: "tsc" });
const AMPLE_MB = rungMb(TSC_PEAK_MB) + AMPLE_MARGIN_MB;
// guess, #6226: each poll reads a Bash answer, so fewer than waitFor's 50 ms default
const HEAR_POLL_MS = 200;
const UNTIL_GATE = 'until [ -e "$AFTER_GATE" ]; do sleep 0.05; done';
const STOP_GUARD = path.join(__dirname, "guard-typecheck-owed.js");
const RED_LINE = "a.ts(1,1): error TS2322: stub red";
const OTHER_SID = "99999999-2222-3333-4444-555555555555";
// guess, #6270: long enough to see a guard hold, short against a type-check held on the gate
const HOLD_MS = 1500;

const tmp = (prefix: string) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	temps.push(dir);
	return dir;
};

const STUB_DRIFT = `const fs = require("node:fs");
const until = Date.now() + ${GATE_WAIT_MS};
while (!fs.existsSync(process.env.AFTER_GATE) && Date.now() < until)
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${GATE_POLL_MS});
process.stderr.write("WARN: stub drift\\n");
`;

const STUB_STANDARDS = `process.stderr.write("WARN: touching " + process.argv.slice(2).join(" ") + "\\n");
`;

const STUB_FAULTS = `const fs = require("node:fs");
exports.PROGRAM = () => {
	const until = Date.now() + ${GATE_WAIT_MS};
	while (!fs.existsSync(process.env.AFTER_GATE) && Date.now() < until)
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${GATE_POLL_MS});
	return { exit: 0, stdout: "stub faults ran\\n", stderr: "" };
};
`;

const HELD_CHECKER = `const until = Date.now() + ${GATE_WAIT_MS};
while (!require("node:fs").existsSync(process.env.AFTER_GATE) && Date.now() < until)
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${GATE_POLL_MS});
`;

const MOVED = 'throw new Error("the moved tree\'s code ran");\n';
const MOVED_FILES = [
	"scripts/check-instruction-surface.js",
	"scripts/check-guard-registry.js",
	"scripts/lib/check.js",
];

function seedSelfHosted(root: string): void {
	copyRequireClosure(root, ROOT, [
		"scripts/post-commit-dispatch.js",
		"scripts/after-commit-run.mts",
		...MOVED_FILES,
	]);
	const write = (rel: string, text: string) =>
		fs.writeFileSync(path.join(root, rel), text);
	write("scripts/report-new-shared-faults.js", STUB_FAULTS);
	write("scripts/check-user-settings-drift.js", "");
	write("scripts/check-code-standards.js", "");
}

const writeTypecheck = (root: string, typecheck: string) => {
	fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(root, CONFIG_PATH),
		JSON.stringify({ commands: { typecheck } }),
	);
};

const runners: number[] = [];

afterEach(() => {
	for (const pid of runners.splice(0))
		if (pid > 0) spawnSync("kill", ["-KILL", "--", `-${pid}`]);
});

function buildHookedRepo({
	pluginRoot = ROOT,
	sid = SID,
	standards = "",
	typecheck,
	extraEnv = {},
	selfHosted,
	heldFaults = false,
}: {
	heldFaults?: boolean;
	pluginRoot?: string;
	selfHosted?: "committing" | "sibling" | "nested";
	sid?: string;
	standards?: string;
	typecheck?: string;
	extraEnv?: NodeJS.ProcessEnv;
} = {}) {
	const dir = tmp("after-commit-");
	const repo = buildTempRepo("after-commit-repo-", temps);
	if (selfHosted === "committing" || selfHosted === "sibling") {
		seedSelfHosted(repo.root);
		repo.git("add", "-A");
	}
	if (typecheck !== undefined) {
		writeTypecheck(repo.root, typecheck);
		repo.git("add", CONFIG_PATH);
	}
	repo.git("commit", "-q", "--allow-empty", "-m", "base");
	repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
	let plugin = pluginRoot;
	if (selfHosted === "committing") plugin = repo.root;
	if (selfHosted === "sibling") {
		plugin = path.join(dir, "plugin");
		repo.git("worktree", "add", "-q", "--detach", plugin);
	}
	if (selfHosted === "nested") {
		plugin = path.join(repo.root, "vendor", "plugin");
		seedSelfHosted(plugin);
		fs.appendFileSync(
			path.join(repo.root, ".git", "info", "exclude"),
			"vendor/\n",
		);
	}
	const hooks = path.join(dir, "hooks");
	fs.mkdirSync(hooks);
	fs.copyFileSync(
		path.join(ROOT, ".husky", "post-commit"),
		path.join(hooks, "post-commit"),
	);
	fs.chmodSync(path.join(hooks, "post-commit"), 0o755);
	repo.git("config", "core.hooksPath", hooks);
	const core = path.join(dir, "core");
	fs.mkdirSync(path.join(core, "scripts"), { recursive: true });
	fs.writeFileSync(
		path.join(core, "scripts", "check-user-settings-drift.js"),
		STUB_DRIFT,
	);
	fs.writeFileSync(
		path.join(core, "scripts", "check-code-standards.js"),
		standards,
	);
	const checker = path.join(dir, "checker.js");
	fs.writeFileSync(
		checker,
		`${heldFaults ? HELD_CHECKER : ""}process.stdout.write('{"findings":[]}');\n`,
	);
	const gate = path.join(dir, "gate");
	const config = path.join(dir, "claude-home");
	fs.mkdirSync(config);
	const {
		CLAUDE_CODE_SESSION_ID: _sid,
		CLAUDE_PROJECT_DIR: _project,
		WFC_TSC_SLOT: _slot,
		...inherited
	} = process.env;
	const env: NodeJS.ProcessEnv = {
		...inherited,
		WFC_PLUGIN_ROOT: plugin,
		WFC_SCRIPT_ROOT: selfHosted ? plugin : core,
		CLAUDE_CONFIG_DIR: config,
		CLAUDE_PROJECT_DIR: repo.root,
		WFC_SHARED_FAULT_CHECKERS: JSON.stringify({ "guard-registry": checker }),
		AFTER_GATE: gate,
		...(sid && { CLAUDE_CODE_SESSION_ID: sid }),
		...extraEnv,
	};
	const git = (...args: string[]) =>
		spawnSync("git", args, { cwd: repo.root, encoding: "utf8", env });
	let n = 0;
	const commit = ({ ext = "txt", hooked = true } = {}) => {
		n += 1;
		const file = `f${n}.${ext}`;
		fs.writeFileSync(path.join(repo.root, file), `${n}\n`);
		git("add", file);
		const r = git(
			...(hooked ? [] : ["-c", "core.hooksPath=/dev/null"]),
			"commit",
			"-q",
			"-m",
			`change ${n}`,
		);
		return { ...r, sha: git("rev-parse", "HEAD").stdout.trim() };
	};
	const head = () => git("rev-parse", "HEAD").stdout.trim();
	const readRun = (): {
		pid: number;
		commit: string;
		ledger: string;
	} | null => {
		const got = readText(path.join(repo.root, ".git", RUN_FILE));
		return got.state === "read" ? JSON.parse(got.data) : null;
	};
	const bash = () =>
		runCore(
			"guard-after-commit",
			{ session_id: SID, tool_name: "Bash", tool_input: { command: "ls" } },
			{ root: repo.root, event: "PostToolUse" },
		).output?.additionalContext ?? "";
	const open = () => fs.writeFileSync(gate, "");
	const started = async (sha: string) => {
		await vi.waitFor(() => expect(readRun()?.commit).toBe(sha), {
			timeout: SETTLE_MS,
		});
		runners.push(readRun()?.pid ?? 0);
	};
	const finished = async (sha: string) => {
		await started(sha);
		await vi.waitFor(() => expect(readRun()).toBeNull(), {
			timeout: SETTLE_MS,
		});
	};
	const redFile = path.join(repo.root, MARKERS_REL, `.typecheck-red-${SID}`);
	const ledgerDir = path.join(repo.root, MARKERS_REL, "after-commit-runs");
	const ledgerFor = (session: string) =>
		fs.existsSync(ledgerDir) &&
		fs.readdirSync(ledgerDir).some((name) => name.startsWith(`${session}.`));
	const buildStopRun = (waitMs: number) => ({
		dir: repo.root,
		sid: SID,
		message: "result: done.",
		env: { WFC_TYPECHECK_WAIT_MS: String(waitMs) },
	});
	const stop = (waitMs = 0) =>
		readStopGuardBlock(STOP_GUARD, buildStopRun(waitMs));
	const stopHeld = (waitMs: number) =>
		spawnStopGuard(STOP_GUARD, buildStopRun(waitMs));
	return {
		dir,
		root: repo.root,
		plugin,
		git,
		commit,
		head,
		readRun,
		bash,
		open,
		started,
		finished,
		redFile,
		stop,
		stopHeld,
		ledgerFor,
	};
}

function buildBrokenRunnerPlugin(): string {
	const plugin = tmp("after-commit-plugin-");
	copyRequireClosure(plugin, ROOT, [
		"scripts/post-commit-dispatch.js",
		"scripts/after-commit-run.mts",
	]);
	fs.writeFileSync(
		path.join(plugin, "scripts", "after-commit-run.mts"),
		'throw new Error("stub load failure " + process.argv[2]);\n',
	);
	return plugin;
}

async function heard(bash: () => string, needle: string) {
	let said = "";
	await vi.waitFor(
		() => {
			said += bash();
			expect(said).toContain(needle);
		},
		{ timeout: SETTLE_MS, interval: HEAR_POLL_MS },
	);
	return said;
}

describe("the after-commit run", () => {
	it(
		"lets the commit return first, with the synchronous steps done, and hands its notice over once",
		async () => {
			const repo = buildHookedRepo();

			const r = repo.commit();

			expect(r.status).toBe(0);
			expect(r.stderr).toContain("1 commit not pushed to origin/main.");
			await repo.started(r.sha);
			expect(repo.bash()).toBe("");
			repo.open();
			const said = await heard(repo.bash, "WARN: stub drift");
			expect(said).toContain(`After-commit report on ${r.sha.slice(0, 9)}:`);
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);

	it(
		"ends the older run when a newer commit's starts, the older saying which steps did not run",
		async () => {
			const repo = buildHookedRepo();
			const first = repo.commit();
			await repo.started(first.sha);

			const second = repo.commit();
			await repo.started(second.sha);

			const replaced = await heard(repo.bash, "did not finish");
			expect(replaced).toContain(first.sha.slice(0, 9));
			expect(replaced).toContain("code-standards");
			expect(replaced).toContain(
				`the run for the newer commit ${second.sha.slice(0, 9)} replaced it`,
			);
			repo.open();
			await heard(
				repo.bash,
				`After-commit report on ${second.sha.slice(0, 9)}:`,
			);
		},
		TWO_RUNS_MS,
	);

	it(
		"names a type-check a newer commit stopped as not run, never as RED",
		async () => {
			const repo = buildHookedRepo({ typecheck: UNTIL_GATE });
			const first = repo.commit({ ext: "ts" });
			await repo.started(first.sha);
			const progress = repo.readRun()?.ledger ?? "";
			await vi.waitFor(
				() => {
					const got = readText(progress);
					expect(got.state === "read" ? got.data : "").toContain(
						"ran guard-registry",
					);
				},
				{ timeout: SETTLE_MS },
			);

			const second = repo.commit();
			await repo.started(second.sha);

			const replaced = await heard(
				repo.bash,
				`${first.sha.slice(0, 9)} did not finish`,
			);
			expect(replaced).toContain("typecheck");
			expect(replaced).toContain(
				`the run for the newer commit ${second.sha.slice(0, 9)} replaced it`,
			);
			expect(fs.existsSync(repo.redFile)).toBe(false);
			repo.open();
		},
		TWO_RUNS_MS,
	);

	it(
		"names a type-check a signal from outside stopped as not run, though the run itself finished (#6219)",
		async () => {
			const repo = buildHookedRepo({ typecheck: "kill -KILL $$" });
			repo.open();

			const r = repo.commit({ ext: "ts" });

			const said = await heard(
				repo.bash,
				`${r.sha.slice(0, 9)} did not finish`,
			);
			expect(said).toContain(
				"typecheck did not run — a signal stopped typecheck's own process",
			);
			expect(fs.existsSync(repo.redFile)).toBe(false);
		},
		ONE_RUN_MS,
	);

	it.each([
		["txt", false],
		["ts", true],
	] as const)(
		"records a notice naming the armed steps where the run cannot start, for a .%s commit",
		(ext, typecheck) => {
			const plugin = tmp("after-commit-plugin-");
			copyRequireClosure(plugin, ROOT, [
				"scripts/post-commit-dispatch.js",
				"scripts/lib/after-commit-rows.mts",
			]);
			fs.rmSync(path.join(plugin, "scripts", "lib", "after-commit-start.mts"), {
				force: true,
			});
			const repo = buildHookedRepo({ pluginRoot: plugin });

			const r = repo.commit({ ext });

			expect(r.status).toBe(0);
			const said = repo.bash();
			expect(said).toContain("could not start");
			expect(said).toContain("user-settings-drift, code-standards did not run");
			expect(said.includes("typecheck")).toBe(typecheck);
			expect(repo.bash()).toBe("");
		},
	);

	it(
		"runs in the foreground and prints, recording nothing, for a commit with no session id",
		() => {
			const repo = buildHookedRepo({ sid: "" });
			repo.open();

			const r = repo.commit();

			expect(r.status).toBe(0);
			expect(r.stdout + r.stderr).toContain("WARN: stub drift");
			expect(repo.readRun()).toBeNull();
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);

	it(
		"judges the commit it was started for, though a later commit moves HEAD before it reads",
		async () => {
			const repo = buildHookedRepo({ standards: STUB_STANDARDS });
			const base = repo.head();
			const first = repo.commit();
			await repo.started(first.sha);

			repo.commit({ hooked: false });
			repo.open();

			const said = await heard(repo.bash, "WARN: touching");
			expect(said).toContain(
				`After-commit report on ${first.sha.slice(0, 9)}:`,
			);
			expect(said).toContain(`WARN: touching --touching ${base} --warn`);
		},
		ONE_RUN_MS,
	);

	it.each([
		["txt", false],
		["ts", true],
	] as const)(
		"names only the armed steps an older run did not finish where it was found dead, for a .%s commit",
		async (ext, typecheck) => {
			const repo = buildHookedRepo({ typecheck: UNTIL_GATE });
			const first = repo.commit({ ext });
			await repo.started(first.sha);
			const pid = repo.readRun()?.pid ?? 0;
			spawnSync("kill", ["-KILL", "--", `-${pid}`]);
			await vi.waitFor(() => {
				const cmdline = readText(`/proc/${pid}/cmdline`);
				expect(
					cmdline.state === "read" && cmdline.data.includes("after-commit-run"),
				).toBe(false);
			});

			repo.commit();

			const said = await heard(
				repo.bash,
				`${first.sha.slice(0, 9)} did not finish`,
			);
			expect(said).toContain(
				"user-settings-drift, code-standards did not run — it ended before it finished",
			);
			expect(said.includes("typecheck")).toBe(typecheck);
		},
		TWO_RUNS_MS,
	);

	it(
		"reports a SIGKILLed run to its session on the next Bash answer, with no later commit (#6271)",
		async () => {
			const repo = buildHookedRepo();
			const r = repo.commit();
			await repo.started(r.sha);
			const pid = repo.readRun()?.pid ?? 0;
			spawnSync("kill", ["-KILL", "--", `-${pid}`]);

			const said = await heard(
				repo.bash,
				`${r.sha.slice(0, 9)} did not finish`,
			);

			expect(said).toContain(
				"user-settings-drift, code-standards did not run — it ended before it finished",
			);
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);

	it.each([
		["txt", false],
		["ts", true],
	] as const)(
		"names the armed steps where the run dies before it claims, for a .%s commit (#6271)",
		async (ext, typecheck) => {
			const plugin = buildBrokenRunnerPlugin();
			const repo = buildHookedRepo({ pluginRoot: plugin, typecheck: "true" });

			const r = repo.commit({ ext });

			expect(r.status).toBe(0);
			const said = await heard(
				repo.bash,
				`${r.sha.slice(0, 9)} did not finish`,
			);
			expect(said).toContain(
				"user-settings-drift, code-standards did not run — it died before it began.\nIts output:\n",
			);
			expect(said).toContain("Error: stub load failure");
			expect(said.includes("typecheck")).toBe(typecheck);
			expect(repo.bash()).toBe("");
		},
		ONE_RUN_MS,
	);

	it(
		"quotes each dead run's own output, where a later commit ran before the reap (#6290)",
		async () => {
			const plugin = buildBrokenRunnerPlugin();
			const repo = buildHookedRepo({ pluginRoot: plugin });

			const first = repo.commit();
			const second = repo.commit();

			let said = "";
			await vi.waitFor(
				() => {
					said += repo.bash();
					for (const r of [first, second])
						expect(said).toContain(`${r.sha.slice(0, 9)} did not finish`);
				},
				{ timeout: SETTLE_MS, interval: HEAR_POLL_MS },
			);
			const noticeFor = (sha: string) =>
				said
					.split("The after-commit run for ")
					.find((n) => n.startsWith(sha.slice(0, 9))) ?? "";
			for (const r of [first, second])
				expect(noticeFor(r.sha)).toContain(`stub load failure ${r.sha}`);
		},
		TWO_RUNS_MS,
	);

	it(
		"prints a foreground run that dies before it claims, for a commit with no session id (#6271)",
		() => {
			const plugin = buildBrokenRunnerPlugin();
			const repo = buildHookedRepo({ pluginRoot: plugin, sid: "" });

			const r = repo.commit();

			expect(r.status).toBe(0);
			expect(r.stdout + r.stderr).toContain("stub load failure");
			expect(r.stdout + r.stderr).toContain(
				"user-settings-drift, code-standards did not run — it died before it began.",
			);
		},
		ONE_RUN_MS,
	);
});

describe("the after-commit run in the repo its own code lives in (#6289)", () => {
	it.each(["committing", "sibling"] as const)(
		"runs every row on the committed tree's code when the %s worktree it runs from moves mid-run",
		async (selfHosted) => {
			const repo = buildHookedRepo({ selfHosted });
			repo.git("checkout", "-q", "-b", "moved");
			for (const rel of MOVED_FILES)
				fs.writeFileSync(path.join(repo.root, rel), MOVED);
			repo.git(
				"-c",
				"core.hooksPath=/dev/null",
				"commit",
				"-q",
				"-a",
				"-m",
				"moved",
			);
			repo.git("checkout", "-q", "-");

			const r = repo.commit();
			await repo.started(r.sha);
			const moved = spawnSync(
				"git",
				["-C", repo.plugin, "checkout", "-q", "--detach", "moved"],
				{ encoding: "utf8" },
			);
			expect(moved.status).toBe(0);
			repo.open();

			let said = await heard(repo.bash, "stub faults ran");
			await vi.waitFor(() => expect(repo.readRun()).toBeNull(), {
				timeout: SETTLE_MS,
			});
			said += repo.bash();
			expect(said).toContain(`After-commit report on ${r.sha.slice(0, 9)}:`);
			expect(said).not.toContain("threw");
			expect(said).not.toContain("did not run");
			expect(said).not.toContain("the moved tree's code ran");
		},
		ONE_RUN_MS,
	);

	it(
		"keeps the plugin's own code where the plugin sits untracked inside the committing repo",
		async () => {
			const repo = buildHookedRepo({ selfHosted: "nested" });

			const r = repo.commit();
			await repo.started(r.sha);
			repo.open();

			let said = await heard(repo.bash, "stub faults ran");
			await vi.waitFor(() => expect(repo.readRun()).toBeNull(), {
				timeout: SETTLE_MS,
			});
			said += repo.bash();
			expect(said).not.toContain("threw");
			expect(said).not.toContain("did not run");
		},
		ONE_RUN_MS,
	);
});

describe("the after-commit type-check (#6226)", () => {
	it(
		"hands a RED type-check of the committed tree over on the next Bash answer, owed at Stop until then",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `echo "${RED_LINE}"; exit 1`,
			});
			repo.open();

			const r = repo.commit({ ext: "js" });
			await repo.finished(r.sha);

			const record = fs.readFileSync(repo.redFile, "utf8");
			const owed = repo.stop()?.reason ?? "";
			expect(owed).toContain("after-commit type-check ran RED at");
			expect(owed).toContain(RED_LINE);
			fs.writeFileSync(repo.redFile, record);
			const said = await heard(repo.bash, "after-commit type-check ran RED at");
			expect(said).toContain(RED_LINE);
			expect(repo.stop()).toBeNull();
		},
		ONE_RUN_MS,
	);

	it(
		"runs the type-check the commit declares when the worktree's config changes mid-run (#6295)",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `echo "${RED_LINE}"; exit 1`,
				heldFaults: true,
			});

			const r = repo.commit({ ext: "js" });
			await repo.started(r.sha);
			writeTypecheck(repo.root, "true");
			repo.open();
			await repo.finished(r.sha);

			expect(fs.readFileSync(repo.redFile, "utf8")).toContain(RED_LINE);
		},
		ONE_RUN_MS,
	);

	it(
		"holds Stop open from the moment the commit returns on the session's own unfinished type-check, then owes the RED it finds (#6270)",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `${UNTIL_GATE}; echo "${RED_LINE}"; exit 1`,
			});
			const r = repo.commit({ ext: "js" });
			expect(repo.ledgerFor(SID)).toBe(true);

			const held = repo.stopHeld(SETTLE_MS);
			await repo.started(r.sha);
			repo.open();

			const owed = (await held)?.reason ?? "";
			expect(owed).toContain("after-commit type-check ran RED at");
			expect(owed).toContain(RED_LINE);
		},
		ONE_RUN_MS,
	);

	it(
		"blocks Stop with a wait command when the type-check outlasts the wait, and owes its RED once it lands (#6270)",
		async () => {
			const repo = buildHookedRepo({
				typecheck: `${UNTIL_GATE}; echo "${RED_LINE}"; exit 1`,
			});
			const r = repo.commit({ ext: "js" });
			await repo.started(r.sha);
			const pid = repo.readRun()?.pid ?? 0;

			const live = repo.stop(HOLD_MS)?.reason ?? "";
			expect(live).toContain(
				`commit ${r.sha.slice(0, 9)}'s after-commit type-check is still running`,
			);
			expect(live).toContain(`process.kill(${pid},0)`);

			repo.open();
			await repo.finished(r.sha);
			expect(repo.stop()?.reason).toContain(RED_LINE);
		},
		ONE_RUN_MS,
	);

	it(
		"never holds Stop on another session's type-check (#6270)",
		async () => {
			const repo = buildHookedRepo({
				sid: OTHER_SID,
				typecheck: `${UNTIL_GATE}; exit 1`,
			});
			const r = repo.commit({ ext: "js" });
			await repo.started(r.sha);
			expect(repo.ledgerFor(OTHER_SID)).toBe(true);

			expect(repo.stop(HOLD_MS)).toBeNull();
		},
		ONE_RUN_MS,
	);

	it(
		"waits for a held tsc slot rather than skip the type-check",
		async () => {
			const queue = path.join(ROOT, "scripts", "queue-run.js");
			const holder = tmp("after-commit-slot-");
			const ran = path.join(holder, "ran");
			const ps = writePsStub(
				holder,
				["4242 node /r/node_modules/.bin/tsc --noEmit"],
				{ name: "ps-tsc" },
			);
			const meminfo = path.join(holder, "meminfo");
			fs.writeFileSync(meminfo, `MemAvailable:    ${AMPLE_MB * 1024} kB\n`);
			const repo = buildHookedRepo({
				typecheck: `node ${queue} --tsc -- sh -c 'touch "$TC_RAN"; echo "${RED_LINE}"; exit 1'`,
				extraEnv: {
					WFC_PS: ps,
					WFC_MEMINFO: meminfo,
					TMPDIR: holder,
					TC_RAN: ran,
				},
			});
			repo.open();

			const r = repo.commit({ ext: "js" });
			await repo.started(r.sha);
			await vi.waitFor(
				() =>
					expect(
						fs.readdirSync(path.join(holder, "wfc-tsc-queue")),
					).not.toEqual([]),
				{ timeout: SETTLE_MS },
			);
			await new Promise((resolve) => setTimeout(resolve, HELD_MS));

			expect(fs.existsSync(ran)).toBe(false);
			expect(repo.readRun()?.commit).toBe(r.sha);
			writePsStub(holder, ["bash -l"], { name: "ps-tsc" });
			const said = await heard(repo.bash, "after-commit type-check ran RED at");
			expect(said).toContain(RED_LINE);
			expect(fs.existsSync(ran)).toBe(true);
		},
		TWO_RUNS_MS,
	);
});
