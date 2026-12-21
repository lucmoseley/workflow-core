// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { latchesAt, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { markersDir } from "./marker-root.js";
import { readRuleText } from "./rule-text.js";

const CORE = "guard-tracker-rules";
const STORE = path.resolve(__dirname, "..", "..", "docs", "agents", "rules");

let dir: string;
let root: string;
let logs: string[];

beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "tracker-rules-")),
	);
	root = path.join(dir, "root");
	fs.mkdirSync(root);
	logs = [];
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

type Payload = Record<string, unknown>;

const buildBash = (command: string, session = "test"): Payload => ({
	session_id: session,
	tool_name: "Bash",
	tool_input: { command },
});

function emission(
	payload: Payload,
	{ cwd = root, env = {} }: { cwd?: string; env?: Record<string, string> } = {},
) {
	const r = runCore(CORE, payload, { root, cwd, env });
	logs.push(...r.logs);
	return r.output as Record<string, string>;
}

const RULE_CAP = 4000;

const CREATE =
	'gh issue create --title "t" --body "b" --label takes:implement --label kind:ticket';

const MAPPED: [string, string[], string][] = [
	[
		CREATE,
		[
			"create-command-shape",
			"takes-value-vocabulary",
			"issue-parent-unplaced",
			"issue-created-assigned",
			"citation-inferred-number",
		],
		"a creation",
	],
	[
		"gh issue close 2497 --comment 'done'",
		["close-outstanding-line", "ticket-criteria-unticked"],
		"a close",
	],
	[
		'gh issue edit 2497 --body "new body"',
		["issue-body-raw-write"],
		"a body write",
	],
	[
		"gh issue edit 2497 --body-file /tmp/b.md",
		["issue-body-raw-write"],
		"the body-file spelling of the same write",
	],
	["gh issue edit 2497 --add-assignee @me", ["issue-claim-scope"], "a claim"],
	[
		"gh issue comment 2497 --body-file -",
		["citation-number-first"],
		"a comment, where a citation is written",
	],
	[
		'gh issue comment 2497 --body "**Blocked** — waiting on the pin bumps."',
		["blocked-ticket-gate", "citation-number-first"],
		"a comment opening **Blocked",
	],
	[
		"gh issue comment 2497 --body-file - <<'EOF'\n**Blocked:** no adopter has bumped.\nEOF",
		["blocked-ticket-gate", "citation-number-first"],
		"the same comment as a quoted heredoc",
	],
	[
		'gh issue comment 2862 --body "**Refused attempt 12:** not quiet."',
		["blocked-ticket-gate", "citation-number-first"],
		"a comment opening **Refused attempt (#3111)",
	],
	[
		"gh issue comment 1099 --body-file - <<'EOF'\nStill not ready.\n\n**Gated on:** the menu ships.\n**Gate basis:** #1098 is open.\nEOF",
		["blocked-ticket-gate", "citation-number-first"],
		"a comment carrying a **Gated on: line after other text (#8380)",
	],
	[
		"gh issue comment 1099 --body-file - <<'EOF'\nNot before Tuesday.\n**Gated until:** 2026-12-22\nEOF",
		["blocked-ticket-gate", "citation-number-first"],
		"a comment carrying a **Gated until: line (#8380)",
	],
	[
		"gh issue comment 1099 --body-file - <<'EOF'\nThe shape is:\n\n```\n**Gated on:** the menu ships.\n```\nEOF",
		["citation-number-first"],
		"a comment quoting a gate line inside a code fence",
	],
	[
		'gh issue comment 1099 --body "Gated on nothing; building it now."',
		["citation-number-first"],
		"a comment naming a gate in prose, with no gate line",
	],
	[
		'gh issue comment 2862 --body "**Refused:** the relabel."',
		["citation-number-first"],
		"a **Refused comment that records no attempt",
	],
	[
		'gh issue comment 2497 --body "Done. No longer **Blocked**."',
		["citation-number-first"],
		"a comment naming Blocked after its opening",
	],
	[
		"gh api --method POST repos/o/r/issues/2497/sub_issues -F sub_issue_id=1",
		["dependency-edge-false-success"],
		"a sub-issue link",
	],
	[
		"gh api repos/o/r/issues/2497/dependencies/blocked_by",
		["dependency-edge-false-success"],
		"a blocker read",
	],
	[
		"gh api --method DELETE repos/o/r/issues/2497/sub_issue -F sub_issue_id=1",
		["dependency-edge-false-success"],
		"the singular DELETE spelling the re-root takes",
	],
	[
		'node scripts/issue-body.js tick 2592 --match "some criterion"',
		["issue-body-success-signal"],
		"an issue-body.js subcommand, which is not a `gh` call at all",
	],
	[
		"./scripts/issue-body.js tick 2592 --match x",
		["issue-body-success-signal"],
		"the same script run directly, with no `node` in front",
	],
	[
		'gh issue comment 2592 --body "run node scripts/issue-body.js tick 12 first"',
		["citation-number-first"],
		"a QUOTED body naming the script and a writing subcommand, which spends no latch",
	],
	[
		"gh issue comment 2592 --body-file $CLAUDE_JOB_DIR/tmp/body.md",
		["job-dir-path-unresolved", "citation-number-first"],
		"a comment whose body file sits under the job directory",
	],
	[
		"gh issue create --title t --body-file /home/x/.claude/jobs/abc/tmp/b.md",
		[
			"job-dir-path-unresolved",
			"create-command-shape",
			"takes-value-vocabulary",
			"issue-parent-unplaced",
			"issue-created-assigned",
			"citation-inferred-number",
		],
		"the expanded job-dir spelling, for a hook environment with no CLAUDE_JOB_DIR",
	],
	[
		"gh api --method PATCH repos/o/r/issues/comments/1 -F body=@$CLAUDE_JOB_DIR/tmp/b.md",
		["job-dir-path-unresolved"],
		"the `-F body=@<path>` spelling, which names no `--body-file` flag",
	],
	[
		"cat $CLAUDE_JOB_DIR/tmp/body.md | gh issue comment 2592 --body-file -",
		["job-dir-path-unresolved", "citation-number-first"],
		"the PIPED spelling, whose path is in a segment `gh` does not appear in",
	],
	[
		"gh issue edit 2592 --body-file $CLAUDE_JOB_DIR/tmp/b.md",
		["job-dir-path-unresolved", "issue-body-raw-write"],
		"a body write whose file sits under the job directory",
	],
	[
		'gh issue close 2592 --comment "$(cat $CLAUDE_JOB_DIR/tmp/b.md)"',
		[
			"job-dir-path-unresolved",
			"close-outstanding-line",
			"ticket-criteria-unticked",
		],
		"the documented resolution route, whose comment substitutes a file under the job directory",
	],
	[
		"gh issue edit 2497 --body=new",
		["issue-body-raw-write"],
		"the `=`-joined body flag",
	],
	[
		"gh issue edit 2497 -b new",
		["issue-body-raw-write"],
		"gh's short body flag",
	],
	[
		"gh issue edit 2497 -F body.md",
		["issue-body-raw-write"],
		"gh's short body-file flag",
	],
	[
		"gh issue edit 2497 --add-assignee=@me",
		["issue-claim-scope"],
		"the `=`-joined assignee flag",
	],
	[
		"gh api repos/o/r/issues/2497/sub_issues?per_page=100",
		["dependency-edge-false-success"],
		"the PAGED read, whose query string an end-anchored arm would miss",
	],
	[
		'gh api "repos/o/r/issues/2497/sub_issues?per_page=100"',
		["dependency-edge-false-success"],
		"the QUOTED paged read, which the parser masks (#4030)",
	],
	[
		"gh api repos/o/r/issues/2497/dependencies/blocking",
		["dependency-edge-false-success"],
		"the other side of the dependency edge",
	],
	[
		"gh issue edit 2497 --add-assignee @me --body new",
		["issue-body-raw-write", "issue-claim-scope"],
		"a claim and a body write on one command",
	],
	["gh pr checks 5", ["gh-cli-limits"], "a checks read, which 403s"],
	[
		'gh pr view 5 --json "number,statusCheckRollup"',
		["gh-cli-limits"],
		"a QUOTED field list, which the parser masks",
	],
	[
		"gh api repos/o/r/commits/abc/check-runs",
		["gh-cli-limits"],
		"the REST check-runs endpoint",
	],
	[
		"gh run list --commit abc",
		["gh-cli-limits"],
		"a commit-filtered run list, which comes back empty",
	],
	[
		"gh issue view 2493 --comments",
		["gh-cli-limits"],
		"a comments read, empty on a zero-comment issue",
	],
	[
		"gh issue edit 2497 --add-label kind:ticket",
		["triage-role-labels"],
		"any label edit",
	],
	[
		"gh issue edit 2497 --add-label not-urgent",
		["triage-role-labels"],
		"a label merely containing `urgent`",
	],
	[
		'gh issue edit 2497 --add-label "kind:ticket,urgent"',
		["urgent-label", "triage-role-labels"],
		"`urgent` inside a quoted comma list",
	],
	[
		"gh pr edit 5 --remove-label urgent",
		["urgent-label", "triage-role-labels"],
		"a removal, on a pull request",
	],
];

