import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { withoutGitRedirects } from "./git-local-env.js";
import { keptSpawn } from "./kept-spawn.js";
import { armed } from "./precommit-arm.js";
import { registerTempCleanup } from "./precommit-gate-harness.js";
import { coreCall, HOOK_BOUND_LIB, ROOT } from "./precommit-gate-testkit.ts";
import { GATES } from "./precommit-gates.js";
import { isDead } from "./process-fixture.ts";
import { stripNodeExt } from "./test-kind.mts";
import { waitUntil } from "./wait-for.ts";

// code-edges loads: ./precommit-arm.js
// code-edges loads: ./precommit-gates.js

export const temps = registerTempCleanup();

export const LINE = `${coreCall("node --max-semi-space-size=4", "scripts/precommit-dispatch.js")} "$@" || exit "$?"`;

const CHECK_LIB = JSON.stringify(path.join(ROOT, "scripts", "lib", "check.js"));

const STUB_HEAD = {
	cjs: `const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runCheck } = require(${CHECK_LIB});
const id = path.basename(__filename, ".js");
`,
	esm: `import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { runCheck } from ${CHECK_LIB};
const id = path.basename(import.meta.filename, ".mts");
`,
};

const STUB_TAIL = {
	cjs: `module.exports = { SPEC, PROGRAM };
if (require.main === module) runCheck(SPEC);
`,
	esm: `export { SPEC, PROGRAM };
if (import.meta.main) runCheck(SPEC);
`,
};

const STUB_BODY = `const act = (process.env.STUB_ACT ?? "").split(",").find((a) => a.startsWith(id + ":"))?.split(":")[1];
if (!process.env.WFC_CHECK_SIDE) fs.appendFileSync(process.env.STUB_LOG, id + "\\n");
if (act === "throw") throw new Error(id + " will not load");
if (act === "signal") process.kill(process.pid, "SIGTERM");
const actAlike = (cwd) => {
	if (act === "crash") process.kill(process.pid, "SIGKILL");
	if (act === "speak") fs.writeSync(2, "WARN said straight out\\n" + id + " alone\\n");
	if (act === "scratch") {
		const scratch = path.join(cwd, "scratch-" + id);
		fs.mkdirSync(scratch);
		try {
			spawnSync("sh", [
				"-c",
				'echo "$1" >> "$2"; exec sleep 30',
				"sh",
				String(process.pid),
				path.join(cwd, "ready"),
			]);
		} finally {
			fs.rmSync(scratch, { recursive: true });
		}
	}
};
const SPEC = {
	name: id,
	usage: id,
	flags: ${JSON.stringify([...new Set(GATES.flatMap((g) => g.args.filter((a) => a.startsWith("--") && a !== "--against" && a !== "--index")))])},
	against: { profile: "jsonl-reads", materialise: "tree" },
	run(ctx) {
		if (!process.env.WFC_CHECK_SIDE) actAlike(process.cwd());
		if (act === "broken") ctx.broken(id + " is broken");
		if (act === "fail" && fs.existsSync(path.join(ctx.value("--root") ?? ".", "red")))
			ctx.fail("STUB", id + " fault");
		return { okLine: id + " ok" };
	},
};
const PROGRAM = ({ cwd }) => {
	if (act === "never") return new Promise(() => {});
	if (act === "hang") {
		process.kill(process.pid, "SIGTERM");
		return new Promise(() => {
			setInterval(() => {}, 1000);
			setTimeout(() => process.kill(process.pid, "SIGTERM"), 100);
		});
	}
	if (act === "stuck") {
		setInterval(() => {}, 1000);
		fs.appendFileSync(path.join(cwd, "ready"), process.pid + "\\n");
		return new Promise(() => {});
	}
	actAlike(cwd);
	if (act === "broken") return { exit: 2, stdout: "", stderr: id + " is broken\\n" };
	if (act === "fail" && fs.existsSync(path.join(cwd, "red")))
		return { exit: 1, stdout: "", stderr: id + " fault\\n" };
	return { exit: 0, stdout: "", stderr: "" };
};
`;

const buildStub = (script: string) => {
	const kind = script.endsWith(".mts") ? "esm" : "cjs";
	return STUB_HEAD[kind] + STUB_BODY + STUB_TAIL[kind];
};

export const gateId = (script: string) => stripNodeExt(path.basename(script));

