// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { labelPlan } from "./adopter-skeleton.js";
import { CI_WORKFLOW } from "./ci-workflow.js";
import { bringCoreFiles, skeletonPaths } from "./core-owned-files.js";
import { defineTemplate } from "./git-fixture.ts";
import { noop } from "./noop.js";
import { SESSION_COST_TABLE } from "./session-spend.js";
import { upgrade } from "./upgrade-walk.js";

let root: string;
let pluginRoot: string;
let made: string[] = [];

const write = (base: string, rel: string, body: string) => {
	const at = path.join(base, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};
const HELPER = "scripts/browse.py";
const PLUGIN_HELPER = "#!/usr/bin/env python3\nprint('plugin')\n";
const modeOf = (rel: string) => fs.statSync(path.join(root, rel)).mode & 0o777;

beforeEach(() => {
	vi.stubEnv("WFC_MODULES", undefined);
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "core-owned-test-"));
	made.push(tmp);
	root = path.join(tmp, "adopter");
	pluginRoot = path.join(tmp, "plugin");
	write(
		pluginRoot,
		".claude-plugin/plugin.json",
		JSON.stringify({ name: "workflow-core", version: "1.0.0" }),
	);
	write(pluginRoot, HELPER, PLUGIN_HELPER);
	fs.chmodSync(path.join(pluginRoot, HELPER), 0o755);
	seedAdopter(root);
});
afterEach(() => {
	for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
	made = [];
});

function seedAdopter(at: string) {
	write(
		at,
		".claude/settings.json",
		JSON.stringify({
			enabledPlugins: { "workflow-core@wc": true },
			extraKnownMarketplaces: {
				wc: {
					source: {
						source: "url",
						url: "https://example.invalid/wc.git",
						ref: "v1.0.0",
					},
				},
			},
		}),
	);
	write(
		at,
		".claude/workflow-core.json",
		JSON.stringify({ contract: 1, founder: "A Founder", modules: [] }),
	);
}

function run(labels?: Parameters<typeof upgrade>[0]["labels"]) {
	const lines: string[] = [];
	const r = upgrade({ root, pluginRoot, out: (l) => lines.push(l), labels });
	expect(r.status).toBe(0);
	return lines;
}

describe("the helpers (#1453)", () => {
	const readHelper = () => fs.readFileSync(path.join(root, HELPER), "utf8");

	it("writes a missing helper executable, byte-identical to the plugin's", () => {
		expect(run()).toContain(`wrote   ${HELPER}`);
		expect(readHelper()).toBe(PLUGIN_HELPER);
		expect(modeOf(HELPER)).toBe(0o755);
	});

	it("rewrites a stale or locally edited helper, saying the edit is gone", () => {
		write(root, HELPER, "print('old')\n");
		expect(run()).toContain(
			`rewrote ${HELPER} — it differed from the plugin's copy, so any local edit to it is gone`,
		);
		expect(readHelper()).toBe(PLUGIN_HELPER);
	});

	it("repairs a lost exec bit and nothing else, and a current helper says nothing", () => {
		write(root, HELPER, PLUGIN_HELPER);
		fs.chmodSync(path.join(root, HELPER), 0o644);
		expect(run()).toContain(`repaired ${HELPER}'s exec bit`);
		expect(modeOf(HELPER)).toBe(0o755);
		expect(run().filter((l) => l.includes(HELPER))).toEqual([]);
	});

	it("writes nothing under a dry run, naming what it would", () => {
		const lines: string[] = [];
		upgrade({ root, pluginRoot, dryRun: true, out: (l) => lines.push(l) });
		expect(lines).toContain(`would   write ${HELPER}`);
		expect(fs.existsSync(path.join(root, HELPER))).toBe(false);
	});
});

describe("a helper takes the plugin copy's own mode (#8331)", () => {
	const Module = "scripts/lib/fail_open.py";
	const pluginModule = "import sys\n";
	beforeEach(() => {
		write(pluginRoot, Module, pluginModule);
		fs.chmodSync(path.join(pluginRoot, Module), 0o644);
	});

	it("writes an import-only module 0644 beside an executable helper 0755", () => {
		run();
		expect(modeOf(Module)).toBe(0o644);
		expect(modeOf(HELPER)).toBe(0o755);
	});

	it("takes the exec bit off a module an earlier walk marked executable", () => {
		write(root, Module, pluginModule);
		fs.chmodSync(path.join(root, Module), 0o755);
		expect(run()).toContain(`repaired ${Module}'s exec bit`);
		expect(modeOf(Module)).toBe(0o644);
	});

	it("takes only the exec bit from a plugin copy a loose umask checked out", () => {
		fs.chmodSync(path.join(pluginRoot, HELPER), 0o775);
		fs.chmodSync(path.join(pluginRoot, Module), 0o664);
		run();
		expect(modeOf(Module)).toBe(0o644);
		expect(modeOf(HELPER)).toBe(0o755);
	});

	it("says nothing of helpers already at the plugin's modes", () => {
		run();
		expect(
			run().filter((l) => l.includes(Module) || l.includes(HELPER)),
		).toEqual([]);
	});
});

