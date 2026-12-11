// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { seenFrom } from "./core-path-testkit.ts";
import { cutWorktree, defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { readRuleText } from "./rule-text.js";
import {
	corePath,
	docCitation,
	docPath,
	expandPastePaths,
	foldPostedText,
	resolveScriptPaths,
	scriptCommand,
	scriptPath,
} from "./script-path.js";
import { COMMAND_SHAPED, PLAIN_POINTER } from "./script-path-testkit.ts";
import { shellQuote } from "./sh-quote.mts";
import { braced } from "./shell-braced.mts";

const SH = path.join(__dirname, "script-path.sh");
const RULE_SH = path.join(__dirname, "rule-text.sh");
const SCRIPTS = path.join(__dirname, "..");
const UNSET_X = braced("X");

const temps: string[] = [];

afterEach(() => {
	for (const t of temps.splice(0))
		fs.rmSync(t, { recursive: true, force: true });
});

function install(files: string[], prefix = "script-path-"): string {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	temps.push(root);
	for (const f of files) {
		fs.mkdirSync(path.dirname(path.join(root, "scripts", f)), {
			recursive: true,
		});
		fs.writeFileSync(path.join(root, "scripts", f), "");
	}
	return root;
}

function bash(script: string, env: Record<string, string>, input = "") {
	const r = spawnSync("bash", ["-c", `source ${shellQuote(SH)}; ${script}`], {
		input,
		encoding: "utf8",
		env: { ...process.env, ...env },
	});
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return r.stdout;
}

describe("sp_shell_word", () => {
	it.each(["~/x", "a=~/x", "HEAD~1", "PATH=a:~/b"])(
		"quotes %s as its twin shellQuote does",
		(word) => {
			expect(bash(`sp_shell_word ${shellQuote(word)}`, {})).toBe(
				shellQuote(word),
			);
		},
	);
});

describe("in a source checkout", () => {
	it("names a script repo-relative", () => {
		expect(scriptPath("session-arbiter.js")).toBe("scripts/session-arbiter.js");
		expect(bash("script_path session-arbiter.js", {})).toBe(
			"scripts/session-arbiter.js",
		);
	});

	it("spells a paste line's host root and script absolute, in both twins (#643)", () => {
		const text = "cd {host-root} && node {script:write-secret.js} X";
		const want = `cd '/h o/st' && node ${path.resolve(__dirname, "..", "write-secret.js")} X`;
		expect(expandPastePaths(text, "/h o/st")).toBe(want);
		expect(bash('expand_paste_paths "/h o/st"', {}, text)).toBe(want);
	});

	it.each(["/tmp/a b/{script:x}", "/tmp/a b/{host-root}", "/tmp/a&b"])(
		"spells a host root verbatim, in both twins (#2613): %s",
		(host) => {
			const text = "cd {host-root} && node {script:y.js}";
			const want = `cd '${host}' && node ${path.join(SCRIPTS, "y.js")}`;
			expect(expandPastePaths(text, host)).toBe(want);
			expect(bash(`expand_paste_paths '${host}'`, {}, text)).toBe(want);
		},
	);

	it("cites a doc for a tracker as a repo-relative code span (#7283)", () => {
		expect(docCitation("environment.md")).toBe("`docs/environment.md`");
	});

	it("spells a command for a tracker repo-relative (#7288)", () => {
		expect(scriptCommand("peak-tripwire.js")).toBe(
			"node scripts/peak-tripwire.js",
		);
		expect(scriptCommand("peak-tripwire.js", process.env, os.tmpdir())).toBe(
			"node scripts/lib/resolve-core.js scripts/peak-tripwire.js",
		);
	});

	it("folds this checkout's own paths in posted text repo-relative (#7288)", () => {
		expect(
			foldPostedText(`node ${SCRIPTS}/peak-tripwire.js; ${SCRIPTS}/x.js`),
		).toBe("node scripts/peak-tripwire.js; scripts/x.js");
	});

	it("folds this checkout's path behind any runner repo-relative (#7474)", () => {
		expect(
			foldPostedText(`bash ${SCRIPTS}/x.sh; node --inspect ${SCRIPTS}/x.js`),
		).toBe("bash scripts/x.sh; node --inspect scripts/x.js");
	});

	it("names a doc repo-relative", () => {
		expect(docPath("agents/issue-tracker.md")).toBe(
			"docs/agents/issue-tracker.md",
		);
		expect(bash("doc_path agents/issue-tracker.md", {})).toBe(
			"docs/agents/issue-tracker.md",
		);
	});

	it("names any core file repo-relative (#2234)", () => {
		expect(corePath(".claude/skills/x/scripts/y.js")).toBe(
			".claude/skills/x/scripts/y.js",
		);
	});

	it("leaves text untouched", () => {
		const text = "run `node scripts/session-arbiter.js list`.";
		expect(resolveScriptPaths(text)).toBe(text);
		expect(bash("resolve_script_paths", {}, text)).toBe(text);
	});
});

describe("from a cwd outside or inside a source-checkout core's repo (#5584)", () => {
	const checkoutCore = defineTemplate((dir) => {
		fs.mkdirSync(path.join(dir, "scripts"));
		fs.writeFileSync(path.join(dir, "scripts", "probe.js"), "");
		fs.writeFileSync(path.join(dir, "package.json"), "{}");
		execFileSync("git", ["init", "-q"], { cwd: dir });
		execFileSync("git", ["add", "-A"], { cwd: dir });
		execFileSync(
			"git",
			["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "c"],
			{ cwd: dir },
		);
	});
	const emptyRepo = defineTemplate((dir) => {
		execFileSync("git", ["init", "-q"], { cwd: dir });
	});
	const fresh = (template: typeof emptyRepo, prefix: string) => {
		const dir = mkScratchDir(prefix);
		temps.push(dir);
		template.instantiate(dir);
		return dir;
	};
	const Script = "scripts/probe.js";

	const both = (
		cwd: string,
		root: string,
		env: Record<string, string> = {},
	) => {
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
		const js = seenFrom(cwd, () => ({
			script: scriptPath("probe.js"),
			doc: docPath("agents/issue-tracker.md"),
			text: resolveScriptPaths(`node ${Script}`),
		}));
		const twin = (command: string, input = "") =>
			spawnSync("bash", ["-c", `source ${shellQuote(SH)}; ${command}`], {
				cwd,
				input,
				encoding: "utf8",
				env: { ...process.env, WFC_SCRIPT_ROOT: root, ...env },
			}).stdout;
		const sh = {
			script: twin("script_path probe.js"),
			doc: twin("doc_path agents/issue-tracker.md"),
			text: twin("resolve_script_paths", `node ${Script}`),
		};
		expect(sh).toEqual(js);
		return js;
	};
	const buildAbsolute = (root: string) => ({
		script: `${root}/${Script}`,
		doc: `${root}/docs/agents/issue-tracker.md`,
		text: `node ${root}/${Script}`,
	});
	const relative = {
		script: Script,
		doc: "docs/agents/issue-tracker.md",
		text: `node ${Script}`,
	};

	it("names a script and a doc absolute from an adopter, in both twins", () => {
		const root = fresh(checkoutCore, "core-");
		expect(both(fresh(emptyRepo, "host-"), root)).toEqual(buildAbsolute(root));
	});

	it("names them absolute in the adopter's commit hook, which exports GIT_DIR, in both twins", () => {
		const root = fresh(checkoutCore, "core-");
		const host = fresh(emptyRepo, "host-");
		expect(both(host, root, { GIT_DIR: path.join(host, ".git") })).toEqual(
			buildAbsolute(root),
		);
	});

	it("names them repo-relative from a linked worktree of the core's repo, GIT_DIR exported or not, in both twins", () => {
		const root = fresh(checkoutCore, "core-");
		const tree = cutWorktree(root);
		expect(both(tree, root)).toEqual(relative);
		const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], {
			cwd: tree,
			encoding: "utf8",
		}).trim();
		expect(both(tree, root, { GIT_DIR: gitDir })).toEqual(relative);
	});

	it("names a script and a doc absolute from a linked worktree cut before the core root's copies landed, in both twins (#7327)", () => {
		const root = fresh(checkoutCore, "core-");
		const tree = cutWorktree(root);
		fs.rmSync(path.join(tree, Script));
		fs.mkdirSync(path.join(root, "docs", "agents"), { recursive: true });
		fs.writeFileSync(path.join(root, "docs", "agents", "issue-tracker.md"), "");
		expect(both(tree, root)).toEqual(buildAbsolute(root));
	});

	it("names them repo-relative from a subdirectory of a linked worktree that has them, in both twins (#7327)", () => {
		const root = fresh(checkoutCore, "core-");
		fs.mkdirSync(path.join(root, "docs", "agents"), { recursive: true });
		fs.writeFileSync(path.join(root, "docs", "agents", "issue-tracker.md"), "");
		execFileSync("git", ["add", "-A"], { cwd: root });
		execFileSync(
			"git",
			["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "d"],
			{ cwd: root },
		);
		const tree = cutWorktree(root);
		expect(both(path.join(tree, "scripts"), root)).toEqual(relative);
	});

	it("names them absolute from a worktree whose registration was pruned, in both twins", () => {
		const root = fresh(checkoutCore, "core-");
		const tree = cutWorktree(root);
		fs.rmSync(path.join(root, ".git", "worktrees"), {
			recursive: true,
			force: true,
		});
		expect(both(tree, root)).toEqual(buildAbsolute(root));
	});

	it("stops at the nearest .git, naming them absolute where it names no repository, in both twins", () => {
		const root = fresh(checkoutCore, "core-");
		const sub = path.join(root, "sub");
		fs.mkdirSync(sub);
		fs.writeFileSync(path.join(sub, ".git"), "not a gitdir line\n");
		expect(both(sub, root)).toEqual(buildAbsolute(root));
	});
});

describe("the bash twins' own directory", () => {
	const inLib = (script: string) =>
		spawnSync("bash", ["-c", script], { cwd: __dirname, encoding: "utf8" });

	it("stays the core root after the caller changes directory", () => {
		const r = spawnSync(
			"bash",
			[
				"-c",
				`source ${shellQuote(SH)}; cd /; sp_core_root; echo; script_path x.js`,
			],
			{ encoding: "utf8" },
		);
		expect(r.stderr).toBe("");
		const core = path.dirname(fs.realpathSync(SCRIPTS));
		expect(r.stdout).toBe(`${core}\n${core}/scripts/x.js`);
	});

	it("resolves when sourced by a bare name from its own directory", () => {
		const r = inLib("source script-path.sh; sp_core_root");
		expect(r.stderr).toBe("");
		expect(r.stdout).toBe(path.dirname(fs.realpathSync(SCRIPTS)));
	});

	it("prints a rule when rule-text.sh is run by a bare name", () => {
		const id = spawnSync(RULE_SH, ["--ids"], { encoding: "utf8" }).stdout.split(
			"\n",
		)[0];
		const r = inLib(`bash rule-text.sh ${id}`);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout.trim().length).toBeGreaterThan(0);
	});
});