const occurrences = (ctx: string, text: string) => {
	const out: [number, number][] = [];
	for (let at = ctx.indexOf(text); at >= 0; at = ctx.indexOf(text, at + 1))
		out.push([at, at + text.length]);
	return out;
};

const idsIn = (ctx: string) => {
	const found = fs
		.readdirSync(STORE)
		.filter((f) => f.endsWith(".txt"))
		.map((f) => f.replace(/\.txt$/, ""))
		.map((id) => ({ id, spans: occurrences(ctx, readRuleText(id)) }));
	const nested = ([s, e]: [number, number]) =>
		found.some(({ spans }) =>
			spans.some(([from, to]) => from <= s && e <= to && to - from > e - s),
		);
	return found
		.map(({ id, spans }) => ({ id, first: spans.find((sp) => !nested(sp)) }))
		.filter(({ first }) => first !== undefined)
		.sort((a, b) => (a.first?.[0] ?? 0) - (b.first?.[0] ?? 0))
		.map(({ id }) => id);
};

describe("each mapped shape is handed its row's rules, and refused nothing", () => {
	it.each(MAPPED)("%s — %s", (command, ids) => {
		const out = emission(buildBash(command));
		expect(out).not.toBeNull();
		expect(out.permissionDecision).toBeUndefined();
		expect(idsIn(out.additionalContext)).toEqual(ids);
	});

	it.each([
		[
			"cd /repo && gh issue create --title t",
			"a creation behind a cd, which an anchored `if` would not reach",
		],
		[
			"/usr/bin/gh issue create --title t",
			"a path-spelled gh, which the basename test catches and an anchored `if` would not",
		],
		["gh issue create --title t | tee out.txt", "a creation piped somewhere"],
	])("%s is handed the creation rules — %s", (command) => {
		const out = emission(buildBash(command));
		expect(idsIn(out.additionalContext)).toContain("create-command-shape");
	});

	describe.each([
		["timeout 5 ", ""],
		["env ", ""],
		['flock /l -c "true; ', '"'],
		['flock /l -c "true\n', '"'],
	])("behind `%s`", (before, after) => {
		it.each([
			"gh issue create --title t",
			"gh issue close 5 --comment x",
			"gh issue edit 5 --add-assignee @me",
			"gh issue comment 5 --body x",
			"node scripts/issue-body.js tick 5 --match x",
		])("%s is handed its bare rules", (command) => {
			const bare = idsIn(emission(buildBash(command)).additionalContext);
			const wrapped = emission(
				buildBash(`${before}${command}${after}`, "wrapped"),
			);
			expect(bare.length).toBeGreaterThan(0);
			expect(idsIn(wrapped.additionalContext)).toEqual(bare);
		});
	});

	it.each([
		["gh -R o/r issue close 5", "close-outstanding-line"],
		["gh issue create --help --title t", "create-command-shape"],
	])("%s is handed its row's rules (#5012)", (command, id) => {
		expect(idsIn(emission(buildBash(command)).additionalContext)).toContain(id);
	});

	it("reads a body path past gh's own -R (#5012)", () => {
		const out = emission(
			buildBash(
				"gh -R o/r issue comment 5 --body-file $CLAUDE_JOB_DIR/tmp/b.md",
			),
		);
		expect(idsIn(out.additionalContext)).toContain("job-dir-path-unresolved");
	});

	it("follows a `-c` string's `cd` into the job tree (#5012)", () => {
		const job = path.join(dir, ".claude", "jobs", "abc");
		fs.mkdirSync(job, { recursive: true });
		const out = emission(
			buildBash(
				`flock /l -c "cd ${job} && gh issue comment 5 --body-file tmp/b.md"`,
			),
			{ cwd: dir, env: { CLAUDE_JOB_DIR: job } },
		);
		expect(idsIn(out.additionalContext)).toContain("job-dir-path-unresolved");
	});

	it.each([
		"gh api repos/o/r/issues/1 --jq '.[] | test(\"/sub_issues\")'",
		"gh api repos/o/r/issues/1 -f note='see /dependencies/blocking'",
	])(
		"%s, an endpoint named only in a flag's value, is not a dependency call (#4030)",
		(command) => {
			expect(
				idsIn(emission(buildBash(command))?.additionalContext ?? ""),
			).not.toContain("dependency-edge-false-success");
		},
	);

	describe("from inside a job tree", () => {
		const jobTree = () => {
			const job = path.join(dir, ".claude", "jobs", "abc");
			fs.mkdirSync(job, { recursive: true });
			return job;
		};
		const idsInJobTree = (command: string) => {
			const job = jobTree();
			return idsIn(
				emission(buildBash(command), {
					cwd: job,
					env: { CLAUDE_JOB_DIR: job },
				})?.additionalContext ?? "",
			);
		};

		it("hands a call with no body path only its own rules, logging nothing (#1731)", () => {
			expect(idsInJobTree("gh issue comment 2592 --body x")).toEqual([
				"citation-number-first",
			]);
			expect(logs).toEqual([]);
		});

		it("judges a ~/ job-dir path on its shape where HOME is empty (#4611)", () => {
			const out = emission(
				buildBash(
					"gh issue comment 5 --body-file ~/.claude2/jobs/abc/tmp/b.md",
				),
				{ cwd: dir, env: { HOME: "" } },
			);
			expect(idsIn(out?.additionalContext ?? "")).toContain(
				"job-dir-path-unresolved",
			);
		});

		it.each([
			["gh issue comment 5 --body-file ~/j/b.md", true],
			["gh api repos/o/r/issues --input ~/j/b.md", true],
			["gh issue comment 5 --body-file=~/j/b.md", false],
			["gh issue comment 5 -F~/j/b.md", false],
			["gh api repos/o/r/issues --input=~/j/b.md", false],
			["gh api repos/o/r/issues -F body=@~/j/b.md", false],
		])(
			"%s reads its ~ as under HOME: %s, as bash does (#6611)",
			(command, underHome) => {
				const job = path.join(dir, "j");
				fs.mkdirSync(job, { recursive: true });
				const ids = idsIn(
					emission(buildBash(command), {
						cwd: dir,
						env: { HOME: dir, CLAUDE_JOB_DIR: job },
					})?.additionalContext ?? "",
				);
				expect(ids.includes("job-dir-path-unresolved")).toBe(underHome);
			},
		);

		it("follows a cd into the job tree from outside it", () => {
			const out = emission(
				buildBash(
					"cd $CLAUDE_JOB_DIR && gh issue comment 5 --body-file tmp/b.md",
				),
				{ cwd: dir, env: { CLAUDE_JOB_DIR: jobTree() } },
			);
			expect(idsIn(out.additionalContext)).toContain("job-dir-path-unresolved");
		});

		it.each([
			"gh issue comment 5 --body-file tmp/b.md",
			"gh issue comment 5 --body-file=tmp/b.md",
			"gh issue comment 5 -F tmp/b.md",
			"gh issue comment 5 -Ftmp/b.md",
			'gh issue comment 5 --body-file "tmp/b.md"',
			"gh issue create -t x -F tmp/b.md",
			"gh api repos/o/r/issues/5 -F body=@tmp/b.md",
			"gh api repos/o/r/issues/5 --field body=@tmp/b.md",
			"gh api repos/o/r/issues/5 --input tmp/b.json",
			"cat tmp/b.md | gh issue comment 5 --body-file -",
			'gh issue close 5 --comment "$(cat tmp/b.md)"',
		])("%s draws the job-dir rule", (command) => {
			expect(idsInJobTree(command)).toContain("job-dir-path-unresolved");
		});

		it.each([
			"gh issue comment 5 -R o/r --body x",
			"gh api repos/o/r/issues/5",
			'gh issue comment 5 --body "| a/b | c |"',
			'gh issue comment 5 --body "see $CLAUDE_JOB_DIR/tmp/x"',
			"gh api repos/o/r/issues/5 -F title=a/b",
			"gh issue comment 5 --body-file -",
			'gh issue comment 5 --body-file "$B"',
			"cd /elsewhere && gh issue comment 5 --body-file tmp/b.md",
			"node scripts/x.js a/b && gh issue comment 5 --body x",
			"cat -n | gh issue comment 5 --body-file -",
			"gh issue comment 5 --body-file b.md",
			"cat notes.md; gh issue comment 5 --body x",
			"gh api graphql -F q=@q.graphql",
			"gh issue create -t x -lFix/y",
			"gh issue close 5 -rFoo/x",
			"gh workflow run ci -F ref=a/b && gh issue comment 5 --body y",
			"gh issue comment 5 --body-file $HOME/b.md",
			"gh issue comment 5 --body-file ~/b.md",
			"sed -n 1p tmp/b.md | gh issue comment 5 --body-file -",
			"gh issue comment 5 --body-file - < tmp/b.md",
		])("%s draws no job-dir rule", (command) => {
			expect(idsInJobTree(command)).not.toContain("job-dir-path-unresolved");
		});
	});

	it("hands a `waiting:` edit its vocabulary and the role table in one envelope, and nothing on the next label edit (#2023)", () => {
		const edit = buildBash(
			"gh issue edit 2497 --remove-label=waiting:external",
		);
		const first = emission(edit);
		expect(first.permissionDecision).toBeUndefined();
		expect(idsIn(first.additionalContext)).toEqual([
			"waiting-external-vocabulary",
			"triage-role-labels",
		]);
		expect(emission(edit)).toBeNull();
	});

	it("fits `urgent` and the `waiting:` vocabulary in one envelope when one edit names both (#2023)", () => {
		const edit = buildBash(
			"gh issue edit 2497 --add-label urgent,waiting:external",
		);
		expect(idsIn(emission(edit).additionalContext)).toEqual([
			"urgent-label",
			"waiting-external-vocabulary",
			"triage-role-labels",
		]);
	});

	it("frames the rules by naming where they are authored", () => {
		const ctx = emission(buildBash(CREATE)).additionalContext;
		expect(ctx).toContain("docs/agents/issue-tracker.md");
		expect(ctx).toContain("the vendored defaults are not this repo's");
	});

	it("emits in priority order, so a truncated delivery keeps the costliest rule", () => {
		const ids = idsIn(emission(buildBash(CREATE)).additionalContext);
		expect(ids[0]).toBe("create-command-shape");
	});

	it("spends little of the cap on the widest row, so a later id still fits", () => {
		const ctx = emission(buildBash(CREATE)).additionalContext;
		expect(Buffer.byteLength(ctx, "utf8")).toBeLessThan(RULE_CAP);
	});
});

