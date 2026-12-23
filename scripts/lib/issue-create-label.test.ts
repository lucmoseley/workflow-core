// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HUMAN_BODIES from "../fixtures/takes-human-bodies.json" with {
	type: "json",
};
import { freshSandbox } from "./arbiter-testkit.ts";
import { runWorkWithinHangTimeout } from "./child-work-testkit.ts";
import { denyOf, preludeOf } from "./decision-testkit.ts";
import { WRITE_BOUND_MS } from "./gate-judge.js";
import {
	FALLBACK_LEAD,
	installJudgeFake,
	OVERRIDE_LEAD,
	OVERRIDE_LINE,
	readJudgeCalls,
} from "./gate-judge-fake.ts";
import { recordReading } from "./gate-projection.js";
import { ghFake, readGhAnswer } from "./gh-fake.ts";
import {
	buildToolCall,
	latchesAt,
	runCore,
	splitCheckout,
} from "./guard-core-testkit.ts";
import { isAdmitted, readManifest } from "./guard-cores.js";
import { decide } from "./issue-create-label.js";
import { buildHostPorts } from "./issue-create-label-host.js";
import { UNFILLED_DESTINATION } from "./issue-gate.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { readRuleText } from "./rule-text.js";
import { resolveScriptPaths, scriptPath } from "./script-path.js";
import { shellQuote } from "./sh-quote.mts";
import {
	CLOSE_WHEN_LINE,
	outsideLineFault,
	takesRefusal,
} from "./takes-label.js";
import { WSL_KERNEL, writeOsrelease } from "./wsl-fake.ts";

const judgeFake = installJudgeFake();

const DELIVERABLE_POINTER_LEAD =
	"This applies takes:human. The issue body is the hand-over's source: the act, why, the deliverable verbatim or each step, then **Close when:**. The full rule:";

const ISSUE_BODY = path.join(__dirname, "fixtures/gh/issue-body.json");
const MAP_LIST = path.join(__dirname, "fixtures/gh/map-list.json");
const NOT_FOUND = path.join(__dirname, "fixtures/gh/not-found.json");

let dir: string;
let shared: string;
let elsewhere: string;
let faults: string[];
let calls: string[];

interface Gh {
	body?: string;
	bodies?: Record<string, string>;
	maps?: unknown;
	labels?: Record<string, unknown[]>;
	fail?: boolean;
	absent?: boolean;
}

function answering(fixture: string, stdout: string): string {
	const at = path.join(dir, `answer-${calls.length}.json`);
	fs.writeFileSync(at, JSON.stringify({ ...readGhAnswer(fixture), stdout }));
	return at;
}

function answerList(setup: Gh, args: string[]) {
	const rows = setup.maps;
	const text = typeof rows === "string" ? rows : JSON.stringify(rows ?? []);
	return ghFake(answering(MAP_LIST, text))(args);
}

const ghPort = (setup: Gh) => (args: string[], cwd: string) => {
	calls.push(`${args.join(" ")} (in ${cwd})`);
	if (setup.absent)
		throw Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" });
	if (setup.fail) return ghFake(NOT_FOUND)(args);
	if (args[1] === "list") return answerList(setup, args);
	const n = args[2] ?? "";
	const body = setup.bodies?.[n] ?? setup.body ?? "";
	const labels = (setup.labels?.[n] ?? []).map((name) => ({ name }));
	return ghFake(answering(ISSUE_BODY, JSON.stringify({ body, labels })))(args);
};

const run = (command: string, cwd: string, setup: Gh, clock?: () => number) =>
	decide(
		command,
		fakeKitContext({
			fallbackCwd: cwd,
			vars: { ...process.env },
			isDir: (p: string) =>
				fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
			log: (what: string) => faults.push(what),
			scriptPath,
			corePaths: resolveScriptPaths,
			...buildHostPorts(),
			gh: ghPort(setup),
			...(clock ? { now: clock } : {}),
		}),
	);

const CLOSE = "\n**Close when:** the founder confirms it is done";
const DELIVERABLE = readRuleText("founder-deliverable");
const pointer = (cmd: string) =>
	`${DELIVERABLE_POINTER_LEAD} ${cmd} founder-deliverable`;
const POINTER = pointer("scripts/lib/rule-text.sh");

const said = (
	command: string,
	cwd = shared,
	setup: Gh = {},
	clock?: () => number,
) => {
	const d = run(command, cwd, setup, clock);
	if (!d) return "";
	return denyOf(d) ?? preludeOf(d);
};

const verdict = (command: string, cwd = shared, setup: Gh = {}) => {
	const d = run(command, cwd, setup);
	if (!d) return "allow";
	if ("deny" in d) return "deny";
	if (preludeOf(d) === POINTER) return "allow";
	return "warn";
};

const REST_CREATE =
	"gh api --method POST repos/o/r/issues -f title=x -f 'labels[]=takes:implement'";

const readDenyReason = (command: string, setup: Gh = {}) => {
	const d = run(command, shared, setup);
	if (!d || !("deny" in d)) throw new Error(`expected a deny for: ${command}`);
	return d.deny;
};

const MISSING = "This creates an issue with no `takes:` label";
const INVALID =
	"This creates an issue with a `takes:` label that does not exist";

const readFaults = () => faults;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "issue-create-label-"));
	shared = path.join(dir, "shared");
	elsewhere = path.join(dir, "elsewhere");
	faults = [];
	calls = [];
	fs.mkdirSync(shared);
	fs.mkdirSync(elsewhere);
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("the creates it denies", () => {
	it("denies a create carrying no labels at all", () => {
		const call = 'gh issue create --title "A thing" --body "some prose"';
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(MISSING);
	});

	it('quotes the command with each quoted span shown as `"…"`, never the mask', () => {
		expect(
			readDenyReason('gh issue create --title "A thing" --body "some prose"'),
		).toContain(`${MISSING}: gh issue create --title "…" --body "…"`);
	});

	it("points the refused create at file-issue.js, which files, labels and places in one call (#533)", () => {
		const call = 'gh issue create --title "A thing" --body "some prose"';
		expect(readDenyReason(call)).toContain(
			"node scripts/file-issue.js --title",
		);
	});

	it("denies a create whose labels are all of some other family", () => {
		const call =
			'gh issue create --title "A thing" --label "manual-finding" --label kind:ticket';
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(MISSING);
	});

	it("keeps the command's own labels in the fix it shows, so copying it drops none", () => {
		expect(
			readDenyReason(
				'gh issue create --title "x" --label kind:ticket --label "Reviews & Rewards"',
			),
		).toContain(
			"--label takes:triage --label kind:ticket --label 'Reviews & Rewards'",
		);
	});

	it("denies a takes: value outside the seven", () => {
		for (const call of [
			"gh issue create --label takes:implememt",
			"gh issue create --label takes:research",
			"gh issue create --label takes:",
		]) {
			expect(verdict(call)).toBe("deny");
			expect(readDenyReason(call)).toContain(INVALID);
		}
	});

	it("denies a bad value even where a good one is spelled first", () => {
		const call =
			"gh issue create --label takes:implement --label takes:implememt";
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(INVALID);
	});

	it("denies a create carrying two takes: labels, in one flag, two flags or two api fields (#8442)", () => {
		for (const call of [
			"gh issue create --title T --body b --label takes:implement,takes:triage",
			"gh issue create --title T --body b --label takes:implement --label takes:triage",
			`${REST_CREATE} -f 'labels[]=takes:triage'`,
		]) {
			expect(verdict(call)).toBe("deny");
			expect(readDenyReason(call)).toContain(
				takesRefusal(["takes:implement", "takes:triage"], ""),
			);
		}
	});

	it("denies a create hidden behind a chain or a subshell", () => {
		for (const call of [
			'npm run test && gh issue create --title "x"',
			'(gh issue create --title "x")',
		]) {
			expect(verdict(call)).toBe("deny");
			expect(readDenyReason(call)).toContain(MISSING);
		}
	});

	it.each([
		["timeout 5 ", "", "timeout 5 gh issue create"],
		["env ", "", "env gh issue create"],
		['flock /l -c "true; ', '"', "gh issue create"],
		['flock /l -c "true\n', '"', "gh issue create"],
	])("denies a create behind `%s`", (before, after, shown) => {
		for (const call of [
			"gh issue create --title x --body y",
			"gh api --method POST repos/o/r/issues -f title=x -f body=y",
		])
			expect(verdict(`${before}${call}${after}`)).toBe("deny");
		expect(
			readDenyReason(`${before}gh issue create --title x --body y${after}`),
		).toContain(`${MISSING}: ${shown} --title x --body y`);
		expect(
			verdict(
				`${before}gh issue create --title x --body y --label takes:implement${after}`,
			),
		).toBe("allow");
	});

	it("denies a create whose --body value is -h, which files and prints no usage (#5012)", () => {
		for (const call of [
			"gh issue create --title x --body -h",
			"timeout 5 gh issue create --title x --body -h",
		])
			expect(readDenyReason(call)).toContain(MISSING);
	});

	it("is dispatched on a gh call that does not open the command (#5012)", () => {
		const row = readManifest().PreToolUse?.find(
			(r) => r.name === "guard-issue-create-label",
		);
		for (const command of [
			"gh issue create --title x",
			"timeout 5 gh issue create --title x",
			'flock /l -c "true; gh issue create --title x"',
		])
			expect(
				row !== undefined &&
					isAdmitted(row, { tool_name: "Bash", tool_input: { command } }),
			).toBe(true);
	});

	it("names all seven values in the refusal, so the fix needs no other document", () => {
		const out = said("gh issue create --title x");
		for (const v of [
			"takes:wayfinder",
			"takes:to-spec",
			"takes:to-tickets",
			"takes:implement",
			"takes:triage",
			"takes:human",
			"takes:children",
		]) {
			expect(out).toContain(v);
		}
	});

	it("says a bad label aborts the create at exit 0, when the value is wrong", () => {
		const out = said("gh issue create --label takes:nonsense");
		expect(out).toMatch(/exits? 0/i);
		expect(out).toContain("takes:nonsense");
	});
});

describe("the creates it allows", () => {
	it("allows one takes: label, given once or repeated (#8442)", () => {
		for (const labels of [
			"--label takes:implement",
			"--label takes:implement --label takes:implement",
		])
			expect(verdict(`gh issue create --title T --body b ${labels}`)).toBe(
				"allow",
			);
		expect(readFaults()).toEqual([]);
	});

	it("allows every spelling of a valid takes: label", () => {
		for (const flag of [
			"--label takes:implement",
			'--label "takes:implement"',
			"--label=takes:implement",
			"-l takes:implement",
			"-l=takes:implement",
			"-ltakes:implement",
		]) {
			expect(verdict(`gh issue create --title "x" ${flag}`)).toBe("allow");
		}
	});

	it("allows a valid value alongside other labels, in either order", () => {
		expect(
			verdict(
				'gh issue create --title "x" --label "Reviews & Rewards" --label takes:triage',
			),
		).toBe("allow");
		expect(
			verdict(
				'gh issue create --title "x" --label takes:children --label kind:spec',
			),
		).toBe("allow");
	});

	it("allows a comma-separated list carrying the value", () => {
		expect(
			verdict('gh issue create --title "x" --label "kind:ticket,takes:triage"'),
		).toBe("allow");
	});

	it("says nothing about any other command", () => {
		expect(verdict("gh issue edit 12 --add-label takes:triage")).toBe("allow");
		expect(verdict("gh issue view 12")).toBe("allow");
		expect(verdict("gh pr create --title x")).toBe("allow");
		expect(verdict("npm run test")).toBe("allow");
		expect(verdict("./bin/tracker issue create --title x")).toBe("allow");
	});

	it("says nothing about a command that merely mentions the string", () => {
		expect(verdict('grep -rn "gh issue create" scripts/')).toBe("allow");
		expect(verdict('echo "run gh issue create next"')).toBe("allow");
	});

	it("allows a create asking for help, which files nothing", () => {
		expect(verdict("gh issue create --help")).toBe("allow");
	});

	it.each([
		"gh --help issue create --title x",
		"timeout 5 gh -h issue create --title x",
	])("allows %s, whose help flag stands among gh's own (#5012)", (command) => {
		expect(verdict(command)).toBe("allow");
	});

	it("still reads a create whose -R value is -h (#5012)", () => {
		expect(verdict("gh -R -h issue create --title x")).toBe("deny");
	});
});