describe("in a plugin install", () => {
	it("names a script under the plugin root", () => {
		const root = install(["session-arbiter.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		const want = `${root}/scripts/session-arbiter.js`;
		expect(scriptPath("session-arbiter.js")).toBe(want);
		expect(
			bash("script_path session-arbiter.js", { WFC_SCRIPT_ROOT: root }),
		).toBe(want);
	});

	it("cites a doc for a tracker by name, never by this machine's path (#7283)", () => {
		const root = install([]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(docCitation("environment.md")).toBe(
			"workflow-core's `docs/environment.md`",
		);
	});

	it("spells a command for a tracker through resolve-core.js, never this machine's path (#7288)", () => {
		const root = install(["peak-tripwire.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		const command = scriptCommand("peak-tripwire.js");
		expect(command).toBe(
			"node scripts/lib/resolve-core.js scripts/peak-tripwire.js",
		);
		expect(resolveScriptPaths(command)).toBe(command);
	});

	it("folds a quoted refusal's plugin paths to forms that outlive an upgrade (#7288)", () => {
		const root = install(["peak-tripwire.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(
			foldPostedText(
				`run node ${shellQuote(`${root}/scripts/peak-tripwire.js`)} --x; see ${root}/docs/agents/t.md.`,
			),
		).toBe(
			"run node scripts/lib/resolve-core.js scripts/peak-tripwire.js --x; see workflow-core's docs/agents/t.md.",
		);
	});

	it("folds a plugin path the refusal had to quote (#7288)", () => {
		const root = install(["a b.js"], "script-path- spaced-");
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(
			foldPostedText(`run node ${shellQuote(`${root}/scripts/a b.js`)}.`),
		).toBe("run node scripts/lib/resolve-core.js 'scripts/a b.js'.");
	});

	it("folds a plugin path only where one starts, and stops it at a code span's end (#7288)", () => {
		const root = install(["x.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(
			foldPostedText(`see \`${root}/scripts/x.js\`; /tmp${root}/scripts/x.js`),
		).toBe(`see \`workflow-core's scripts/x.js\`; /tmp${root}/scripts/x.js`);
	});

	it("cites a plugin path under hooks/ or .claude/, never a checkout's worktree (#7474)", () => {
		const root = install(["x.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(
			foldPostedText(
				`${root}/hooks/hooks.json, ${root}/.claude/skills/a/SKILL.md, ${root}/.claude/worktrees/w/x`,
			),
		).toBe(
			`workflow-core's hooks/hooks.json, workflow-core's .claude/skills/a/SKILL.md, ${root}/.claude/worktrees/w/x`,
		);
	});

	it("keeps a plugin path runnable behind bash, sh or node with flags (#7474)", () => {
		const root = install(["x.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		for (const runner of ["bash", "sh", "node --inspect"])
			expect(foldPostedText(`${runner} ${root}/scripts/x.sh`)).toBe(
				`${runner} ${root}/scripts/x.sh`,
			);
	});

	it("names a doc under the plugin root (#1010)", () => {
		const root = install([]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		const want = `${root}/docs/agents/issue-tracker.md`;
		expect(docPath("agents/issue-tracker.md")).toBe(want);
		expect(
			bash("doc_path agents/issue-tracker.md", { WFC_SCRIPT_ROOT: root }),
		).toBe(want);
	});

	it("names any core file absolute from a checkout the cwd is outside (#2234)", () => {
		const root = install([]);
		fs.writeFileSync(path.join(root, "package.json"), "{}");
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(corePath(".claude/skills/x/scripts/y.js")).toBe(
			`${root}/.claude/skills/x/scripts/y.js`,
		);
	});

	it("names any core file under the plugin root (#2234)", () => {
		const root = install([]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(corePath(".claude/skills/x/scripts/y.js")).toBe(
			`${root}/.claude/skills/x/scripts/y.js`,
		);
	});

	it("quotes a doc under a root a shell would split", () => {
		const root = install([], "doc path '");
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		const got = docPath("agents/t.md");
		expect(got.startsWith("'")).toBe(true);
		expect(bash("doc_path agents/t.md", { WFC_SCRIPT_ROOT: root })).toBe(got);
	});

	it("spells a paste line's script at the plugin root, in both twins", () => {
		const root = install(["write-secret.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		const text = "node {script:write-secret.js} X";
		const want = `node ${scriptPath("write-secret.js")} X`;
		expect(expandPastePaths(text, "/h")).toBe(want);
		expect(
			bash('expand_paste_paths "/h"', { WFC_SCRIPT_ROOT: root }, text),
		).toBe(want);
	});

	it("quotes a root a shell would split", () => {
		const root = install(["x.sh"], "script path '");
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		const got = scriptPath("x.sh");
		expect(got.startsWith("'")).toBe(true);
		expect(bash("script_path x.sh", { WFC_SCRIPT_ROOT: root })).toBe(got);
		const echoed = spawnSync("bash", ["-c", `printf %s ${got}`], {
			encoding: "utf8",
		});
		expect(echoed.stdout).toBe(`${root}/scripts/x.sh`);
	});

	const cases: [string, (root: string) => string][] = [
		["node scripts/a.js list", (r) => `node ${r}/scripts/a.js list`],
		[
			"`scripts/lib/b.sh check <name>`",
			(r) => `\`${r}/scripts/lib/b.sh check <name>\``,
		],
		["see scripts/a.js.", (r) => `see ${r}/scripts/a.js.`],
		["run ./scripts/a.js", (r) => `run ${r}/scripts/a.js`],
		[
			"an adopter's scripts/own.js stays",
			() => "an adopter's scripts/own.js stays",
		],
		["a glob scripts/guard-* stays", () => "a glob scripts/guard-* stays"],
		["a tail foo/scripts/a.js stays", () => "a tail foo/scripts/a.js stays"],
		[`${UNSET_X}scripts/a.js stays`, () => `${UNSET_X}scripts/a.js stays`],
		[
			"scripts/a.js then scripts/lib/b.sh",
			(r) => `${r}/scripts/a.js then ${r}/scripts/lib/b.sh`,
		],
		["no path at all", () => "no path at all"],
		[
			"(#6028) resolve-core.js\nscripts/a.js starts a line",
			(r) => `(#6028) resolve-core.js\n${r}/scripts/a.js starts a line`,
		],
		[
			"(#6028) run `node scripts/lib/resolve-core.js scripts/a.js --dry-run`",
			(r) =>
				`(#6028) run \`node ${r}/scripts/lib/resolve-core.js scripts/a.js --dry-run\``,
		],
	];

	it.each(cases)("resolves %j, both twins alike", (text, want) => {
		const root = install(["a.js", "lib/b.sh", "lib/resolve-core.js"]);
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(resolveScriptPaths(text)).toBe(want(root));
		expect(bash("resolve_script_paths", { WFC_SCRIPT_ROOT: root }, text)).toBe(
			want(root),
		);
	});

	const docCases: [string, (root: string) => string][] = [
		[
			'Rules: docs/agents/t.md, "Placing".',
			(r) => `Rules: ${r}/docs/agents/t.md, "Placing".`,
		],
		["read `docs/agents/t.md`.", (r) => `read \`${r}/docs/agents/t.md\`.`],
		["see docs/agents/t.md.", (r) => `see ${r}/docs/agents/t.md.`],
		[
			"a doc it lacks docs/agents/no.md stays",
			() => "a doc it lacks docs/agents/no.md stays",
		],
		["read docs/env.md §6.", (r) => `read ${r}/docs/env.md §6.`],
		[
			"the host's docs/doc-map.md stays",
			() => "the host's docs/doc-map.md stays",
		],
		[
			"a tail x/docs/agents/t.md stays",
			() => "a tail x/docs/agents/t.md stays",
		],
	];

	it.each(docCases)("resolves %j, both twins alike", (text, want) => {
		const root = install(["a.js"]);
		fs.mkdirSync(path.join(root, "docs", "agents"), { recursive: true });
		fs.writeFileSync(path.join(root, "docs", "agents", "t.md"), "");
		fs.writeFileSync(path.join(root, "docs", "env.md"), "");
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		expect(resolveScriptPaths(text)).toBe(want(root));
		expect(bash("resolve_script_paths", { WFC_SCRIPT_ROOT: root }, text)).toBe(
			want(root),
		);
	});

	it("leaves a host-owned path as written though the core ships it, both twins alike (#5598)", () => {
		const root = install(["a.js"]);
		fs.mkdirSync(path.join(root, "docs"));
		for (const f of ["doc-map.md", "doc-map-restatements.json"])
			fs.writeFileSync(path.join(root, "docs", f), "");
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		const text =
			"node scripts/a.js docs/doc-map.md, see `docs/doc-map-restatements.json`.";
		const want = `node ${root}/scripts/a.js docs/doc-map.md, see \`docs/doc-map-restatements.json\`.`;
		expect(resolveScriptPaths(text)).toBe(want);
		expect(bash("resolve_script_paths", { WFC_SCRIPT_ROOT: root }, text)).toBe(
			want,
		);
	});

	it("serves a rule fragment resolved, from both rule-text accessors", () => {
		const root = install(["issue-body.js"]);
		const rules = fs.mkdtempSync(path.join(os.tmpdir(), "script-path-rules-"));
		temps.push(rules);
		fs.writeFileSync(
			path.join(rules, "demo.txt"),
			"Route it through `node scripts/issue-body.js append`.\n",
		);
		const env = { WFC_SCRIPT_ROOT: root, WFC_RULES_DIR: rules };
		vi.stubEnv("WFC_SCRIPT_ROOT", root);
		vi.stubEnv("WFC_RULES_DIR", rules);
		const want = `Route it through \`node ${root}/scripts/issue-body.js append\`.`;
		expect(readRuleText("demo")).toBe(want);
		const r = spawnSync("bash", [RULE_SH, "demo"], {
			encoding: "utf8",
			env: { ...process.env, ...env },
		});
		expect(r.stdout).toBe(`${want}\n`);
	});
});

describe("a message line's script-path shape", () => {
	it.each([
		["node scripts/x.js list", true],
		["source scripts/lib/x.sh", true],
		["$(scripts/x.sh)", true],
		["`scripts/x.sh check <name>`", true],
		["`fault (node scripts/x.js)`", true],
		["see `scripts/x.js`", false],
		["see scripts/x.js", false],
	])("reads %j as command-shaped: %s", (line, want) => {
		expect(COMMAND_SHAPED.test(line)).toBe(want);
	});

	it.each([
		["To link: scripts/x.sh <parent> <child>", true],
		["The full rule: scripts/lib/x.sh founder-deliverable", true],
		["see `scripts/x.js` at session start", false],
		["see scripts/x.js.", false],
		["a tail foo/scripts/x.js list", false],
	])("reads %j as a plain pointer: %s", (line, want) => {
		expect(PLAIN_POINTER.test(line)).toBe(want);
	});
});