const carries = (id: string, clause: string) =>
	expect(readRuleText(id).replace(/\s+/g, " ")).toContain(clause);

describe("each injected rule still carries the clause it exists for", () => {
	it("a clause no fragment carries fails", () => {
		expect(() => carries("takes-value-vocabulary", "takes:whatever")).toThrow();
	});

	it.each([
		["`takes:wayfinder`", "/wayfinder <n>"],
		["`takes:to-spec`", "/to-spec <n>"],
		["`takes:to-tickets`", "/to-tickets <n>"],
		["`takes:implement`", "/implement <n>"],
		["`takes:triage`", "/triage <n>"],
		["`takes:human`", "An act only the founder's hands can do"],
		["`takes:children`", "A container"],
	])("keeps %s and what it routes to", (value, meaning) => {
		carries("takes-value-vocabulary", value);
		carries("takes-value-vocabulary", meaning);
	});

	it.each([
		["create-command-shape", "pass the body by `--body-file -`"],
		["issue-parent-unplaced", "is placed before anything else"],
		["issue-created-assigned", "is created unassigned"],
		["close-outstanding-line", "Every close says what is still outstanding"],
		["ticket-criteria-unticked", "never batch-ticked"],
		["issue-body-raw-write", "goes through `scripts/issue-body.js`"],
		["issue-claim-scope", "working right now, and only that one"],
		[
			"dependency-edge-false-success",
			"a false success is the ordinary failure",
		],
		[
			"dependency-edge-false-success",
			"At 7 layers, give the new issue the **same parent**",
		],
		[
			"dependency-edge-false-success",
			"At 100 children, closed ones counted, a peer does not help",
		],
		["citation-number-first", "Number before title, always"],
		["gh-cli-limits", "re-run an empty result once before believing it"],
		["gh-cli-limits", "is the working route"],
		["urgent-label", "never writes it"],
		["urgent-label", "holds until the issue closes"],
		["triage-role-labels", "Create none of"],
		["waiting-external-vocabulary", "The value set is closed at one value"],
	])("%s keeps %s", (id, clause) => carries(id, clause));
});