describe("the command shapes the parser once lost the label in (#490)", () => {
	const buildHeredocCommand = (label: string) =>
		`gh issue create --title "burn mode's off" ${label} --body "$(cat <<'EOF'\nPlain body.\nEOF\n)"`;

	it("reads past an apostrophe in the title", () => {
		expect(verdict(buildHeredocCommand("--label takes:implement"))).toBe(
			"allow",
		);
		expect(
			readDenyReason(buildHeredocCommand("--label kind:ticket")),
		).toContain(MISSING);
	});

	it("reads past escaped quotes and a $'…' string", () => {
		expect(
			verdict(
				'gh issue create --title "the \\"actually opened\\" case" --body "it\'s \\"x\\"" --label takes:triage',
			),
		).toBe("allow");
		const ansi = (label: string) =>
			`gh issue create --title $'it\\'s' --body x ${label}`;
		expect(verdict(ansi("--label takes:triage"))).toBe("allow");
		expect(readDenyReason(ansi("--label kind:ticket"))).toContain(MISSING);
		expect(
			readDenyReason(
				'gh issue create --title "the \\"actually opened\\" case" --body "it\'s" --label kind:ticket',
			),
		).toContain(MISSING);
	});

	it("reads a create split across lines by `\\` continuations whole", () => {
		const split = (label: string) =>
			`gh issue create --repo o/r \\\n  --title "Don't split" \\\n  --body "x" \\\n  ${label} > .claude/tmp/out 2>&1`;
		expect(verdict(split("--label takes:implement"))).toBe("allow");
		expect(readDenyReason(split("--label kind:ticket"))).toContain(MISSING);
		expect(readDenyReason(split("--label takes:implememt"))).toContain(INVALID);
	});

	it("reads a label after a $(cat <<'EOF') body whose text quotes and brackets", () => {
		const body = (label: string) =>
			`gh issue create --title "t" --body "$(cat <<'EOF'\nsee the "report's" caveat (and a stray ) too)\nEOF\n)" \\\n  ${label} 2>&1 | tail -5`;
		expect(verdict(body("--label kind:ticket --label takes:implement"))).toBe(
			"allow",
		);
		expect(readDenyReason(body("--label takes:agent"))).toContain(INVALID);
		const bare = (label: string) =>
			`gh issue create --title "x" --body "$(cat <<\\EOF\nit's\nEOF\n)" ${label}`;
		expect(verdict(bare("--label takes:triage"))).toBe("allow");
		expect(readDenyReason(bare("--label kind:ticket"))).toContain(MISSING);
		expect(readFaults()).toEqual([]);
	});

	it("reads a label after a multi-line body carrying escaped quotes", () => {
		const escaped = (label: string) =>
			`gh issue create --title "t" \\\n  --body "the \\"release's\\" gate\nsecond line" \\\n  ${label}`;
		expect(verdict(escaped('--label "takes:implement"'))).toBe("allow");
		expect(readDenyReason(escaped("--label kind:ticket"))).toContain(MISSING);
	});

	it("reads a here-string inside a $(…) body as no heredoc", () => {
		const herestring = (label: string) =>
			`gh issue create --title "t" --body "$(cat <<<x\n)" ${label}`;
		expect(verdict(herestring("--label takes:triage"))).toBe("allow");
		expect(readDenyReason(herestring("--label kind:ticket"))).toContain(
			MISSING,
		);
	});
});

describe("the api spelling of a creation", () => {
	it("reads the method and endpoint past gh's other spellings (#2796)", () => {
		const fields = "repos/o/r/issues -f title=x -f body=y";
		for (const call of [
			`gh api --method post ${fields}`,
			`gh api --jq .number ${fields}`,
		]) {
			expect(verdict(call)).toBe("deny");
		}
		expect(verdict("gh api repos/o/r/issues --input payload.json")).toBe(
			"allow",
		);
		expect(readFaults()).toEqual([
			"could not read a gh api issue creation — create allowed unchecked",
		]);
		for (const call of [
			`gh api -X GET ${fields}`,
			`gh api -iX GET ${fields}`,
		]) {
			expect(verdict(call)).toBe("allow");
		}
		expect(verdict("gh api repos/o/r/issues -if title=x")).toBe("deny");
	});

	it("judges a bare labels= field's value as it judges labels[]= (#2796)", () => {
		expect(
			readDenyReason(
				"gh api repos/o/r/issues -f title=x -f labels=takes:bogus",
			),
		).toContain(INVALID);
	});

	it("denies a POST to the issue collection carrying no labels", () => {
		const call =
			'gh api --method POST repos/owner/repo/issues -f title="A thing"';
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(MISSING);
	});

	it("denies a POST whose labels are all of some other family", () => {
		const call =
			"gh api -X POST /repos/o/r/issues -f title=x -f 'labels[]=kind:ticket'";
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(MISSING);
		expect(readDenyReason(call)).toContain(
			"-f 'labels[]=takes:triage' -f 'labels[]=kind:ticket'",
		);
	});

	it("denies a takes: value outside the seven", () => {
		const call =
			"gh api --method POST repos/o/r/issues -f 'labels[]=takes:implememt'";
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(INVALID);
	});

	it("denies a POST whose method is joined by an =, or bundled behind -i", () => {
		for (const call of [
			"gh api -X=POST repos/o/r/issues -f title=x",
			"gh api -iX=POST repos/o/r/issues -f title=x",
		]) {
			expect(verdict(call)).toBe("deny");
			expect(readDenyReason(call)).toContain(MISSING);
		}
	});

	it("allows those same spellings once a takes: label is on them", () => {
		expect(
			verdict(
				"gh api -X=POST repos/o/r/issues -f title=x -f 'labels[]=takes:implement'",
			),
		).toBe("allow");
		expect(
			verdict(
				"gh api --method POST repos/o/r/issues -f title=x -f='labels[]=takes:implement'",
			),
		).toBe("allow");
	});

	it("denies a POST gh infers from the fields, with no --method at all", () => {
		expect(verdict("gh api repos/o/r/issues -f title=x")).toBe("deny");
		expect(readDenyReason("gh api repos/o/r/issues -f title=x")).toContain(
			MISSING,
		);
	});

	it("denies the endpoint's other spellings, and past a leading flag", () => {
		expect(
			verdict(
				"gh api --method POST https://api.github.com/repos/o/r/issues -f title=x",
			),
		).toBe("deny");
		expect(
			verdict(
				'gh api -H "Accept: application/vnd.github+json" --method POST repos/o/r/issues -f title=x',
			),
		).toBe("deny");
	});

	it("denies past ordinary quoting of the method and the endpoint", () => {
		expect(verdict('gh api --method POST "repos/o/r/issues" -f title=x')).toBe(
			"deny",
		);
		expect(verdict("gh api --method 'POST' repos/o/r/issues -f title=x")).toBe(
			"deny",
		);
		expect(readFaults()).toEqual([]);
	});

	it("denies a creation whose title is in a variable, and says nothing of it", () => {
		expect(verdict('gh api --method POST repos/o/r/issues -f title="$T"')).toBe(
			"deny",
		);
	});

	it("allows a labelled creation whose other fields are in variables", () => {
		expect(
			verdict(
				'gh api --method POST repos/o/r/issues -f title="$T" -f body="$BODY" -f \'labels[]=takes:triage\'',
			),
		).toBe("allow");
		expect(readFaults()).toEqual([]);
	});

	it("allows a POST carrying a valid value, in gh's several field spellings", () => {
		for (const field of [
			"-f 'labels[]=takes:triage'",
			'-f "labels[]=takes:triage"',
			"--raw-field 'labels[]=takes:triage'",
			"-flabels[]=takes:triage",
			"--field=labels[]=takes:triage",
		]) {
			expect(
				verdict(`gh api --method POST repos/o/r/issues -f title=x ${field}`),
			).toBe("allow");
		}
		expect(readFaults()).toEqual([]);
	});

	it("says nothing about a call that files no issue", () => {
		for (const call of [
			"gh api repos/o/r/issues",
			"gh api --method GET repos/o/r/issues -f state=open",
			"gh api --method POST repos/o/r/issues/12/comments -f body=x",
			"gh api --method POST repos/o/r/issues/132/dependencies/blocked_by -F issue_id=1",
			"gh api --method PATCH repos/o/r/issues/12 -f state=closed",
			"gh api --method POST repos/o/r/labels -f name=bug",
		]) {
			expect(verdict(call)).toBe("allow");
		}
		expect(readFaults()).toEqual([]);
	});

	it.each([
		["gh api --method POST repos/o/r/issues --input payload.json", "--input"],
		[
			'gh api --method POST repos/o/r/issues -f "labels[]=$LABEL"',
			"the label is in a variable",
		],
		["gh api --method $METHOD repos/o/r/issues -f title=x", "the method is"],
		[
			'gh api --method POST repos/o/r/issues -f "$FIELD"',
			"a whole field, name included, is a variable",
		],
		['gh api --method POST "$ENDPOINT" -f title=x', "the endpoint is"],
	])("allows and records %s — %s", (call) => {
		expect(verdict(call)).toBe("allow");
		expect(readFaults()).toHaveLength(1);
		expect(readFaults()[0]).toMatch(/create allowed unchecked/);
	});
});

