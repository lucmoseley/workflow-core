// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { denyOf, preludeOf } from "./decision-testkit.ts";
import {
	buildToolCall,
	latchesAt,
	runCore,
	splitCheckout,
} from "./guard-core-testkit.ts";
import { decide } from "./issue-link-write.js";
import { fakeKitContext } from "./kit-context-fake.ts";

const ports = () =>
	fakeKitContext({
		fallbackCwd: "/",
		isDir: (p: string) =>
			fs.statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false,
	});

const said = (command: string) => {
	const d = decide(command, ports());
	if (!d) return "allow";
	const deny = denyOf(d);
	if (deny === undefined) throw new Error(`warned: ${preludeOf(d)}`);
	return deny;
};

const WHY =
	"A raw link write skips the loop check: the link commands walk every open blocker and sub-issue, in any repo, and refuse a link that would close a loop of issues that can never close (#5055).";
const BLOCKER_FORM = (blocked: string) =>
	`node scripts/link-blocker.js ${blocked} <blocker> — each issue as a bare number or owner/name#n, never a database id; it resolves the id and verifies the edge in a separate read`;

describe("a raw blocker link write is refused, naming the blocker link command", () => {
	it.each([
		[
			"gh api --method POST repos/{owner}/{repo}/issues/12/dependencies/blocked_by -F issue_id=99",
			"12",
		],
		[
			"gh api -X POST repos/o/r/issues/12/dependencies/blocked_by -F issue_id=99",
			"o/r#12",
		],
		[
			"gh api repos/o/r/issues/12/dependencies/blocked_by -F issue_id=99",
			"o/r#12",
		],
		[
			"gh api /repos/o/r/issues/12/dependencies/blocked_by --input edge.json",
			"o/r#12",
		],
		[
			'gh api "https://api.github.com/repos/o/r/issues/12/dependencies/blocked_by" -f issue_id=99',
			"o/r#12",
		],
		[
			"cd /x && gh api --method=post repos/o/r/issues/12/dependencies/blocked_by -F issue_id=99",
			"o/r#12",
		],
	])("%s", (command, blocked) => {
		const text = said(command);
		expect(text).toBe(
			`This POSTs a blocker link by raw gh api: ${text.split(": ")[1]?.split("\n")[0]}\n\n${WHY}\nMake it with ${BLOCKER_FORM(blocked)}.`,
		);
		expect(text).toContain(`node scripts/link-blocker.js ${blocked} <blocker>`);
	});
});

describe("a raw sub-issue link write is refused, naming the sub-issue link command", () => {
	it("gives the plain form for a plain link", () => {
		expect(
			said(
				"gh api --method POST repos/{owner}/{repo}/issues/40/sub_issues -F sub_issue_id=987",
			),
		).toBe(
			`This POSTs a sub-issue link by raw gh api: gh api --method POST repos/{owner}/{repo}/issues/40/sub_issues -F sub_issue_id=987\n\n${WHY}\nMake it with scripts/link-sub-issue.sh 40 <child> — the child a bare number or owner/name#n, never a database id; add --replace-parent to move a child that already has a parent.`,
		);
	});

	it("carries --replace-parent where the raw call re-roots, and names the repo it links in", () => {
		const text = said(
			"gh api repos/o/r/issues/40/sub_issues -F sub_issue_id=987 -F replace_parent=true",
		);
		expect(text).toContain(
			"Make it with WFC_LINK_REPO=o/r scripts/link-sub-issue.sh 40 <child> --replace-parent — ",
		);
	});
});

describe("a GraphQL link mutation is refused", () => {
	it.each([
		["addSubIssue", "scripts/link-sub-issue.sh <parent> <child>"],
		["addBlockedBy", "node scripts/link-blocker.js <blocked> <blocker>"],
	])("%s", (mutation, form) => {
		const text = said(
			`gh api graphql -f query='mutation { ${mutation}(input: {issueId: "I_1", subIssueId: "I_2"}) { clientMutationId } }'`,
		);
		expect(text).toContain(`This adds a link through GraphQL's ${mutation}`);
		expect(text).toContain(`Make it with ${form}`);
	});
});

describe("gh's own issue link flags are refused", () => {
	it.each([
		[
			"gh issue edit 12 --add-blocked-by 99",
			"gh issue edit --add-blocked-by",
			"node scripts/link-blocker.js 12 <blocker>",
		],
		[
			"gh issue edit 12 --add-blocking=99",
			"gh issue edit --add-blocking",
			"node scripts/link-blocker.js <blocked> 12",
		],
		[
			"gh issue edit 40 --add-sub-issue 63,64",
			"gh issue edit --add-sub-issue",
			"scripts/link-sub-issue.sh 40 <child>",
		],
		[
			"gh issue edit 63 --parent 40",
			"gh issue edit --parent",
			"scripts/link-sub-issue.sh <parent> 63 --replace-parent",
		],
		[
			"gh issue create --title t --body-file - --parent 40",
			"gh issue create --parent",
			"node scripts/file-issue.js --parent <parent>",
		],
		[
			"gh issue create --title t --body-file - --blocked-by 7",
			"gh issue create --blocked-by",
			"node scripts/file-issue.js …, then node scripts/link-blocker.js <new> <blocker>",
		],
	])("%s", (command, lead, form) => {
		const text = said(command);
		expect(text).toContain(`This makes a link through ${lead}: ${command}`);
		expect(text).toContain(WHY);
		expect(text).toContain(`Make it with ${form}`);
	});
});

