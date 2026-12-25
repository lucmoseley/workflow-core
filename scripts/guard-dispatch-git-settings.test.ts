// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineTemplate, setIdentity } from "./lib/git-fixture.ts";
import { HOOK_PERSIST_CHARS } from "./lib/hook-limits.js";
import { SHIM_MARK } from "./lib/hook-shim.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	buildBashPayload,
	guardDirs,
	nodeGuardOutput,
} from "./lib/pretool-guard-testkit.ts";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const ROOT = path.resolve(__dirname, "..");
const ENTRY = path.join(__dirname, "guard-dispatch.js");
const INSTALL = path.join(__dirname, "install-hooks.js");
const HUSKY = path.join(ROOT, "node_modules", "husky", "bin.js");

const env = () => {
	const e: NodeJS.ProcessEnv = { ...process.env };
	delete e.HUSKY;
	return e;
};

const typeHusky = (cwd: string) =>
	keptSpawn("boundary").execFileSync(process.execPath, [HUSKY], {
		cwd,
		env: env(),
	});

const huskyRepo = defineTemplate((root) => {
	const shared = path.join(root, "shared");
	fs.mkdirSync(path.join(shared, ".husky"), { recursive: true });
	gitIn(shared, "init", "-q", "-b", "main");
	setIdentity(shared);
	fs.writeFileSync(
		path.join(shared, ".husky", "pre-commit"),
		'echo "own pre-commit" >&2\n',
	);
	gitIn(shared, "add", ".");
	gitIn(shared, "commit", "-qm", "seed");
	typeHusky(shared);
	const r = runInProcess(INSTALL, [], { cwd: shared, env: env() });
	if (r.status !== 0) throw new Error(`install-hooks.js: ${r.stderr}`);
	gitIn(shared, "worktree", "add", "-q", "--detach", path.join(root, "wt"));
});

let dir: string;
let config: string;
let shared: string;
let wt: string;