describe("the graphql spelling of a creation (mantahostels#519)", () => {
	const mutation = (args: string) =>
		`gh api graphql -f query='mutation{createIssue(input:{${args}}){issue{number}}}'`;

	it("denies a createIssue carrying no labelIds at all", () => {
		expect(verdict(mutation('repositoryId:"R_x",title:"A thing"'))).toBe(
			"deny",
		);
	});

	it("denies an empty labelIds list, which applies no label either", () => {
		expect(verdict(mutation('repositoryId:"R_x",title:"t",labelIds:[]'))).toBe(
			"deny",
		);
	});

	it("denies past whitespace, GraphQL ignoring it", () => {
		expect(
			verdict(
				'gh api graphql -f query=\'mutation { createIssue ( input: {repositoryId: "R_x", title: "t"} ) { issue { number } } }\'',
			),
		).toBe("deny");
	});

	it("denies through gh's other field and endpoint spellings", () => {
		for (const call of [
			`gh api graphql --raw-field query='mutation{createIssue(input:{title:"t"}){issue{id}}}'`,
			`gh api graphql -fquery='mutation{createIssue(input:{title:"t"}){issue{id}}}'`,
			`gh api --method POST graphql -f query='mutation{createIssue(input:{title:"t"}){issue{id}}}'`,
			`gh api https://api.github.com/graphql -f query='mutation{createIssue(input:{title:"t"}){issue{id}}}'`,
			`npm run check && gh api graphql -f query='mutation{createIssue(input:{title:"t"}){issue{id}}}'`,
		]) {
			expect(verdict(call)).toBe("deny");
		}
	});

	it("denies a creation whose other input fields are in variables", () => {
		expect(
			verdict(
				"gh api graphql -f query='mutation($t:String!){createIssue(input:{repositoryId:\"R_x\",title:$t}){issue{id}}}' -f t=x",
			),
		).toBe("deny");
	});

	it("names all seven values and the flag-form fix in the refusal", () => {
		const out = said(mutation('title:"t"'));
		for (const v of [
			"takes:wayfinder",
			"takes:to-spec",
			"takes:to-tickets",
			"takes:implement",
			"takes:triage",
			"takes:human",
			"takes:children",
		]) {
			expect(out).toContain(v);
		}
		expect(out).toContain("gh issue create");
	});

	it("warns rather than denying where labelIds is present but opaque", () => {
		expect(
			verdict(mutation('repositoryId:"R_x",title:"t",labelIds:["LA_kwDOx"]')),
		).toBe("warn");
		expect(verdict(mutation("title:$t,labelIds:$labels"))).toBe("warn");
	});

	it("takes the warning's unrouted line from the rule store (#4129)", () => {
		const rules = fs.mkdtempSync(path.join(os.tmpdir(), "unrouted-rules-"));
		fs.writeFileSync(
			path.join(rules, "takes-label-unrouted.txt"),
			"UNROUTED.\n",
		);
		vi.stubEnv("WFC_RULES_DIR", rules);
		try {
			expect(said(mutation('title:"t",labelIds:["LA_kwDOx"]'))).toContain(
				"naming the command that opens it. UNROUTED.",
			);
		} finally {
			fs.rmSync(rules, { recursive: true, force: true });
		}
	});

	it("says in the warning that the ids cannot be resolved to names", () => {
		const out = said(mutation('title:"t",labelIds:["LA_kwDOx"]'));
		expect(out).toContain("takes:");
		expect(out).toMatch(/labelIds/);
	});

	it("keeps the suggested command on its own line in the warning", () => {
		const out = said(mutation('title:"t",labelIds:["LA_x"]'));
		expect(out).toContain("\n  gh issue create");
		expect(out).not.toMatch(/takes:children[ \t]+gh issue create/);
	});

	it("warns, never denies, where a bracket in a string literal truncates the args", () => {
		expect(
			verdict(
				`gh api graphql -f query='mutation{createIssue(input:{title:"fix (again)",labelIds:["LA_x"]}){issue{id}}}'`,
			),
		).toBe("warn");
	});

	it("still denies an unlabelled creation whose title holds no bracket", () => {
		expect(
			verdict(
				`gh api graphql -f query='mutation{createIssue(input:{title:"fix again"}){issue{id}}}'`,
			),
		).toBe("deny");
	});

	it("warns where the whole input object arrives as one variable", () => {
		expect(
			verdict(
				"gh api graphql -f query='mutation($input:CreateIssueInput!){createIssue(input:$input){issue{id}}}' -f input=@vars.json",
			),
		).toBe("warn");
	});

	it("warns where a visible createIssue's query text is only part-readable", () => {
		expect(
			verdict(
				'gh api graphql -f query="mutation{createIssue(input:{title:$T})}" -f query="$MORE"',
			),
		).toBe("warn");
	});

	it("says nothing about a read-only query, or any other mutation", () => {
		for (const call of [
			`gh api graphql -f query='query{repository(owner:"o",name:"r"){issue(number:8){number}}}'`,
			`gh api graphql -f query='mutation{updateIssue(input:{id:"x",state:CLOSED}){issue{id}}}'`,
			`gh api graphql -f query='mutation{addComment(input:{subjectId:"x",body:"y"}){clientMutationId}}'`,
			`gh api graphql -f query='query{createIssue:repository(owner:"o",name:"r"){name}}'`,
		]) {
			expect(verdict(call)).toBe("allow");
		}
		expect(readFaults()).toEqual([]);
	});

	it("stays silent on a query it cannot read at all, and records nothing", () => {
		for (const call of [
			"gh api graphql -F query=@mutation.graphql",
			"gh api graphql -f query=@-",
			"gh api graphql --input payload.json",
			'gh api graphql -f query="$QUERY"',
		]) {
			expect(verdict(call)).toBe("allow");
		}
		expect(readFaults()).toEqual([]);
	});

	it("warns where a createIssue rides beside a payload or a field it cannot name (#2796)", () => {
		for (const extra of ["--input x.json", '-f "$K=v"']) {
			expect(verdict(`${mutation('title:"t"')} ${extra}`)).toBe("warn");
		}
	});

	it("denies an unlabelled createIssue beside a field whose quoted name reads back (#3421)", () => {
		expect(verdict(`${mutation('title:"t"')} -f "K"=v`)).toBe("deny");
	});

	it("warns once, quoting the first create, where one command carries two (#2796)", () => {
		const first = mutation('title:"a",labelIds:["LA_x"]');
		const out = said(`${first} --jq .a; ${first} --jq .b`);
		expect(out).toContain("--jq .a");
		expect(out).not.toContain("--jq .b");
	});

	it("reads only createIssue's own arguments, not a later mutation's labelIds (#2796)", () => {
		expect(
			verdict(
				`gh api graphql -f query='mutation{a:createIssue(input:{title:"t"}){issue{number}} b:addLabelsToLabelable(input:{labelIds:["x"]}){clientMutationId}}'`,
			),
		).toBe("deny");
	});

	it("records nothing at all on a graphql creation it judged", () => {
		verdict(mutation('title:"t"'));
		verdict(mutation('title:"t",labelIds:["LA_x"]'));
		expect(readFaults()).toEqual([]);
	});
});

describe("the takes:human body limb (mantahostels#2775)", () => {
	const human = "names no act performed outside Claude Code";
	const unread = "whose body this guard cannot read";

	it("denies a takes:human create whose body names no outside act", () => {
		const call =
			'gh issue create --title x --label takes:human --body "cut three doc lines"';
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(human);
	});

	it("denies one carrying no body at all", () => {
		const call = "gh issue create --title x --label takes:human";
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(human);
	});

	it("denies a bare marker with no act written after it", () => {
		for (const body of ["Outside Claude Code:", "**Outside Claude Code:** "]) {
			const call = `gh issue create --title x --label takes:human --body ${JSON.stringify(body)}`;
			expect(verdict(call)).toBe("deny");
		}
	});

	it("denies a bare marker whose act sits on a later line (#994)", () => {
		const call = `gh issue create --title x --label takes:human --body '**Outside Claude Code:**\n\nmore text${CLOSE}'`;
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(human);
	});

	it("allows one that names the act, bold or plain", () => {
		for (const body of [
			"**Outside Claude Code:** submit the registration form",
			"Outside Claude Code: email Bunkward's partner team",
			"## Why\nprose first\n\n**Outside Claude Code:** install the region's app on the iPhone\n",
		]) {
			const call = `gh issue create --title x --label takes:human --body ${JSON.stringify(body + CLOSE)}`;
			expect(verdict(call)).toBe("allow");
		}
	});

	it("reads a --body-file off disk, which is how a long body is filed", () => {
		const named = path.join(shared, "named.md");
		const bare = path.join(shared, "bare.md");
		fs.writeFileSync(
			named,
			"why\n\n**Outside Claude Code:** sign the DPA\n**Close when:** the founder confirms it\n",
		);
		fs.writeFileSync(bare, "why\n\nnothing outside here\n");
		expect(
			verdict(`gh issue create --label takes:human --body-file ${named}`),
		).toBe("allow");
		expect(
			verdict(`gh issue create --label takes:human --body-file ${bare}`),
		).toBe("deny");
		expect(verdict(`gh issue create --label takes:human -F ${named}`)).toBe(
			"allow",
		);
	});

	it("says nothing about the other six values, whatever their body", () => {
		for (const v of [
			"takes:wayfinder",
			"takes:to-spec",
			"takes:to-tickets",
			"takes:implement",
			"takes:triage",
			"takes:children",
		]) {
			expect(
				verdict(`gh issue create --title x --label ${v} --body "no act here"`),
			).toBe("allow");
		}
	});

	it("refuses the label rather than the syntax, naming where the work goes instead", () => {
		const out = readDenyReason(
			'gh issue create --label takes:human --body "cut three doc lines"',
		);
		expect(out).toContain("takes:implement");
		expect(out).toContain("takes:wayfinder");
		expect(out).toContain("**Outside Claude Code:**");
		expect(out).toMatch(/founder decision or confirmation +→ takes:wayfinder/);
		expect(out).not.toContain("approval only the founder can give");
	});

	it("refuses a body it cannot read, naming the heredoc form (#668)", () => {
		for (const call of [
			'gh issue create --label takes:human --body "$BODY"',
			'gh issue create --label takes:human --body "$(cat notes.md)"',
			"gh issue create --label takes:human --body-file -",
		]) {
			const reason = readDenyReason(call);
			expect(reason).toContain(unread);
			expect(reason).toContain("cat <<'BODY' | gh issue create");
		}
		expect(readFaults()).toEqual([]);
	});

	it("refuses #565's own create, reading its escaped backticks as bash does (#3518)", () => {
		const call =
			'gh issue create --title "Should the hook skip Explore?" --label "takes:human" --body "\\`scripts/x.sh\\` adds a line. The decision: exempt them or not." 2>&1 | tail -1';
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(human);
	});

	it("still lets an unreadable body through on any other takes: value", () => {
		expect(
			verdict('gh issue create --label takes:triage --body "$(cat notes.md)"'),
		).toBe("allow");
		expect(readFaults()).toEqual([]);
	});

	describe("a heredoc piped into --body-file - (mantahostels#3439)", () => {
		const piped = (open: string, body: string, close = "BODY") =>
			`cat <<${open} | gh issue create --title x --label takes:human --body-file -\n${body}\n${close}`;

		it("reads a body closed by `BODY;`, and not one past two heredocs on its line (#2796)", () => {
			expect(said(piped("'BODY'", "cut lines", "BODY;"))).toContain(human);
			expect(
				said(
					`cat <<'A' <<'BODY' | gh issue create --title x --label takes:human --body-file -\ncut lines\nA\nBODY`,
				),
			).toContain("whose body this guard cannot read");
		});

		it("refuses, unread, a line carrying a second `<<` — a herestring or another heredoc (#2796)", () => {
			const g = "gh issue create --title x --label takes:human --body-file -";
			for (const call of [
				`echo <<<w; cat <<'BODY' | ${g}\ncut lines\nBODY`,
				`cat <<'BODY' | ${g} <<'Z'\ncut lines\nBODY\nZ`,
			]) {
				expect(said(call)).toContain("whose body this guard cannot read");
			}
		});

		it("reads a quoted heredoc's body, and judges it", () => {
			expect(verdict(piped("'BODY'", "why\n\ncut three doc lines"))).toBe(
				"deny",
			);
			expect(
				verdict(
					piped(
						"'BODY'",
						"why\n\n**Outside Claude Code:** sign the DPA\n**Close when:** the founder confirms it",
					),
				),
			).toBe("allow");
			expect(verdict(piped('"BODY"', "cut three doc lines"))).toBe("deny");
			expect(readFaults()).toEqual([]);
			expect(readDenyReason(piped("'BODY'", "cut lines"))).toContain(human);
		});

		it("reads the form a session actually runs, prefix and trailing redirects included", () => {
			const session = (body: string) =>
				`cd /repo && cat <<'BODY' | gh issue create --title "t" --label takes:human --body-file - > .claude/tmp/x.txt 2>&1; echo "exit $?"\n${body}\nBODY`;
			expect(verdict(session("cut lines"))).toBe("deny");
			expect(
				verdict(
					session(
						"Outside Claude Code: sign the DPA\n**Close when:** the founder confirms it",
					),
				),
			).toBe("allow");
			expect(verdict(`  ${piped("'BODY'", "cut lines")}`)).toBe("deny");
			expect(readFaults()).toEqual([]);
		});

		it("reads a heredoc attached to the create itself, and `-F -`", () => {
			const attached = (body: string) =>
				`gh issue create --label takes:human --body-file - <<'BODY'\n${body}\nBODY`;
			const short = (body: string) =>
				`cat <<'BODY' | gh issue create --label takes:human -F -\n${body}\nBODY`;
			for (const shape of [attached, short]) {
				expect(verdict(shape("cut lines"))).toBe("deny");
				expect(
					verdict(
						shape(
							"Outside Claude Code: sign the DPA\n**Close when:** the founder confirms it",
						),
					),
				).toBe("allow");
			}
			expect(readFaults()).toEqual([]);
		});

		it("reads an unquoted heredoc only where its body expands nothing", () => {
			expect(verdict(piped("BODY", "cut three doc lines"))).toBe("deny");
			expect(readFaults()).toEqual([]);
			for (const body of [
				"Outside Claude Code: $ACT",
				"see `ls`",
				"a \\$ escaped",
			]) {
				expect(readDenyReason(piped("BODY", body))).toContain(unread);
			}
			expect(readFaults()).toEqual([]);
		});

		it("judges the create's own body, never a later heredoc's", () => {
			const note = (body: string) => `\ncat <<'NOTE'\n${body}\nNOTE`;
			expect(
				verdict(
					`${piped("'BODY'", "cut lines")}${note("Outside Claude Code: x")}`,
				),
			).toBe("deny");
			expect(
				verdict(
					`${piped("'BODY'", "Outside Claude Code: pay x\nClose when: y")}${note("cut lines")}`,
				),
			).toBe("allow");
		});

		it("refuses the shapes whose stdin it cannot tie to the create, recording no fault (#668)", () => {
			for (const call of [
				`${piped("'BODY'", "cut lines")}\n${piped("'NOTE'", "Outside Claude Code: x", "NOTE")}`,
				"grep x <<'BODY' | gh issue create --label takes:human --body-file -\ncut lines\nBODY",
				'gh issue create --label takes:human --body-file - <<< "cut lines"',
				"cat <<'BODY' | gh issue create --label takes:human --body-file -\ncut lines",
				"cat <<-'BODY' | gh issue create --label takes:human --body-file -\n\tcut lines\n\tBODY",
				"cat <<'BODY' | gh issue create --label takes:human --body-file - \\\n--title x\ncut lines\nBODY",
			]) {
				expect(readDenyReason(call)).toContain(unread);
			}
			expect(readFaults()).toEqual([]);
		});

		it("refuses a delimiter whose quotes do not match as a fallback read (#7141)", () => {
			expect(
				readDenyReason(
					"cat <<'BODY\" | gh issue create --label takes:human --body-file -\ncut lines\nBODY",
				),
			).toContain("rule:parse-fallback");
		});
	});

	it("chases the REST spelling too", () => {
		const post = "gh api --method POST repos/o/r/issues -f title=x";
		expect(
			verdict(`${post} -f 'labels[]=takes:human' -f body="cut three lines"`),
		).toBe("deny");
		expect(
			verdict(
				`${post} -f 'labels[]=takes:human' -f body="Outside Claude Code: post the form Close when: it is accepted"`,
			),
		).toBe("allow");
	});

	it("refuses a REST body passed as @file, which is a path not the text (#668)", () => {
		expect(
			readDenyReason(
				"gh api --method POST repos/o/r/issues -f 'labels[]=takes:human' -F body=@body.md",
			),
		).toContain(unread);
	});

	it("gives one refusal, not two, when the label is also missing", () => {
		const call = 'gh issue create --title x --body "cut three doc lines"';
		expect(readDenyReason(call)).toContain(MISSING);
		expect(readDenyReason(call)).not.toContain(human);
	});
});

