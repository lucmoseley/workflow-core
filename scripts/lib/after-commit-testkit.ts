import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, expect } from "vitest";
import { startAfterCommit } from "./after-commit-start.mts";
import { readText } from "./file-read.js";
import { runCore } from "./guard-core-testkit.ts";
import { MARKERS_REL } from "./marker-root.js";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./precommit-gate-harness.js";
import { copyRequireClosure } from "./require-closure-testkit.ts";
import { readStopGuardBlock, spawnStopGuard } from "./stop-guard-testkit.ts";
import { waitUntil } from "./wait-for.ts";
import { CONFIG_PATH } from "./workflow-core-config.js";

const temps = registerTempCleanup(afterEach);
export const ROOT = path.join(__dirname, "..", "..");
export const SID = "11111111-2222-3333-4444-555555555555";
const RUN_FILE = "wfc-after-commit.json";
// guess: a loaded machine's worst for the real report steps before the stub, #6226
export const SETTLE_MS = 60_000;
// guess, #6226: one run's settle wait and the commit before it
export const ONE_RUN_MS = SETTLE_MS + 30_000;
// guess, #6226: two runs' settle waits
export const TWO_RUNS_MS = 2 * SETTLE_MS;
// guess, #6226: longer than any case waits before it opens the gate
const GATE_WAIT_MS = 30_000;
// guess, #6226
const GATE_POLL_MS = 50;
// guess, #6226: each poll reads a Bash answer, so fewer than waitFor's 50 ms default
const HEAR_POLL_MS = 200;
export const RED_LINE = "a.ts(1,1): error TS2322: stub red";
export const UNTIL_GATE = 'until [ -e "$AFTER_GATE" ]; do sleep 0.05; done';
const STOP_GUARD = path.join(ROOT, "scripts", "guard-typecheck-owed.js");

export const tmp = (prefix: string) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	temps.push(dir);
	return dir;
};

const GATE_WAIT_JS = `{
const until = Date.now() + ${GATE_WAIT_MS};
while (!require("node:fs").existsSync(process.env.AFTER_GATE) && Date.now() < until)
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${GATE_POLL_MS});
}
`;

const STUB_DRIFT = `${GATE_WAIT_JS}process.stderr.write("WARN: stub drift\\n");
`;

export const STUB_STANDARDS = `process.stderr.write("WARN: touching " + process.argv.slice(2).join(" ") + "\\n");
`;

const STUB_FAULTS = `exports.PROGRAM = () => {
	${GATE_WAIT_JS}	return { exit: 0, stdout: "stub faults ran\\n", stderr: "" };
};
`;

export const MOVED = 'throw new Error("the moved tree\'s code ran");\n';
export const MOVED_FILES = [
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

export const writeConfig = (root: string, text: string) => {
	const file = path.join(root, CONFIG_PATH);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
};

export const writeTypecheck = (root: string, typecheck: string) =>
	writeConfig(root, JSON.stringify({ commands: { typecheck } }));

const runners: number[] = [];

afterEach(() => {
	for (const pid of runners.splice(0))
		if (pid > 0) spawnSync("kill", ["-KILL", "--", `-${pid}`]);
});

export function buildHookedRepo({
	pluginRoot = ROOT,
	sid = SID,
	standards = "",
	typecheck,
	extraEnv = {},
	selfHosted,
	heldChecker = false,
}: {
	heldChecker?: boolean;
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
		`${heldChecker ? GATE_WAIT_JS : ""}process.stdout.write('{"findings":[]}');\n`,
	);
	const gate = path.join(dir, "gate");
	const config = path.join(dir, "claude-home");
	fs.mkdirSync(config);
	const {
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
	const commitAndStart = async (opts: { ext?: string } = {}) => {
		const r = commit({ ...opts, hooked: false });
		await startAfterCommit({ cwd: repo.root, env, commit: r.sha });
		return r;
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
		await waitUntil(
			"the run record to name the commit",
			() => expect(readRun()?.commit).toBe(sha),
			{ timeoutMs: SETTLE_MS },
		);
		runners.push(readRun()?.pid ?? 0);
	};
	const finished = async (sha: string) => {
		await started(sha);
		await waitUntil(
			"the run record to clear",
			() => expect(readRun()).toBeNull(),
			{ timeoutMs: SETTLE_MS },
		);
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
		commitAndStart,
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

export function brokenRunnerPluginPerFile(): () => string {
	let plugin = "";
	beforeAll(() => {
		plugin = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "after-commit-plugin-")),
		);
		copyRequireClosure(plugin, ROOT, [
			"scripts/post-commit-dispatch.js",
			"scripts/after-commit-run.mts",
		]);
		fs.writeFileSync(
			path.join(plugin, "scripts", "after-commit-run.mts"),
			'throw new Error("stub load failure " + process.argv[2]);\n',
		);
	});
	afterAll(() => fs.rmSync(plugin, { recursive: true, force: true }));
	return () => plugin;
}

export async function heard(bash: () => string, ...needles: string[]) {
	let said = "";
	await waitUntil(
		`the session to hear ${needles.join(", ")}`,
		() => {
			said += bash();
			for (const needle of needles) expect(said).toContain(needle);
		},
		{ timeoutMs: SETTLE_MS, intervalMs: HEAR_POLL_MS },
	);
	return said;
}