describe("the issue-body.js limb knows every subcommand the script has", () => {
	const script = fs.readFileSync(
		path.resolve(__dirname, "..", "issue-body.js"),
		"utf8",
	);
	const usage = script.match(/const USAGE = `([\s\S]*?)`;/);
	if (!usage) throw new Error("no USAGE block in scripts/issue-body.js");
	const declared = usage[1]
		.split("\n")
		.map((l) => l.match(/^ {2}([a-z][a-z-]*) +<issue>/))
		.filter((m): m is RegExpMatchArray => m !== null)
		.map((m) => m[1]);

	it("tells a run of each writing subcommand, and not `show`", () => {
		expect(declared.length).toBeGreaterThan(4);
		const told = declared.filter((sub) => {
			const out = emission(
				buildBash(`node scripts/issue-body.js ${sub} 1`, `sess-${sub}`),
			);
			return (
				out !== null &&
				idsIn(out.additionalContext).includes("issue-body-success-signal")
			);
		});
		expect(told.sort()).toEqual(declared.filter((s) => s !== "show").sort());
	});
});

describe("it says it once", () => {
	it("is silent on a session's second creation, and speaks to a new session", () => {
		expect(emission(buildBash(CREATE, "sess-A"))).not.toBeNull();
		expect(emission(buildBash(CREATE, "sess-A"))).toBeNull();
		expect(emission(buildBash(CREATE, "sess-B"))).not.toBeNull();
	});

	it.each(MAPPED)("%s is silent the second time — %s", (command) => {
		const session = `sess-${command.length}-${command.slice(-6)}`;
		expect(emission(buildBash(command, session))).not.toBeNull();
		expect(emission(buildBash(command, session))).toBeNull();
	});

	it("a shape whose ids a session has not met still speaks to it", () => {
		expect(emission(buildBash(CREATE, "sess-mixed"))).not.toBeNull();
		const out = emission(
			buildBash("gh issue close 1 --comment x", "sess-mixed"),
		);
		expect(idsIn(out.additionalContext)).toEqual([
			"close-outstanding-line",
			"ticket-criteria-unticked",
		]);
	});

	it("a subagent under a session already told is told too", () => {
		expect(emission(buildBash(CREATE, "sess-C"))).not.toBeNull();
		expect(
			emission({ ...buildBash(CREATE, "sess-C"), agent_id: "sub-1" }),
		).not.toBeNull();
	});
});