describe("the blank-body limb (mantahostels#3443)", () => {
	const blank = "This files an issue whose body";
	const create = "gh issue create --title x --label takes:implement";

	it("denies the 7 Sep shape, naming the file: a missing file piped into --body-file -", () => {
		const call = `cat .claude/tmp/followon-body.md | gh issue create --title "x" --label "Tech & Stack" --label "takes:implement" --body-file - > .claude/tmp/followon-created.out 2>&1 &`;
		expect(verdict(call)).toBe("deny");
		const out = readDenyReason(call);
		expect(out).toContain(`${blank} is read from a file that does not exist`);
		expect(out).toContain("`.claude/tmp/followon-body.md`");
		expect(out).not.toContain(MISSING);
	});

	it("allows the same pipe once the file holds a body", () => {
		fs.mkdirSync(path.join(shared, ".claude/tmp"), { recursive: true });
		fs.writeFileSync(path.join(shared, ".claude/tmp/body.md"), "why\n");
		expect(verdict(`cat .claude/tmp/body.md | ${create} --body-file -`)).toBe(
			"allow",
		);
		expect(verdict(`cat '.claude/tmp/body.md' | ${create} --body-file -`)).toBe(
			"allow",
		);
	});

	it("denies a REST create's empty body field, and passes one with none (#3492)", () => {
		const out = readDenyReason(`${REST_CREATE} -f body=`);
		expect(out).toContain(`${blank} is empty`);
		expect(out).toContain("-F body=@<path>");
		expect(out).not.toContain("--body-file");
		expect(readDenyReason(`${REST_CREATE} -f 'body=  '`)).toContain(
			`${blank} is empty`,
		);
		expect(verdict(REST_CREATE)).toBe("allow");
		expect(verdict(`${REST_CREATE} -f body=why`)).toBe("allow");
	});

	it("reads `@` on a raw REST body field as text and on -F as a file (#3614)", () => {
		const gate = "@x\n**Gated until:** 2026-09-29 — a day live";
		for (const flag of ["-f", "--raw-field"])
			expect(readDenyReason(`${REST_CREATE} ${flag} 'body=${gate}'`)).toContain(
				"sets a wait with nothing behind it",
			);
		for (const flag of ["-F", "--field"])
			expect(verdict(`${REST_CREATE} ${flag} 'body=${gate}'`)).toBe("allow");
	});

	it("reads a REST `-F body=null` as the blank body gh sends (#3614)", () => {
		expect(readDenyReason(`${REST_CREATE} -F body=null`)).toContain(
			`${blank} is empty`,
		);
		expect(verdict(`${REST_CREATE} -f body=null`)).toBe("allow");
	});

	it("passes a repeated REST body field, which gh refuses unsent (#3614)", () => {
		for (const fields of [
			"-f body=x -f body=",
			"-f body= -f body=x",
			"-F body=@a.md -f body=",
			"--raw-field body= --field body=",
		])
			expect(verdict(`${REST_CREATE} ${fields}`)).toBe("allow");
		expect(
			verdict(
				"gh api --method POST repos/o/r/issues -f title=x -f body=x -f body=",
			),
		).toBe("allow");
	});

	it("reads repeated --body words as the last, which gh keeps (#3614)", () => {
		expect(readDenyReason(`${create} --body x --body ''`)).toContain(
			`${blank} is empty`,
		);
		expect(verdict(`${create} --body '' --body x`)).toBe("allow");
		expect(verdict(`${create} --body "$UNREAD" --body ''`)).toBe("deny");
		expect(verdict(`${create} --body '' --body "$UNREAD"`)).toBe("allow");
	});

	it("reads repeated --body-file words as the last, ahead of any --body (#3614)", () => {
		fs.writeFileSync(path.join(shared, "present.md"), "why\n");
		fs.writeFileSync(path.join(shared, "blank.md"), "\n");
		const absent = `${blank} is read from a file that does not exist`;
		expect(
			verdict(`${create} --body-file gone.md --body-file present.md`),
		).toBe("allow");
		expect(
			readDenyReason(`${create} --body-file present.md --body-file gone.md`),
		).toContain(absent);
		for (const call of [
			`${create} --body why --body-file blank.md`,
			`${create} --body-file blank.md --body why`,
		])
			expect(readDenyReason(call)).toContain(`${blank} is empty`);
		expect(verdict(`${create} --body '' --body-file present.md`)).toBe("allow");
		expect(verdict(`${create} --body-file present.md --body ''`)).toBe("allow");
		expect(
			readDenyReason(`${create} --body-file gone.md --body why`),
		).toContain(absent);
	});

	it("reads an empty --body-file path as no file, as gh does (#3614)", () => {
		fs.writeFileSync(path.join(shared, "present.md"), "why\n");
		for (const words of [
			"--body '' --body-file ''",
			"--body-file present.md --body-file '' --body ''",
		])
			expect(readDenyReason(`${create} ${words}`)).toContain(
				`${blank} is empty`,
			);
		expect(verdict(`${create} --body x --body-file ''`)).toBe("allow");
		expect(verdict(`${create} --body-file ''`)).toBe("allow");
	});

	it("reads an unquoted `~/` --body-file under HOME, naming the path bash reads (#2796, #6827)", () => {
		vi.stubEnv("HOME", shared);
		fs.writeFileSync(path.join(shared, "present.md"), "why\n");
		expect(verdict(`${create} --body-file ~/present.md`)).toBe("allow");
		expect(readDenyReason(`${create} --body-file ~/gone.md`)).toContain(
			`${blank} is read from a file that does not exist: \`${shared}/gone.md\``,
		);
	});

	it("reads a `~/` joined to its --body-file flag against the cwd, where an unquoted `~/` --body-file reads under HOME (#6611)", () => {
		vi.stubEnv("HOME", elsewhere);
		fs.writeFileSync(path.join(elsewhere, "present.md"), "why\n");
		for (const flag of ["--body-file=", "-F"])
			expect(readDenyReason(`${create} ${flag}~/present.md`)).toContain(
				`${blank} is read from a file that does not exist: \`~/present.md\``,
			);
		fs.mkdirSync(path.join(shared, "~"), { recursive: true });
		fs.writeFileSync(path.join(shared, "~", "present.md"), "why\n");
		for (const flag of ["--body-file=", "-F"])
			expect(verdict(`${create} ${flag}~/present.md`)).toBe("allow");
	});

	it("reads a `~/` --body-file under an empty HOME as bash does (#4611)", () => {
		vi.stubEnv("HOME", "");
		expect(readDenyReason(`${create} --body-file ~/gone.md`)).toContain(
			`${blank} is read from a file that does not exist: \`~/gone.md\``,
		);
	});

	it("denies a --body-file naming a file absent from disk", () => {
		fs.writeFileSync(path.join(shared, "present.md"), "why\n");
		for (const [call, named] of [
			[`${create} --body-file /no/such/file.md`, "/no/such/file.md"],
			[`${create} -F missing.md`, "missing.md"],
			[`cd ${elsewhere} && ${create} --body-file present.md`, "present.md"],
			[`cat -- missing.md | ${create} --body-file -`, "missing.md"],
			[`${create} --body-file '~/present.md'`, "~/present.md"],
		]) {
			expect(readDenyReason(call)).toContain(
				`${blank} is read from a file that does not exist: \`${named}\``,
			);
		}
		expect(verdict(`${create} --body-file present.md`)).toBe("allow");
		expect(
			verdict(`cd ${elsewhere} && ${create} --body-file ${shared}/present.md`),
		).toBe("allow");
		expect(
			verdict(`(cd ${elsewhere} && true); ${create} --body-file present.md`),
		).toBe("allow");
		expect(verdict(`cd '' && ${create} --body-file present.md`)).toBe("allow");
	});

	it("does not exempt a file named only after the read, or in the create's own title", () => {
		for (const call of [
			`${create} -F missing.md; printf x > missing.md`,
			"gh issue create --title 'fix missing.md' --label takes:implement -F missing.md",
		]) {
			expect(verdict(call)).toBe("deny");
		}
	});

	it("allows a command that writes the body file and then creates the issue", () => {
		for (const call of [
			`cat > .claude/tmp/followon-body.md <<'BODY'\nwhy\nBODY\ncat .claude/tmp/followon-body.md | ${create} --body-file -`,
			`cat > new.md <<'BODY'\nwhy\nBODY\n${create} --body-file new.md`,
			`printf 'why\\n' | tee new.md >/dev/null && ${create} --body-file new.md`,
			`node scripts/write-body.js > out/new.md && ${create} -F out/new.md`,
		]) {
			expect(verdict(call)).toBe("allow");
		}
	});

	it("denies a body that is empty or whitespace-only, on every route it reads", () => {
		fs.writeFileSync(path.join(shared, "empty.md"), "");
		fs.writeFileSync(path.join(shared, "blank.md"), " \n\t\n");
		for (const call of [
			`${create} --body ""`,
			`${create} -b "   "`,
			`${create} --body-file empty.md`,
			`cat blank.md | ${create} --body-file -`,
			`cat <<'BODY' | ${create} --body-file -\nBODY`,
			`${create} --body-file - <<'BODY'\n  \nBODY`,
		]) {
			expect(verdict(call)).toBe("deny");
			expect(readDenyReason(call)).toContain(`${blank} is empty`);
		}
	});

	it("denies a body whose founder step runs a swept scratch file (#8276)", () => {
		fs.writeFileSync(
			path.join(shared, "step.md"),
			"Founder step: `! node .claude/tmp/a.js`\n",
		);
		expect(readDenyReason(`${create} --body-file step.md`)).toContain(
			"This files an issue the founder cannot act on once the sweep runs",
		);
	});

	it("refuses the body before the label, whatever the takes: value, recording no fault", () => {
		expect(readDenyReason('gh issue create --title x --body ""')).toContain(
			blank,
		);
		expect(
			verdict("gh issue create --label takes:human --body-file /no/such.md"),
		).toBe("deny");
		expect(readFaults()).toEqual([]);
	});

	it("fails open on a body or a directory it cannot read", () => {
		for (const call of [
			`${create} --body "$BODY"`,
			`${create} --body-file "$F"`,
			`cat "$F" | ${create} --body-file -`,
			`cat $(ls *.md) | ${create} --body-file -`,
			create,
			`cat a.md | ${create} --body-file -\ncat b.md | ${create} --body-file -`,
			`cat missing.md | grep x | ${create} --body-file -`,
		]) {
			expect(verdict(call)).toBe("allow");
		}
	});

	it("allows and records a body file in a directory it cannot follow, or that it cannot read", () => {
		fs.mkdirSync(path.join(shared, "notes"));
		for (const call of [
			`cd "$DIR" && ${create} --body-file missing.md`,
			`cd - && ${create} --body-file missing.md`,
			`pushd ${elsewhere} && ${create} --body-file missing.md`,
			`builtin cd ${elsewhere} && ${create} --body-file missing.md`,
			`${create} --body-file notes`,
		]) {
			expect(verdict(call)).toBe("allow");
		}
		expect(readFaults().filter((f) => /body file/.test(f))).toHaveLength(5);
	});

	it("refuses those same body files on a takes:human create, unrecorded (#668)", () => {
		fs.mkdirSync(path.join(shared, "notes"));
		const human = "gh issue create --title x --label takes:human";
		for (const call of [
			`cd "$DIR" && ${human} --body-file missing.md`,
			`${human} --body-file notes`,
		]) {
			expect(readDenyReason(call)).toContain(
				"whose body this guard cannot read",
			);
		}
		expect(readFaults()).toEqual([]);
	});
});

