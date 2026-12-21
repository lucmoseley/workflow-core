// @vitest-environment node
// full-sweep-only: #1886

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isUnder } from "./is-under.mts";
import { keptSpawn } from "./kept-spawn.js";
import { isLeftBehind, LEFT_BEHIND } from "./left-behind.js";
import { buildTree, isShipped } from "./plugin-tree.js";
import {
	coreTreeDir,
	readFiles,
	renderCoreTree,
	tmp,
} from "./plugin-tree-testkit.ts";
import { buildCitableLineTest } from "./qualify-citations.js";
import { escapeRe } from "./regex-group.mts";
import { runInProcess } from "./run-in-process.js";
import { isCollectedTestOrConftest, stripProgramExt } from "./test-kind.mts";

const CORE = path.resolve(__dirname, "../..");

renderCoreTree();

const TS_OR_SKIPPED_DIR = /\.c?tsx?$|^(fixtures|__pycache__|node_modules)$/;
const isBuildFiltered = (rel: string) =>
	rel.split("/").some((s) => TS_OR_SKIPPED_DIR.test(s)) ||
	isCollectedTestOrConftest(path.basename(rel));
const isUnshippedScript = (root: string, rel: string) =>
	!isShipped(root, rel) && !isBuildFiltered(rel);

const readLeftBehindReferences = (root: string, out: string) => {
	const scripts = path.join(root, "scripts");
	const behind = fs
		.readdirSync(scripts)
		.map((n) => `scripts/${n}`)
		.concat(
			fs.existsSync(path.join(scripts, "lib"))
				? fs
						.readdirSync(path.join(scripts, "lib"))
						.map((n) => `scripts/lib/${n}`)
				: [],
		)
		.filter((rel) => isUnshippedScript(root, rel))
		.map((rel) => ({
			rel,
			pattern: new RegExp(
				`(?<![\\w-])${escapeRe(
					stripProgramExt(path.basename(rel)).replace(/\.py$/, ""),
				)}(?![\\w-])`,
			),
		}));
	return readFiles(out)
		.filter((f) =>
			/^(scripts|\.husky|\.claude\/skills|docs\/agents)\/|^hooks\/hooks\.json$/.test(
				f,
			),
		)
		.flatMap((f) => {
			const isComment =
				/^(scripts|\.husky)\//.test(f) && !f.endsWith(".md")
					? buildCitableLineTest(f)
					: null;
			return fs
				.readFileSync(path.join(out, f), "utf8")
				.split("\n")
				.flatMap((line, i) =>
					isComment?.(line)
						? []
						: behind
								.filter((b) => b.pattern.test(line))
								.map((b) => `${f}:${i + 1} -> ${b.rel}`),
				);
		});
};

