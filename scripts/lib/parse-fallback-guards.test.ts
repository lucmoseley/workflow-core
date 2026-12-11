import { describe, expect, it } from "vitest";
import type { CoreContext } from "./core-contract.js";
import { denyOf } from "./decision-testkit.ts";
import { loadedCores } from "./guard-core-testkit.ts";
import { fallbackPathOf } from "./guard-verdict.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { noop } from "./noop.js";
import { isCommandCore } from "./parse-fallback-tally.mts";
import { buildFallbackShapes } from "./parse-fallback-testkit.ts";
import { fakeTreePorts } from "./tree-ports-fake.ts";

const TRIGGERS: Record<
	string,
	{ command: string; ctx?: () => Partial<CoreContext> }
> = {
	"guard-hook-escape": { command: "WFC_ALLOW_BRANCH=1 git commit -m x -- a" },
	"guard-anthropic-report": {
		command: "gh issue create -R anthropics/claude-code -t x -b y",
	},
	"guard-branch": {
		command: "git worktree add /tmp/wt main",
		ctx: () => ({ treeClass: () => "shared", isDir: () => true }),
	},
	"guard-branch-publish": {
		command: "gh pr create --fill",
		ctx: () => ({ root: "/repo", tree: () => fakeTreePorts({}) }),
	},
	"guard-commit-form": {
		command: "git merge --no-verify feature",
		ctx: () => ({ treeClass: () => "shared", isDir: () => true }),
	},
	"guard-pull-form": {
		command: "git pull --rebase origin main",
		ctx: () =>
			({
				treeClass: () => "shared",
				isDir: () => true,
				git: () => ({ ok: true, out: "refs/heads/landing\n" }),
				readFileAliases: () => null,
			}) as Partial<CoreContext>,
	},
	"guard-push-rules": {
		command: "git push origin main",
		ctx: () =>
			({
				treeClass: () => "shared",
				isDir: () => true,
				markerSum: () => "",
				deploysVercel: () => true,
				reviewOwed: () => null,
				tree: () => fakeTreePorts({}),
			}) as Partial<CoreContext>,
	},
	"guard-registry-atomicity": {
		command: "git commit -m x",
		ctx: () =>
			({
				treeClass: () => "shared",
				isDir: () => true,
				place: () => ({ root: "/repo", midSequence: false }),
				repo: () => ({
					lsCached: () => [],
					lsOthers: () => [],
					stagedDeletions: () => [],
					staged: () => ["scripts/guard-zzz.js"],
					headNames: () => false,
					headShow: () => null,
					indexNames: () => false,
					indexShow: () => null,
					exists: () => false,
					isFile: () => false,
					read: () => null,
					list: () => [],
				}),
				patchBodies: () => null,
				needleDrift: () => ({ broken: [] }),
				pluginNeedles: () => null,
				pluginScripts: "",
			}) as Partial<CoreContext>,
	},
	"guard-main-checkout-write": {
		command: "echo x > /repo/a.txt",
		ctx: () => ({
			root: "/repo",
			treeClass: () => "shared",
			git: () => ({ ok: true, out: "" }),
			tree: () => fakeTreePorts({}),
		}),
	},
	"guard-review-comment": {
		command: "gh issue comment 5 --body-file /tmp/review.md",
		ctx: () =>
			({
				home: "/home/x",
				readFile: () =>
					"## Whole-spec review\n\n4. **Duplicated Code, TICKETED #4491.** Spelt out.\n\n**Reviewed through:** 39ebdf38e279f005d505ab6780242507818865d9\n",
			}) as Partial<CoreContext>,
	},
	"guard-round-holds": {
		command: "gh issue comment 5 --body '❓ **Q1** x'",
		ctx: () =>
			({
				env: { CLAUDE_JOB_DIR: "/job" },
				home: "/home/x",
				readFile: noop,
				isLatchWritable: () => true,
				readHoldLines: () => [],
			}) as Partial<CoreContext>,
	},
	"guard-tracker-rules": {
		command: "gh issue close 5",
		ctx: () => ({ env: {} }),
	},
	"guard-issue-body": { command: "gh issue edit 5 --body x" },
	"guard-issue-close": {
		command: "gh issue close 5",
		ctx: () =>
			({
				now: () => 0,
				gh: () =>
					JSON.stringify({
						body: "## Acceptance criteria\n\n- [ ] do it",
						title: "x",
						url: "https://github.com/o/r/issues/5",
						subIssues: { nodes: [] },
						comments: [],
						labels: [],
					}),
				tracker: noop,
				tree: () => fakeTreePorts({}),
			}) as Partial<CoreContext>,
	},
	"guard-issue-create-label": {
		command: "gh issue create -t x -b y",
		ctx: () => ({ now: () => 0 }) as Partial<CoreContext>,
	},
	"guard-issue-link": { command: "gh issue edit 5 --add-blocked-by 6" },
	"guard-issue-phase-scope": {
		command: "gh issue create --title 'search-core — x' --body y",
		ctx: () => ({
			tree: () =>
				fakeTreePorts({
					"docs/reference-roadmap.html": '{id:"search-core",p:1,',
					"docs/called-cards.md": "",
				}),
		}),
	},
	"guard-check-sh": { command: "shellcheck a.sh" },
	"guard-chrome-merge": {
		command: "node scripts/claude-child.js chrome x 2>&1",
	},
	"guard-biome-route": { command: "npx @biomejs/biome check a.js" },
	"guard-root-find": {
		command: "find / -name x",
		ctx: () => ({ pluginRoot: () => "/plugin" }) as Partial<CoreContext>,
	},
	"guard-headroom-read": { command: "free -m" },
	"guard-job-dir-scratch": {
		command: "echo x > $CLAUDE_JOB_DIR/tmp/a.out",
		ctx: () => ({ env: {}, tree: () => fakeTreePorts({}) }),
	},
	"guard-root-scratch": {
		command: "echo x > .foo",
		ctx: () => ({ root: "/repo", tree: () => fakeTreePorts({}) }),
	},
	"guard-node-modules-stray": {
		command: "ln -s /wt/node_modules /tmp/node_modules",
		ctx: () => ({ root: "/repo", tree: () => fakeTreePorts({}) }),
	},
	"guard-recursive-dot-read": {
		command: "grep -r foo node_modules",
		ctx: () =>
			({
				cwd: "/repo",
				realpath: (p: string) => p,
				tree: () => fakeTreePorts({}),
			}) as Partial<CoreContext>,
	},
	"guard-self-match": { command: "pkill -f node" },
	"guard-scratch-git": {
		command: "bash .claude/tmp/p.sh",
		ctx: () =>
			({
				isFile: () => true,
				readScript: () => "git commit -qm x\n",
				isTracked: () => false,
			}) as Partial<CoreContext>,
	},
	"guard-rm-unchecked": {
		command: "rm -rf $X/y",
		ctx: () =>
			({
				isDir: () => true,
				isLatchWritable: () => true,
			}) as Partial<CoreContext>,
	},
	"guard-wide-read": {
		command: "cat big.md",
		ctx: () =>
			({
				env: {},
				fileBytes: () => 100_000,
				windowBytes: () => null,
				glob: () => null,
			}) as Partial<CoreContext>,
	},
	"guard-ugrep-pattern": { command: "grep -E 'a.{0,80}' f" },
	"guard-unasked-rerun": {
		command: "npm run test",
		ctx: () =>
			({
				isDir: () => true,
				tree: () => fakeTreePorts({}),
				inFlight: () => [],
				judge: () => ({ deny: "re-run refused" }),
			}) as Partial<CoreContext>,
	},
	"guard-claimed-bash-write": {
		command: "git checkout docs/x.md",
		ctx: () => ({
			tree: () =>
				fakeTreePorts(
					{},
					{
						git: (args) => ({
							ok: true,
							out: args.includes("rev-parse") ? "abc" : "docs/x.md",
						}),
					},
				),
		}),
	},
	"guard-cpu-load": {
		command: "yes > /dev/null",
		ctx: () =>
			({
				coreCount: () => "8",
				readScript: () => null,
			}) as Partial<CoreContext>,
	},
	"guard-npm-install": {
		command: "npm install left-pad",
		ctx: () => ({
			isDir: () => true,
			pathExists: () => false,
			linkTarget: () => null,
			storesDir: () => "/repo/.claude/worktrees/.dep-stores",
			tree: () =>
				fakeTreePorts({ "package.json": JSON.stringify({ dependencies: {} }) }),
		}),
	},
	"guard-pip-install": {
		command: "pip install left-pad",
		ctx: () => ({
			tree: () =>
				fakeTreePorts(
					{ "requirements.txt": "pytest\n" },
					{ git: () => ({ ok: true, out: "requirements.txt\0" }) },
				),
		}),
	},
	"guard-suite-background": {
		command: "nohup npm run test",
		ctx: () =>
			({
				runners: () => [],
				readAt: () => ({ state: "absent" as const }),
			}) as Partial<CoreContext>,
	},
	"guard-suite-concurrency": {
		command: "npm run test",
		ctx: () => suiteCtx(),
	},
	"guard-sweep-fire": {
		command: "gh workflow run scheduled-checks.yml",
		ctx: () => ({
			env: { WFC_NOW: "2026-08-31T12:00:00Z" },
			spendSweep: () => ({ out: true, spent: 3, cap: 3, day: "2026-08-31" }),
			...fakeTreePorts({}),
			tree: () => fakeTreePorts({}),
		}),
	},
	"guard-test-timeout": {
		command: "node scripts/run-vitest.js scripts/a.test.ts",
		ctx: () => ({
			env: {},
			input: {},
			runners: () => [],
			readAt: () => ({ state: "absent" as const }),
		}),
	},
	"guard-vitest-wrapper": {
		command: "npx vitest run",
		ctx: () =>
			({
				readAt: () => ({ state: "absent" as const }),
			}) as Partial<CoreContext>,
	},
};