const serveArrival = (at: string) => {
	const config = path.join(dir, "judge-config");
	fs.mkdirSync(config);
	const plan = {
		reading: { waits: [], bases: [], arrival: { at, words: at } },
	};
	for (const [k, v] of Object.entries(judgeFake.env(dir, plan, config).env))
		vi.stubEnv(k, v);
};

describe("the basis limb (#672)", () => {
	const create = "gh issue create --title x --label takes:implement";
	const unbased = "sets a wait with nothing behind it";

	it("denies a gate line or a prose wait with no basis, naming it", () => {
		for (const [call, named] of [
			[
				`${create} --body-file - <<'BODY'\n**Gated until:** 2026-10-05 — a week live\nBODY`,
				"**Gated until:** 2026-10-05",
			],
			[
				`${create} --body "re-run the census after a week live"`,
				"after a week",
			],
		]) {
			const out = readDenyReason(call);
			expect(out).toContain(unbased);
			expect(out).toContain(named);
			expect(out).toContain("The line's template: `**Gate basis:** <claim");
		}
	});

	it("denies a REST create's unbased gate line as the flag form's (#3492)", () => {
		const out = readDenyReason(
			`${REST_CREATE} -f 'body=**Gated until:** 2026-09-29 — a day live'`,
		);
		expect(out).toContain("sets a wait with nothing behind it");
	});

	it("denies a basis with no warrant beneath a window, printing the template (#4946)", () => {
		const out = readDenyReason(
			`${create} --body-file - <<'BODY'\n**Gated until:** 2026-09-29 — a day live\n**Gate basis:** the body asks for a day\nBODY`,
		);
		expect(out).toContain(
			"whose `**Gate basis:**` carries no warrant for its wait",
		);
		expect(out).toContain("Ask of the window");
		expect(out).not.toContain(unbased);
		expect(out).toContain(
			'the basis "the body asks for a day", which carries no warrant, as the wording patterns read it. Every gate line',
		);
		expect(out).toContain("baseline 3/30 VM boots");
	});

	it("heads a refusal whose only fault is an early lapse with the date, not the basis (#6483)", () => {
		serveArrival("2026-12-02T22:01:18Z");
		const lapsing = `**Gated until:** 2026-12-03 — the window ends at 2026-12-02T22:01:18Z\n**Gate basis:** the deny verdict's 24-hour window, counted from its record (#6222)`;
		const out = readDenyReason(
			`${create} --body-file - <<'BODY'\n${lapsing}\nBODY`,
		);
		expect(out).toContain(
			"whose gate date opens before what it waits for is there",
		);
		expect(out).toContain("the first date late enough is 2026-12-04");
		expect(out).not.toContain(unbased);
		expect(out).not.toContain("Ask of the window");
		const unnamedToo = readDenyReason(
			`${create} --body-file - <<'BODY'\n${lapsing}\n\nre-run the census after a week live\nBODY`,
		);
		expect(unnamedToo).toContain("whose gate does not hold up as written");
		expect(unnamedToo.split("Ask of the window")).toHaveLength(2);
		expect(unnamedToo).not.toContain("whose gate date opens");
		expect(unnamedToo).not.toContain(unbased);
	});

	it("heads a window-mismatch-only refusal on its figures, and an unnamed window on its basis (#6990)", () => {
		const mismatch = `**Gated on:** 107 VM boots with no leap — check: \`echo unmet\` — abandon if: the machine leaves WSL2\n**Gate basis:** the leap rate is below the baseline's; baseline 3/30 VM boots (10.0%, #4081); target the baseline point; 95% one-sided, one-sided Fisher; pass = 0 leaps in n = 107 boots (about 71 days at 1.5 boots a day); fail at the first leap`;
		const out = readDenyReason(
			`${create} --body-file - <<'BODY'\n${mismatch}\nBODY`,
		);
		expect(out).toContain(
			"whose `**Gate basis:**` figures give a different window from the one it states",
		);
		expect(out).toContain("it states n = 107, where");
		expect(out).toContain("Re-gate to the window the basis's own figures give");
		expect(out).not.toContain(unbased);
		expect(out).not.toContain("Ask of the window");
		const unnamed = readDenyReason(
			`${create} --body-file - <<'BODY'\n**Gated on:** the repo is created — abandon if: 7 days pass after the repo is created, or 3 days pass with no reply\n**Gate basis:** the vendor answers in 3 days (#790)\nBODY`,
		);
		expect(unnamed).toContain(
			"whose body sets a wait its `**Gate basis:**` line does not name",
		);
		expect(unnamed).toContain("Ask of the window");
		expect(unnamed).not.toContain(unbased);
	});

	it("heads a refusal mixing based kinds on the gate, each next step once (#6990)", () => {
		const both = readDenyReason(
			`${create} --body-file - <<'BODY'\n**Gated until:** 2026-09-29 — a day live\n**Gate basis:** the body asks for a day\n\nre-run the census after a week live\nBODY`,
		);
		expect(both).toContain("whose gate does not hold up as written");
		expect(both).toContain("which carries no warrant");
		expect(both).toContain('"a week", a window');
		expect(both.split("Ask of the window")).toHaveLength(2);
	});

	it("keeps the no-basis header wherever a no-basis fault stands beside another (#6990)", () => {
		serveArrival("2026-12-02T22:01:18Z");
		const out = readDenyReason(
			`${create} --body-file - <<'BODY'\n**Gated until:** 2026-12-03 — the window ends at 2026-12-02T22:01:18Z\nBODY`,
		);
		expect(out).toContain(unbased);
		expect(out).toContain("the first date late enough is 2026-12-04");
		expect(out.split("Ask of the window")).toHaveLength(2);
	});

	it("passes the same bodies once a basis is written, saying when each dated gate opens (#8429)", () => {
		for (const call of [
			`${create} --body-file - <<'BODY'\n**Gated until:** 2026-09-29 — a day live\n**Gate basis:** counters live 24 hours (#616)\nBODY`,
			`${REST_CREATE} -f 'body=**Gated until:** 2026-09-29 — a day live\n**Gate basis:** counters live 24 hours (#616)'`,
		]) {
			expect(verdict(call)).toBe("warn");
			expect(said(call)).toContain(
				"This gate opens at 2026-09-28T16:00Z (2026-09-29 00:00 Bali time).",
			);
		}
	});

	it("allows a measurement window, and a quoted wait", () => {
		for (const call of [
			`${create} --body "80 asks in 30 days"`,
			`${create} --body-file - <<'BODY'\nquoted as \`after a week\` here\nBODY`,
		]) {
			expect(verdict(call)).toBe("allow");
		}
	});
});

describe("the check limb (#3487)", () => {
	const create = "gh issue create --title x --label takes:implement";
	const gated = (check: string) =>
		`${create} --body-file - <<'BODY'\n**Gated on:** it lands — check: ${check} — abandon if: it is dropped\n**Gate basis:** the landing sets it\nBODY`;

	it("denies a check that cannot run as a command", () => {
		expect(readDenyReason(gated("`echo `x``"))).toContain(
			"reads as NOT-A-COMMAND",
		);
	});

	it("lets a runnable check through unrun, warning that nothing says it prints", () => {
		expect(verdict(gated("`true`"))).toBe("warn");
		expect(said(gated("`true`"))).toContain("was not run here");
	});

	it("refuses a REST create's check that cannot run, and warns one that was not run (#3492)", () => {
		const rest = (check: string) =>
			`${REST_CREATE} -f 'body=**Gated on:** it lands — check: ${check} — abandon if: it is dropped\n**Gate basis:** the landing sets it'`;
		expect(readDenyReason(rest("`echo `x``"))).toContain(
			"reads as NOT-A-COMMAND",
		);
		expect(verdict(rest("`true`"))).toBe("warn");
		expect(said(rest("`true`"))).toContain("was not run here");
	});
});

describe("the count-gate projection limb", () => {
	const command = "echo '1 of 15 commits'";
	let history: string;

	beforeEach(() => {
		history = fs.mkdtempSync(path.join(os.tmpdir(), "create-projection-"));
		vi.stubEnv("WFC_GATE_HISTORY", path.join(history, "h.jsonl"));
		for (const days of [8, 0])
			recordReading({
				repo: "o/adopter",
				issue: null,
				command,
				reading: "1 of 15 commits",
				at: Date.now() - days * 864e5,
			});
	});
	afterEach(() => fs.rmSync(history, { recursive: true, force: true }));

	const create = (basis: string) =>
		`gh issue create --repo o/adopter --title x --label takes:implement --body-file - <<'BODY'\n**Gated on:** 15 commits — check: \`${command}\` — abandon if: it is dropped\n**Gate basis:** ${basis}\nBODY`;

	it("refuses workflow-core's bound cite on a create into an adopter", () => {
		expect(
			readDenyReason(create("longer wait set by workflow-core#5687 Q1")),
		).toContain("never at this rate");
	});

	it("reads a bare #5687 Q1 as the --repo adopter's own founder round", () => {
		expect(verdict(create("longer wait set by #5687 Q1"))).toBe("warn");
	});
});

