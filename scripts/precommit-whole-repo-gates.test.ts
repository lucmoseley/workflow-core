// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { orFallback } from "./lib/caught.js";
import { PROFILES } from "./lib/fault-profiles.js";
import { keptSpawn } from "./lib/kept-spawn.js";
import { noop } from "./lib/noop.js";
import { dispatch } from "./lib/precommit-dispatch.js";
import { factsAt } from "./lib/precommit-dispatch-ports.js";
import {
	buildTempRepo,
	registerTempCleanup,
	stagedRepo,
} from "./lib/precommit-gate-harness.js";
import { buildRepoPorts, ROOT } from "./lib/precommit-gate-testkit.ts";
import { GATES, PROFILE_GATES } from "./lib/precommit-gates.js";
import { runInProcess } from "./lib/run-in-process.js";
import { JS_TEST_FILE, siblingTests } from "./lib/test-kind.mts";

const temps = registerTempCleanup();

const OUTSIDE = "lib/page.png";

type Gate = (typeof PROFILE_GATES)[number];

async function arms(gate: Gate, root: string): Promise<boolean> {
	let ran = false;
	await dispatch({
		rows: [gate],
		gates: "all",
		ports: buildRepoPorts(root, {
			fact: factsAt(root, noop),
			load: () => () => {
				ran = true;
				return { exit: 0, stdout: "", stderr: "" };
			},
		}),
	});
	return ran;
}

function renamed(from: string, to: string): string {
	const { root, git } = stagedRepo(
		"whole-repo-gate-",
		temps,
		{},
		{ [from]: "x\n" },
	);
	git("commit", "-qm", "add");
	fs.mkdirSync(path.join(root, path.dirname(to)), { recursive: true });
	git("mv", "--", from, to);
	return root;
}

describe.each(GATES)("the dispatcher's $id row", (gate) => {
	const exported =
		gate.kind === "program" ? "typeof PROGRAM" : "typeof SPEC?.run";
	it(`loads as a ${gate.kind === "program" ? "PROGRAM" : "SPEC"} without running`, () => {
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`const { SPEC, PROGRAM } = require(${JSON.stringify(path.join(ROOT, gate.script))});
				 if (${exported} !== "function") process.exit(3);
				 process.stdout.write("loaded");`,
			],
			{ cwd: ROOT, encoding: "utf8" },
		);
		expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({
			status: 0,
			stdout: "loaded",
			stderr: "",
		});
	});
});

describe.each(PROFILE_GATES)("the pre-commit $id gate", (gate) => {
	it("names a profile lib/fault-profiles.js actually carries", () => {
		expect(Object.keys(PROFILES)).toContain(gate.id);
	});

	it("hands its checker --against HEAD or --index, and nothing else", () => {
		expect([["--against", "HEAD"], ["--index"]]).toContainEqual(gate.args);
	});

	it("arms on a path in its condition", async () => {
		const { root } = stagedRepo(
			"whole-repo-gate-",
			temps,
			{},
			{ [gate.staged]: "x\n" },
		);
		expect(await arms(gate, root)).toBe(true);
	});

	it("arms on a rename out of its condition (#1483)", async () => {
		const root = renamed(gate.staged, `bin/${path.basename(gate.staged)}`);
		expect(await arms(gate, root)).toBe(true);
	});

	it("does not arm on a rename with neither end in its condition", async () => {
		expect(await arms(gate, renamed(OUTSIDE, "bin/page.png"))).toBe(false);
	});

	it("does not arm on a commit outside its condition", async () => {
		const { root } = stagedRepo(
			"whole-repo-gate-",
			temps,
			{},
			{ [OUTSIDE]: "x\n" },
		);
		expect(await arms(gate, root)).toBe(false);
	});
});

