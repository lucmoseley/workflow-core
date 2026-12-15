// @vitest-environment node
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ghAnswerHandler } from "./lib/gh-fake.ts";
import { installGhServer, stubGhScript } from "./lib/gh-stub.ts";
import {
	defineTemplate,
	initGitRepo,
	mkScratchDir,
} from "./lib/git-fixture.ts";
import { findAddedUnits, judgeTickets } from "./lib/machinery-assessment.mts";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.join(__dirname, "check-machinery-assessment.mts");
const ROOT = path.join(__dirname, "..");
const NOT_FOUND = path.join(__dirname, "lib/fixtures/gh/not-found.json");

const GATES = "scripts/lib/precommit-gates.js";
const MSG_ROWS = "scripts/lib/commit-msg-rows.js";

const gates = (...ids: string[]) =>
	`const ROWS = [\n${ids.map((id) => `\t{ id: "${id}", policy: "gate" },`).join("\n")}\n];\n`;

const unitsBetween = (
	before: Record<string, string>,
	after: Record<string, string>,
) =>
	findAddedUnits(
		[...new Set([...Object.keys(before), ...Object.keys(after)])].map((p) => ({
			path: p,
			from: p in before ? p : null,
			deleted: !(p in after),
		})),
		(owns, side) =>
			Object.entries(side === "HEAD" ? before : after)
				.filter(([p]) => owns(p))
				.map(([p, text]) => ({ path: p, text })),
	).map((u) => `${u.kind} ${u.key}`);

describe("findAddedUnits", () => {
	it("names a new row", () => {
		expect(
			unitsBetween({ [GATES]: gates("a") }, { [GATES]: gates("a", "b") }),
		).toEqual(["GATE-ROW b"]);
	});

	it("names each row of a new row file", () => {
		expect(unitsBetween({}, { [GATES]: gates("a") })).toEqual(["GATE-ROW a"]);
	});

	it.each<{
		case: string;
		before: Record<string, string>;
		after: Record<string, string>;
	}>([
		{
			case: "a modified row",
			before: { [GATES]: gates("a") },
			after: { [GATES]: `${gates("a")}// policy changed\n` },
		},
		{
			case: "a row moved between row files",
			before: { [GATES]: gates("a", "b"), [MSG_ROWS]: gates() },
			after: { [GATES]: gates("a"), [MSG_ROWS]: gates("b") },
		},
		{
			case: "a renamed row",
			before: { [GATES]: gates("a", "old") },
			after: { [GATES]: gates("a", "new") },
		},
		{
			case: "a file no surface owns",
			before: { "scripts/x.js": gates() },
			after: { "scripts/x.js": gates("a") },
		},
	])("does not fire on $case", ({ before, after }) => {
		expect(unitsBetween(before, after)).toEqual([]);
	});

	it("names a core added to guard-cores.json and a hook entry's script", () => {
		const cores = (...names: string[]) =>
			JSON.stringify({ PreToolUse: names.map((name) => ({ name })) });
		const hooks = (...scripts: string[]) =>
			JSON.stringify({
				hooks: {
					Stop: scripts.map((s) => ({
						hooks: [{ type: "command", command: `node "$R"/../${s}` }],
					})),
				},
			});
		expect(
			unitsBetween(
				{
					"scripts/lib/guard-cores.json": cores("x"),
					"self-plugin/hooks/hooks.json": hooks("scripts/a.js"),
				},
				{
					"scripts/lib/guard-cores.json": cores("x", "y"),
					"self-plugin/hooks/hooks.json": hooks(
						"scripts/a.js",
						"scripts/guard-b.js",
					),
				},
			),
		).toEqual(["HOOK y", "HOOK scripts/guard-b.js"]);
	});

	it("reads a .husky step but not a sourced lib, a comment or a move", () => {
		const before = '. "$R"/scripts/lib/x.sh\nnode scripts/a.js\n';
		expect(
			unitsBetween(
				{ ".husky/pre-commit": before, ".husky/pre-push": "" },
				{
					".husky/pre-commit": `. "$R"/scripts/lib/y.sh\n# node scripts/c.js\nnode scripts/b.js\nnpm run check:x\n`,
					".husky/pre-push": "node scripts/a.js\n",
				},
			),
		).toEqual(["HUSKY-STEP scripts/b.js", "HUSKY-STEP npm run check:x"]);
	});

	it("names a new required resolve line and a new filing refusal", () => {
		const resolve = 'if (!hasLine(comment, "Bound", "\\\\S")) fail();\n';
		const refusal = 'io.fail("no title. Nothing filed.");\n';
		expect(
			unitsBetween(
				{
					"scripts/resolve-ticket.js": resolve,
					"scripts/lib/file-issue-core.js": refusal,
				},
				{
					"scripts/resolve-ticket.js": `${resolve}if (!hasLine(comment, "Cost", "\\\\S")) fail();\n`,
					"scripts/lib/file-issue-core.js": refusal.repeat(2),
				},
			),
		).toEqual(["RESOLVE-LINE Cost", "FILING-REFUSAL Nothing filed."]);
	});
});