describe("the second-map limb (#717)", () => {
	const create =
		"gh issue create --title x --label takes:wayfinder --label wayfinder:map --body y";
	const buildMap = (number: number, destination: string) => ({
		number,
		labels: [{ name: "wayfinder:map" }],
		body: `## Destination\n\n${destination}\n\n## Notes\n`,
	});
	const buildEnv = (maps: unknown, extra: Gh = {}): Gh => ({ maps, ...extra });
	const listCalls = () => calls;

	it("denies a map while an open map's Destination is unfilled, naming it", () => {
		const e = buildEnv([buildMap(3, UNFILLED_DESTINATION)]);
		expect(verdict(create, shared, e)).toBe("deny");
		const out = readDenyReason(create, e);
		expect(out).toContain("second wayfinder map while the first is unfilled");
		expect(out).toContain("Fill #3 instead");
		expect(readFaults()).toEqual([]);
	});

	it("allows a map once every open map's Destination is filled", () => {
		expect(
			verdict(create, shared, buildEnv([buildMap(3, "Ship booking.")])),
		).toBe("allow");
		expect(verdict(create, shared, buildEnv([]))).toBe("allow");
	});

	it("makes its one gh call only for a map, against the create's --repo", () => {
		expect(
			verdict(
				"gh issue create --title x --label takes:implement --body y",
				shared,
				buildEnv([buildMap(3, UNFILLED_DESTINATION)]),
			),
		).toBe("allow");
		expect(listCalls()).toEqual([]);
		verdict(`${create} --repo acme/widgets`, shared, buildEnv([]));
		expect(listCalls()).toHaveLength(1);
		expect(listCalls()[0]).toMatch(
			/^issue list --repo acme\/widgets --label wayfinder:map --state open /,
		);
	});

	it("reads the repo a -R before the subcommand names (#5012)", () => {
		verdict(
			create.replace(/^gh /, "gh -R acme/widgets "),
			shared,
			buildEnv([]),
		);
		expect(listCalls()[0]).toMatch(/^issue list --repo acme\/widgets /);
	});

	it("runs its call where the create runs, so gh resolves the same repo", () => {
		verdict(`cd ${elsewhere} && ${create}`, shared, buildEnv([]));
		expect(listCalls()[0]).toContain(`(in ${elsewhere})`);
	});

	it("fails open, recorded, on an answer it cannot read", () => {
		for (const e of [buildEnv("not json"), buildEnv([], { fail: true })]) {
			expect(verdict(create, shared, e)).toBe("allow");
		}
		expect(readFaults()).toEqual([
			"the open maps could not be read — second map unchecked on this create",
			"the open maps could not be read — second map unchecked on this create",
		]);
	});

	it("fails open, recorded, where the create's directory cannot be read (#2796)", () => {
		expect(verdict(`cd "$D" && ${create}`, shared, buildEnv([]))).toBe("allow");
		expect(listCalls()).toEqual([]);
		expect(readFaults()).toEqual([
			"could not tell which directory a wayfinder:map create runs in — second map unchecked on this create",
		]);
	});

	it("fails open, recorded, where the create's directory cannot be entered", () => {
		const gone = path.join(dir, "gone");
		expect(verdict(`cd ${gone} && ${create}`, shared, buildEnv([]))).toBe(
			"allow",
		);
		expect(listCalls()).toEqual([]);
		expect(readFaults()).toEqual([
			"could not enter the directory a wayfinder:map create runs in — second map unchecked on this create",
		]);
	});

	describe("through the REST endpoint (#1464)", () => {
		const rest = (repo: string) =>
			`gh api --method POST repos/${repo}/issues -f title=x -f body=y -f 'labels[]=takes:wayfinder' -f 'labels[]=wayfinder:map'`;

		it("refuses as the flag form does, against the endpoint's repo", () => {
			const e = buildEnv([buildMap(3, UNFILLED_DESTINATION)]);
			expect(verdict(rest("acme/widgets"), shared, e)).toBe("deny");
			expect(
				readDenyReason(rest("acme/widgets"), e).replace(/: .*\n/, ""),
			).toBe(readDenyReason(create, e).replace(/: .*\n/, ""));
			expect(listCalls()[0]).toMatch(/^issue list --repo acme\/widgets /);
			expect(readFaults()).toEqual([]);
		});

		it("allows a filled map, and lets gh fill {owner}/{repo} from the cwd", () => {
			expect(
				verdict(
					rest("{owner}/{repo}"),
					shared,
					buildEnv([buildMap(3, "Ship booking.")]),
				),
			).toBe("allow");
			expect(listCalls()[0]).toMatch(/^issue list --label wayfinder:map /);
		});

		it("fails open, recorded, on a half-placeholder endpoint whose repo it cannot know", () => {
			expect(verdict(rest("{owner}/widgets"), shared, buildEnv([]))).toBe(
				"allow",
			);
			expect(listCalls()).toEqual([]);
			expect(readFaults()).toEqual([
				"could not read which repo a wayfinder:map create files into — second map unchecked on this create",
			]);
		});
	});

	it("fails open, recorded, on a --repo it cannot read", () => {
		expect(verdict(`${create} --repo "$R"`, shared, buildEnv([]))).toBe(
			"allow",
		);
		expect(listCalls()).toEqual([]);
		expect(readFaults()).toEqual([
			"could not read which repo a wayfinder:map create files into — second map unchecked on this create",
		]);
	});
});

describe("the flags whose values it skips", () => {
	it("does not read a value-taking flag's own value as an argument", () => {
		expect(
			verdict("gh issue create --title $VERSION --label takes:triage"),
		).toBe("allow");
		expect(readFaults().join("\n")).not.toMatch(/create allowed unchecked/);
	});

	it("reads a relationship flag's value as that flag's, not a stray argument (#2920)", () => {
		expect(
			verdict("gh issue create --title x --parent $P --label takes:triage"),
		).toBe("allow");
		expect(readFaults().join("\n")).not.toMatch(/create allowed unchecked/);
	});

	it("does not credit a --label written after a bare --", () => {
		expect(verdict("gh issue create --title x -- --label takes:human")).toBe(
			"deny",
		);
	});
});

describe("what it fails open on", () => {
	it("allows and records a create ending in a --label with no value (#2796)", () => {
		expect(verdict("gh issue create --title t --body b --label")).toBe("allow");
		expect(readFaults()).toEqual([
			"a gh issue create ends in a --label with no value — create allowed unchecked",
		]);
	});

	it("allows and records a label value it cannot read", () => {
		expect(verdict('gh issue create --title "x" --label "$LABEL"')).toBe(
			"allow",
		);
		expect(readFaults().join("\n")).toMatch(
			/could not read .*label.*create allowed unchecked/,
		);
	});

	it("allows and records a create whose whole argument list is hidden", () => {
		expect(verdict("gh issue create $ARGS")).toBe("allow");
		expect(readFaults().join("\n")).toMatch(/create allowed unchecked/);
	});

	it("records nothing at all on a create it judged", () => {
		verdict("gh issue create --title x");
		verdict("gh issue create --title x --label takes:triage");
		expect(readFaults()).toEqual([]);
	});
});

describe("the relocated rule reaches the session that trips the guard", () => {
	it("prints no 'no command opens this' shape (mantahostels#3352, mantahostels#3555)", () => {
		expect(
			readDenyReason('gh issue create --label takes:human --body "cut lines"'),
		).not.toContain("One shape passes");
	});

	it("prints the no-command shape from its span", () => {
		expect(
			readDenyReason('gh issue create --label takes:human --body "cut lines"'),
		).toContain(readRuleText("no-command-opens-shape"));
	});

	it("prints the repo-file sentence from its span", () => {
		expect(
			readDenyReason(
				'gh issue create --label takes:human --body "**Outside Claude Code:** draw the logo in Inkscape"',
			),
		).toContain(
			`The rule (mantahostels#3503): ${readRuleText("repo-file-act")}`,
		);
	});

	it.each([
		['gh issue create --title "t" --body "b"', "no label at all"],
		[
			'gh issue create --title "t" --body "b" --label takes:nonsense',
			"a value no label answers to",
		],
	])("%s carries the whole rule — %s", (command) => {
		expect(readDenyReason(command)).toContain(
			readRuleText("issue-takes-label"),
		);
	});

	it("still lists the seven values, which the fragment deliberately does not", () => {
		expect(readDenyReason('gh issue create --title "t" --body "b"')).toContain(
			"takes:to-tickets",
		);
	});
});

describe("the barred limb (#140)", () => {
	const barred = "names a prohibition rather than an act";
	const create = (line: string) =>
		`gh issue create --title x --label takes:human --body '**Outside Claude Code:** ${line}${CLOSE}'`;

	it("denies #131's original line, naming it a prohibition rather than an act", () => {
		const call = create(
			"Edit the burn-mode segment of the user-scope status line at ~/.claude/statusline.sh, which sits outside this repository and no agent may write to.",
		);
		expect(verdict(call)).toBe("deny");
		expect(readDenyReason(call)).toContain(barred);
		expect(readDenyReason(call)).toContain(
			"BEING BARRED IS NOT BEING IMPOSSIBLE",
		);
	});

	it.each([
		["no agent may", "edit the file, which no agent may write to"],
		["no agent can", "change it, which no agent can touch"],
		[
			"an agent is not permitted",
			"edit it; an agent is not permitted to do so",
		],
		["agents are barred", "edit it, since agents are barred from that path"],
		["no session may", "edit it, which no session may open"],
		["passive, by an agent", "redraw it — it cannot be done by an agent"],
	])("denies %s", (_, line) => {
		expect(verdict(create(line))).toBe("deny");
	});

	it.each([
		["an errand", "email the Bunkward affiliate desk for a partner key"],
		["a payment", "pay for one month of the vendor plan in the browser"],
		["a phone reading", "read the two-factor code off your own phone"],
		["a signature", "sign and return the agreement to the counterparty"],
	])("allows %s — a real act", (_, line) => {
		expect(verdict(create(line))).toBe("allow");
	});

	it.each([
		[
			"a location, not a bar",
			"sign up on the vendor site; the credentials live outside this repository",
		],
		[
			"a form's own rule",
			"submit the form; once submitted it may not be edited",
		],
		[
			"a counterparty's rule",
			"phone the bank and ask why the account is barred from international transfers",
		],
		[
			"a third party's rule",
			"email the landlord that we are not permitted to sublet",
		],
	])("allows %s", (_, line) => {
		expect(verdict(create(line))).toBe("allow");
	});

	it("names both destinations in its refusal", () => {
		const r = readDenyReason(create("edit it, which no agent may write to"));
		expect(r).toContain("takes:wayfinder");
		expect(r).toContain("takes:implement");
	});
});

describe("the repo-file limb (mantahostels#3555)", () => {
	const repo = "whose outside act produces a file in this repository";
	const create = (line: string) =>
		`gh issue create --title x --label takes:human --body '**Outside Claude Code:** ${line}${CLOSE}'`;

	it("denies mantahostels#3503's original line — a tool and a repo path — citing that issue in the refusal", () => {
		const call = create(
			"draw the flat/silhouette mark variant in Inkscape and save it into `docs/brand_assets/`.",
		);
		expect(verdict(call)).toBe("deny");
		const r = readDenyReason(call);
		expect(r).toContain(repo);
		expect(r).toContain(
			"**Outside Claude Code:** draw the flat/silhouette mark",
		);
		expect(r).toContain("#3503");
	});

	it.each([
		["a backticked repo path", "hand-edit `scripts/guard-x.sh`"],
		["a source filename", "redraw mark-final.svg at 2.85x"],
		["a file-producing tool", "lay the census out in a spreadsheet"],
		["a design tool", "trace the mark in Figma"],
	])("denies %s", (_, line) => {
		expect(verdict(create(line))).toBe("deny");
	});

	it("allows mantahostels#3092's line — paying in a browser is an errand", () => {
		expect(
			verdict(
				create(
					"pay for one month of Higgsfield Starter and one month of Midjourney Basic in the browser, and read three vendors output-ownership clauses there.",
				),
			),
		).toBe("allow");
	});

	it("reads the Outside line only, never the rest of the body", () => {
		const body =
			"**Outside Claude Code:** email the hostel.\n\nThe reply is filed to `docs/research/x.md` later.\n\n**Close when:** the reply is filed.";
		expect(
			verdict(
				`cat <<'BODY' | gh issue create --title x --label takes:human --body-file -\n${body}\nBODY`,
			),
		).toBe("allow");
		expect(readFaults()).toEqual([]);
	});

	it("leaves the line off any other takes: value alone", () => {
		expect(
			verdict(
				"gh issue create --title x --label takes:implement --body '**Outside Claude Code:** edit `docs/x.md`'",
			),
		).toBe("allow");
	});
});