const HOOK_ERE: Record<string, string> = {
	"scripts/check-ruling-ids.mts": String.raw`^\.claude/rulings/(register|delegated)\.jsonl$`,
	"scripts/check-comment-policy.js": String.raw`\.([cm]?js|jsx|[cm]?ts|tsx|py|sh|bash)$|(^|/)[^/.]+$`,
	"scripts/check-guard-registry.js": String.raw`^(docs/|\.claude/|scripts/|\.husky/|self-plugin/|AGENTS\.md$|CLAUDE\.md$)`,
	"scripts/check-guard-test-isolation.js": String.raw`^scripts/.*$JS_TEST_ERE|^scripts/.*\.(ts|sh)$`,
	"scripts/check-jsdoc-any.mts": String.raw`\.js$`,
	"scripts/check-host-root-test-isolation.js": String.raw`^scripts/.*$JS_TEST_ERE|^scripts/.*(\.(js|cjs|cts|mjs|mts)|\.sh)$`,
	"scripts/check-git-fixture-identity.js": "^scripts/.*$JS_TEST_ERE",
	"scripts/check-test-env-writes.js": String.raw`$JS_TEST_ERE|^scripts/.*\.ts$`,
	"scripts/check-ts-module-loads.mts": String.raw`\.ts$`,
	"scripts/check-host-root.js": String.raw`^(scripts/|\.claude/|\.husky/)`,
	"scripts/check-website-copy.js": "^app/",
	"scripts/check-skill-frontmatter.js": String.raw`^\.claude/skills/[^/]+/SKILL\.md$`,
	"scripts/check-hand-callers.js": String.raw`^(scripts/|\.claude/skills/[^/]+/scripts/)`,
	"scripts/check-registrations.js": String.raw`^(\.claude/(settings|registrations|guard-fire-needles)\.json$|self-plugin/hooks/hooks\.json$|scripts/|\.husky/|\.github/workflows/)`,
	"scripts/check-cli-args.js": String.raw`^scripts/[^/]+\.[cm]?[jt]sx?$`,
	"scripts/check-test-spawn.js": String.raw`^(scripts|\.claude/skills)/.*$JS_TEST_ERE`,
	"scripts/check-jsonl-reads.js": String.raw`^scripts/.+\.[cm]?[jt]s$`,
	"scripts/check-gh-route.js": String.raw`^(scripts|\.claude/skills|\.husky|hooks)/`,
	"scripts/check-arbiter-commands.js": String.raw`^scripts/.+\.[cm]?[jt]s$`,
	"scripts/check-clock-copies.js": String.raw`^scripts/.+\.[cm]?[jt]s$`,
	"scripts/check-desktop-launches.mts": String.raw`^scripts/.+\.[cm]?[jt]s$`,
	"scripts/check-session-id-reads.mts": String.raw`^(scripts|\.claude/skills/[^/]+/scripts)/.+\.[cm]?[jt]s$`,
	"scripts/check-report-programs.js": String.raw`^scripts/report-[^/]+\.[cm]?[jt]s$`,
	"scripts/check-family-contracts.js": String.raw`^(scripts/[^/]+\.[cm]?[jt]s|hooks/hooks\.json|\.claude/settings\.json)$`,
	"scripts/check-program-output.js": String.raw`^(scripts|\.claude/skills/[^/]+/scripts)/.+\.[cm]?[jt]s$`,
	"scripts/check-precommit-exit.js": String.raw`^\.husky/pre-commit(\.local)?$`,
	"scripts/check-roadmap-valid.js": String.raw`^docs/reference-roadmap\.html$`,
	"scripts/check-research-added.js": "^docs/research/",
	"scripts/check-vendored-skills.js": String.raw`^(\.agents/skills/|\.agents/vendored-skill-edits\.json$|skills-lock\.json$|\.claude/skills/THIRD-PARTY-NOTICES\.md$)`,
	"scripts/check-hook-liveness.js": String.raw`^(self-plugin/hooks/hooks\.json$|\.claude/settings\.json$|scripts/)`,
	"scripts/check-workflow-permissions.js": String.raw`^\.github/workflows/[^/]+\.ya?ml$`,
	"scripts/generate-plugin-hooks.js": String.raw`^(self-plugin/hooks/hooks\.json|hooks/hooks\.json|scripts/[^/]+|scripts/lib/(core-hooks|deny-capable|guard-fires)\.js)$`,
	"scripts/generate-rule-fragments.js": String.raw`^(docs/agents/rules/|scripts/generate-rule-fragments\.js$|scripts/lib/ruling-anchor-token\.mts$)`,
	"scripts/generate-effort-guide-routing.js": String.raw`^(docs/effort-guide\.md|scripts/lib/model-routing\.json|scripts/generate-effort-guide-routing\.js|scripts/lib/model-table\.js)$`,
	"scripts/generate-core-docs.js": String.raw`^(GLOSSARY\.md|docs/doc-map\.md|\.claude/workflow-core\.(glossary|doc-map)\.md|scripts/generate-core-docs\.js|scripts/lib/core-docs\.js)$`,
	"scripts/lib/doc-map-gate-program.js": String.raw`^(docs/|\.claude/|hooks/|self-plugin/|AGENTS\.md$|CLAUDE\.md$|PRODUCT\.md$|DESIGN\.md$|GLOSSARY\.md$)`,
	"scripts/check-context-budget.js": String.raw`^(CLAUDE\.md$|AGENTS\.md$|docs/|\.claude/|scripts/|self-plugin/)`,
	"scripts/check-injector-margin.js": String.raw`^(scripts/lib/tracker-inject-text\.js|docs/agents/rules/review-(dispatch-shape|deviations-read|finding-destination)\.txt)$`,
};