describe("the core-only class (#440)", () => {
	const namedNotRun = [
		"scripts/check-release-pin.js -> scripts/release-plugin.js",
		"scripts/check-release-lag.js -> scripts/lib/release-tags.js",
		"scripts/stale-ticket-run.js -> scripts/lib/release-tags.js",
		"scripts/lib/release-lag.js -> scripts/release-plugin.js",
		"scripts/report-release-due.js -> scripts/lib/release-tags.js",
		"scripts/report-release-due.js -> scripts/release-plugin.js",
		"scripts/lib/shipped-tickets.js -> scripts/lib/release-tags.js",
		"docs/agents/adopter-upgrade.md -> scripts/release-contains.js",
		"scripts/lib/gate-check.js -> scripts/release-contains.js",
		"scripts/check-code-standards.js -> scripts/lib/plugin-tree.js",
		"scripts/check-adopter-boundary.js -> scripts/lib/plugin-tree.js",
		"scripts/lib/write-scan.js -> scripts/lib/plugin-tree.js",
		"docs/agents/triage-labels.md -> scripts/release-plugin.js",
		...[...LEFT_BEHIND]
			.filter((rel) => isUnder(rel, ["scripts"]))
			.map((rel) => `scripts/lib/left-behind.js -> ${rel}`),
	];

	it("ships nothing that names a left-behind script, bar the pairs excused", () => {
		const found = readLeftBehindReferences(CORE, coreTreeDir);
		const pair = (ref: string) => ref.replace(/:\d+ -> /, " -> ");
		expect(found.filter((ref) => !namedNotRun.includes(pair(ref)))).toEqual([]);
		expect(
			namedNotRun.filter((p) => !found.some((ref) => pair(ref) === p)),
		).toEqual([]);
	});

	it("loads a shipped script excused for naming a left-behind one, reaching its adopter skip (#5630)", () => {
		const adopter = path.join(tmp, "adopter");
		fs.mkdirSync(adopter);
		const run = runInProcess(
			path.join(coreTreeDir, "scripts", "report-release-due.js"),
			[],
			{ env: { ...process.env, WFC_REPO_ROOT: adopter } },
		);
		expect(run.stderr).toContain("SKIP: not workflow-core itself");
		expect(run.status).toBe(0);
	});

	it("loads the shipped shipped-tickets.js, reading no release in an adopter (#5758)", () => {
		const adopter = path.join(tmp, "adopter");
		fs.mkdirSync(path.join(adopter, ".git"), { recursive: true });
		const run = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				"process.stdout.write(JSON.stringify(require(process.argv[1]).readShipped(process.argv[2])))",
				path.join(coreTreeDir, "scripts", "lib", "shipped-tickets.js"),
				adopter,
			],
			{ encoding: "utf8" },
		);
		expect(run.stderr).toBe("");
		expect(run.stdout).toBe("null");
	});

	it("finds a left-behind script wired into a shipped hook, skill or doc", () => {
		const root = path.join(tmp, "src");
		const tree: Record<string, string> = {
			"self-plugin/hooks/hooks.json": JSON.stringify({ hooks: {} }),
			"scripts/measure-x.js": "",
			"scripts/measure-dir/scan.py": "",
			"scripts/guard.sh":
				"# re-derive with scripts/measure-x.js\nnode scripts/measure-x.js\n",
			"scripts/g.js": "// measure-dir\nrequire('./measure-x');\n",
			".claude/skills/s/SKILL.md": "Run `scripts/measure-dir/scan.py`.\n",
			"docs/agents/a.md": "Gated by `release-plugin.js`.\n",
			"scripts/templates/T.md": "Run scripts/measure-x.js.\n",
			"scripts/release-plugin.js": "",
		};
		for (const [rel, body] of Object.entries(tree)) {
			fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
			fs.writeFileSync(path.join(root, rel), body);
		}
		const out = path.join(tmp, "out");
		buildTree(root, out);
		expect(readFiles(out)).not.toContain("scripts/measure-x.js");
		expect(readLeftBehindReferences(root, out)).toEqual([
			".claude/skills/s/SKILL.md:1 -> scripts/measure-dir",
			"docs/agents/a.md:1 -> scripts/release-plugin.js",
			"scripts/g.js:2 -> scripts/measure-x.js",
			"scripts/guard.sh:2 -> scripts/measure-x.js",
			"scripts/templates/T.md:1 -> scripts/measure-x.js",
		]);
	});

	it("leaves behind a class member by path, directories included, and ships one KEPT", () => {
		const shipped = (rel: string) => isShipped(CORE, rel);
		expect(shipped("scripts/measure-burn")).toBe(false);
		expect(shipped("scripts/measure-burn/scan_burn.py")).toBe(false);
		expect(shipped("scripts/measure_model_switch_cache.py")).toBe(false);
		expect(shipped("scripts/lib/plugin-tree.js")).toBe(false);
		expect(shipped("scripts/measure-turn-band.js")).toBe(true);
		expect(shipped("scripts/measure-session-cost.js")).toBe(true);
		expect(shipped("scripts/lib/measure-x.js")).toBe(true);
		expect(shipped("scripts/session-arbiter.js")).toBe(true);
	});

	it("ships left-behind.js, whose isLeftBehind agrees with the build on every script (#6010)", () => {
		const shipped = new Set(readFiles(coreTreeDir));
		const judged = readFiles(path.join(CORE, "scripts"))
			.map((f) => `scripts/${f.split(path.sep).join("/")}`)
			.filter((rel) => !isBuildFiltered(rel));
		expect(judged).toContain("scripts/measure-turn-band.js");
		expect(judged).toContain("scripts/release-plugin.js");
		expect(
			judged.filter((rel) => isLeftBehind(rel) === shipped.has(rel)),
		).toEqual([]);

		const run = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`const path = require("node:path");
				const { resolveCore } = require(process.argv[1]);
				const { isLeftBehind } = require(path.join(resolveCore(), "scripts/lib/left-behind.js"));
				process.stdout.write(JSON.stringify(["scripts/measure-turn-band.js", "scripts/release-plugin.js"].map(isLeftBehind)));`,
				path.join(coreTreeDir, "scripts/lib/resolve-core.js"),
			],
			{
				encoding: "utf8",
				env: { ...process.env, WORKFLOW_CORE_DIR: coreTreeDir },
			},
		);
		expect(run.stderr).toBe("");
		expect(run.stdout).toBe("[false,true]");
	});
});