describe("the edit route (mantahostels#3555)", () => {
	const errand = `**Outside Claude Code:** email the hostel.${CLOSE}`;
	const repoFile =
		"**Outside Claude Code:** draw it in Inkscape and save it into `docs/brand_assets/`.";
	const env = (extra: Gh = {}): Gh => extra;

	it("fails open, recorded, where the edit's directory cannot be read and no repo is named (#2796)", () => {
		const call = 'cd "$D" && gh issue edit 12 --add-label takes:human';
		expect(verdict(call, shared, { body: "Fill the gaps." })).toBe("allow");
		expect(calls).toEqual([]);
		expect(readFaults()).toEqual([
			"could not tell which directory a gh issue edit runs in — #12's takes:human relabel allowed unchecked",
		]);
		expect(
			verdict(`${call} --repo o/r`, shared, { body: "Fill the gaps." }),
		).toBe("deny");
	});

	it("fails open, recorded, on an issue word it cannot read, and fetches nothing (#2796)", () => {
		for (const word of ['"$N"', "https://github.com/o/r/issues/abc"]) {
			expect(
				verdict(`gh issue edit ${word} --add-label takes:human`, shared, {
					body: "Fill the gaps.",
				}),
			).toBe("allow");
		}
		expect(calls).toEqual([]);
		expect(readFaults()).toEqual([
			"could not read the issue number of a gh issue edit — takes:human relabel allowed unchecked",
			"could not read the issue number of a gh issue edit — takes:human relabel allowed unchecked",
		]);
	});

	it("denies applying takes:human to an issue whose body has no Outside line, naming the issue", () => {
		const call = "gh issue edit 12 --add-label takes:human";
		const e = env({ body: "Fill the gaps." });
		expect(verdict(call, shared, e)).toBe("deny");
		expect(readDenyReason(call, e)).toContain(
			"applies `takes:human` to #12 whose body names no act",
		);
		expect(readFaults()).toEqual([]);
	});

	it("allows it where the body names the act", () => {
		expect(
			verdict(
				"gh issue edit 12 --add-label takes:human",
				shared,
				env({ body: errand }),
			),
		).toBe("allow");
	});

	it("denies it where the act produces a repo file, naming the issue", () => {
		const call = "gh issue edit 12 --add-label takes:human";
		expect(verdict(call, shared, env({ body: repoFile }))).toBe("deny");
		expect(readDenyReason(call, env({ body: repoFile }))).toContain(
			"applies `takes:human` to #12 whose outside act produces a file",
		);
	});

	it("denies it where the Outside line names a prohibition", () => {
		const barred =
			"**Outside Claude Code:** edit the status line, which no agent may write to.";
		const call = "gh issue edit 12 --add-label takes:human";
		expect(verdict(call, shared, env({ body: barred }))).toBe("deny");
		expect(readDenyReason(call, env({ body: barred }))).toContain(
			"applies `takes:human` to #12 whose Outside line names a prohibition",
		);
	});

	it.each([
		"gh issue edit 12 --add-label takes:human,urgent",
		"gh issue edit --add-label takes:human 12",
		"gh issue edit https://github.com/o/r/issues/12 --add-label takes:human",
		"gh issue edit 12 --add-label=takes:human",
		"cd /repo && gh issue edit 12 --add-label takes:human > .claude/tmp/x.txt 2>&1; echo $?",
	])("reads the spelling: %s", (call) => {
		expect(verdict(call, shared, env({ body: "no line" }))).toBe("deny");
	});

	it("reads `#12` as issue 12, and fetches nothing for a word that names no issue (#2796)", () => {
		const e = env({ body: "no line" });
		expect(
			verdict("gh issue edit '#12' --add-label takes:human", shared, e),
		).toBe("deny");
		expect(calls[0]).toMatch(/^issue view 12 --json body,labels /);
		calls.length = 0;
		expect(
			verdict("gh issue edit 12/ --add-label takes:human", shared, e),
		).toBe("allow");
		expect(calls).toEqual([]);
		expect(readFaults()).toEqual([
			"could not read the issue number of a gh issue edit — takes:human relabel allowed unchecked",
		]);
	});

	it("fetches from the repo an issue URL or --repo names (#2796)", () => {
		const e = env({ body: errand });
		verdict(
			"gh issue edit https://github.com/acme/widgets/issues/12 --add-label takes:human",
			shared,
			e,
		);
		verdict(
			"gh issue edit 13 --repo acme/gears --add-label takes:human",
			shared,
			e,
		);
		verdict("gh -R acme/cogs issue edit 14 --add-label takes:human", shared, e);
		expect(calls.map((c) => c.split(" --json")[0])).toEqual([
			"issue view 12 --repo acme/widgets",
			"issue view 13 --repo acme/gears",
			"issue view 14 --repo acme/cogs",
		]);
	});

	it("fails open, recorded, on a --repo it cannot read (#2796)", () => {
		expect(
			verdict(
				'gh issue edit 12 --repo "$R" --add-label takes:human',
				shared,
				env(),
			),
		).toBe("allow");
		expect(calls).toEqual([]);
		expect(readFaults()).toEqual([
			"could not read which repo a gh issue edit names — takes:human relabel allowed unchecked",
		]);
	});

	it("fetches where the edit runs, or where the hook runs while that directory is not there yet (#2796)", () => {
		const e = env({ body: errand });
		verdict(
			`cd ${elsewhere} && gh issue edit 12 --add-label takes:human`,
			shared,
			e,
		);
		verdict(
			`cd ${path.join(dir, "gone")} && gh issue edit 12 --add-label takes:human`,
			shared,
			e,
		);
		expect(calls.map((c) => c.replace(/^.* \(in /, "("))).toEqual([
			`(${elsewhere})`,
			`(${shared})`,
		]);
	});

	it("judges every number the edit names", () => {
		const e = env({ bodies: { 12: errand, 13: "no line" } });
		expect(
			verdict("gh issue edit 12 13 --add-label takes:human", shared, e),
		).toBe("deny");
		expect(
			readDenyReason("gh issue edit 12 13 --add-label takes:human", e),
		).toContain("to #13");
	});

	it("reads a relationship flag's value as the related issue, not one relabelled (#2920)", () => {
		const e = env({ bodies: { 5: errand, 7: "no line" } });
		expect(
			verdict(
				"gh issue edit 5 --add-blocked-by 7 --add-label takes:human",
				shared,
				e,
			),
		).toBe("allow");
		expect(calls.map((c) => c.split(" --json")[0])).toEqual(["issue view 5"]);
	});

	it("reads an inline --body the same edit writes, fetching only for the labels it lands among", () => {
		const e = env({ body: errand });
		expect(
			verdict(
				'gh issue edit 12 --add-label takes:human --body "cut three lines"',
				shared,
				e,
			),
		).toBe("deny");
		expect(
			verdict(
				`gh issue edit 12 --add-label takes:human --body ${JSON.stringify(errand)}`,
				shared,
				env({ body: "no line" }),
			),
		).toBe("allow");
		expect(calls.map((c) => c.split(" (in")[0])).toEqual([
			"issue view 12 --json body,labels",
		]);
	});

	it.each([
		["any other label", "gh issue edit 12 --add-label takes:implement"],
		["a removal", "gh issue edit 12 --remove-label takes:human"],
		["a title edit", 'gh issue edit 12 --title "x"'],
		["--help", "gh issue edit --help"],
	])("ignores %s", (_, call) => {
		expect(verdict(call, shared, env({ body: "no line" }))).toBe("allow");
		expect(readFaults()).toEqual([]);
	});

	// #669
	it.each([
		[
			"a --body-file",
			"gh issue edit 12 --add-label takes:human --body-file notes.md",
		],
		["a -F", "gh issue edit 12 --add-label takes:human -F -"],
		[
			"a --body it cannot read",
			'gh issue edit 12 --add-label takes:human --body "$B"',
		],
		[
			"a -b it cannot read",
			'gh issue edit 12 -b "$(cat x)" --add-label takes:human',
		],
	])(
		"denies a relabel whose body arrives by %s, offering issue-body.js append then the relabel as the way out",
		(_, call) => {
			const e = env({ body: errand });
			expect(verdict(call, shared, e)).toBe("deny");
			const reason = readDenyReason(call, e);
			expect(reason).toMatch(/cannot read/);
			expect(reason).toMatch(/issue-body\.js append <n>/);
			expect(reason).toMatch(/gh issue edit <n> --add-label takes:human\n/);
			expect(readFaults()).toEqual([]);
		},
	);

	it("fetches at most two bodies, and records the third as unchecked", () => {
		const e = env({ body: errand });
		expect(
			verdict("gh issue edit 12 13 14 --add-label takes:human", shared, e),
		).toBe("allow");
		expect(calls).toHaveLength(2);
		expect(
			readFaults().filter((f) => /#14 allowed unchecked/.test(f)),
		).toHaveLength(1);
	});

	it.each([
		[
			"gh unreachable",
			"gh issue edit 12 --add-label takes:human",
			{ fail: true },
		],
		[
			"a gh that cannot be found",
			"gh issue edit 12 --add-label takes:human",
			{ absent: true },
		],
		[
			"a number in a variable",
			'gh issue edit "$N" --add-label takes:human',
			{},
		],
	])("fails open, recorded, on %s", (_, call, extra) => {
		expect(verdict(call, shared, env({ body: "no line", ...extra }))).toBe(
			"allow",
		);
		expect(
			readFaults().filter((f) => /relabel allowed unchecked/.test(f)),
		).toHaveLength(1);
	});
});

describe("a contradicted label pair (#5935)", () => {
	const unreadAdd =
		"could not read an --add-label value on a gh issue edit — relabel allowed unchecked";
	const SpecWhy =
		"takes:implement on a kind:spec — a spec is a parent document, not a unit of work";
	const create = (labels: string) =>
		`gh issue create --title x --body y ${labels}`;

	it("denies a create carrying both labels of a row, naming both and the why", () => {
		const call = create("--label kind:spec --label takes:implement");
		expect(readDenyReason(call)).toContain(SpecWhy);
		expect(readDenyReason(call)).toContain("Nothing changed");
		expect(calls).toEqual([]);
		expect(
			verdict(
				"gh api --method POST repos/o/r/issues -f title=x -f body=y -f 'labels[]=kind:spec' -f 'labels[]=takes:implement'",
			),
		).toBe("deny");
	});

	it("allows kind:spec with takes:to-tickets, and a new map with takes:children", () => {
		expect(verdict(create("--label kind:spec --label takes:to-tickets"))).toBe(
			"allow",
		);
		expect(
			verdict(create("--label wayfinder:map --label takes:children"), shared, {
				maps: [],
			}),
		).toBe("allow");
	});

	it("denies a relabel completing a pair with a label the issue already carries", () => {
		const e: Gh = { labels: { 12: ["kind:spec"] } };
		const call = "gh issue edit 12 --add-label takes:implement";
		expect(readDenyReason(call, e)).toContain(
			"leaves #12 carrying a contradicted label pair",
		);
		expect(readDenyReason(call, e)).toContain(SpecWhy);
		expect(
			verdict("gh issue edit 13 --add-label kind:spec", shared, {
				labels: { 13: ["takes:implement"] },
			}),
		).toBe("deny");
		expect(readFaults()).toEqual([]);
	});

	it("allows the relabel that removes the other label in the same edit", () => {
		expect(
			verdict(
				"gh issue edit 12 --add-label takes:implement --remove-label kind:spec",
				shared,
				{ labels: { 12: ["kind:spec"] } },
			),
		).toBe("allow");
	});

	it("denies takes:human onto a manual-finding whose body names an act", () => {
		const errand = `**Outside Claude Code:** email the hostel.${CLOSE}`;
		expect(
			readDenyReason("gh issue edit 12 --add-label takes:human", {
				body: errand,
				labels: { 12: ["manual-finding"] },
			}),
		).toContain("a full manual-sync run discharges it");
	});

	it("allows takes:children onto a map, recording that its open children went unread", () => {
		expect(
			verdict("gh issue edit 12 --add-label takes:children", shared, {
				labels: { 12: ["wayfinder:map"] },
			}),
		).toBe("allow");
		expect(readFaults()).toEqual([
			"takes:children with wayfinder:map on #12 turns on its open children, which a relabel does not read — allowed unchecked",
		]);
	});

	it("allows takes:wayfinder onto a map, recording that its open children went unread (#7431)", () => {
		expect(
			verdict("gh issue edit 12 --add-label takes:wayfinder", shared, {
				labels: { 12: ["wayfinder:map"] },
			}),
		).toBe("allow");
		expect(readFaults()).toEqual([
			"takes:wayfinder with wayfinder:map on #12 turns on its open children, which a relabel does not read — allowed unchecked",
		]);
	});

	it("allows takes:wayfinder onto an issue that is no map, recording nothing (#7431)", () => {
		expect(
			verdict("gh issue edit 12 --add-label takes:wayfinder", shared, {
				labels: { 12: ["wayfinder:grilling"] },
			}),
		).toBe("allow");
		expect(readFaults()).toEqual([]);
	});

	it("fails open, recorded, where the issue's labels cannot be fetched", () => {
		expect(
			verdict("gh issue edit 12 --add-label takes:implement", shared, {
				fail: true,
			}),
		).toBe("allow");
		expect(readFaults()).toEqual([
			"could not fetch #12's labels for a relabel — relabel allowed unchecked",
		]);
	});

	it("denies an edit adding both labels of a row before any fetch, even on an issue word it cannot read", () => {
		const call = 'gh issue edit "$N" --add-label kind:spec,takes:implement';
		expect(readDenyReason(call)).toContain(
			"This adds a contradicted label pair",
		);
		expect(readDenyReason(call)).toContain(SpecWhy);
		expect(calls).toEqual([]);
	});

	it("fails open, recorded, on an --add-label value it cannot read (#8442)", () => {
		expect(verdict('gh issue edit 5 --add-label "$L"')).toBe("allow");
		expect(calls).toEqual([]);
		expect(readFaults()).toEqual([unreadAdd]);
	});

	it("still judges the labels it can read beside an --add-label it cannot (#8442)", () => {
		const e: Gh = { body: "Fill the gaps." };
		const call = 'gh issue edit 12 --add-label "$L" --add-label';
		expect(verdict(`${call} takes:human`, shared, e)).toBe("deny");
		expect(readFaults()).toEqual([]);
		expect(verdict(`${call} takes:implement`, shared, e)).toBe("allow");
		expect(readFaults()).toEqual([unreadAdd]);
	});

	it("still judges a create chained after an --add-label it cannot read (#8442)", () => {
		expect(
			verdict('gh issue edit 5 --add-label "$L" && gh issue create --title x'),
		).toBe("deny");
	});

	it("fails open, recorded, on a --remove-label value it cannot read", () => {
		expect(
			verdict(
				'gh issue edit 12 --add-label takes:implement --remove-label "$OLD"',
				shared,
				{ labels: { 12: ["kind:spec"] } },
			),
		).toBe("allow");
		expect(readFaults()).toEqual([
			"could not read a --remove-label value on a gh issue edit — #12's label pair allowed unchecked",
		]);
	});

	it("still judges a takes:human body beside a --remove-label it cannot read", () => {
		expect(
			verdict(
				'gh issue edit 12 --add-label takes:human --remove-label "$OLD"',
				shared,
				{ body: "Fill the gaps." },
			),
		).toBe("deny");
	});

	it("fails open, recorded, on a view whose labels are not names", () => {
		expect(
			verdict("gh issue edit 12 --add-label takes:implement", shared, {
				labels: { 12: [7] },
			}),
		).toBe("allow");
		expect(readFaults()).toEqual([
			"could not fetch #12's labels for a relabel — relabel allowed unchecked",
		]);
	});

	it("fetches nothing for a label no row names", () => {
		expect(verdict("gh issue edit 12 --add-label takes:triage")).toBe("allow");
		expect(calls).toEqual([]);
	});
});

describe("the Close-when limb (#983)", () => {
	const noClose = "whose body has no **Close when:** line";
	const act = "**Outside Claude Code:** email the hostel.";
	const create = (body: string) =>
		`gh issue create --title x --label takes:human --body '${body}'`;
	const buildEnv = (body: string): Gh => ({ body });

	it("denies a create whose body names the act but not what finishes it", () => {
		const call = create(act);
		expect(verdict(call)).toBe("deny");
		const reason = readDenyReason(call);
		expect(reason).toContain(`creates a \`takes:human\` issue ${noClose}`);
		expect(reason).toContain(DELIVERABLE);
	});

	it("takes the line it asks for from the rule store (#4129)", () => {
		const rules = fs.mkdtempSync(path.join(os.tmpdir(), "close-when-rules-"));
		fs.writeFileSync(path.join(rules, "close-when-line.txt"), "CLOSE LINE.\n");
		vi.stubEnv("WFC_RULES_DIR", rules);
		try {
			expect(readDenyReason(create(act))).toContain("  CLOSE LINE.\n");
		} finally {
			fs.rmSync(rules, { recursive: true, force: true });
		}
	});

	it("denies a bare marker with nothing after it, on its line or the end", () => {
		expect(verdict(create(`${act}\n**Close when:** `))).toBe("deny");
		expect(verdict(create(`${act}\n**Close when:**\n\nmore text`))).toBe(
			"deny",
		);
	});

	it("judges the Outside line first, so one body earns one refusal", () => {
		const reason = readDenyReason(create("cut three doc lines"));
		expect(reason).toContain("names no act performed outside Claude Code");
		expect(reason).not.toContain(noClose);
	});

	it("denies a relabel onto a body with no Close-when line, naming the issue", () => {
		const call = "gh issue edit 12 --add-label takes:human";
		expect(verdict(call, shared, buildEnv(act))).toBe("deny");
		expect(readDenyReason(call, buildEnv(act))).toContain(
			`applies \`takes:human\` to #12 ${noClose}`,
		);
	});

	it("points a pass at the founder-deliverable rule", () => {
		expect(said(create(`${act}${CLOSE}`))).toBe(POINTER);
	});

	it("names the template at the plugin root in an install (#1248)", () => {
		const plugin = path.join(dir, "plugin");
		fs.mkdirSync(plugin);
		vi.stubEnv("WFC_SCRIPT_ROOT", plugin);
		expect(said(create(`${act}${CLOSE}`))).toBe(
			pointer(`${plugin}/scripts/lib/rule-text.sh`),
		);
	});

	it("leaves every other takes: value without the line alone", () => {
		expect(
			verdict("gh issue create --title x --label takes:implement --body 'x'"),
		).toBe("allow");
	});
});

describe("the founder-act limb (#1097)", () => {
	const refusalPhrase: Record<string, string> = {
		"NO-OUTSIDE-ACT": "names no act performed outside Claude Code",
		"BARRED-NOT-IMPOSSIBLE": "names a prohibition rather than an act",
		"REPO-FILE-ACT": "produces a file in this repository",
		"NOT-A-FOUNDER-ACT": "names none of the founder's own acts",
		"COMMAND-STEP": "hands the founder only a command to run in Claude Code",
		"SURFACE-UNTRIED": "names a screen a session can drive",
		"REFUSED-UNTRIED":
			"names a refused act, or a Claude Code consent gate (a trust or permission prompt), as its only founder act",
		"OBSERVE-ONLY": "only founder part is to observe a result",
		"NO-CLOSE-WHEN": "has no **Close when:** line",
	};
	const create = (body: string) =>
		`cat <<'BODY' | gh issue create --title x --label takes:human --body-file -\n${body}\nBODY`;
	const relabel = "gh issue edit 12 --add-label takes:human";
	const buildEnv = (body: string): Gh => ({ body });
	const libVerdict = (body: string) =>
		outsideLineFault(body)?.fault ??
		(CLOSE_WHEN_LINE.test(body) ? "pass" : "NO-CLOSE-WHEN");

	it.each(HUMAN_BODIES)("$reason", ({ body, verdict: want }) => {
		expect(libVerdict(body)).toBe(want);
		for (const [call, e] of [
			[create(body), {}],
			[relabel, buildEnv(body)],
		] as const) {
			if (want === "pass") {
				expect(verdict(call, shared, e)).toBe("allow");
				continue;
			}
			const reason = readDenyReason(call, e);
			for (const [tag, phrase] of Object.entries(refusalPhrase))
				if (tag === want) expect(reason).toContain(phrase);
				else expect(reason).not.toContain(phrase);
		}
	});

	it("sends a WSL claude.ai settings page to the desktop child (#8345)", () => {
		vi.stubEnv(
			"WFC_PROC",
			writeOsrelease(
				fs.mkdtempSync(path.join(os.tmpdir(), "issue-create-label-proc-")),
				WSL_KERNEL,
			),
		);
		const body = [
			"**Outside Claude Code:** add a domain at claude.ai/code, a website job a session could not reach.",
			"**Tried:**",
			"- WebFetch: login wall",
			"- browse.py text: login wall",
			"- Playwright headed: login wall",
			"**Close when:** done",
		].join("\n");
		const reason = readDenyReason(create(body));
		expect(reason).toContain("names no desktop child run");
		expect(reason).toContain(`${scriptPath("claude-child.js")} desktop`);
		expect(reason).toContain("the nuances block (#8345)");
	});

	it("quotes the act list and names both ways out", () => {
		const body =
			"**Outside Claude Code:** look up the dorm prices on the Bunkward site.\n**Close when:** done";
		for (const [call, e] of [
			[create(body), {}],
			[relabel, buildEnv(body)],
		] as const) {
			const reason = readDenyReason(call, e);
			expect(reason).toContain(`The acts are: ${readRuleText("founder-acts")}`);
			expect(reason).toContain("name the act from that list");
			expect(reason).toContain("add a **Tried:** line");
		}
	});

	it.each([
		["names no act", "no line"],
		[
			"names a prohibition",
			"**Outside Claude Code:** edit it, which no agent may do.",
		],
	])(
		"names the list, not the examples it once gave, where the body %s (#1097)",
		(_, body) => {
			const reason = readDenyReason(create(`${body}${CLOSE}`));
			expect(reason).toContain(readRuleText("founder-acts"));
			expect(reason).not.toContain("click through a third-party dashboard");
			expect(reason).not.toContain("read a setting off your own phone");
		},
	);
});

describe("a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	it("refuses an unlabelled create as from the main checkout, latching nothing", () => {
		const out = runCore(
			"guard-issue-create-label",
			buildToolCall("Bash", {
				command: 'gh issue create --title "A thing" --body "some prose"',
			}),
			{ root: at.main, worktree: at.worktree },
		).output;
		expect(out?.permissionDecision).toBe("deny");
		expect(latchesAt(at.main)).toEqual([]);
		expect(latchesAt(at.worktree)).toEqual([]);
	});
});

