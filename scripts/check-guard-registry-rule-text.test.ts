// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	preemptiveEmitter,
	triggerRule,
} from "./lib/guard-registry-rule-text-testkit.ts";
import {
	hooksWiring,
	perCaseRoots,
	region,
	run,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const { build, committedRepo, mint } = perCaseRoots(
	"guard-registry-rule-text-",
);

beforeEach(() => {
	vi.stubEnv("CLAUDE_CONFIG_DIR", mint("config-"));
});

describe("the rule-text store", () => {
	function bashEmitter(id: string): string {
		return `#!/usr/bin/env bash\n# shellcheck source=scripts/lib/rule-text.sh\nsource "$here/lib/rule-text.sh"\nrule_text ${shellQuote(id)} >&2\nexit 2\n`;
	}

	it("passes on an empty store with no triggers — the state this ticket lands in", () => {
		const r = run(
			build({
				claude: region(
					"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.",
				),
				files: {
					"scripts/guard-branch.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
		expect(r.code).toBe(0);
	});

	it("counts a fragment printed only pre-emptively as printed by a wired emitter", () => {
		const r = run(
			build({
				claude: region(
					triggerRule("commit-pathspec", "scripts/guard-commit.js"),
				),
				files: {
					"docs/agents/rules/commit-pathspec.txt": "Commit by pathspec.\n",
					"scripts/guard-commit.js": preemptiveEmitter("commit-pathspec"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-commit.js"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("reads a linked worktree's fragments, not CLAUDE_PROJECT_DIR's tree's (#3386)", () => {
		const shared = committedRepo({
			claude: region(
				triggerRule("worktree-only-rule", "scripts/guard-commit.js"),
			),
			files: {
				"docs/agents/rules/worktree-only-rule.txt": "Only in the worktree.\n",
				"scripts/guard-commit.js": preemptiveEmitter("worktree-only-rule"),
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-commit.js"),
			},
		});
		const tree = mint("wt-");
		execFileSync("git", ["worktree", "add", "-q", "--detach", tree], {
			cwd: shared,
		});
		fs.rmSync(path.join(tree, "docs/agents/rules/worktree-only-rule.txt"));
		expect(run(shared).kinds).toEqual([]);
		const r = run(tree, [], { cwd: tree, env: { CLAUDE_PROJECT_DIR: shared } });
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
	});

	it("reads every id in one pre-emptive call, not just the first", () => {
		const r = run(
			build({
				claude: region(
					[
						triggerRule("commit-pathspec", "scripts/guard-commit.js"),
						triggerRule("branch-shared-tree", "scripts/guard-commit.js"),
					].join("\n"),
				),
				files: {
					"docs/agents/rules/commit-pathspec.txt": "Commit by pathspec.\n",
					"docs/agents/rules/branch-shared-tree.txt": "Stay on main.\n",
					"scripts/guard-commit.js": preemptiveEmitter(
						"commit-pathspec",
						"branch-shared-tree",
					),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-commit.js"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("fails a pre-emptive call naming an id no fragment answers to", () => {
		const r = run(
			build({
				claude: region(
					triggerRule("commit-pathspec", "scripts/guard-commit.js"),
				),
				files: {
					"docs/agents/rules/commit-pathspec.txt": "Commit by pathspec.\n",
					"scripts/guard-commit.js": preemptiveEmitter(
						"commit-pathspec",
						"no-such-rule",
					),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-commit.js"),
				},
			}),
		);
		expect(r.kinds).toContain("EMITTED-MISSING");
	});

	it("counts a fragment printed only pre-emptively by a script nothing wires as unprinted", () => {
		const r = run(
			build({
				claude: region(triggerRule("file-claim", "scripts/guard-claim.sh")),
				files: {
					"docs/agents/rules/file-claim.txt":
						"A live session's file is taken.\n",
					"scripts/guard-claim.sh": "#!/usr/bin/env bash\n",
					"scripts/unwired.js": preemptiveEmitter("file-claim"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claim.sh"),
				},
			}),
		);
		expect(r.kinds).toContain("UNPRINTED-RULE");
	});

	it("passes when the fragment, the wired emitter and the trigger all agree", () => {
		const r = run(
			build({
				claude: region(
					triggerRule("commit-pathspec", "scripts/guard-commit.sh"),
				),
				files: {
					"docs/agents/rules/commit-pathspec.txt": "Commit by pathspec.\n",
					"scripts/guard-commit.sh": bashEmitter("commit-pathspec"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-commit.sh"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("fails a trigger naming an id no fragment answers to", () => {
		const r = run(
			build({
				claude: region(triggerRule("no-such-rule", "scripts/guard-commit.sh")),
				files: {
					"scripts/guard-commit.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-commit.sh"),
				},
			}),
		);
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
		expect(r.code).toBe(1);
		expect(
			r.json.findings.find((f) => f.kind === "ORPHAN-TRIGGER")?.detail,
		).toMatch(/no fragment/);
	});

	it("fails a fragment no emitter prints at all", () => {
		const r = run(
			build({
				claude: region(triggerRule("file-claim", "scripts/guard-claim.sh")),
				files: {
					"docs/agents/rules/file-claim.txt":
						"A file a live session wrote is taken.\n",
					"scripts/guard-claim.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claim.sh"),
				},
			}),
		);
		expect(r.kinds).toContain("UNPRINTED-RULE");
	});

	it("names two parts in the help text, the trigger no longer among them", () => {
		const r = run(
			build({
				claude: region(triggerRule("file-claim", "scripts/guard-claim.sh")),
				files: {
					"docs/agents/rules/file-claim.txt":
						"A file a live session wrote is taken.\n",
					"scripts/guard-claim.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claim.sh"),
				},
			}),
		);
		expect(r.report).toContain("has two parts that must agree");
		expect(r.report).not.toContain("trigger left in the region");
	});

	it("fails a fragment printed only by a script nothing wires, as UNPRINTED-RULE, offering a call from the refusing guard as the way out", () => {
		const r = run(
			build({
				claude: region(triggerRule("file-claim", "scripts/guard-claim.sh")),
				files: {
					"docs/agents/rules/file-claim.txt":
						"A file a live session wrote is taken.\n",
					"scripts/guard-claim.sh": "#!/usr/bin/env bash\n",
					"scripts/orphan-emitter.sh": bashEmitter("file-claim"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claim.sh"),
				},
			}),
		);
		expect(r.kinds).toContain("UNPRINTED-RULE");
		const detail = r.json.findings.find(
			(f) => f.kind === "UNPRINTED-RULE",
		)?.detail;
		expect(detail).toMatch(/no wired emitter/);
		expect(detail).toContain("Call it from the guard that refuses the mistake");
		expect(detail).not.toContain("this repo's .claude/settings.json");
	});

	it("counts a lib the wired guard sources as a live emitter", () => {
		const r = run(
			build({
				claude: region(triggerRule("file-claim", "scripts/guard-claim.sh")),
				files: {
					"docs/agents/rules/file-claim.txt":
						"A file a live session wrote is taken.\n",
					"scripts/guard-claim.sh":
						'#!/usr/bin/env bash\nsource "$here/lib/claim-msg.sh"\n',
					"scripts/lib/claim-msg.sh": bashEmitter("file-claim"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claim.sh"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("reads the Node call shape as well as the bash one", () => {
		const r = run(
			build({
				claude: region(triggerRule("dirty-turn", "scripts/guard-dirty.js")),
				files: {
					"docs/agents/rules/dirty-turn.txt": "Never end a turn dirty.\n",
					"scripts/guard-dirty.js":
						'const { readRuleText } = require("./lib/rule-text");\nconsole.log(readRuleText("dirty-turn"));\n',
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-dirty.js"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it.each([
		[
			"single-line",
			'console.log(readRuleTextOr("dirty-turn", "Never end a turn dirty.", "guard-dirty"));\n',
		],
		[
			"multi-line",
			'console.log(\n\treadRuleTextOr(\n\t\t"dirty-turn",\n\t\t"Never end a turn dirty.",\n\t\t"guard-dirty",\n\t),\n);\n',
		],
	])("reads a %s readRuleTextOr call as the guard's emitter", (_, call) => {
		const r = run(
			build({
				claude: region(triggerRule("dirty-turn", "scripts/guard-dirty.js")),
				files: {
					"docs/agents/rules/dirty-turn.txt": "Never end a turn dirty.\n",
					"scripts/guard-dirty.js": `const { readRuleTextOr } = require("./lib/rule-text");\n${call}`,
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-dirty.js"),
				},
			}),
		);
		expect(r.kinds).toEqual([]);
	});

	it("fails an emitter naming a fragment that does not exist", () => {
		const r = run(
			build({
				claude: region(
					"- Stay on `main`. **Enforced** (#110): `scripts/guard-claim.sh` denies it.",
				),
				files: {
					"scripts/guard-claim.sh": bashEmitter("typo-in-the-id"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claim.sh"),
				},
			}),
		);
		expect(r.kinds).toContain("EMITTED-MISSING");
		expect(
			r.json.findings.find((f) => f.kind === "EMITTED-MISSING")?.detail,
		).toMatch(/fails at hook time/);
	});

	it("fails an empty fragment as UNREADABLE-FRAGMENT, which a guard would print as nothing at all", () => {
		const r = run(
			build({
				claude: region(triggerRule("file-claim", "scripts/guard-claim.sh")),
				files: {
					"docs/agents/rules/file-claim.txt": "\n   \n",
					"scripts/guard-claim.sh": bashEmitter("file-claim"),
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-claim.sh"),
				},
			}),
		);
		expect(r.kinds).toContain("UNREADABLE-FRAGMENT");
	});

	it("reads a trigger sitting outside any guard-registry region", () => {
		const root = build({
			claude: `${region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh` denies it.",
			)}\n## Gotchas\n\n- The claim protocol is in \`rule:no-such-rule\`.\n`,
			files: {
				"scripts/guard-branch.sh": "#!/usr/bin/env bash\n",
				[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
			},
		});
		expect(run(root).kinds).toContain("ORPHAN-TRIGGER");
	});

	it("collects a trigger under any marker, not just **Enforced**", () => {
		const r = run(
			build({
				claude: region(
					"- **Release a guarded file when done.** The rule is in `rule:release-discipline`. **Unenforced** (#121): nothing makes a session call it.",
				),
				files: {
					"scripts/guard-branch.sh": "#!/usr/bin/env bash\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring("scripts/guard-branch.sh"),
				},
			}),
		);
		expect(r.kinds).toContain("ORPHAN-TRIGGER");
	});
});