describe("the prelude's latch is written after the emission", () => {
	const preludeMarker = () =>
		path.join(
			markersDir(root),
			".rule-injected-warn.tracker-rules-prelude-main-test",
		);

	it("marks it once the envelope has gone out", () => {
		expect(emission(buildBash(CREATE))).not.toBeNull();
		expect(fs.existsSync(preludeMarker())).toBe(true);
	});

	it("leaves it unmarked where the envelope will not render, so the framing is still owed", () => {
		vi.stubEnv("WFC_RULES_DIR", fs.mkdtempSync(path.join(dir, "store-")));
		expect(emission(buildBash(CREATE)).permissionDecision).toBe("deny");
		expect(fs.existsSync(preludeMarker())).toBe(false);
		vi.unstubAllEnvs();
		const out = emission(buildBash(CREATE));
		expect(out.additionalContext).toContain("docs/agents/issue-tracker.md");
	});
});

describe("a command the table does not map is handed nothing", () => {
	it.each([
		["gh issue view 2493", "a body read"],
		[
			"gh issue view 2493 --json comments",
			"the comments read gh-cli-limits prescribes",
		],
		["gh run list --branch main", "the working run-list route"],
		["gh pr view 5 --json number", "a field list without the rollup"],
		["gh issue list --label kind:ticket", "a list"],
		["gh issue reopen 2493", "a subcommand with no row"],
		["gh pr create --title t", "a creation on the wrong resource"],
		["gh pr edit 5 --body x", "a body write on the wrong resource"],
		[
			"gh issue edit 2497 --title t",
			"a field-only edit, which engages no `gh issue edit` row",
		],
		[
			"gh issue edit 2497 --remove-assignee @me",
			"a release, which is not a claim",
		],
		[
			"gh api repos/o/r/issues/2497",
			"a plain issue read, which is not a dependency endpoint",
		],
		[
			"gh api --method POST repos/o/r/issues -f title=x",
			"the API spelling of a creation, deliberately out of this core's table",
		],
		[
			"git commit -m 'gh issue create'",
			"the words inside another command's argument",
		],
		[
			"grep -rn 'gh issue create' scripts",
			"a search for the shape, which must not fire on itself",
		],
		[
			"grep -n foo scripts/issue-body.js",
			"a read of the script, which must not spend the write rule's one latch",
		],
		[
			"cat scripts/issue-body.js",
			"the same, with the script as the last word of the command",
		],
		[
			"node scripts/issue-body.js frobnicate 2592",
			"a word after the script that is not one of its subcommands",
		],
		[
			"node scripts/issue-body.js show 2592",
			"the script's own READ, which writes nothing and so has no success signal",
		],
	])("%s emits nothing — %s", (command) => {
		expect(emission(buildBash(command))).toBeNull();
	});

	it("a payload with no tool input at all is handed nothing", () => {
		expect(emission({ session_id: "test", tool_name: "Bash" })).toBeNull();
	});
});

