// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callCost } from "./lib/call-cost-harness.js";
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

const buildAnchored = (payloads?: unknown[]) => (at: string) => {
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
			guards: { [GUARD]: { digest: "", verdict: "at need", payloads } },
		}),
	);
	identityRepoTemplate(at);
	gitIn(at, "add", "-A");
	gitIn(at, "commit", "-q", "-m", "fixture");
	const r = runInProcess(SCRIPT, ["--root", at, "--rebaseline", "--no-claim"], {
		env: ENV,
	});
	if (r.status !== 0)
		throw new Error(`rebaseline failed:\n${r.stdout}${r.stderr}`);
	gitIn(at, "commit", "-qam", "anchor");
};

const anchored = defineTemplate(buildAnchored());

// #7624
const anchoredWithPayloads = defineTemplate(
	buildAnchored([
		{ name: "named", argv: ["node", PAYLOAD_PROGRAM], stdin: "" },
	]),
);

let dir: string;

beforeEach(() => {
	dir = mkScratchDir("instr-surface-cost-");
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const commitAndMeasure = (rel: string, body: string) => {
	writeIn(dir, rel, body);
	gitIn(dir, "commit", "-qam", "change");
	return callCost(SCRIPT, ["--touched-by", "HEAD"], {
		cwd: dir,
		env: ENV,
		allowStderr: true,
	});
};

describe("check-instruction-surface.js --touched-by's per-commit cost (#6526)", () => {
	it("costs a commit that reaches no measured guard these modules and starts", () => {
		anchored.instantiate(dir);
		const r = commitAndMeasure("CLAUDE.md", "x".repeat(1200));
		expect(r.stderr).toMatch(/^OK: /m);
		// #1497
		expect(r.modules).toEqual([
			"check-instruction-surface.js",
			"lib/always-loaded-pool.js",
			"lib/arbiter-core.js",
			"lib/arbiter-proc.js",
			"lib/atomic-write.js",
			"lib/backtick-run.js",
			"lib/by-code-unit.js",
			"lib/caught.js",
			"lib/census-digest.js",
			"lib/check-side.js",
			"lib/check-sink.js",
			"lib/check.js",
			"lib/child-buffer.mts",
			"lib/child-failure.js",
			"lib/child-spawn.js",
			"lib/ci-runs.js",
			"lib/ci-workflow.js",
			"lib/cited-issues.js",
			"lib/clock.js",
			"lib/commit-in-progress.js",
			"lib/commit-sha.js",
			"lib/config-dir.js",
			"lib/core-hooks.js",
			"lib/cut-at.js",
			"lib/deref.js",
			"lib/doc-map-generator.js",
			"lib/doc-map-regions.js",
			"lib/doc-map.js",
			"lib/env-number.mts",
			"lib/envelope-frame-keys.js",
			"lib/exempt-markers.js",
			"lib/file-read.js",
			"lib/formatters.js",
			"lib/frontmatter.mts",
			"lib/git-attributes.js",
			"lib/git-ceiling.js",
			"lib/git-mode.js",
			"lib/git-objects.js",
			"lib/git-read-memo.js",
			"lib/git.js",
			"lib/guard-cores.js",
			"lib/guard-digest.js",
			"lib/guard-header.js",
			"lib/guard-reach.js",
			"lib/home-path.js",
			"lib/hook-deadline.js",
			"lib/hook-envelope.js",
			"lib/hook-events.js",
			"lib/hook-limits.js",
			"lib/host-root.js",
			"lib/is-under.mts",
			"lib/js-lex.js",
			"lib/json-shape.mts",
			"lib/line-scan.js",
			"lib/list-entry.mts",
			"lib/machine-mirrored-rules.js",
			"lib/main-checkout.js",
			"lib/markdown-table.mts",
			"lib/marker-line.js",
			"lib/merge-heads.js",
			"lib/noop.js",
			"lib/npm-options.js",
			"lib/outcome-error.js",
			"lib/persist-mode.js",
			"lib/pool-imports.js",
			"lib/proc-root.mts",
			"lib/proc-stat.js",
			"lib/project-slug.js",
			"lib/qualify-citations.js",
			"lib/read-fd.js",
			"lib/regex-group.mts",
			"lib/registry-anchors-file.js",
			"lib/repo-path.js",
			"lib/rule-emission-calls.js",
			"lib/rule-emission.js",
			"lib/rule-text.js",
			"lib/scratch-dir.js",
			"lib/script-claim.js",
			"lib/script-path.js",
			"lib/self-plugin-paths.mts",
			"lib/session-id.js",
			"lib/sh-quote.mts",
			"lib/shell-operands.js",
			"lib/staged.js",
			"lib/strip-comments.js",
			"lib/surface-anchors-file.mts",
			"lib/test-kind.mts",
			"lib/touched-by.js",
			"lib/tree-members.js",
			"lib/trim-run.mts",
			"lib/workflow-core-config.js",
			"lib/write-fd.js",
		]);
		// #7592
		expect(r.children).toEqual(["git -C"]);
	});

	it("starts these children for a commit that changes one measured guard", () => {
		anchored.instantiate(dir);
		const r = commitAndMeasure(GUARD, "#!/bin/sh\necho reworded\n");
		expect(r.stderr).toMatch(/GUARD-CHANGED\s+scripts\/guard-one\.sh/);
		expect(r.children).toEqual([
			"git -C",
			"git -C",
			"git -C",
			"git -C",
			"git -C",
			"git -C",
		]);
	});
	it("starts one child for a commit to a top-level file no row reads, where a row carries payloads (#7624)", () => {
		anchoredWithPayloads.instantiate(dir);
		const r = commitAndMeasure("CLAUDE.md", "x".repeat(1200));
		expect(r.stderr).toMatch(/^OK: /m);
		expect(r.modules).not.toContain("lib/census-replay.mts");
		expect(r.children).toEqual(["git -C"]);
	});

	it("starts these children replaying a payload through a root file its program reads (#7624)", () => {
		anchoredWithPayloads.instantiate(dir);
		const r = commitAndMeasure("package.json", '{ "name": "two" }\n');
		expect(r.stderr).toMatch(/GUARD-OUTPUT-MOVED/);
		expect(r.modules).toContain("lib/census-replay.mts");
		expect(r.children).toEqual([
			...new Array(11).fill("git -C"),
			"node lib/spawn-all.js",
			"git -C",
			"git -C",
			"node lib/spawn-all.js",
		]);
	});
});