beforeEach(() => {
	({ dir, config } = guardDirs("dispatch-git-settings-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", config);
	dir = fs.realpathSync(dir);
	huskyRepo.instantiate(dir);
	shared = path.join(dir, "shared");
	wt = path.join(dir, "wt");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const callBash = ({
	project = shared,
	session = "s1",
	event = "PreToolUse",
	input = {},
	args = [],
	vars = {},
}: {
	project?: string;
	session?: string;
	event?: string;
	input?: Record<string, unknown>;
	args?: string[];
	vars?: NodeJS.ProcessEnv;
} = {}) => {
	const call = buildBashPayload("ls", session);
	return nodeGuardOutput(
		ENTRY,
		{
			hook_event_name: event,
			cwd: project,
			...call,
			tool_input: { ...call.tool_input, ...input },
		},
		{ project, config, cwd: project, env: { HUSKY: undefined, ...vars }, args },
	);
};

const readSetting = (key: string) =>
	gitTrimmedIn(
		dir,
		"config",
		"--file",
		path.join(shared, ".git", "config"),
		"--get",
		key,
	);

const commitInWorktree = () =>
	spawnSync("git", ["commit", "--allow-empty", "-m", "carry"], {
		cwd: wt,
		encoding: "utf8",
		env: env(),
	}).stderr;

const typeHuskyThenDropItsDir = () => {
	typeHusky(wt);
	fs.rmSync(path.join(wt, ".husky", "_"), { recursive: true });
};

const pin = () => path.join(shared, ".husky", "_");
const sharedFile = (...rel: string[]) => path.join(shared, ".git", ...rel);

describe("the shared repository's git settings on a Bash call (#8531)", () => {
	it("says nothing and changes no byte where every setting is right", () => {
		const before = fs.readFileSync(sharedFile("config"), "utf8");
		expect(callBash()).toBeNull();
		expect(fs.readFileSync(sharedFile("config"), "utf8")).toBe(before);
	});

	it.each([
		["the main checkout", () => shared],
		["a linked worktree", () => wt],
	])(
		"puts core.bare back to false from %s, saying what it found, then falls silent",
		(_, at) => {
			gitIn(shared, "config", "core.bare", "true");
			const out = callBash({ project: at() });
			expect(out.permissionDecision).toBeUndefined();
			expect(out.additionalContext).toContain("core.bare read true");
			expect(out.additionalContext).toContain("Put back.");
			expect(readSetting("core.bare")).toBe("false");
			expect(gitTrimmedIn(shared, "status", "--porcelain", "-uno")).toBe("");
			expect(callBash({ project: at() })).toBeNull();
		},
	);

	it("restores the pinned path a typed husky moved in a linked worktree, so the next commit there runs its hooks (#3819)", () => {
		typeHuskyThenDropItsDir();
		expect(readSetting("core.hooksPath")).toBe(".husky/_");
		expect(commitInWorktree()).not.toContain("own pre-commit");

		const out = callBash({ project: wt });
		expect(out.additionalContext).toContain('core.hooksPath read ".husky/_"');
		expect(out.additionalContext).toContain("Put back.");
		expect(readSetting("core.hooksPath")).toBe(pin());
		expect(commitInWorktree()).toContain("own pre-commit");
	});

	it("restores both settings after a program rewrote the config file itself", () => {
		const file = sharedFile("config");
		fs.writeFileSync(
			file,
			fs
				.readFileSync(file, "utf8")
				.replace("bare = false", "bare = true")
				.replace(/hooksPath = .*/, "hooksPath = /elsewhere"),
		);
		const { additionalContext } = callBash();
		expect(additionalContext).toContain("core.bare read true");
		expect(additionalContext).toContain('core.hooksPath read "/elsewhere"');
		expect(readSetting("core.bare")).toBe("false");
		expect(readSetting("core.hooksPath")).toBe(pin());
	});

	it("reports an empty main with repair-main.js as its repair, once a session, leaving it empty", () => {
		const ref = sharedFile("refs", "heads", "main");
		fs.writeFileSync(ref, "");
		const { additionalContext } = callBash();
		expect(additionalContext).toContain(`${ref} is empty`);
		expect(additionalContext).toContain("repair-main.js");
		expect(fs.readFileSync(ref, "utf8")).toBe("");
		expect(callBash()).toBeNull();
		expect(callBash({ session: "s2" }).additionalContext).toContain(
			`${ref} is empty`,
		);
	});

	it("reports a fault again where it was repaired and came back in one session", () => {
		const ref = sharedFile("refs", "heads", "main");
		const sha = fs.readFileSync(ref, "utf8");
		const breakMain = (seconds: number) => {
			fs.writeFileSync(ref, "");
			fs.utimesSync(ref, seconds, seconds);
		};
		breakMain(1);
		expect(callBash().additionalContext).toContain(`${ref} is empty`);
		fs.writeFileSync(ref, sha);
		expect(callBash()).toBeNull();
		breakMain(2);
		expect(callBash().additionalContext).toContain(`${ref} is empty`);
	});

	it("says a standing fault once, whatever else writes the config file", () => {
		fs.writeFileSync(path.join(pin(), "h"), "#!/bin/sh\n");
		gitIn(shared, "config", "core.hooksPath", ".husky/_");
		expect(callBash().additionalContext).toContain("Putting it back failed");
		gitIn(shared, "config", "branch.topic.remote", "origin");
		expect(callBash()).toBeNull();
	});

	it("restores for a session started below the repository's top", () => {
		gitIn(shared, "config", "core.bare", "true");
		const { additionalContext } = callBash({
			project: path.join(shared, ".husky"),
		});
		expect(additionalContext).toContain("Put back.");
		expect(readSetting("core.bare")).toBe("false");
	});

	it("restores where GIT_DIR names the repository in the hook's environment", () => {
		gitIn(shared, "config", "core.bare", "true");
		callBash({ vars: { GIT_DIR: sharedFile() } });
		expect(readSetting("core.bare")).toBe("false");
	});

	it("reports a HEAD off main with the switch that repairs it, leaving it", () => {
		gitIn(shared, "branch", "side");
		fs.writeFileSync(sharedFile("HEAD"), "ref: refs/heads/side\n");
		const { additionalContext } = callBash();
		expect(additionalContext).toContain('HEAD reads "ref: refs/heads/side"');
		expect(additionalContext).toContain(`git -C ${shared} switch main`);
		expect(fs.readFileSync(sharedFile("HEAD"), "utf8")).toBe(
			"ref: refs/heads/side\n",
		);
	});

	it("leads another guard's own context on the same call", () => {
		gitIn(shared, "config", "core.bare", "true");
		const { additionalContext } = callBash({
			input: { run_in_background: true },
		});
		expect(additionalContext).toMatch(
			/core\.bare read true[^\n]*\n\n[\s\S]*background/i,
		);
	});

	it("counts its own words against the hook context cap the other guards share", () => {
		// guess, #8531: room for the message around it
		const long = "x".repeat(HOOK_PERSIST_CHARS - 1000);
		fs.writeFileSync(sharedFile("HEAD"), `${long}\n`);
		const { additionalContext } = callBash({
			input: { run_in_background: true },
		});
		expect(additionalContext).toContain(long);
		expect(additionalContext.length).toBeLessThanOrEqual(HOOK_PERSIST_CHARS);
	});

	it("waits for the next PreToolUse: neither a PostToolUse nor an --only run restores", () => {
		gitIn(shared, "config", "core.bare", "true");
		callBash({ event: "PostToolUse" });
		callBash({ args: ["--only", "guard-bg-job"] });
		expect(readSetting("core.bare")).toBe("true");
	});

	it("restores an adopter's .husky path a typed husky moved in a linked worktree, so the next commit there runs its hooks (#8561)", () => {
		fs.rmSync(pin(), { recursive: true });
		gitIn(shared, "config", "--remove-section", "merge.registry-anchors");
		gitIn(shared, "config", "core.hooksPath", ".husky");
		for (const tree of [shared, wt]) {
			const hook = path.join(tree, ".husky", "pre-commit");
			fs.writeFileSync(
				hook,
				`#!/usr/bin/env sh\n${SHIM_MARK}\necho "own pre-commit" >&2\n`,
			);
			fs.chmodSync(hook, 0o755);
		}
		expect(commitInWorktree()).toContain("own pre-commit");
		typeHuskyThenDropItsDir();
		expect(readSetting("core.hooksPath")).toBe(".husky/_");
		expect(commitInWorktree()).not.toContain("own pre-commit");

		const out = callBash({ project: wt });
		expect(out.additionalContext).toContain('core.hooksPath read ".husky/_"');
		expect(out.additionalContext).toContain("Put back.");
		expect(readSetting("core.hooksPath")).toBe(".husky");
		expect(commitInWorktree()).toContain("own pre-commit");
	});

	it("keeps an adopter's relative .husky path", () => {
		gitIn(shared, "config", "core.hooksPath", ".husky");
		expect(callBash()).toBeNull();
		expect(readSetting("core.hooksPath")).toBe(".husky");
	});
});
