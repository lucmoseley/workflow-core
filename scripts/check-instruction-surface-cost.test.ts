// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertPin, callCost } from "./lib/call-cost-harness.js";
import {
	defineTemplate,
	identityRepoTemplate,
	mkScratchDir,
} from "./lib/git-fixture.ts";
import { gitIn, writeIn } from "./lib/repo-tree-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "check-instruction-surface.js");
const GUARD = "scripts/guard-one.sh";
const POOL_TEXT = "x".repeat(1000);
const ENV = { ...process.env, GITHUB_ACTIONS: "" };

const PAYLOAD_PROGRAM = "scripts/print-name.js";

const buildAnchored =
	(payloads?: unknown[], guard = GUARD) =>
	(at: string) => {
		writeIn(at, "CLAUDE.md", POOL_TEXT);
		writeIn(at, ".claude/settings.json", "{}");
		writeIn(at, GUARD, "#!/bin/sh\necho rule one\n");
		writeIn(at, "package.json", '{ "name": "one" }\n');
		writeIn(
			at,
			PAYLOAD_PROGRAM,
			'const fs = require("node:fs");\nconst path = require("node:path");\nprocess.stdout.write(JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")).name);\n',
		);
		writeIn(
			at,
			"scripts/instruction-surface-anchors.json",
			JSON.stringify({
				poolFiles: { "CLAUDE.md": POOL_TEXT.length },
				poolRules: { total: 1 },
				hooks: { total: 0, byEvent: {} },
				hookCommands: {},
				skills: { distinct: 0, own: 0, vendored: 0, disabled: 0 },
				guards: { [guard]: { digest: "", verdict: "at need", payloads } },
			}),
		);
		identityRepoTemplate(at);
		gitIn(at, "add", "-A");
		gitIn(at, "commit", "-q", "-m", "fixture");
		const r = runInProcess(
			SCRIPT,
			["--root", at, "--rebaseline", "--no-claim"],
			{
				env: ENV,
			},
		);
		if (r.status !== 0)
			throw new Error(`rebaseline failed:\n${r.stdout}${r.stderr}`);
		gitIn(at, "commit", "-qam", "anchor");
	};

const CORE = "scripts/lib/says.js";
const LIB = "scripts/lib/said.js";

const anchored = defineTemplate({
	printsItself: (at) => {
		writeIn(at, LIB, 'module.exports = { said: "one" };\n');
		writeIn(
			at,
			CORE,
			'const { said } = require("./said.js");\nprocess.stdout.write(said);\n',
		);
		buildAnchored(
			[{ name: "said", argv: ["node", CORE], stdin: "" }],
			CORE,
		)(at);
	},
	bare: buildAnchored(),
	payloads: buildAnchored([
		{ name: "named", argv: ["node", PAYLOAD_PROGRAM], stdin: "" },
	]),
});

let dir: string;
let config: string;

beforeEach(() => {
	dir = mkScratchDir("instr-surface-cost-");
	config = mkScratchDir("instr-surface-cost-config-");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
	fs.rmSync(config, { recursive: true, force: true });
});

const commitAndMeasure = (rel: string, body: string) => {
	writeIn(dir, rel, body);
	gitIn(dir, "commit", "-qam", "change");
	return callCost(SCRIPT, ["--touched-by", "HEAD"], {
		cwd: dir,
		env: { ...ENV, CLAUDE_CONFIG_DIR: config },
		allowStderr: true,
	});
};

const START_UP = [...new Array(3).fill("git -C"), "git rev-parse"];

const EACH_SIDE = ["git -C", "git -C", "node lib/spawn-all.js"];

const NEW_SIDE_TWICE_KEPT_ONCE = new Array(3).fill(EACH_SIDE).flat();

const EACH_SIDE_TWICE = new Array(4).fill(EACH_SIDE).flat();

describe("check-instruction-surface.js --touched-by's per-commit cost (#6526)", () => {
	it("keeps a commit that reaches no measured guard within its load pin, and starts these", () => {
		anchored.instantiate(dir, "bare");
		const r = commitAndMeasure("CLAUDE.md", "x".repeat(1200));
		expect(r.stderr).toMatch(/^OK: /m);
		// #1497
		assertPin(r, {
			deny: {
				"lib/baseline-cache.mts": "#6226",
				"lib/census-replay.mts": "#6212",
				"lib/code-edges.js": "#5178",
				"lib/deny-capable.js": "#3272",
				"lib/fault-diff.js": "#1801",
				"lib/fault-profiles.js": "#2975",
				"lib/gh-binary.js": "#5564",
				"lib/git-file.js": "#5933",
				"lib/git-options.js": "#5933",
				"lib/if-clause.js": "#3224",
				"lib/local-requires.js": "#6170",
				"lib/notify-report.js": "#1974",
				"lib/sleep-sync.mts": "#6148",
				"lib/tree-listing.mts": "#6237",
			},
			// measured 566507, #7718
			maxBytes: 709_000,
		});
		expect(r.children).toEqual(["git -C"]);
	});

	it("starts these children for a commit that changes one measured guard", () => {
		anchored.instantiate(dir, "bare");
		const r = commitAndMeasure(GUARD, "#!/bin/sh\necho reworded\n");
		expect(r.stderr).toMatch(/GUARD-CHANGED\s+scripts\/guard-one\.sh/);
		expect(r.children).toEqual([
			"git -C",
			"git -C",
			"git -C",
			"git -C",
			"git -C",
			"git -C",
			"git -C",
		]);
	});

	it("starts these children for a guard already owed before the commit, and fewer where it was fresh (#8297)", () => {
		anchored.instantiate(dir, "printsItself");
		const fresh = commitAndMeasure(LIB, 'module.exports = { said: "" };\n');
		expect(fresh.stderr).toMatch(/GUARD-CHANGED\s+scripts\/lib\/says\.js/);
		const untilReplay = [
			...START_UP,
			...new Array(8).fill("git -C"),
			"git init",
		];
		expect(fresh.children).toEqual([...untilReplay, ...EACH_SIDE_TWICE]);
		const stale = commitAndMeasure(
			LIB,
			'module.exports = { said: "".trim() };\n',
		);
		expect(stale.stderr).toMatch(/^OK: HEAD owes no census row a re-measure/m);
		expect(stale.children).toEqual([
			...untilReplay,
			...NEW_SIDE_TWICE_KEPT_ONCE,
			"git -C",
			"git -C",
		]);
	});

	it("starts one child for a commit to a top-level file no row reads, where a row carries payloads (#7624)", () => {
		anchored.instantiate(dir, "payloads");
		const r = commitAndMeasure("CLAUDE.md", "x".repeat(1200));
		expect(r.stderr).toMatch(/^OK: /m);
		expect(r.modules).not.toContain("lib/census-replay.mts");
		expect(r.children).toEqual(["git -C"]);
	});

	it("starts these children replaying a payload through a root file its program reads (#7624)", () => {
		anchored.instantiate(dir, "payloads");
		const r = commitAndMeasure("package.json", '{ "name": "" }\n');
		expect(r.stderr).toMatch(/GUARD-OUTPUT-MOVED/);
		expect(r.modules).toContain("lib/census-replay.mts");
		expect(r.children).toEqual([
			...START_UP,
			...new Array(7).fill("git -C"),
			"git init",
			...EACH_SIDE_TWICE,
		]);
	});
});