const PATTERN_GATES = GATES.flatMap((g) =>
	"pattern" in g.arm ? [{ ...g, arm: g.arm }] : [],
);

const JS_TEST_ERE = JS_TEST_FILE.source.replaceAll("(?:", "(");

const PATHS = [
	...PROFILE_GATES.map((g) => g.staged),
	...siblingTests("scripts/a"),
	...siblingTests("scripts/lib/a"),
	...siblingTests(".claude/skills/x/scripts/a"),
	...siblingTests("app/a"),
	"scripts/a.js",
	"scripts/a.mjs",
	"scripts/a.cjs",
	"scripts/a.mts",
	"scripts/a.sh",
	"scripts/a.ts",
	"scripts/lib/a.js",
	"scripts/report-a.js",
	"scripts/lib/report-a.js",
	"scripts/a.json",
	".claude/settings.json",
	".claude/registrations.json",
	".claude/guard-fire-needles.json",
	".claude/settings.local.json",
	".claude/skills/x/SKILL.md",
	".claude/skills/x/y/SKILL.md",
	".claude/skills/x/scripts/a.js",
	".claude/skills/x/notes.md",
	".husky/pre-commit",
	".husky/pre-commit.local",
	".husky/post-commit",
	".github/workflows/ci.yml",
	".github/workflows/ci.yaml",
	".github/workflows/sub/ci.yml",
	"docs/reference-roadmap.html",
	"vendor/docs/reference-roadmap.html",
	"docs/research/a.md",
	".agents/skills/x/SKILL.md",
	".agents/vendored-skill-edits.json",
	"skills-lock.json",
	"CLAUDE.md",
	"AGENTS.md",
	"CLAUDE.md.bak",
	"self-plugin/hooks/hooks.json",
	"app/docs-helper.js",
	".claude/skills/THIRD-PARTY-NOTICES.md",
	"self-plugin/hooks/hooks.json",
	"self-plugin/a.json",
	"hooks/a.js",
	"docs/a.md",
	"AGENTS.md",
	"CLAUDE.md",
	"README.md",
	"app/page.tsx",
	"lib/page.tsx",
	"a.test.ts",
	"hooks/hooks.json",
	"scripts/lib/core-hooks.js",
	"scripts/lib/guard-fires.js",
	"scripts/lib/other.js",
	"docs/agents/rules/x.txt",
	"docs/agents/rules/review-dispatch-shape.txt",
	"docs/agents/rules/review-standards-axis.txt",
	"scripts/lib/tracker-inject-text.js",
	"scripts/lib/tracker-inject-text.js.bak",
	"vendor/scripts/lib/tracker-inject-text.js",
	"docs/agents/rules.md",
	"docs/effort-guide.md",
	"scripts/lib/model-routing.json",
	"scripts/lib/model-table.js",
	"PRODUCT.md",
	"DESIGN.md",
	"GLOSSARY.md",
	"GLOSSARY.md.bak",
	"my-docs/a.md",
	"vendor/CLAUDE.md",
	"hooks",
	"scripts/generate-rule-fragments.js",
	"scripts/lib/ruling-anchor-token.mts",
];