const SECTION = [
	"## Machinery assessment",
	"",
	"- Observed faults: the bad landing at #10.",
	"- Overlap: none.",
	"- T: 2 slot-seconds a fire, 5 fires a month.",
	"- c / I: 0.1 catches per ticket; I 600 slot-seconds; S-low.",
	"- Verdict: keep.",
	"- Form: non-blocking.",
	"- Review: 2027-03-15. Success test: 2 true catches.",
	"",
	"## Values",
].join("\n");

interface FakeIssue {
	body?: string;
	pr?: boolean;
}
const fakeReadIssue =
	(issues: Record<number, FakeIssue>): Parameters<typeof judgeTickets>[1] =>
	(n, repo) => {
		expect(repo).toBe("{owner}/{repo}");
		const i = issues[n];
		return i
			? { found: true, body: i.body ?? "", isPr: Boolean(i.pr) }
			: { found: false };
	};

describe("judgeTickets", () => {
	it("passes a cited ticket whose section holds and whose faults resolve", () => {
		expect(
			judgeTickets(
				"Add a gate (#7)\n",
				fakeReadIssue({ 7: { body: SECTION }, 10: {} }),
			),
		).toEqual({ ticket: "#7", faults: [] });
	});

	it("reads a ticket cited as workflow-core#N", () => {
		expect(
			judgeTickets(
				"Add a gate (workflow-core#7)\n",
				fakeReadIssue({ 7: { body: SECTION }, 10: {} }),
			).faults,
		).toEqual([]);
	});

	it("refuses a message citing no ticket", () => {
		expect(judgeTickets("Add a gate\n", fakeReadIssue({})).faults).toEqual([
			expect.stringContaining("cites no ticket"),
		]);
	});

	it("refuses where no cited ticket carries the section", () => {
		expect(
			judgeTickets(
				"Add a gate (#7)\n",
				fakeReadIssue({ 7: { body: "## Values" } }),
			).faults,
		).toEqual([expect.stringContaining("`## Machinery assessment`")]);
	});

	it("passes on any cited ticket whose section holds", () => {
		const broken = SECTION.replace("- Verdict: keep.\n", "");
		expect(
			judgeTickets(
				"Add a gate for #3 (#5, #7)\n",
				fakeReadIssue({
					3: { body: "spec" },
					5: { body: broken },
					7: { body: SECTION },
					10: {},
				}),
			),
		).toEqual({ ticket: "#7", faults: [] });
	});

	it.each([
		{
			case: "an observed fault naming no issue",
			body: SECTION.replace("#10", "#99"),
			fault: "#99, which is no issue",
		},
		{
			case: "an observed fault naming a pull request",
			body: SECTION.replace("#10", "#11"),
			fault: "#11, which is no issue",
		},
		{
			case: "an imagined fault on an S-low unit",
			body: SECTION.replace("the bad landing at #10", "a class we fear"),
			fault: "cites no issue",
		},
		{
			case: "a missing field",
			body: SECTION.replace("- Verdict: keep.\n", ""),
			fault: "no `Verdict:` bullet",
		},
		{
			case: "a review with no date",
			body: SECTION.replace("2027-03-15", "next quarter"),
			fault: "no YYYY-MM-DD review date",
		},
		{
			case: "no severity class",
			body: SECTION.replace("; S-low", ""),
			fault: "no severity class",
		},
	])("refuses $case", ({ body, fault }) => {
		expect(
			judgeTickets(
				"Add (#7)\n",
				fakeReadIssue({ 7: { body }, 10: {}, 11: { pr: true } }),
			).faults,
		).toEqual([expect.stringContaining(fault)]);
	});

	it("passes an imagined fault class on an S-high unit", () => {
		const body = SECTION.replace(
			"the bad landing at #10",
			"a force-push to main, S-high",
		).replace("; S-low", "");
		expect(
			judgeTickets("Add (#7)\n", fakeReadIssue({ 7: { body } })).faults,
		).toEqual([]);
	});
});