describe("the core glossary and doc-map method (#5294)", () => {
	const Glossary = ".claude/workflow-core.glossary.md";
	const Method = ".claude/workflow-core.doc-map.md";
	const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

	it("writes both from the plugin root and rewrites them when the plugin's change", () => {
		write(pluginRoot, Glossary, "glossary v1\n");
		write(pluginRoot, Method, "method v1\n");
		const first = run();
		expect(first).toContain(`wrote   ${Glossary}`);
		expect(first).toContain(`wrote   ${Method}`);
		write(pluginRoot, Glossary, "glossary v2\n");
		write(pluginRoot, Method, "method v2\n");
		run();
		expect(read(Glossary)).toBe("glossary v2\n");
		expect(read(Method)).toBe("method v2\n");
		expect(run().filter((l) => l.includes(".claude/workflow-core."))).toEqual(
			[],
		);
	});

	it("leaves the adopter's own GLOSSARY.md and doc map untouched", () => {
		write(pluginRoot, Glossary, "core terms\n");
		write(pluginRoot, Method, "core method\n");
		write(root, "GLOSSARY.md", "product terms\n");
		write(root, "docs/doc-map.md", "# own map\n");
		run();
		expect(read("GLOSSARY.md")).toBe("product terms\n");
		expect(read("docs/doc-map.md")).toBe("# own map\n");
	});
});