const suiteCtx = () => {
	const tree = fakeTreePorts({
		"package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
	});
	return {
		...tree,
		cwd: "/repo",
		availableMb: () => 100,
		totalMb: () => null,
		windowsMemory: () => ({ state: "absent" }),
		climbMb: () => 0,
		tscLaunchPeakMb: () => 0,
		psRows: () => [],
		carriedOf: () => null,
		gateSeats: () => ({ count: 0, part: 0, under: () => false, unread: null }),
		launchWeight: null,
		partPeak: () => ({ peak: null }),
		tripwire: () => null,
		runners: () => [],
		declaredTest: () => null,
		testProven: () => true,
		fullLaunchPlain: () => ({ plain: false }),
		isDir: () => true,
		readAt: () => ({ state: "absent" as const }),
		tree: () => tree,
	};
};

const LATER_TRIGGERS: [string, string][] = [
	[
		"guard-anthropic-report",
		"g$(true)h -R anthropics/claude-code issue create -t x -b y",
	],
	["guard-hook-escape", 'n=WFC_ALLOW_BRANCH; export "$n"'],
	[
		"guard-issue-body",
		'gh api repos/o/r/issues/5 -f query=\'mutation{updateIssue(input:{id:"x",body:"y"})}\'',
	],
];

const TRIGGER_ROWS: [string, string][] = [
	...Object.entries(TRIGGERS).map(([name, { command }]): [string, string] => [
		name,
		command,
	]),
	...LATER_TRIGGERS,
];