const baseRepo = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd: dir,
			env: withoutGitRedirects(process.env),
		});
	git("init", "-q", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(dir, "seed.txt"), "seed\n");
	git("add", "--", "seed.txt");
	git("commit", "-qm", "seed");
	const core = path.join(dir, ".stub-core");
	for (const g of GATES) {
		fs.mkdirSync(path.dirname(path.join(core, g.script)), { recursive: true });
		fs.writeFileSync(path.join(core, g.script), buildStub(g.script));
	}
	fs.writeFileSync(
		path.join(dir, ".git", "info", "exclude"),
		".stub-core/\nload.log\nready\nscratch-*/\n",
	);
});

export function fixture(staged: Record<string, string>) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "precommit-dispatch-"));
	temps.push(root);
	baseRepo.instantiate(root);
	const core = path.join(root, ".stub-core");
	for (const [rel, body] of Object.entries(staged)) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), body);
		spawnSync("git", ["add", "--", rel], { cwd: root });
	}
	return { root, core };
}

interface HookOpts {
	args?: string[];
	act?: string;
	pluginRoot?: string;
	config?: object;
	env?: Record<string, string>;
}

export function hookCall(staged: Record<string, string>, opts: HookOpts) {
	const { root, core } = fixture(staged);
	if (opts.config) {
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify(opts.config),
		);
	}
	const log = path.join(root, "load.log");
	const { WFC_ALWAYS_LOADED: _pool, ...inherited } = process.env;
	return {
		root,
		log,
		args: [
			"-ec",
			`${HOOK_BOUND_LIB}\n${LINE}`,
			"pre-commit",
			...(opts.args ?? ["--gates=all"]),
		],
		options: {
			cwd: root,
			env: {
				...(opts.config ? inherited : process.env),
				GITHUB_ACTIONS: "",
				WFC_PLUGIN_ROOT: opts.pluginRoot ?? ROOT,
				WFC_SCRIPT_ROOT: core,
				CLAUDE_PROJECT_DIR: root,
				STUB_ACT: opts.act ?? "",
				STUB_LOG: log,
				...opts.env,
			},
		},
	};
}

export function left(root: string, log: string) {
	const scratch = fs.readdirSync(root).filter((n) => n.startsWith("scratch-"));
	const loaded = fs.existsSync(log)
		? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
		: [];
	return { loaded, scratch };
}

export function hook(staged: Record<string, string>, opts: HookOpts = {}) {
	const { root, log, args, options } = hookCall(staged, opts);
	const r = spawnSync("sh", args, { ...options, encoding: "utf8" });
	return {
		code: r.status,
		out: r.stdout,
		err: r.stderr,
		...left(root, log),
	};
}

const DISPATCHER = path.join(ROOT, "scripts", "precommit-dispatch.js");

export const SCRIPT = { "scripts/a.js": "x\n" };

export async function hookSignalled(
	act: string,
	signals: NodeJS.Signals[],
	{ args, bare = false }: { args?: string[]; bare?: boolean } = {},
) {
	const call = hookCall(SCRIPT, { act, args });
	const { root, log, options } = call;
	const how = {
		...options,
		detached: true,
		stdio: ["ignore", "ignore", "pipe"] as ["ignore", "ignore", "pipe"],
	};
	const sh = bare
		? keptSpawn("signal").spawn(
				process.execPath,
				[DISPATCHER, ...(args ?? [])],
				how,
			)
		: keptSpawn("signal").spawn("sh", call.args, how);
	let err = "";
	sh.stderr.on("data", (d) => {
		err += d;
	});
	const closed = new Promise((resolve) => sh.stderr.on("close", resolve));
	const ended = new Promise<{ code: number | null; signal: string | null }>(
		(resolve) => sh.on("exit", (code, sig) => resolve({ code, signal: sig })),
	);
	const ready = path.join(root, "ready");
	const judging = await waitUntil("the row to be running", () => {
		const pid = fs.readFileSync(ready, "utf8");
		const running = pid.split("\n").filter(Boolean).map(Number);
		expect(running).toHaveLength(act.split(",").length);
		return running;
	});
	const signalSaid = () =>
		waitUntil("the signal to be said", () =>
			expect(err).toContain("a signal arrived while"),
		);
	for (const [i, signal] of signals.entries()) {
		if (i > 0) await signalSaid();
		process.kill((bare ? 1 : -1) * (sh.pid ?? 0), signal);
	}
	const shell = await ended;
	await waitUntil("every row's process to die", () =>
		expect(judging.filter((pid) => !isDead(pid))).toEqual([]),
	);
	await closed;
	return { shell, err, ...left(root, log) };
}

export const armedBy = (p: string, sets: string[]) =>
	GATES.filter(
		(g) =>
			sets.includes(g.lander) &&
			armed(g.arm, [{ path: p, status: "A" }], [], () => true),
	).map((g) => gateId(g.script));

export const ALL = armedBy("scripts/a.js", ["every", "merge", "batch", "none"]);
