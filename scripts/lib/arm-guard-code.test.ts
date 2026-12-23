// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sandboxEnv } from "./arm-claude.js";
import { guardCodeRefusal } from "./arm-guard-code.mts";
import {
	buildBashPayload,
	readHookLines,
	spawnGuard,
} from "./pretool-guard-testkit.ts";
import { gitIn } from "./repo-tree-testkit.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

const ROOT = path.resolve(__dirname, "..", "..");
const BUILDER = path.join(ROOT, "scripts", "build-arm-sandbox.js");
const REMOVED = "guard-npm-install";
const HOOK =
	readHookLines(
		"self-plugin/hooks/hooks.json",
		"scripts/guard-dispatch.js",
	)[0] ?? "";
// measured, 16.4 s for the file at load 19, #8481
const TREE_BUILD_MS = 60_000;
const HARNESS = [
	"scripts",
	"self-plugin",
	".claude/settings.json",
	".claude/workflow-core.json",
	"docs/agents/rules",
	"package.json",
	":(exclude)*.test.ts",
];

let tmp: string;
let home: string;
const at = (...p: string[]) => path.join(tmp, ...p);

function removeGuard(source: string) {
	const file = path.join(source, "scripts/lib/guard-cores.json");
	const cores: Record<string, { name: string }[]> = JSON.parse(
		fs.readFileSync(file, "utf8"),
	);
	const kept = Object.fromEntries(
		Object.entries(cores).map(([group, rows]) => [
			group,
			rows.filter((r) => r.name !== REMOVED),
		]),
	);
	fs.writeFileSync(file, JSON.stringify(kept));
}

const MACHINE_DENY = "the machine's own guard code ran";

function writeMachineGuardCode() {
	const code = path.join(home, ".claude", ".guard-code", "live");
	fs.mkdirSync(path.join(code, "scripts"), { recursive: true });
	fs.writeFileSync(
		path.join(code, "scripts", "guard-dispatch.js"),
		`process.stdout.write(${JSON.stringify(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: MACHINE_DENY } }))});`,
	);
	fs.symlinkSync(code, path.join(home, ".claude", ".guard-code.current"));
	fs.writeFileSync(
		path.join(home, ".claude", ".guard-code.log"),
		"adopted live\n",
	);
}

const readMachine = () => {
	const dir = path.join(home, ".claude");
	return {
		link: fs.readlinkSync(path.join(dir, ".guard-code.current")),
		log: fs.readFileSync(path.join(dir, ".guard-code.log"), "utf8"),
		beside: fs.readdirSync(dir).filter((n) => n.startsWith(".guard-code")),
		held: fs.readdirSync(path.join(dir, ".guard-code")),
	};
};

function build(arm: string, rev: string) {
	const r = runInProcess(
		BUILDER,
		["task", "--repo", at("source"), "--at", rev, "--to", at(arm)],
		{ cwd: ROOT, env: { ...process.env, HOME: home } },
	);
	if (r.status !== 0) throw new Error(r.stderr);
}

beforeAll(() => {
	tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "arm-guards-")));
	home = at("home");
	writeMachineGuardCode();
	const source = at("source");
	const git = (...args: string[]) => gitIn(source, ...args);
	const harness = at("harness.tar");
	gitIn(ROOT, "archive", "-o", harness, "HEAD", "--", ...HARNESS);
	fs.mkdirSync(source);
	execFileSync("tar", ["-xf", harness, "-C", source]);
	git("init", "-q", "-b", "main", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	git("add", "--", ".");
	git("commit", "-qm", "the harness");
	git("tag", "kept");
	removeGuard(source);
	git("commit", "-qam", "remove one guard");
	git("tag", "removed");
}, TREE_BUILD_MS);
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const PAYLOAD = {
	...buildBashPayload("npm install left-pad"),
	hook_event_name: "PreToolUse",
	session_id: "arm-guards",
};

const sendVia = {
	"the launched session's environment": (sandbox: string) => ({
		command: HOOK,
		env: sandboxEnv(sandbox, { HOME: home }),
	}),
	"sandbox.env": (sandbox: string) => ({
		command: `. ${shellQuote(path.join(sandbox, "sandbox.env"))}; ${HOOK}`,
		env: {},
	}),
};

function send(sandbox: string, route: keyof typeof sendVia): string {
	const repo = path.join(sandbox, "repo");
	const { command, env } = sendVia[route](sandbox);
	const r = spawnGuard("/bin/bash", PAYLOAD, {
		project: repo,
		config: at("config"),
		cwd: repo,
		args: ["-c", command],
		env: {
			WFC_GUARD_CODE_DIR: undefined,
			HOME: home,
			CLAUDE_PLUGIN_ROOT: path.join(repo, "self-plugin"),
			...env,
		},
	});
	expect(r.status, r.stderr).toBe(0);
	return r.stdout;
}

describe("two arms, one with a guard removed (#8481)", () => {
	it(
		"refuses the call in the arm that kept the guard, stays silent in the other, and leaves the machine's guard code alone",
		() => {
			const before = readMachine();
			build("with", "kept");
			build("without", "removed");
			for (const route of Object.keys(sendVia) as (keyof typeof sendVia)[]) {
				const kept = send(at("with"), route);
				expect(JSON.parse(kept).hookSpecificOutput, route).toMatchObject({
					permissionDecision: "deny",
				});
				expect(kept).not.toContain(MACHINE_DENY);
				expect(send(at("without"), route), route).toBe("");
			}
			expect(readMachine()).toEqual(before);
		},
		TREE_BUILD_MS,
	);
});

describe("the refusal before launch", () => {
	const sandboxWith = (name: string, command: string) => {
		const sandbox = at(name);
		const repo = path.join(sandbox, "repo");
		fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(repo, ".claude", "settings.json"),
			JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ command }] }] } }),
		);
		return { sandbox, repo };
	};

	it("names the machine's path where the revision's hooks take no guard-code folder from the environment", () => {
		const arm = sandboxWith(
			"hard-wired",
			'node "$CLAUDE_PROJECT_DIR"/scripts/run-pinned-guards.js "$HOME"/.claude/.guard-code.current/scripts/guard-dispatch.js',
		);
		const why = guardCodeRefusal({
			...arm,
			env: { HOME: home, ...sandboxEnv(arm.sandbox, { HOME: home }) },
		});
		expect(why).toContain("outside the sandbox");
		expect(why).toContain(
			path.join(home, ".claude", ".guard-code", "live", "scripts"),
		);
	});

	it("names the missing entry where the sandbox holds no guard code", () => {
		const arm = sandboxWith("unpinned", HOOK);
		expect(
			guardCodeRefusal({
				...arm,
				env: { HOME: home, ...sandboxEnv(arm.sandbox, { HOME: home }) },
			}),
		).toContain(
			path.join(
				arm.sandbox,
				"guard-code.current",
				"scripts",
				"guard-dispatch.js",
			),
		);
	});

	it("passes a revision whose hooks run no pinned guard code", () => {
		const arm = sandboxWith("no-guards", "true");
		expect(guardCodeRefusal({ ...arm, env: { HOME: home } })).toBeNull();
	});
});