describe("what it cannot resolve, it records and allows", () => {
	it("keeps only the standalone framing, and logs, when the payload carries no session", () => {
		const out = emission({
			tool_name: "Bash",
			tool_input: { command: CREATE },
		});
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toContain("docs/agents/triage-labels.md");
		expect(out.additionalContext).toContain("docs/agents/issue-tracker.md");
		expect(out.additionalContext).not.toContain("takes:children");
		expect(logs.join("\n")).toMatch(/no session_id in payload/);
	});

	it("writes nothing at all on a gh call it was never going to judge", () => {
		const out = emission({
			tool_name: "Bash",
			tool_input: { command: "gh issue view 1" },
		});
		expect(out).toBeNull();
		expect(logs).toEqual([]);
	});

	it("refuses the call when the fragment cannot be read, naming the leading rule id", () => {
		vi.stubEnv("WFC_RULES_DIR", fs.mkdtempSync(path.join(dir, "store-")));
		const out = emission(buildBash(CREATE));
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain("job-dir-path-unresolved");
		expect(out.permissionDecisionReason).toMatch(/^guard-tracker-rules: /);
	});
});

describe("the wiring reaches the non-`gh` shape", () => {
	it("registers guard-tracker-rules on every Bash call", () => {
		const manifest = JSON.parse(
			fs.readFileSync(path.join(__dirname, "guard-cores.json"), "utf8"),
		);
		const rows = Object.values(manifest)
			.flat()
			.filter((r) => (r as { name?: string }).name === CORE);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ core: "tracker-rules.js", tools: "Bash" });
		expect(rows[0]).not.toHaveProperty("if");
		expect(
			idsIn(
				emission(buildBash("node scripts/issue-body.js tick 1"))
					.additionalContext,
			),
		).toEqual(["issue-body-success-signal"]);
	});
});