const UNWALKED = new Set<string>([
	"guard-bg-job",
	"guard-wait-loop",
	"guard-node-heap",
	"guard-agent-poll",
	"guard-echo-call",
	"guard-browser-profile",
	"guard-practice-note",
]);

// #7188
const STDIN_SCRIPT_BLIND = new Set<string>([
	"guard-check-sh",
	"guard-claimed-bash-write",
	"guard-cpu-load",
	"guard-headroom-read",
	"guard-job-dir-scratch",
	"guard-npm-install",
	"guard-main-checkout-write",
	"guard-node-modules-stray",
	"guard-pip-install",
	"guard-rm-unchecked",
	"guard-root-scratch",
	"guard-scratch-git",
	"guard-self-match",
	"guard-suite-background",
	"guard-ugrep-pattern",
]);

const commandGuards = loadedCores("PreToolUse").filter(isCommandCore);

const verdictOf = (name: string, command: string) => {
	const core = commandGuards.find((c) => c.name === name);
	const trigger = TRIGGERS[name];
	if (core === undefined || trigger === undefined)
		throw new Error(`${name} is no command guard with a trigger`);
	const ctx = fakeKitContext({
		...({ session: "s-fake" } as object),
		...trigger.ctx?.(),
	}) as unknown as CoreContext;
	return core.decide(command, ctx);
};

describe("every command guard refuses a judged command a fallback path read (#7141)", () => {
	it("names each command guard the dispatch loads, as walking or not", () => {
		expect(
			commandGuards
				.map((c) => c.name)
				.filter((n) => !(n in TRIGGERS) && !UNWALKED.has(n)),
		).toEqual([]);
	});

	describe.each(TRIGGER_ROWS)("%s on %j", (name, command) => {
		it("draws its ordinary verdict on the trigger the main path reads", () => {
			const verdict = verdictOf(name, command);
			expect(verdict).not.toBeNull();
			expect(JSON.stringify(verdict)).not.toContain("rule:parse-fallback");
		});

		const blind = STDIN_SCRIPT_BLIND.has(name);
		const { outer, stdinScript } = buildFallbackShapes(command);

		it.each(blind ? outer : [...outer, ...stdinScript])(
			"refuses the trigger a $shape shape reads with the shared deny",
			({ path, shaped }) => {
				const deny = denyOf(verdictOf(name, shaped));
				expect(fallbackPathOf(deny ?? "")).toBe(path);
			},
		);

		if (blind)
			it.each(stdinScript)(
				"draws its main-path verdict on a $shape shape, judging no run of a script fed on stdin",
				({ shaped, stdinScriptTwin }) => {
					expect(verdictOf(name, shaped)).toEqual(
						verdictOf(name, stdinScriptTwin),
					);
				},
			);
	});

	describe("guard-cpu-load on a capped load", () => {
		const capped = "taskset -c 0 yes > /dev/null";
		const { outer, stdinScript } = buildFallbackShapes(capped);

		it("passes it on the main path", () => {
			expect(verdictOf("guard-cpu-load", capped)).toBeNull();
		});

		it.each(outer)("refuses it in a $shape shape", ({ shaped }) => {
			expect(denyOf(verdictOf("guard-cpu-load", shaped))).toContain(
				"rule:parse-fallback",
			);
		});

		it.each(stdinScript)(
			"passes it in a $shape shape, as on the main path",
			({ shaped }) => {
				expect(verdictOf("guard-cpu-load", shaped)).toBeNull();
			},
		);
	});
});