describe("each row's arm, against the hook ERE it replaced", () => {
	it("covers every row", () => {
		expect(Object.keys(HOOK_ERE).sort()).toEqual(
			PATTERN_GATES.map((g) => g.script).sort(),
		);
	});

	it.each(PATTERN_GATES)("$id takes the paths grep -E took", (gate) => {
		const ere = (HOOK_ERE[gate.script] ?? "").replaceAll(
			"$JS_TEST_ERE",
			JS_TEST_ERE,
		);
		const matched = orFallback(
			() =>
				execFileSync("grep", ["-E", "-e", ere], {
					input: `${PATHS.join("\n")}\n`,
					encoding: "utf8",
				}),
			"",
		);
		expect(PATHS.filter((p) => gate.arm.pattern.test(p))).toEqual(
			matched.split("\n").filter(Boolean),
		);
	});
});

describe("the --root each side of the comparison is read through", () => {
	const emptyTree = () => buildTempRepo("empty-root-", temps).root;

	const runChecker = (checker: string, args: string[]) =>
		runInProcess(path.join(ROOT, "scripts", checker), args, {
			cwd: ROOT,
			env: { ...process.env, GITHUB_ACTIONS: "" },
		});

	it("reads check-guard-registry.js's --root, not its own directory", () => {
		const r = runChecker("check-guard-registry.js", [
			"--root",
			emptyTree(),
			"--json",
		]);

		const envelope = JSON.parse(r.stdout);
		expect(envelope.ruleCount).toBe(0);
		const tags = envelope.findings.map((f: { tag: string }) => f.tag);
		expect(tags).toContain("NO-REGION");
	});

	const plantedStore = (root: string) => {
		const store = path.join(root, "docs", "agents", "rules");
		fs.mkdirSync(store, { recursive: true });
		fs.writeFileSync(path.join(store, "rule-planted.txt"), "planted\n");
		fs.writeFileSync(
			path.join(store, "manifest.json"),
			JSON.stringify({ "rule-planted": {} }),
		);
	};

	it("points the rule-text store at --root's own store, not the live worktree", () => {
		const root = emptyTree();
		plantedStore(root);
		fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(root, "scripts", "check-guard-registry.js"), "");
		fs.mkdirSync(path.join(root, "self-plugin", "hooks"), { recursive: true });
		fs.writeFileSync(
			path.join(root, "self-plugin", "hooks", "hooks.json"),
			'{"hooks": {}}',
		);
		const r = runChecker("check-guard-registry.js", ["--root", root, "--json"]);

		expect(JSON.parse(r.stdout).ruleStore.fragments).toEqual(["rule-planted"]);
	});

	it("layers an adopter --root's own store over the CORE's", () => {
		const root = emptyTree();
		plantedStore(root);
		const r = runChecker("check-guard-registry.js", ["--root", root, "--json"]);

		const { fragments } = JSON.parse(r.stdout).ruleStore;
		expect(fragments).toContain("rule-planted");
		expect(fragments.length).toBeGreaterThan(50);
	});

	it("falls back to the CORE's store where --root has none of its own", () => {
		const r = runChecker("check-guard-registry.js", [
			"--root",
			emptyTree(),
			"--json",
		]);

		expect(JSON.parse(r.stdout).ruleStore.fragments.length).toBeGreaterThan(50);
	});

	it("reads check-guard-test-isolation.js's --root instead of asking git", () => {
		const r = runChecker("check-guard-test-isolation.js", [
			"--root",
			emptyTree(),
			"--json",
		]);

		expect(JSON.parse(r.stdout).scanned).toBe(0);
	});

	it.each([
		["--root", ["--review", "--root", "<tree>"]],
		["--against", ["--review", "--against", "HEAD"]],
	])("refuses --review under %s", (flag, args) => {
		const r = runChecker(
			"check-guard-registry.js",
			args.map((a) => (a === "<tree>" ? emptyTree() : a)),
		);

		expect(r.status).toBe(2);
		expect(`${r.stdout}${r.stderr}`).toContain(`cannot run under ${flag}`);
	});
});