describe("in a plugin install (#1010)", () => {
	it("names both tracker docs at the plugin root", () => {
		const core = path.join(dir, "core");
		fs.mkdirSync(path.join(core, "docs", "agents"), { recursive: true });
		for (const f of ["issue-tracker.md", "triage-labels.md"])
			fs.writeFileSync(path.join(core, "docs", "agents", f), "");
		vi.stubEnv("WFC_SCRIPT_ROOT", core);
		vi.stubEnv("WFC_RULES_DIR", STORE);
		const ctx = emission(
			buildBash("gh issue close 1 --comment x", "sess-install"),
		).additionalContext;
		expect(ctx).toContain(
			`${core}/docs/agents/issue-tracker.md and ${core}/docs/agents/triage-labels.md are their home`,
		);
	});
});

describe("the cases a mutant must not survive (#2792)", () => {
	const ids = (command: string, opts?: Parameters<typeof emission>[1]) => {
		const out = emission(buildBash(command), opts);
		return out === null ? [] : idsIn(out.additionalContext);
	};

	it.each([
		["gh run list -c abc", "gh's short spelling of --commit"],
		["gh issue view 2493 -c", "gh's short spelling of --comments"],
	])("%s is told the CLI limits — %s", (command) => {
		expect(ids(command)).toEqual(["gh-cli-limits"]);
	});

	it.each([
		[
			"gh run list -c=abc",
			"a short flag's `=`-joined form, which only a long flag has",
		],
		["gh issue edit 2497 --bodyx y", "a flag that merely starts like --body"],
		[
			"gh api repos/o/r/issues/2497/sub_issue_priority",
			"an endpoint that merely starts like /sub_issue",
		],
		[
			'gh pr view 5 --json status"Check"Rollup',
			"a field list whose raw text never spells the rollup",
		],
		[
			"gh pr create --title issue",
			"the row's words present but not in place after gh",
		],
		[
			"node scripts/issue-body.js.bak tick 1",
			"a script whose name only contains issue-body.js",
		],
		[
			'node "scripts/issue-body.js" tick 1',
			"a quoted script word, which the masked gate never sees (mantahostels#2652)",
		],
	])("%s emits nothing — %s", (command) => {
		expect(emission(buildBash(command))).toBeNull();
	});

	it("reads the singular sub-issue endpoint with a query string", () => {
		expect(ids("gh api repos/o/r/issues/2497/sub_issue?x=1")).toEqual([
			"dependency-edge-false-success",
		]);
	});

	it("reads a `waiting:` value only as a prefix, never inside a label", () => {
		expect(ids("gh issue edit 2497 --add-label awaiting-review")).toEqual([
			"triage-role-labels",
		]);
	});

	it("hands a pull request's `waiting:` edit its vocabulary", () => {
		expect(ids("gh pr edit 5 --add-label waiting:external")).toEqual([
			"waiting-external-vocabulary",
			"triage-role-labels",
		]);
	});

	it.each([
		['gh issue comment 1 --body "  **Blocked** on #7"', "after leading space"],
		['gh issue comment 1 -b "**Blocked** on #7"', "under gh's short -b"],
	])("reads a comment opening **Blocked %s", (command) => {
		expect(ids(command)).toEqual([
			"blocked-ticket-gate",
			"citation-number-first",
		]);
	});

	it("does not call a body Blocked where part of it cannot be read", () => {
		expect(
			ids('gh issue comment 1 --body "**Blocked** on #7" --body "$(date)"'),
		).toEqual(["citation-number-first"]);
	});

	it("reads a body file under `~` through the command's HOME", () => {
		fs.writeFileSync(path.join(dir, "b.md"), "**Blocked** on #7\n");
		expect(
			ids("gh issue comment 1 --body-file ~/b.md", { env: { HOME: dir } }),
		).toEqual(["blocked-ticket-gate", "citation-number-first"]);
	});

	it("reads a `~` joined to its body-file flag against the cwd, where a body file under `~` reads through the command's HOME (#6611)", () => {
		const home = { cwd: root, env: { HOME: dir } };
		let session = 0;
		const gated = (flag: string) =>
			idsIn(
				emission(
					buildBash(`gh issue comment 1 ${flag}~/b.md`, `s${session++}`),
					home,
				).additionalContext,
			).includes("blocked-ticket-gate");
		fs.writeFileSync(path.join(dir, "b.md"), "**Blocked** on #7\n");
		for (const flag of ["--body-file=", "-F"]) expect(gated(flag)).toBe(false);
		fs.mkdirSync(path.join(root, "~"));
		fs.writeFileSync(path.join(root, "~", "b.md"), "**Blocked** on #7\n");
		for (const flag of ["--body-file=", "-F"]) expect(gated(flag)).toBe(true);
	});

	it("logs a body file it cannot read, and judges the rest of the call", () => {
		fs.mkdirSync(path.join(dir, "b.md"));
		expect(
			ids(`gh issue comment 1 --body-file ${path.join(dir, "b.md")}`),
		).toEqual(["citation-number-first"]);
		expect(logs).toContain(
			"could not read the body file of a gh issue comment — rule:blocked-ticket-gate not judged",
		);
	});

	it("reads a job directory named only by CLAUDE_JOB_DIR, not by its shape", () => {
		const job = path.join(dir, "plain", "job");
		expect(
			ids(`gh issue comment 1 --body-file ${job}/b.md`, {
				env: { CLAUDE_JOB_DIR: job },
			}),
		).toEqual(["job-dir-path-unresolved", "citation-number-first"]);
	});
});

describe("a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const fromWorktree = () =>
		runCore(CORE, buildBash(CREATE, "sess-wt"), {
			root: at.main,
			worktree: at.worktree,
		}).output;

	it("latches its rules in the main checkout's marker store, and reads them there", () => {
		expect(fromWorktree()).not.toBeNull();
		expect(latchesAt(at.main)).not.toEqual([]);
		expect(latchesAt(at.worktree)).toEqual([]);
		expect(fromWorktree()).toBeNull();
	});
});
