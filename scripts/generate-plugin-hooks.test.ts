// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MARKER_WRITER, SELF_PLUGIN_HOOKS } from "./lib/core-hooks.js";
import { CANARY_MAIN_SCRIPTS, MAIN_SCRIPTS } from "./lib/core-hooks-testkit.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import { guardDirs, isDenyCapableIn } from "./lib/deny-capable.js";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { guardKey } from "./lib/guard-fires.js";
import { renderAt } from "./lib/plugin-hooks-render.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "generate-plugin-hooks.js");
const CORE = path.resolve(__dirname, "..");
const BARE_PLUGIN_ROOT = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
const PLUGIN_ROOT = `"${BARE_PLUGIN_ROOT}"`;
const COMPILE_CACHE = [
	'export NODE_COMPILE_CACHE="$',
	"{NODE_COMPILE_CACHE:-$",
	'{XDG_CACHE_HOME:-$HOME/.cache}/node-compile-cache}"; ',
].join("");

const run = (root: string, ...args: string[]) =>
	runInProcess(SCRIPT, args, {
		cwd: root,
		env: { ...process.env, CLAUDE_PROJECT_DIR: root },
	});

interface Hook {
	type: string;
	command?: string;
	args?: string[];
	timeout?: number;
	onFailure?: string;
}
type Hooks = Record<string, Array<{ matcher?: string; hooks: Hook[] }>>;

const flat = (hooks: Hooks) =>
	Object.entries(hooks).flatMap(([event, groups]) =>
		groups.flatMap((group) => group.hooks.map((hook) => ({ event, hook }))),
	);

const isWriter = (hook: Hook) =>
	hook.command?.includes(`/scripts/${MARKER_WRITER}`) ?? false;

