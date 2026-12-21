// @vitest-environment node
// full-sweep-only: #1886

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	coreTreeDir,
	HOST_CONTRACT,
	PLUGIN_ROOT,
	readFiles,
	renderCoreTree,
} from "./plugin-tree-testkit.ts";
import { qualifyCitations } from "./qualify-citations.js";
import { isCollectedTestOrConftest } from "./test-kind.mts";

const CORE = path.resolve(__dirname, "../..");
const REPO_RELATIVE_SCRIPT = /(?<![\w./$}-])(?:\.\/)?scripts\/[\w*.-]/;
const REPO_RELATIVE_SKILL_SCRIPT =
	/(?<![\w./$}-])\.claude\/skills\/[^\s/`]+\/scripts\//;
const LIVENESS_MODULE = ".claude/skills/wfc-liveness/hooks/register.tsx";
const LIVENESS_CONTRACT = ".claude/skills/wfc-liveness/types/index.d.ts";
const DELIVERY_CONTRACT = ".claude/skills/wfc-delivery/types/index.d.ts";
const VITEST_LOADED = [
	"scripts/vitest-pass-reporter.ts",
	"scripts/vitest-inflight-reporter.ts",
	"scripts/vitest-tree-watch.ts",
];
const ENTRY = "hooks/register.ts";
const SHIPPED_MOD_TS = [
	".claude/skills/wfc-delivery/hooks/register.ts",
	LIVENESS_MODULE,
	LIVENESS_CONTRACT,
	DELIVERY_CONTRACT,
];

renderCoreTree();

describe("the tree rendered from the core", () => {
	it("ships what runs, .mts programs included, with no npm or test file and no .ts but what vitest or the engine loads", () => {
		const out = coreTreeDir;
		const shipped = readFiles(out);

		const notices = ".claude/skills/THIRD-PARTY-NOTICES.md";
		expect(fs.readFileSync(path.join(out, notices), "utf8")).toBe(
			fs.readFileSync(path.join(CORE, notices), "utf8"),
		);

		expect(shipped).toContain(".claude-plugin/plugin.json");
		expect(shipped).toContain(".claude-plugin/marketplace.json");
		expect(shipped).toContain(".claude/output-styles/core-voice.md");
		expect(shipped).toContain(".claude/skills/pick-next/SKILL.md");
		expect(shipped).toContain(".claude/skills/card-close/SKILL.md");
		expect(shipped).toContain("scripts/session-arbiter.js");
		expect(shipped).toContain("ruff.toml");
		const notes = shipped.filter((f) => f.startsWith("docs/practice/"));
		expect(notes).toContain("docs/practice/ci-and-repo-quality-gates.md");
		for (const note of notes)
			expect(fs.readFileSync(path.join(out, note), "utf8"), note).not.toContain(
				"## In workflow-core",
			);
		expect(
			notes.some((note) =>
				fs
					.readFileSync(path.join(CORE, note), "utf8")
					.includes("\n## In workflow-core\n"),
			),
			"no core note carries the section the render drops",
		).toBe(true);
		expect(shipped).not.toContain("package.json");
		expect(
			JSON.parse(fs.readFileSync(path.join(out, "engines.json"), "utf8")),
		).toEqual({
			engines: JSON.parse(
				fs.readFileSync(path.join(CORE, "package.json"), "utf8"),
			).engines,
		});
		expect(shipped).toContain("scripts/check-workflow-permissions.js");
		expect(shipped).toContain("scripts/check-skill-frontmatter.js");
		expect(shipped).toContain("scripts/lib/host-package.js");
		expect(shipped).not.toContain("scripts/release-plugin.js");
		expect(shipped).not.toContain("scripts/measure-burn/scan_burn.py");
		expect(
			fs.existsSync(
				path.join(CORE, ".claude/skills/new-repo/scripts/new-repo.js"),
			),
		).toBe(true);
		expect(
			shipped.filter((f) => f.startsWith(".claude/skills/new-repo/")),
		).toEqual([]);
		expect(shipped).toContain("scripts/measure-turn-band.js");
		expect(shipped).toContain("scripts/measure-session-cost.js");
		expect(shipped).toContain("scripts/check-jsdoc-any.mts");
		expect(
			shipped.filter(
				(f) =>
					isCollectedTestOrConftest(f) || /\.tsx?$|(^|\/)fixtures\//.test(f),
			),
		).toEqual(
			[...VITEST_LOADED, ...SHIPPED_MOD_TS, ENTRY, HOST_CONTRACT].sort(),
		);

		expect(fs.readFileSync(path.join(out, "hooks/hooks.json"), "utf8")).toBe(
			fs.readFileSync(path.join(CORE, "hooks/hooks.json"), "utf8"),
		);
		expect(fs.existsSync(path.join(CORE, "self-plugin"))).toBe(true);
		expect(shipped.filter((f) => f.startsWith("self-plugin/"))).toEqual([]);
		const manifest = JSON.parse(
			fs.readFileSync(path.join(out, "hooks/hooks.json"), "utf8"),
		);
		expect(Object.keys(manifest)).toEqual(["description", "hooks", "modules"]);
		expect(manifest.modules).toEqual(["./register.ts"]);
		expect(fs.readFileSync(path.join(out, ENTRY), "utf8")).toBe(
			qualifyCitations(fs.readFileSync(path.join(CORE, ENTRY), "utf8"), ENTRY),
		);

		const scripts = shipped.filter((f) => f.startsWith("scripts/"));
		// measured 59 shipped scripts, #4
		expect(scripts.length).toBeGreaterThanOrEqual(59);
		const readExpected = (f: string) => {
			const source = fs.readFileSync(path.join(CORE, f));
			const text = source.toString("utf8");
			const qualified = qualifyCitations(text, f);
			return qualified === text ? source : Buffer.from(qualified);
		};
		expect(
			scripts.filter(
				(f) => !fs.readFileSync(path.join(out, f)).equals(readExpected(f)),
			),
		).toEqual([]);

		const bodies = shipped.filter((f) => /^\.claude\/skills\/.*\.md$/.test(f));
		expect(bodies).toContain(".claude/skills/pick-next/SKILL.md");
		const repoRelative = bodies.flatMap((f) =>
			fs
				.readFileSync(path.join(out, f), "utf8")
				.split("\n")
				.filter(
					(line) =>
						REPO_RELATIVE_SCRIPT.test(line) ||
						REPO_RELATIVE_SKILL_SCRIPT.test(line),
				)
				.map((line) => `${f}: ${line}`),
		);
		expect(repoRelative).toEqual([]);
	});

	it("ships every agent definition and lists each in the manifest", () => {
		const out = coreTreeDir;
		const agents = fs
			.readdirSync(path.join(CORE, ".claude/agents"))
			.filter((f) => f.endsWith(".md"))
			.map((f) => `./.claude/agents/${f}`);
		expect(agents).toContain("./.claude/agents/code-reviewer.md");
		const manifest = JSON.parse(
			fs.readFileSync(path.join(out, ".claude-plugin/plugin.json"), "utf8"),
		);
		expect([...manifest.agents].sort()).toEqual(agents.sort());
		for (const rel of agents) {
			expect(fs.existsSync(path.join(out, rel)), rel).toBe(true);
		}
	});

	it("ships the architecture-scan wrapper beside the vendored skill, every step heading it names still there", () => {
		const out = coreTreeDir;
		const read = (rel: string) =>
			fs.readFileSync(
				path.join(out, ".claude/skills", rel, "SKILL.md"),
				"utf8",
			);
		const wrapper = read("architecture-scan");
		const vendored = read("improve-codebase-architecture").split("\n");

		const named = [
			...new Set([...wrapper.matchAll(/`(### [^`]+)`/g)].map((m) => m[1])),
		];
		expect(named).toEqual([
			"### 1. Explore",
			"### 2. Present candidates as an HTML report",
			"### 3. Grilling loop",
		]);
		expect(named.filter((h) => !vendored.includes(h))).toEqual([]);
	});

	it("ships the mods' modules, and one contract composing their state under workflow-core (#3251)", () => {
		const out = coreTreeDir;
		const shipped = readFiles(out);

		expect(shipped).toEqual(expect.arrayContaining(SHIPPED_MOD_TS));
		expect(
			shipped.filter((f) => /\/tests\/|\/types\/claude-code\//.test(f)),
		).toEqual([]);
		for (const mod of ["wfc-delivery", "wfc-liveness"]) {
			expect(shipped).not.toContain(`.claude/skills/${mod}/tsconfig.json`);
			expect(shipped).not.toContain(`.claude/skills/${mod}/hooks/hooks.json`);
		}

		const module = fs.readFileSync(path.join(out, LIVENESS_MODULE), "utf8");
		expect(module).toContain('plugin: "workflow-core", key: "records"');
		expect(module).toContain('plugin: "workflow-core", key: "rows"');
		expect(module).not.toContain('plugin: "wfc-liveness"');
		expect(module).toContain('const modName = "wfc-liveness";');

		const contract = fs.readFileSync(path.join(out, HOST_CONTRACT), "utf8");
		expect(contract).toMatch(
			/interface PluginState \{\s*"workflow-core": \{[\s\S]*isTurnRunning: boolean;\s*records: [^;]+;\s*rows: [^;]+;\s*\};\s*\}/,
		);
		expect(contract).toContain("export interface LivenessRecord {");
		expect(contract).not.toContain('"wfc-liveness"');
		expect(contract).not.toContain('"wfc-delivery"');
		for (const rel of [LIVENESS_CONTRACT, DELIVERY_CONTRACT])
			expect(fs.readFileSync(path.join(out, rel), "utf8")).not.toContain(
				"PluginState",
			);
		expect(contract.trimEnd()).toMatch(
			/declare module "claude-code" \{[\s\S]*\}$/,
		);
		expect(contract).not.toMatch(/export \{\s*\}/);

		expect(fs.readFileSync(path.join(CORE, LIVENESS_MODULE), "utf8")).toContain(
			'plugin: "wfc-liveness"',
		);
		expect(
			fs.readFileSync(path.join(CORE, LIVENESS_CONTRACT), "utf8"),
		).toContain('"wfc-liveness": {');

		const manifest = JSON.parse(
			fs.readFileSync(path.join(out, ".claude-plugin/plugin.json"), "utf8"),
		);
		expect(manifest.types).toBe(`./${HOST_CONTRACT}`);
	});

	it("keeps the repo's own skill bodies repo-relative", () => {
		const body = fs.readFileSync(
			path.join(CORE, ".claude/skills/pick-next/SKILL.md"),
			"utf8",
		);
		expect(body).toMatch(REPO_RELATIVE_SCRIPT);
		expect(body).not.toContain(PLUGIN_ROOT);
	});

	it("ships the output style with its script paths untouched", () => {
		const out = coreTreeDir;
		const shipped = fs.readFileSync(
			path.join(out, ".claude/output-styles/core-voice.md"),
			"utf8",
		);
		const source = fs.readFileSync(
			path.join(CORE, ".claude/output-styles/core-voice.md"),
			"utf8",
		);
		expect(shipped).toBe(qualifyCitations(source, "core-voice.md"));
		expect(shipped).not.toContain(PLUGIN_ROOT);
	});

	const privateKinds: [RegExp, string][] = [
		[/\bProfile \d+\b/, 'Chrome "Profile 1"'],
		[/profile-directory/, '--profile-directory="Default"'],
		[/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/, "someone.travel@gmail.com"],
		[
			/(?:~|\$HOME|\/home\/[^/\s]+)\/\.claude\d*\b/,
			"CLAUDE_CONFIG_DIR=~/.claude3",
		],
	];

	it("ships the browser-ladder skill free of this machine's profile, addresses and config dirs", () => {
		const out = coreTreeDir;
		const skill = path.join(out, ".claude/skills/browser-ladder");
		expect(fs.existsSync(path.join(skill, "SKILL.md"))).toBe(true);
		for (const rel of readFiles(skill)) {
			const body = fs.readFileSync(path.join(skill, rel), "utf8");
			for (const [re] of privateKinds) {
				expect(body, `${rel} ${re}`).not.toMatch(re);
			}
		}
	});

	it("catches each private kind the browser-ladder scan looks for", () => {
		for (const [re, sample] of privateKinds) expect(sample).toMatch(re);
	});
});
