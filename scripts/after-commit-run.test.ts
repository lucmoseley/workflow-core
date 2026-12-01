// @vitest-environment node
// #6226

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCore } from "./lib/guard-core-testkit";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./lib/precommit-gate-harness";
import { copyRequireClosure } from "./lib/require-closure-testkit";

const temps = registerTempCleanup();
const ROOT = path.join(__dirname, "..");
const SID = "11111111-2222-3333-4444-555555555555";
const RUN_FILE = "wfc-after-commit.json";
// guess: a loaded machine's worst for the real report steps before the stub, #6226
const SETTLE_MS = 60_000;

const tmp = (prefix: string) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	temps.push(dir);
	return dir;
};

const STUB_DRIFT = `const fs = require("node:fs");
const until = Date.now() + 30000;
while (!fs.existsSync(process.env.AFTER_GATE) && Date.now() < until)
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
process.stderr.write("WARN: stub drift\\n");
`;

const runners: number[] = [];

afterEach(() => {
	for (const pid of runners.splice(0))
		if (pid > 0) spawnSync("kill", ["-KILL", "--", `-${pid}`]);
});

function hookedRepo({
	pluginRoot = ROOT,
	sid = SID,
}: {
	pluginRoot?: string;
	sid?: string;
} = {}) {
	const dir = tmp("after-commit-");
	const repo = buildTempRepo("after-commit-repo-", temps);
	repo.git("commit", "-q", "--allow-empty", "-m", "base");
	repo.git("update-ref", "refs/remotes/origin/main", "HEAD");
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
	fs.writeFileSync(path.join(core, "scripts", "check-code-standards.js"), "");
	const checker = path.join(dir, "checker.js");
	fs.writeFileSync(checker, `process.stdout.write('{"findings":[]}');\n`);
	const gate = path.join(dir, "gate");
	const config = path.join(dir, "claude-home");
	fs.mkdirSync(config);
	const {
		CLAUDE_CODE_SESSION_ID: _sid,
		CLAUDE_PROJECT_DIR: _project,
		...inherited
	} = process.env;
	const env: NodeJS.ProcessEnv = {
		...inherited,
		WFC_PLUGIN_ROOT: pluginRoot,
		WFC_SCRIPT_ROOT: core,
		CLAUDE_CONFIG_DIR: config,
		CLAUDE_PROJECT_DIR: repo.root,
		WFC_SHARED_FAULT_CHECKERS: JSON.stringify({ "guard-registry": checker }),
		AFTER_GATE: gate,
		...(sid && { CLAUDE_CODE_SESSION_ID: sid }),
	};
	const git = (...args: string[]) =>
		spawnSync("git", args, { cwd: repo.root, encoding: "utf8", env });
	let n = 0;
	const commit = () => {
		n += 1;
		fs.writeFileSync(path.join(repo.root, `f${n}.txt`), `${n}\n`);
		git("add", `f${n}.txt`);
		const r = git("commit", "-q", "-m", `change ${n}`);
		return { ...r, sha: git("rev-parse", "HEAD").stdout.trim() };
	};
	const readRun = (): { pid: number; commit: string } | null => {
		const file = path.join(repo.root, ".git", RUN_FILE);
		return fs.existsSync(file)
			? JSON.parse(fs.readFileSync(file, "utf8"))
			: null;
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
	return { root: repo.root, commit, readRun, bash, open, started };
}

async function heard(bash: () => string, needle: string) {
	let said = "";
	await vi.waitFor(
		() => {
			said += bash();
			expect(said).toContain(needle);
		},
		{ timeout: SETTLE_MS, interval: 200 },
	);
	return said;
}

describe("the after-commit run", () => {
	it("lets the commit return first, with the synchronous steps done, and hands its notice over once", async () => {
		const repo = hookedRepo();

		const r = repo.commit();

		expect(r.status).toBe(0);
		expect(r.stderr).toContain("1 commit not pushed to origin/main.");
		await repo.started(r.sha);
		expect(repo.bash()).toBe("");
		repo.open();
		const said = await heard(repo.bash, "WARN: stub drift");
		expect(said).toContain(`After-commit report on ${r.sha.slice(0, 9)}:`);
		expect(repo.bash()).toBe("");
	}, 90_000);

	it("ends the older run when a newer commit's starts, the older saying which steps did not run", async () => {
		const repo = hookedRepo();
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
		await heard(repo.bash, `After-commit report on ${second.sha.slice(0, 9)}:`);
	}, 120_000);

	it("records a notice naming every step where the run cannot start", () => {
		const plugin = tmp("after-commit-plugin-");
		copyRequireClosure(plugin, ROOT, [
			"scripts/post-commit-dispatch.js",
			"scripts/lib/after-commit-rows.js",
		]);
		fs.rmSync(path.join(plugin, "scripts", "after-commit-run.js"), {
			force: true,
		});
		const repo = hookedRepo({ pluginRoot: plugin });

		const r = repo.commit();

		expect(r.status).toBe(0);
		const said = repo.bash();
		expect(said).toContain("could not start");
		expect(said).toContain(
			"new-shared-faults, instruction-surface, guard-registry, typecheck, user-settings-drift, code-standards did not run",
		);
		expect(repo.bash()).toBe("");
	});

	it("runs in the foreground and prints, recording nothing, for a commit with no session id", () => {
		const repo = hookedRepo({ sid: "" });
		repo.open();

		const r = repo.commit();

		expect(r.status).toBe(0);
		expect(r.stdout + r.stderr).toContain("WARN: stub drift");
		expect(repo.readRun()).toBeNull();
		expect(repo.bash()).toBe("");
	}, 90_000);
});