describe("the model reading's one bound for a call (#4969)", () => {
	const Wait = "Re-measure over seven days of those records.";
	const found = {
		reading: {
			waits: [
				{
					sentence: Wait,
					on: "data",
					window: "seven days",
					basisNamesWindow: false,
				},
			],
			bases: [],
		},
	};

	it("gives a second create in the command only what the first left of it", () => {
		const config = path.join(dir, "judge-config");
		fs.mkdirSync(config);
		const fake = judgeFake.env(dir, found, config);
		for (const [k, v] of Object.entries(fake.env)) vi.stubEnv(k, v);
		let t = Date.parse("2026-11-11T00:00:00Z");
		const clock = () => {
			t += WRITE_BOUND_MS - 4000;
			return t;
		};
		const create = `gh issue create --title t --label takes:implement --body '${Wait}\n${OVERRIDE_LINE}'`;
		const told = said(`${create} && ${create}`, shared, {}, clock);
		expect(told).toContain(OVERRIDE_LEAD);
		expect(told).toContain(
			`${FALLBACK_LEAD} (too little of the hook's time was left for it)`,
		);
		expect(readJudgeCalls(fake.log)).toHaveLength(1);
	});
});

describe("the core judges a body whose gate lines hold long blank stretches (#6284)", () => {
	it("denies it within the hang timeout", () => {
		const out = runWorkWithinHangTimeout({
			setup: `const { decide } = require(${JSON.stringify(path.join(__dirname, "issue-create-label.js"))});
const { buildHostPorts } = require(${JSON.stringify(path.join(__dirname, "issue-create-label-host.js"))});
const { fakeKitContext } = require(${JSON.stringify(path.join(__dirname, "kit-context-fake.ts"))});
const { resolveScriptPaths, scriptPath } = require(${JSON.stringify(path.join(__dirname, "script-path.js"))});
const blanks = " ".repeat(100000);
const body = "**Gated until:** 2026-01-01 — a" + blanks + "b\\n" +
	"**Gated on:** 3 days pass after the launch" + blanks + "b — abandon if: c\\n" +
	"**Gate basis:** the launch" + blanks + "date";
const ctx = fakeKitContext({ vars: { ...process.env }, scriptPath, corePaths: resolveScriptPaths, ...buildHostPorts(), gh: () => { throw new Error("the case reached gh"); } });`,
			work: `process.stdout.write(JSON.stringify(decide("gh issue create --title t --label takes:implement --body '" + body + "'", ctx)));`,
		});
		expect(out.status, out.stderr).toBe(0);
		expect(denyOf(JSON.parse(out.stdout))).toContain(
			'It carries "3 days", a window the `**Gate basis:**` line does not name; and the basis',
		);
	});
});

describe("a hand-made finding or origin-less bug", () => {
	const create = (title: string, labels = "--label takes:implement") =>
		`gh issue create --repo o/r --title ${shellQuote(title)} ${labels} --body b`;

	it("denies a hand-made bug with no origin label, and a hand-made finding", () => {
		expect(
			readDenyReason(create("Keep x", "--label takes:implement --label bug")),
		).toContain("creates a `bug` with no `origin:` label");
		expect(
			readDenyReason(
				create(
					"Keep x",
					"--label takes:implement --label origin:found-in-passing",
				),
			),
		).toContain("found-in-passing or code-review finding by hand");
		expect(
			verdict(
				create(
					"Keep x",
					"--label takes:implement --label bug --label origin:triage",
				),
			),
		).toBe("allow");
	});
});