describe("a gh call the walked command wraps is refused as its plain row above is (#6637)", () => {
	it.each([
		[
			"bash -c 'gh api -X POST repos/o/r/issues/12/dependencies/blocked_by -F issue_id=99'",
			"the -X POST blocker row inside a one-line bash -c script",
			"This POSTs a blocker link by raw gh api: gh api -X POST repos/o/r/issues/12/dependencies/blocked_by -F issue_id=99",
			BLOCKER_FORM("o/r#12"),
		],
		[
			"gh -R o/r api -X POST repos/o/r/issues/12/dependencies/blocked_by -F issue_id=99",
			"the -X POST blocker row behind gh's own repo flag",
			"This POSTs a blocker link by raw gh api: gh -R o/r api",
			BLOCKER_FORM("o/r#12"),
		],
		[
			'bash -c "gh issue edit 12 --add-blocked-by 99"',
			"the --add-blocked-by row inside a one-line bash -c script, echoing the gh call itself",
			"This makes a link through gh issue edit --add-blocked-by: gh issue edit 12 --add-blocked-by 99\n",
			"node scripts/link-blocker.js 12 <blocker>",
		],
		[
			"env gh issue edit 63 --parent 40",
			"the --parent row behind env",
			"This makes a link through gh issue edit --parent: env gh issue edit 63 --parent 40\n",
			"scripts/link-sub-issue.sh <parent> 63 --replace-parent — --replace-parent only where #63 already",
		],
		[
			"gh -R o/r issue edit 12 --add-blocked-by 99",
			"the --add-blocked-by row behind gh's own repo flag, naming that repo",
			"This makes a link through gh issue edit --add-blocked-by: gh -R o/r issue",
			"node scripts/link-blocker.js o/r#12 <blocker>",
		],
		[
			"gh -R o/r issue edit 63 --parent 40",
			"the --parent row behind gh's own repo flag, naming that repo",
			"This makes a link through gh issue edit --parent: gh -R o/r issue",
			"WFC_LINK_REPO=o/r scripts/link-sub-issue.sh <parent> 63 --replace-parent — --replace-parent only where o/r#63 already",
		],
	])("%s — %s", (command, _label, lead, form) => {
		const text = said(command);
		expect(text).toContain(lead);
		expect(text).toContain(WHY);
		expect(text).toContain(`Make it with ${form}`);
	});
});

describe("reads, removals and the link commands pass", () => {
	it.each([
		["gh api repos/o/r/issues/12/dependencies/blocked_by", "a GET"],
		[
			"gh api repos/o/r/issues/12/dependencies/blocked_by --paginate --jq '.[].number'",
			"a paginated GET",
		],
		[
			"gh api -X GET repos/o/r/issues/40/sub_issues -f per_page=100",
			"a GET carrying fields",
		],
		[
			"gh api --method DELETE repos/o/r/issues/12/dependencies/blocked_by/99",
			"a blocker removal",
		],
		[
			"gh api --method DELETE repos/o/r/issues/40/sub_issue -F sub_issue_id=987",
			"a sub-issue removal",
		],
		[
			"gh api --method PATCH repos/o/r/issues/40/sub_issues/priority -F sub_issue_id=987 -F after_id=5",
			"the priority PATCH",
		],
		[
			"gh api repos/o/r/issues/40 --jq '.url + \"/sub_issues\"' -f x=1 -X GET",
			"an endpoint named only inside --jq",
		],
		[
			"gh api repos/o/r/issues/40 -X PATCH -f state=closed --jq 'repos/o/r/issues/40/sub_issues'",
			"a PATCH elsewhere, the endpoint text only in --jq",
		],
		["gh issue edit 12 --remove-blocked-by 99", "gh's own blocker removal"],
		["gh issue edit 63 --remove-parent", "gh's own parent removal"],
		["gh issue edit 12 --add-label kind:ticket", "a field-only edit"],
		["node scripts/link-blocker.js 12 o/r#99", "the blocker link command"],
		[
			"scripts/link-sub-issue.sh 40 63 --replace-parent",
			"the sub-issue link command",
		],
		[
			'gh api graphql -f query=\'mutation { removeSubIssue(input: {issueId: "I_1", subIssueId: "I_2"}) { clientMutationId } }\'',
			"a GraphQL removal",
		],
		[
			'gh api graphql -f query=\'{ repository(owner: "o", name: "r") { issue(number: 1) { subIssues(first: 5) { nodes { number } } } } }\'',
			"a GraphQL read",
		],
		[
			"echo 'gh api --method POST repos/o/r/issues/1/sub_issues -F sub_issue_id=2'",
			"a mention inside a quoted string",
		],
	])("%s — %s", (command) => {
		expect(said(command)).toBe("allow");
	});
});

describe("through the dispatcher (#5086)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	it("refuses the raw link write from a session's own worktree, latching nothing", () => {
		const out = runCore(
			"guard-issue-link",
			buildToolCall("Bash", {
				command:
					"gh api --method POST repos/o/r/issues/12/dependencies/blocked_by -F issue_id=99",
			}),
			{ root: at.main, worktree: at.worktree },
		).output;
		expect(out?.permissionDecision).toBe("deny");
		expect(out?.permissionDecisionReason).toContain(
			"scripts/link-blocker.js o/r#12 <blocker>",
		);
		expect(latchesAt(at.main)).toEqual([]);
		expect(latchesAt(at.worktree)).toEqual([]);
	});

	it("fails closed on a throw of its own", () => {
		const out = runCore(
			"guard-issue-link",
			buildToolCall("Bash", { command: "gh api repos/o/r/issues/12" }),
			{ root: at.main, worktree: at.worktree, throwing: "boom" },
		).output;
		expect(out?.permissionDecision).toBe("deny");
	});
});