describe("the CI workflow (#5347)", () => {
	const read = () => fs.readFileSync(path.join(root, CI_WORKFLOW), "utf8");
	const config = (ci?: object) =>
		write(
			root,
			".claude/workflow-core.json",
			JSON.stringify({ contract: 1, founder: "A Founder", modules: [], ci }),
		);

	it("writes none where the config carries no ci key", () => {
		run();
		expect(fs.existsSync(path.join(root, CI_WORKFLOW))).toBe(false);
	});

	it("runs one job on the key's runner on pushes to main alone, and rewrites it when the key changes", () => {
		config({ runner: "ubuntu-slim" });
		expect(run()).toContain(`wrote   ${CI_WORKFLOW}`);
		const body = read();
		expect(body).toMatch(/^# CORE-OWNED\./);
		expect(body).toContain("  push:\n    branches: [main]\n");
		expect(body).not.toContain("lander/");
		expect(body).toContain("runs-on: ubuntu-slim\n");
		expect(body).toContain("timeout-minutes: 15\n");
		const jobs = body.slice(body.indexOf("\njobs:\n"));
		expect(jobs.match(/^ {2}[a-z-]+:$/gm)).toEqual(["  ci:"]);
		config({ runner: "ubuntu-24.04-arm", timeoutMinutes: 40 });
		run();
		expect(read()).toContain("runs-on: ubuntu-24.04-arm\n");
		expect(read()).toContain("timeout-minutes: 40\n");
		expect(run().filter((l) => l.includes(CI_WORKFLOW))).toEqual([]);
	});

	it("removes the core's copy once the key is gone", () => {
		config({ runner: "ubuntu-slim" });
		run();
		config();
		expect(run()).toContain(
			`removed ${CI_WORKFLOW} — .claude/workflow-core.json carries no "ci" key`,
		);
		expect(fs.existsSync(path.join(root, CI_WORKFLOW))).toBe(false);
	});

	it("keeps the core's copy, naming the fault, where the key is malformed", () => {
		config({ runner: "ubuntu-slim" });
		run();
		config({ runner: "ubuntu-slimm" });
		expect(run().join("\n")).toContain(`skipped ${CI_WORKFLOW}: `);
		expect(read()).toContain("runs-on: ubuntu-slim\n");
		config({ runner: "ubuntu-slim", timeoutMinutes: 16 });
		expect(run().join("\n")).toContain("at most 15 on ubuntu-slim");
		expect(read()).toContain("timeout-minutes: 15\n");
	});

	it("leaves an adopter's own file at that path alone, key or none", () => {
		write(root, CI_WORKFLOW, "name: own\n");
		config({ runner: "ubuntu-slim" });
		expect(run().join("\n")).toContain(`skipped ${CI_WORKFLOW}`);
		config();
		run();
		expect(read()).toBe("name: own\n");
	});
});

describe("settings.json's layout (#1484)", () => {
	it("is written 2-space, and a second upgrade leaves it byte for byte", () => {
		run();
		const once = fs.readFileSync(
			path.join(root, ".claude/settings.json"),
			"utf8",
		);
		expect(once).toMatch(/^\{\n {2}"/);
		expect(once).not.toContain("\t");
		run();
		expect(
			fs.readFileSync(path.join(root, ".claude/settings.json"), "utf8"),
		).toBe(once);
	});

	it("keeps an adopter's own layout where every key is current", () => {
		run();
		const at = path.join(root, ".claude/settings.json");
		const tabbed = JSON.stringify(
			JSON.parse(fs.readFileSync(at, "utf8")),
			null,
			"\t",
		);
		fs.writeFileSync(at, tabbed);
		run();
		expect(fs.readFileSync(at, "utf8")).toBe(tabbed);
	});
});

describe("package.json's status script (#4151)", () => {
	const statusScript =
		"node scripts/lib/resolve-core.js scripts/status-report.js";
	const readManifest = () =>
		fs.readFileSync(path.join(root, "package.json"), "utf8");

	it("is added to an existing adopter's scripts, in its own layout, and a second upgrade leaves it", () => {
		write(
			root,
			"package.json",
			'{\n\t"name": "a",\n\t"scripts": {\n\t\t"test": "x"\n\t},\n\t"private": true\n}\n',
		);
		expect(run()).toContain("rewrote package.json");
		const once = readManifest();
		expect(once).toBe(
			`{\n\t"name": "a",\n\t"scripts": {\n\t\t"test": "x",\n\t\t"status": "${statusScript}"\n\t},\n\t"private": true\n}\n`,
		);
		expect(run().join("\n")).not.toContain("package.json");
		expect(readManifest()).toBe(once);
	});

	it("gives a manifest with no scripts one, and reads past a byte-order mark", () => {
		write(root, "package.json", "\uFEFF{}\n");
		run();
		expect(JSON.parse(readManifest())).toEqual({
			scripts: { status: statusScript },
		});
	});

	it("keeps a CRLF file's line ending, and gives a file with no final newline one, as npm does", () => {
		write(root, "package.json", '{\r\n  "name": "a"\r\n}');
		run();
		expect(readManifest()).toBe(
			`{\r\n  "name": "a",\r\n  "scripts": {\r\n    "status": "${statusScript}"\r\n  }\r\n}\r\n`,
		);
	});

	it("keeps an adopter's own status script, saying it prints no count line (#4190)", () => {
		const own = '{"scripts":{"status":"./mine.sh"}}';
		write(root, "package.json", own);
		const said = run().filter((l) => l.includes("package.json"));
		expect(said).toEqual([
			`kept    package.json's own status script, which prints no primitives count line — the plugin's is: ${statusScript}`,
		]);
		expect(readManifest()).toBe(own);
	});

	it("says nothing of a status script that is already the plugin's", () => {
		const current = `{"scripts":{"status":"${statusScript}"}}`;
		write(root, "package.json", current);
		expect(run().join("\n")).not.toContain("package.json");
		expect(readManifest()).toBe(current);
	});

	it("gives a repo with no package.json none", () => {
		expect(run().join("\n")).not.toContain("package.json");
		expect(fs.existsSync(path.join(root, "package.json"))).toBe(false);
	});

	it.each([
		["does not parse", "{nope"],
		["is not an object", "[]"],
		["holds scripts that are not an object", '{"scripts":[]}'],
	])("skips with a line a manifest that %s, leaving it", (_shape, body) => {
		write(root, "package.json", body);
		expect(run().join("\n")).toContain("skipped package.json's status script:");
		expect(readManifest()).toBe(body);
	});

	it("writes nothing under a dry run, naming what it would", () => {
		write(root, "package.json", "{}\n");
		const lines: string[] = [];
		upgrade({ root, pluginRoot, dryRun: true, out: (l) => lines.push(l) });
		expect(lines).toContain("would   rewrite package.json");
		expect(readManifest()).toBe("{}\n");
	});
});

describe("the core's own wfc-self self-plugin (#2440)", () => {
	it("is left out of an adopter's enabledPlugins, and the adopter's own entries stay", () => {
		const at = path.join(root, ".claude/settings.json");
		const settings = JSON.parse(fs.readFileSync(at, "utf8"));
		settings.enabledPlugins = {
			...settings.enabledPlugins,
			"wfc-self@wfc-self": true,
			"other@market": true,
		};
		fs.writeFileSync(at, JSON.stringify(settings));
		run();
		expect(JSON.parse(fs.readFileSync(at, "utf8")).enabledPlugins).toEqual({
			"workflow-core@wc": true,
			"other@market": true,
		});
	});
});

describe("the labels (#1484)", () => {
	const originRemoteAdopter = defineTemplate((at) => {
		seedAdopter(at);
		execFileSync("git", ["init", "-q", at]);
		execFileSync("git", [
			"-C",
			at,
			"remote",
			"add",
			"origin",
			"https://github.com/acme/widgets.git",
		]);
	});

	interface Label {
		name: string;
		color: string;
		description: string;
	}
	function stubGh(have: Label[] = []) {
		const calls: string[] = [];
		return {
			calls,
			gh: {
				list: (repo: string) => {
					calls.push(`list ${repo}`);
					return have;
				},
				create: (repo: string, label: Label) => {
					calls.push(`create ${repo} ${label.name}`);
				},
			},
		};
	}

	it("derives an undeclared tracker from the origin remote and syncs through it", () => {
		originRemoteAdopter.instantiate(root);
		const { calls, gh } = stubGh();
		const lines = run(gh);
		const plan = labelPlan({ modules: [], categories: {}, ciWorkflow: false });
		expect(calls[0]).toBe("list acme/widgets");
		expect(calls.filter((c) => c.startsWith("create"))).toHaveLength(
			plan.length,
		);
		expect(lines).toContain(
			`labels   acme/widgets: ${plan.length} of ${plan.length} created or updated`,
		);
	});

	it("says why it skipped where no tracker resolves", () => {
		const { calls, gh } = stubGh();
		expect(run(gh)).toContain(
			"skipped the labels — no `tracker` in .claude/workflow-core.json and no GitHub origin remote to derive one from",
		);
		expect(calls).toEqual([]);
	});

	it("creates the bare ci-red label only where the shipped CI workflow is written (#5383)", () => {
		const declare = (ci?: object) =>
			write(
				root,
				".claude/workflow-core.json",
				JSON.stringify({
					contract: 1,
					founder: "A Founder",
					modules: [],
					tracker: "acme/widgets",
					ci,
				}),
			);
		declare();
		const without = stubGh();
		run(without.gh);
		expect(without.calls).not.toContain("create acme/widgets ci-red");
		declare({ runner: "ubuntu-slim" });
		const withCi = stubGh();
		run(withCi.gh);
		expect(fs.existsSync(path.join(root, CI_WORKFLOW))).toBe(true);
		expect(withCi.calls).toContain("create acme/widgets ci-red");
	});

	it("makes one read and no create where every label is current", () => {
		write(
			root,
			".claude/workflow-core.json",
			JSON.stringify({
				contract: 1,
				founder: "A Founder",
				modules: [],
				tracker: "acme/widgets",
			}),
		);
		const plan = labelPlan({ modules: [], categories: {}, ciWorkflow: false });
		const { calls, gh } = stubGh(
			plan.map((l: Label) => ({ ...l, color: l.color.toUpperCase() })),
		);
		const lines = run(gh);
		expect(calls).toEqual(["list acme/widgets"]);
		expect(lines.filter((l) => l.startsWith("labels"))).toEqual([]);
	});
});

describe("the session cost table (#1734)", () => {
	const tableRel = SESSION_COST_TABLE;
	const scriptRel = "scripts/measure-session-cost.js";
	const ledgerRel = ".claude/tmp/markers/.pick-next/dispatched.jsonl";
	const stub = (body: string) =>
		write(pluginRoot, scriptRel, `const fs = require("node:fs");\n${body}\n`);
	const readable = JSON.stringify({
		meanUsd: 3,
		quantilesUsd: [1, 5],
		tailRemainderUsd: 2,
		landedByHours: [[1, 1]],
	});
	const stubTableWriter = (body = readable) =>
		stub(
			`fs.mkdirSync(process.env.CLAUDE_PROJECT_DIR + "/docs/data", { recursive: true });
fs.writeFileSync(process.env.CLAUDE_PROJECT_DIR + "/${tableRel}", ${JSON.stringify(body)});
console.log("n=2 mean=$3");`,
		);
	const table = () => path.join(root, tableRel);
	const command = () => `node ${path.join(pluginRoot, scriptRel)} --write`;

	it("builds a missing table from the host's ledger, naming the refresh command", () => {
		stubTableWriter();
		write(root, ledgerRel, '{"jobId":"abcdef12"}\n');
		expect(run()).toContain(
			`built   ${tableRel} (n=2 mean=$3) — refresh it with ${command()}`,
		);
		expect(fs.existsSync(table())).toBe(true);
	});

	it("leaves an existing readable table alone, saying nothing", () => {
		stubTableWriter();
		write(root, ledgerRel, '{"jobId":"abcdef12"}\n');
		write(root, tableRel, `${readable}\n`);
		expect(run().filter((l) => l.includes(tableRel))).toEqual([]);
		expect(fs.readFileSync(table(), "utf8")).toBe(`${readable}\n`);
	});

	it("rebuilds a table this version cannot read, as one an older release wrote", () => {
		stubTableWriter();
		write(root, ledgerRel, '{"jobId":"abcdef12"}\n');
		write(root, tableRel, JSON.stringify({ meanUsd: 3, quantilesUsd: [1, 5] }));
		expect(run()).toContain(
			`built   ${tableRel} (n=2 mean=$3) — refresh it with ${command()}`,
		);
	});

	it("builds nothing, and says nothing, where the host has no ledger history", () => {
		stubTableWriter();
		expect(run().filter((l) => l.includes(tableRel))).toEqual([]);
		expect(fs.existsSync(table())).toBe(false);
		expect(fs.existsSync(path.join(root, ".claude/tmp"))).toBe(false);
	});

	it("reports a build that exits 0 but leaves no readable table as failed", () => {
		stubTableWriter("{}");
		write(root, ledgerRel, '{"jobId":"abcdef12"}\n');
		expect(run()).toContain(
			`FAILED building ${tableRel}: exit 0 — build it by hand: ${command()}`,
		);
	});

	it("reports a failed build with the hand-run command, and carries on", () => {
		stub(
			'process.stderr.write("no ledger entry matched a transcript\\n"); process.exit(1);',
		);
		write(root, ledgerRel, '{"jobId":"abcdef12"}\n');
		expect(run()).toContain(
			`FAILED building ${tableRel}: no ledger entry matched a transcript — build it by hand: ${command()}`,
		);
	});

	it("writes nothing under a dry run, naming the command it would run", () => {
		stubTableWriter();
		write(root, ledgerRel, '{"jobId":"abcdef12"}\n');
		const lines: string[] = [];
		upgrade({ root, pluginRoot, dryRun: true, out: (l) => lines.push(l) });
		expect(lines).toContain(`would   build ${tableRel} (${command()})`);
		expect(fs.existsSync(table())).toBe(false);
	});
});

describe("a new entry's paths (#1540)", () => {
	const written = "scripts/new-helper.sh";
	const idle = ".github/new-core.yml";
	const buildCtx = () => ({
		root,
		pluginRoot,
		dryRun: false,
		out: noop,
		record: null,
		pin: null,
	});
	const added = [
		{
			bring: () => {
				write(root, written, "#!/bin/sh\n");
				return [written];
			},
			paths: [written],
		},
		{ bring: () => [], paths: [idle] },
	];
	const isPresent = (rel: string) => fs.existsSync(path.join(root, rel));

	it("reach the skeleton pathspec with no other edit", () => {
		expect(bringCoreFiles(buildCtx(), added)).toContain(written);
		expect(skeletonPaths(isPresent, { entries: added })).toContain(written);
	});

	it("leave out a declared path the run did not write, since a pathspec naming it fails", () => {
		bringCoreFiles(buildCtx(), added);
		expect(skeletonPaths(isPresent, { entries: added })).not.toContain(idle);
	});

	it("name no path a skeleton root already covers", () => {
		const spec = skeletonPaths(() => true);
		expect(spec.filter((p: string) => p.startsWith(".husky/"))).toEqual([]);
		expect(spec).not.toContain(".claude/settings.json");
	});

	it("refuses an entry writing a path its paths do not declare, naming both", () => {
		const entries = [{ ...added[0], paths: [] }];
		expect(() => bringCoreFiles(buildCtx(), entries)).toThrow(
			`bring wrote ${written}, which its entry's paths do not declare`,
		);
	});
});