const issueServer = installGhServer(
	`const issues = JSON.parse(require("node:fs").readFileSync(env.FAKE_ISSUES, "utf8"));
const n = /issues\\/(\\d+)$/.exec(argv[1] ?? "")?.[1];
const issue = n === undefined ? undefined : issues[n];
if (issue) { out(JSON.stringify(issue)); exit(0); } else { ${ghAnswerHandler(NOT_FOUND)} }
`,
);

const hookedRepo = defineTemplate((at) => {
	const atHooks = path.join(at, "hooks");
	fs.mkdirSync(atHooks);
	fs.writeFileSync(
		path.join(atHooks, "commit-msg"),
		`#!/bin/sh\nexec node ${shellQuote(SCRIPT)} "$1"\n`,
		{ mode: 0o755 },
	);
	const repo = path.join(at, "repo");
	initGitRepo(repo, atHooks);
	fs.mkdirSync(path.join(repo, "scripts/lib"), { recursive: true });
	fs.writeFileSync(path.join(repo, GATES), gates("a"));
	const seed = (...args: string[]) =>
		execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
			cwd: repo,
		});
	seed("add", "-A");
	seed("commit", "-qm", "seed");
});

let scratch: string;
let dir: string;

const ENV = Object.fromEntries(
	Object.entries(process.env).filter(([k]) => !/^WFC_[A-Z0-9_]+_OFF$/.test(k)),
);

const commit = (
	message: string,
	issues: Record<number, object>,
	{ failing = false, env = {} }: { failing?: boolean; env?: object } = {},
) => {
	const issuesFile = path.join(scratch, "issues.json");
	fs.writeFileSync(issuesFile, JSON.stringify(issues));
	const run = {
		...ENV,
		WFC_PLUGIN_ROOT: ROOT,
		FAKE_ISSUES: issuesFile,
		...stubGhScript(scratch, issueServer().script, { failing }).env,
		...env,
	};
	spawnSync("git", ["add", "-A"], { cwd: dir, env: run });
	const r = spawnSync("git", ["commit", "-q", "-m", message], {
		cwd: dir,
		env: run,
		encoding: "utf8",
	});
	return { status: r.status, out: r.stdout + r.stderr };
};

const writeGates = (text: string) =>
	fs.writeFileSync(path.join(dir, GATES), text);

describe("check-machinery-assessment as a commit-msg hook (#8042)", () => {
	beforeEach(() => {
		scratch = hookedRepo.instantiate(mkScratchDir("machinery-assessment-"));
		dir = path.join(scratch, "repo");
	});
	afterEach(() => {
		fs.rmSync(scratch, { recursive: true, force: true });
	});

	it("refuses a new row whose ticket carries no section", () => {
		writeGates(gates("a", "b"));
		const r = commit("Add gate b (#7)", { 7: { body: "## Values" } });
		expect(r.status, r.out).toBe(1);
		expect(r.out).toContain("GATE-ROW b");
		expect(r.out).toContain("`## Machinery assessment`");
	});

	it("passes a new row whose ticket carries the section", () => {
		writeGates(gates("a", "b"));
		const r = commit("Add gate b (#7)", { 7: { body: SECTION }, 10: {} });
		expect(r.status, r.out).toBe(0);
	});

	it("passes a modified row without reading the tracker", () => {
		writeGates(`${gates("a")}// reworded\n`);
		const r = commit("Reword gate a", {}, { failing: true });
		expect(r.status, r.out).toBe(0);
	});

	it("refuses when GitHub cannot answer, naming the stand-down", () => {
		writeGates(gates("a", "b"));
		const r = commit("Add gate b (#7)", {}, { failing: true });
		expect(r.status, r.out).not.toBe(0);
		expect(r.out).toContain("WFC_MACHINERY_ASSESSMENT_OFF=1");
	});

	it("stands down under WFC_MACHINERY_ASSESSMENT_OFF", () => {
		writeGates(gates("a", "b"));
		const r = commit(
			"Add gate b (#7)",
			{},
			{ env: { WFC_MACHINERY_ASSESSMENT_OFF: "1" } },
		);
		expect(r.status, r.out).toBe(0);
	});
});