describe("the committed plugin hook manifest", () => {
	it("is the current render of self-plugin/hooks/hooks.json", () => {
		const r = run(CORE, "--check");
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("names the committed entry module under modules, beside hooks", () => {
		const manifest = JSON.parse(
			fs.readFileSync(path.join(CORE, "hooks/hooks.json"), "utf8"),
		);
		expect(Object.keys(manifest)).toEqual(["description", "hooks", "modules"]);
		expect(manifest.modules).toEqual(["./register.ts"]);
		expect(fs.existsSync(path.join(CORE, "hooks/register.ts"))).toBe(true);
	});

	it("differs from the self-plugin file only in the scripts/ prefix, entry for entry, its marker writer left out", () => {
		const hooksOf = (text: string): Hooks => JSON.parse(text).hooks;
		const source = flat(
			hooksOf(
				fs.readFileSync(
					path.join(CORE, "self-plugin/hooks/hooks.json"),
					"utf8",
				),
			),
		).filter(({ hook }) => !isWriter(hook));
		const manifest = flat(
			hooksOf(fs.readFileSync(path.join(CORE, "hooks/hooks.json"), "utf8")),
		);
		expect(manifest.map(({ event }) => event)).toEqual(
			source.map(({ event }) => event),
		);
		const pairs = source.map(({ hook }, i) => ({
			hook,
			shipped: manifest[i].hook,
		}));
		expect(pairs.length).toBeGreaterThan(0);
		for (const { hook, shipped } of pairs) {
			expect(shipped.command?.startsWith(COMPILE_CACHE)).toBe(true);
			expect(shipped.command?.slice(COMPILE_CACHE.length)).toMatch(
				/^[^$]*"\$\{CLAUDE_PLUGIN_ROOT\}"\/scripts\//,
			);
			const script = shipped.command?.match(/\/scripts\/([^\s"]+)/)?.[1] ?? "";
			expect(fs.existsSync(path.join(CORE, "scripts", script))).toBe(true);
			expect({ ...shipped, command: undefined }).toEqual({
				...hook,
				command: undefined,
			});
		}
	});
});

describe("the shipped manifest's onFailure", () => {
	const isDenyCapable = isDenyCapableIn(guardDirs(CORE, CORE));
	const hooks = flat(
		JSON.parse(fs.readFileSync(path.join(CORE, "hooks/hooks.json"), "utf8"))
			.hooks,
	).map(({ event, hook }) => ({
		event,
		hook,
		guard: guardKey(hook.command ?? "", hook.args).split(" ")[0],
	}));

	it("is block on every PreToolUse hook whose script can refuse", () => {
		const capable = hooks.filter(
			({ event, guard }) => event === "PreToolUse" && isDenyCapable(guard),
		);
		expect(capable.length).toBeGreaterThan(0);
		expect(capable.filter(({ hook }) => hook.onFailure !== "block")).toEqual(
			[],
		);
		expect(
			hooks.find(
				({ event, guard }) =>
					event === "PreToolUse" && guard === "guard-dispatch.js",
			)?.hook.onFailure,
		).toBe("block");
	});

	it("is absent from every other hook", () => {
		const rest = hooks.filter(
			({ event, guard }) => event !== "PreToolUse" || !isDenyCapable(guard),
		);
		expect(rest.length).toBeGreaterThan(0);
		expect(rest.filter(({ hook }) => "onFailure" in hook)).toEqual([]);
	});
});

describe("the compile-cache export (#6244)", () => {
	it("opens every command in the self-plugin manifest", () => {
		const commands = flat(
			JSON.parse(
				fs.readFileSync(
					path.join(CORE, "self-plugin/hooks/hooks.json"),
					"utf8",
				),
			).hooks,
		)
			.map(({ hook }) => hook.command)
			.filter((c): c is string => c !== undefined);
		expect(commands.length).toBeGreaterThan(0);
		expect(commands.filter((c) => !c.startsWith(COMPILE_CACHE))).toEqual([]);
	});

	const readCacheSeen = (env: NodeJS.ProcessEnv) =>
		execFileSync(
			"sh",
			["-c", `${COMPILE_CACHE}node -p process.env.NODE_COMPILE_CACHE`],
			{ env, encoding: "utf8" },
		).trim();

	it("hands a node it starts a cache under XDG_CACHE_HOME, else HOME, where none is set", () => {
		const { NODE_COMPILE_CACHE: _, XDG_CACHE_HOME: __, ...env } = process.env;
		expect(readCacheSeen({ ...env, XDG_CACHE_HOME: "/fixture-xdg" })).toBe(
			"/fixture-xdg/node-compile-cache",
		);
		expect(readCacheSeen({ ...env, HOME: "/fixture-home" })).toBe(
			"/fixture-home/.cache/node-compile-cache",
		);
	});

	it("keeps a cache the caller already set", () => {
		expect(
			readCacheSeen({ ...process.env, NODE_COMPILE_CACHE: "/fixture-cache" }),
		).toBe("/fixture-cache");
	});
});

describe("renderAt", () => {
	let root: string;
	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-hooks-unit-"));
		fs.mkdirSync(path.dirname(path.join(root, SELF_PLUGIN_HOOKS)), {
			recursive: true,
		});
	});
	afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

	const render = (source: unknown) => {
		fs.writeFileSync(
			path.join(root, SELF_PLUGIN_HOOKS),
			JSON.stringify(source),
		);
		return JSON.parse(renderAt(root)).hooks;
	};
	const shipped = (hook: Hook): string | undefined =>
		render({ hooks: { Stop: [{ hooks: [hook] }] } }).Stop[0].hooks[0].command;

	it("rewrites both main-checkout spellings to the quoted plugin root", () => {
		expect(shipped({ type: "command", command: `${MAIN_SCRIPTS}a.sh` })).toBe(
			`${PLUGIN_ROOT}/scripts/a.sh`,
		);
		expect(
			shipped({
				type: "command",
				command: `node ${CANARY_MAIN_SCRIPTS}b.js --x`,
			}),
		).toBe(`node ${PLUGIN_ROOT}/scripts/b.js --x`);
	});

	it.each([
		['x --root "$CLAUDE_PROJECT_DIR"'],
		[`"${BARE_PLUGIN_ROOT}"/../docs/a.md`],
		[`${BARE_PLUGIN_ROOT}/../scripts/c.sh`],
	])(
		"refuses a main-checkout use it cannot read as a scripts/ prefix: %s",
		(command) => {
			expect(() => shipped({ type: "command", command })).toThrow(
				/names the main checkout other than as its scripts\/ prefix/,
			);
		},
	);

	it("refuses an exec-form hook, whose quoted plugin root no shell strips (#4701)", () => {
		expect(() =>
			shipped({ type: "command", command: `${MAIN_SCRIPTS}a.sh`, args: ["x"] }),
		).toThrow(/carries args/);
	});

	it("refuses a source with no hooks", () => {
		expect(() => render({})).toThrow(/no hooks/);
	});

	describe("the self-plugin's marker writer", () => {
		const buildWriter = (prefix: string): Hook => ({
			type: "command",
			command: `bash ${prefix}${MARKER_WRITER}`,
		});
		const guard: Hook = {
			type: "command",
			command: `${MAIN_SCRIPTS}guard.sh`,
		};
		const buildShippedGuard = () => ({
			...guard,
			command: `${PLUGIN_ROOT}/scripts/guard.sh`,
		});

		it.each([[MAIN_SCRIPTS], [CANARY_MAIN_SCRIPTS]])(
			"is left out of the adopters' render, spelt %s",
			(spelling) => {
				expect(
					render({
						hooks: {
							SessionStart: [{ hooks: [buildWriter(spelling), guard] }],
							Stop: [{ hooks: [guard] }],
						},
					}),
				).toEqual({
					SessionStart: [{ hooks: [buildShippedGuard()] }],
					Stop: [{ hooks: [buildShippedGuard()] }],
				});
			},
		);

		it("takes its emptied matcher group and event with it, and leaves a group empty in the source", () => {
			expect(
				render({
					hooks: {
						SessionStart: [
							{ matcher: "startup", hooks: [buildWriter(MAIN_SCRIPTS)] },
						],
						Stop: [{ hooks: [guard] }, { matcher: "x", hooks: [] }],
					},
				}),
			).toEqual({
				Stop: [{ hooks: [buildShippedGuard()] }, { matcher: "x", hooks: [] }],
			});
		});

		it("is matched by its own script name only, not a longer one sharing its stem", () => {
			const stem = MARKER_WRITER.replace(/\.sh$/, "");
			const neighbour: Hook = {
				type: "command",
				command: `${MAIN_SCRIPTS}${stem}-sweep.sh`,
			};
			expect(shipped(neighbour)).toBe(
				`${PLUGIN_ROOT}/scripts/${stem}-sweep.sh`,
			);
		});
	});
});

describe("the plugin and marketplace manifests", () => {
	it("pin the marketplace ref to the tag the plugin version names", () => {
		const read = (f: string) =>
			JSON.parse(fs.readFileSync(path.join(CORE, f), "utf8"));
		const { version } = read(".claude-plugin/plugin.json");
		const [entry] = read(".claude-plugin/marketplace.json").plugins;
		expect(version).toMatch(/^\d+\.\d+\.\d+$/);
		expect(entry.source.ref).toBe(`v${version}`);
	});
});

describe("a render in a fixture repo", () => {
	const emptyRepo = defineTemplate(emptyRepoTemplate);
	let dir: string;
	beforeEach(() => {
		dir = emptyRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "plugin-hooks-")),
		);
		fs.mkdirSync(path.join(dir, "self-plugin/hooks"), { recursive: true });
		fs.mkdirSync(path.join(dir, "scripts"));
		fs.mkdirSync(path.join(dir, ".claude-plugin"));
		fs.writeFileSync(
			path.join(dir, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: "fixture", version: "1.0.0" }),
		);
		fs.writeFileSync(
			path.join(dir, "scripts", "guard.sh"),
			"#!/bin/sh\nexit 0\n",
		);
		fs.writeFileSync(
			path.join(dir, SELF_PLUGIN_HOOKS),
			JSON.stringify({
				hooks: {
					SessionStart: [
						{
							hooks: [
								{
									type: "command",
									command: `${MAIN_SCRIPTS}${MARKER_WRITER}`,
								},
							],
						},
					],
					Stop: [
						{
							hooks: [
								{
									type: "command",
									command: `${MAIN_SCRIPTS}guard.sh`,
								},
							],
						},
					],
				},
			}),
		);
	});
	afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

	const readStopCommand = (file: string) =>
		JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")).hooks.Stop[0]
			.hooks[0].command;
	const stage = () => execFileSync("git", ["-C", dir, "add", "-A"]);
	const check = () => {
		stage();
		return run(dir, "--check");
	};
	const regenerate = () =>
		`run node ${coreFile("scripts/generate-plugin-hooks.js")}`;

	const readTree = () =>
		fs
			.readdirSync(dir, { recursive: true, withFileTypes: true })
			.filter(
				(e) =>
					e.isFile() &&
					path.relative(dir, e.parentPath).split(path.sep)[0] !== ".git",
			)
			.map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
			.sort();

	it("writes hooks/hooks.json and touches no script", () => {
		const before = fs.readFileSync(
			path.join(dir, "scripts", "guard.sh"),
			"utf8",
		);
		expect(run(dir).status).toBe(0);
		expect(readTree()).toEqual([
			".claude-plugin/plugin.json",
			"hooks/hooks.json",
			"scripts/guard.sh",
			SELF_PLUGIN_HOOKS,
		]);
		expect(fs.readFileSync(path.join(dir, "scripts", "guard.sh"), "utf8")).toBe(
			before,
		);
	});

	it("writes a linked worktree's own tree and leaves the main checkout clean (#4438)", () => {
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
		stage();
		git(
			"-c",
			"user.email=t@example.com",
			"-c",
			"user.name=t",
			"commit",
			"-qm",
			"base",
		);
		const linked = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-hooks-wt-"));
		try {
			const tree = path.join(linked, "tree");
			git("worktree", "add", "-q", "--detach", tree);
			const r = runInProcess(SCRIPT, [], {
				cwd: tree,
				env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
			});
			expect(r.status).toBe(0);
			expect(fs.existsSync(path.join(tree, "hooks/hooks.json"))).toBe(true);
			expect(git("status", "--porcelain")).toBe("");
		} finally {
			fs.rmSync(linked, { recursive: true, force: true });
		}
	});

	it("names the entry module under modules only where the repo carries one", () => {
		const readModules = () =>
			JSON.parse(fs.readFileSync(path.join(dir, "hooks/hooks.json"), "utf8"))
				.modules;
		expect(run(dir).status).toBe(0);
		expect(readModules()).toBeUndefined();
		fs.writeFileSync(path.join(dir, "hooks/register.ts"), "");
		expect(run(dir).status).toBe(0);
		expect(readModules()).toEqual(["./register.ts"]);
	});

	it("SKIPs where the repo ships no plugin to render from", () => {
		fs.rmSync(path.join(dir, ".claude-plugin"), { recursive: true });
		const r = run(dir);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("SKIP: this repo ships no plugin");
		expect(readTree()).not.toContain("hooks/hooks.json");
		const checked = check();
		expect(checked.status).toBe(0);
		expect(checked.stderr).toContain("SKIP: this repo ships no plugin");
	});

	it("renders the self-plugin file, its marker writer left out", () => {
		expect(run(dir).status).toBe(0);
		const { description, hooks } = JSON.parse(
			fs.readFileSync(path.join(dir, "hooks/hooks.json"), "utf8"),
		);
		expect(description).toContain(SELF_PLUGIN_HOOKS);
		expect(hooks).toEqual({
			Stop: [
				{
					hooks: [
						{
							type: "command",
							command: `${COMPILE_CACHE}${PLUGIN_ROOT}/scripts/guard.sh`,
						},
					],
				},
			],
		});
	});

	it("refuses with exit 2 a self-plugin command naming the main checkout off the scripts/ prefix", () => {
		fs.writeFileSync(
			path.join(dir, SELF_PLUGIN_HOOKS),
			JSON.stringify({
				hooks: {
					Stop: [
						{
							hooks: [
								{ type: "command", command: 'x --root "$CLAUDE_PROJECT_DIR"' },
							],
						},
					],
				},
			}),
		);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/^generate-plugin-hooks: .*names the main checkout other than as its scripts\/ prefix/,
		);
		expect(readTree()).not.toContain("hooks/hooks.json");
	});

	it("--check exits 1 on a stale manifest, naming the command to regenerate it, and 2 on an unreadable self-plugin file", () => {
		const stale = check();
		expect(stale.status).toBe(1);
		expect(stale.stderr).toContain("hooks/hooks.json is stale");
		expect(stale.stderr).toContain(regenerate());
		fs.writeFileSync(path.join(dir, SELF_PLUGIN_HOOKS), "{");
		const broken = check();
		expect(broken.status).toBe(2);
		expect(broken.stderr).toMatch(/^generate-plugin-hooks: .*JSON/);
	});

	it("--check exits 2 where there is no index to read", () => {
		fs.rmSync(path.join(dir, ".git"), { recursive: true });
		const r = run(dir, "--check");
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/^generate-plugin-hooks: git .* failed/);
	});

	it("--check passes over a stale hooks/hooks.json left unstaged, and refuses one staged (#2901)", () => {
		expect(run(dir).status).toBe(0);
		stage();
		fs.writeFileSync(path.join(dir, "hooks/hooks.json"), "{}\n");
		expect(run(dir, "--check").status).toBe(0);
		const staged = check();
		expect(staged.status).toBe(1);
		expect(staged.stderr).toContain("hooks/hooks.json is stale");
		expect(staged.stderr).toContain(
			"then stage hooks/hooks.json and self-plugin/hooks/hooks.json",
		);
	});

	it("--check judges a pathspec commit's private index, not the shared one (#2901)", () => {
		expect(run(dir).status).toBe(0);
		const git = (env: NodeJS.ProcessEnv, ...args: string[]) =>
			execFileSync("git", ["-C", dir, ...args], { env });
		git(process.env, "add", "-A");
		git(
			process.env,
			"-c",
			"user.email=t@example.com",
			"-c",
			"user.name=t",
			"commit",
			"-qm",
			"base",
		);
		fs.writeFileSync(path.join(dir, "hooks/hooks.json"), "{}\n");
		git(process.env, "add", "-A");
		fs.writeFileSync(path.join(dir, "notes.md"), "n\n");
		const index = path.join(dir, ".git", "private-index");
		const privateEnv = { ...process.env, GIT_INDEX_FILE: index };
		git(privateEnv, "read-tree", "HEAD");
		git(privateEnv, "add", "notes.md");
		const r = runInProcess(SCRIPT, ["--check"], {
			cwd: dir,
			env: { ...privateEnv, CLAUDE_PROJECT_DIR: dir },
		});
		expect(r.status).toBe(0);
		expect(check().status).toBe(1);
	});

	it("--check exits 1 naming a hook that lacks the compile-cache export, and a run writes it into the self-plugin file and the render", () => {
		const r = check();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"self-plugin/hooks/hooks.json: guard.sh on Stop lacks the NODE_COMPILE_CACHE export",
		);
		expect(r.stderr).toContain(regenerate());
		expect(run(dir).status).toBe(0);
		expect(readStopCommand(SELF_PLUGIN_HOOKS)).toBe(
			`${COMPILE_CACHE}${MAIN_SCRIPTS}guard.sh`,
		);
		expect(readStopCommand("hooks/hooks.json")).toBe(
			`${COMPILE_CACHE}${PLUGIN_ROOT}/scripts/guard.sh`,
		);
		expect(check().status).toBe(0);
	});

	it("replaces an older compile-cache export rather than stacking a second", () => {
		const source = path.join(dir, SELF_PLUGIN_HOOKS);
		fs.writeFileSync(
			source,
			JSON.stringify({
				hooks: {
					Stop: [
						{
							hooks: [
								{
									type: "command",
									command: `export NODE_COMPILE_CACHE="/old"; ${MAIN_SCRIPTS}guard.sh`,
								},
							],
						},
					],
				},
			}),
		);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"guard.sh on Stop has a stale NODE_COMPILE_CACHE export",
		);
		expect(run(dir).status).toBe(0);
		expect(readStopCommand(SELF_PLUGIN_HOOKS)).toBe(
			`${COMPILE_CACHE}${MAIN_SCRIPTS}guard.sh`,
		);
	});

	describe("onFailure on a guard that can refuse", () => {
		const source = (hook: Hook) =>
			fs.writeFileSync(
				path.join(dir, SELF_PLUGIN_HOOKS),
				`${JSON.stringify({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [hook] }] } }, null, "\t")}\n`,
			);
		const readSourceHook = (): Hook =>
			JSON.parse(fs.readFileSync(path.join(dir, SELF_PLUGIN_HOOKS), "utf8"))
				.hooks.PreToolUse[0].hooks[0];
		beforeEach(() => {
			fs.writeFileSync(
				path.join(dir, "scripts", "deny.sh"),
				'#!/bin/sh\necho \'{"permissionDecision":"deny"}\'\n',
			);
			expect(run(dir).status).toBe(0);
		});

		it("--check exits 1 naming a deny-capable PreToolUse guard that lacks it", () => {
			source({
				type: "command",
				command: `${MAIN_SCRIPTS}deny.sh`,
			});
			const r = check();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				'self-plugin/hooks/hooks.json: deny.sh on PreToolUse Bash lacks onFailure "block"',
			);
			expect(r.stderr).toContain(regenerate());
		});

		it("--check exits 1 naming a guard that cannot refuse but carries it", () => {
			source({
				type: "command",
				command: `${MAIN_SCRIPTS}guard.sh`,
				onFailure: "block",
			});
			const r = check();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				'guard.sh on PreToolUse Bash carries onFailure "block"',
			);
			expect(r.stderr).toContain(regenerate());
		});

		it("--check judges a guard by its staged copy, not its disk copy (#2901)", () => {
			source({
				type: "command",
				command: `${MAIN_SCRIPTS}guard.sh`,
			});
			expect(run(dir).status).toBe(0);
			stage();
			fs.writeFileSync(
				path.join(dir, "scripts", "guard.sh"),
				'#!/bin/sh\necho \'{"permissionDecision":"deny"}\'\n',
			);
			expect(run(dir, "--check").status).toBe(0);
			const staged = check();
			expect(staged.status).toBe(1);
			expect(staged.stderr).toContain(
				'guard.sh on PreToolUse Bash lacks onFailure "block"',
			);
		});

		it("a run writes it into the self-plugin file and the render, after which --check passes", () => {
			source({
				type: "command",
				command: `${MAIN_SCRIPTS}deny.sh`,
			});
			expect(run(dir).status).toBe(0);
			expect(readSourceHook().onFailure).toBe("block");
			const shipped = JSON.parse(
				fs.readFileSync(path.join(dir, "hooks/hooks.json"), "utf8"),
			).hooks.PreToolUse[0].hooks[0];
			expect(shipped.onFailure).toBe("block");
			expect(check().status).toBe(0);
		});
	});
});
