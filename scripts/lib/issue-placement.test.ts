// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubGhScript } from "./gh-stub.ts";
import { runCore } from "./guard-core-testkit.ts";
import { decide } from "./issue-placement.mts";
import { buildHostPorts } from "./issue-placement-host.mts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { readRuleText } from "./rule-text.js";
import { resolveScriptPaths } from "./script-path.js";
import { shellQuote } from "./sh-quote.mts";

let dir: string;

interface StubView {
	title?: string;
	labels?: string[];
}

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "place-issue-test-"));
	vi.stubEnv("TMPDIR", dir);
	vi.stubEnv("WFC_GH", path.join(dir, "no-such-gh"));
	vi.stubEnv("CLAUDE_JOB_DIR", path.join(dir, "no-job"));
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

const stubGh = (views: Record<number, StubView>) => {
	for (const [n, v] of Object.entries(views))
		fs.writeFileSync(
			path.join(dir, `issue-${n}.json`),
			JSON.stringify({
				title: v.title ?? `t${n}`,
				labels: (v.labels ?? []).map((name) => ({ name })),
			}),
		);
	const { gh } = stubGhScript(
		dir,
		`#!/bin/sh\nf=${shellQuote(dir)}/issue-"$3".json\n[ -f "$f" ] || exit 1\ncat "$f"\n`,
	);
	vi.stubEnv("WFC_GH", gh);
};

const sessionOn = (n: number | null) => {
	const jobDir = path.join(dir, "job");
	fs.mkdirSync(jobDir, { recursive: true });
	fs.writeFileSync(
		path.join(jobDir, "state.json"),
		JSON.stringify({ name: n === null ? "" : `Issue ${n}: something` }),
	);
	vi.stubEnv("CLAUDE_JOB_DIR", jobDir);
};

const urls = (created: number | number[]) =>
	(Array.isArray(created) ? created : [created])
		.map((n) => `https://github.com/o/r/issues/${n}`)
		.join("\n");

const decideOn = ({
	created = 137 as number | number[],
	command = 'gh issue create --title "x" --body "y"',
	response = { stdout: urls(created), stderr: "" } as unknown,
	views = undefined as Record<number, StubView> | undefined,
	sessionIssue = 130 as number | null,
	promptId = "p" as string | undefined,
	corePaths = (t: string) => t,
	ruleText = readRuleText as (id: string) => string,
} = {}) => {
	if (views) stubGh(views);
	sessionOn(sessionIssue);
	return decide(
		command,
		fakeKitContext({
			input: { command },
			response,
			promptId,
			session: "sid",
			corePaths,
			ruleText,
			...buildHostPorts(),
		}),
	);
};

const place = (opts: Parameters<typeof decideOn>[0] = {}) =>
	decideOn(opts)?.context ?? "";

describe("which calls it speaks on", () => {
	it.each([
		["a bare create", 'gh issue create --title "x" --body "y"'],
		["a create after cd", "cd /tmp && gh issue create -t x -b y"],
		[
			"a double-quoted head inside bash -c",
			`bash -c '"gh" issue create -t x -b y'`,
		],
		[
			"a single-quoted head inside bash -c",
			`bash -c "'gh' issue create -t x -b y"`,
		],
		["a split head inside bash -c", `bash -c 'g""h issue create -t x -b y'`],
	])("asks on %s, as context alone", (_, command) => {
		const decision = decideOn({ command, views: { 137: {} } });
		expect(Object.keys(decision ?? {})).toEqual(["context"]);
		expect(decision?.context).toContain("You created #137");
	});

	it.each([
		["a gh call that creates nothing", "gh issue view 137"],
		["a command that merely mentions it", "grep -r 'gh issue create' scripts/"],
		[
			"a heredoc whose text carries a create and an issue URL",
			"cat > case.txt <<'EOF'\ngh issue create -t x\nhttps://github.com/o/r/issues/5\nEOF\ncat case.txt",
		],
		["no gh at all", "ls -la"],
		[
			"a create beside a command whose output quotes an issue URL in prose",
			"gh issue create -t x; cat notes.md",
		],
	])("stays silent on %s", (_, command) => {
		expect(
			place({
				command,
				response: {
					stdout: "see https://github.com/o/r/issues/5 for why\n",
				},
			}),
		).toBe("");
	});
});

describe("placement prompt", () => {
	it("asks where the new issue belongs, naming the session's issue", () => {
		const text = place({
			views: { 137: {}, 130: { labels: ["wayfinder:task"] } },
		});
		expect(text).toContain("#137");
		expect(text).toContain("#130");
		expect(text).toContain("link-sub-issue.sh");
	});

	it("reads an interactive session's name from CLAUDE_CONFIG_DIR's registry, not $HOME/.claude's (#2095)", () => {
		const sessions = path.join(dir, "config", "sessions");
		fs.mkdirSync(sessions, { recursive: true });
		fs.writeFileSync(
			path.join(sessions, "12345.json"),
			JSON.stringify({ sessionId: "sid", name: "Issue 130: something" }),
		);
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "config"));
		vi.stubEnv("HOME", path.join(dir, "home"));
		const text = place({ sessionIssue: null, views: { 137: {}, 130: {} } });
		expect(text).toContain("while working #130");
	});

	it("puts the placement question only once per prompt", () => {
		const promptId = "same-prompt";
		const views = { 137: {}, 138: {}, 130: { labels: ["wayfinder:task"] } };
		expect(place({ promptId, created: 137, views })).toContain(
			"Place it before anything else",
		);
		expect(place({ promptId, created: 138, views })).not.toContain(
			"Place it before anything else",
		);
	});

	it("leaves the prompt's placement question for a create that said nothing", () => {
		const promptId = "failed-first";
		place({
			promptId,
			response: { stdout: "", stderr: "HTTP 503" },
		});
		expect(place({ promptId, views: { 137: {} } })).toContain(
			"Place it before anything else",
		);
	});

	it("names the first issue of a multi-issue call as the one to place", () => {
		const text = place({ created: [137, 138], views: { 137: {}, 138: {} } });
		expect(text).toContain("You created #137");
		expect(text).not.toContain("You created #138");
	});
});

describe("takes: is asked per issue, not per prompt", () => {
	it("asks for the second issue created in the same prompt", () => {
		const promptId = "batch-prompt";
		const views = { 137: {}, 138: {}, 130: { labels: ["wayfinder:task"] } };
		expect(place({ promptId, created: 137, views })).toContain(
			"#137 carries no takes:",
		);
		expect(place({ promptId, created: 138, views })).toContain(
			"#138 carries no takes:",
		);
	});

	it("asks for every issue when one call created several", () => {
		const text = place({ created: [137, 138], views: { 137: {}, 138: {} } });
		expect(text).toContain("#137 carries no takes:");
		expect(text).toContain("#138 carries no takes:");
	});

	it("stays silent on a later call whose issue is already labelled", () => {
		const promptId = "quiet-prompt";
		const views = { 137: {}, 138: { labels: ["takes:implement"] } };
		place({ promptId, created: 137, views });
		expect(place({ promptId, created: 138, views })).toBe("");
	});

	it("names issues past the lookup cap without claiming to know their labels", () => {
		const text = place({
			created: [137, 138, 139, 140, 141],
			views: { 137: {}, 138: {}, 139: {}, 140: {}, 141: {} },
		});
		expect(text).toContain("#137 carries no takes:");
		expect(text).toContain("Also created by this call: #139, #140, #141");
	});

	it("ignores a comment permalink in the same output", () => {
		const text = place({
			command: "gh issue create -t x && gh issue comment 900",
			response: {
				stdout:
					"https://github.com/o/r/issues/137\nhttps://github.com/o/r/issues/900#issuecomment-3182746",
			},
			views: { 137: {}, 900: {} },
		});
		expect(text).toContain("#137 carries no takes:");
		expect(text).not.toContain("#900");
	});
});

describe("label prompt", () => {
	it("asks for a wayfinder:<type> when the session's issue sits under a map", () => {
		const text = place({
			views: { 137: {}, 130: { labels: ["wayfinder:task"] } },
		});
		expect(text).toContain("wayfinder:<type>");
		expect(text).toContain("gh issue edit 137 --add-label");
	});

	it("asks for kind:ticket when the session's issue is a spec", () => {
		const text = place({ views: { 137: {}, 130: { labels: ["kind:spec"] } } });
		expect(text).toContain("kind:ticket");
		expect(text).not.toContain("wayfinder:<type>");
	});

	it.each([
		[
			"the session's issue is itself a kind:ticket",
			{ 137: {}, 130: { labels: ["kind:ticket"] } },
		],
		[
			"the new issue was created with a label",
			{
				137: { labels: ["wayfinder:grilling"] },
				130: { labels: ["wayfinder:task"] },
			},
		],
		[
			"the title is a `<card-id> — ` card",
			{
				137: { title: "id-match — Build the hostel ID-matching layer" },
				130: { labels: ["wayfinder:task"] },
			},
		],
		[
			"the session's issue fixes no family",
			{ 137: {}, 130: { labels: ["Tech & Stack"] } },
		],
		["gh cannot answer", {}],
	])("stays silent when %s", (_, views: Record<number, StubView>) => {
		const text = place({ views });
		expect(text).toContain("#137");
		expect(text).not.toContain("carries no label");
	});

	it("still asks for a type when the new issue carries only a kind: label", () => {
		const text = place({
			views: {
				137: { labels: ["kind:ticket"] },
				130: { labels: ["wayfinder:task"] },
			},
		});
		expect(text).toContain("wayfinder:<type>");
	});

	it("stays silent on a brief filed under a map, where a ticket under the map is asked a type (#578)", () => {
		const text = place({
			views: {
				137: { labels: ["kind:brief"] },
				130: { labels: ["wayfinder:map"] },
			},
		});
		expect(text).not.toContain("wayfinder:<type>");
	});

	it("stays silent when there is no session issue to infer from", () => {
		const text = place({ sessionIssue: null, views: { 137: {} } });
		expect(text).toContain("You created #137.");
		expect(text).not.toContain("carries no label");
	});
});

const SEVEN = [
	"takes:wayfinder",
	"takes:to-spec",
	"takes:to-tickets",
	"takes:implement",
	"takes:triage",
	"takes:human",
	"takes:children",
];

describe("takes: prompt", () => {
	it("asks for a takes: when the session's issue fixes no family", () => {
		const text = place({
			views: { 137: {}, 130: { labels: ["Tech & Stack"] } },
		});
		expect(text).toContain("carries no takes: label");
		expect(text).toContain("gh issue edit 137 --add-label takes:<value>");
	});

	it("asks for a takes: when there is no session issue at all", () => {
		expect(place({ sessionIssue: null, views: { 137: {} } })).toContain(
			"carries no takes: label",
		);
	});

	it("names every takes: value the reader may pick", () => {
		const text = place({ views: { 137: {} } });
		for (const v of SEVEN) expect(text).toContain(v);
		expect(text).toContain(
			"takes:human (an act only the founder's hands can do, on no screen a session drives)",
		);
		expect(text).toContain(
			"takes:implement (/implement — a specified unit of work)",
		);
	});

	it("stays silent when the new issue already carries one", () => {
		const text = place({ views: { 137: { labels: ["takes:implement"] } } });
		expect(text).toContain("#137");
		expect(text).not.toContain("carries no takes: label");
	});

	it("asks conditionally, not accusingly, when gh cannot answer", () => {
		expect(place({ views: {} })).toContain(
			"If #137 carries no takes: label yet",
		);
	});

	it("still asks, and does not error, with no gh at all", () => {
		expect(place()).toContain("If #137 carries no takes: label yet");
	});
});

describe("a backgrounded create, whose output carries no issue number", () => {
	const jobStub =
		"Command running in background with ID: bzyjmqn6o. Output is being written to: /tmp/claude-1000/x/tasks/bzyjmqn6o.output. You will be notified when it completes.";
	const command =
		'cat "$CLAUDE_JOB_DIR/tmp/pre.md" | gh issue create --repo o/r --title "t" --body-file - --assignee @me 2>&1 | tail -3';
	const backgrounded = (promptId?: string) =>
		place({ command, response: { stdout: jobStub }, promptId });

	it("asks for a takes: label and placement, offering every value, naming no number", () => {
		const text = backgrounded();
		expect(text).toContain("cannot see which issue it made");
		expect(text).toContain("output file");
		expect(text).toContain("link-sub-issue.sh");
		expect(text).toContain("sits outside every map");
		for (const v of SEVEN) expect(text).toContain(v);
		const cited = readRuleText("issue-parent-unplaced").match(/#\d+/g) ?? [];
		expect(
			cited.reduce((t, n) => t.replaceAll(`(${n})`, ""), text),
		).not.toMatch(/#\d+/);
	});

	it("reads a response that carries only the background task id", () => {
		expect(
			place({ command, response: { stdout: "", backgroundTaskId: "b1" } }),
		).toContain("cannot see which issue it made");
	});

	it("asks for placement once per prompt, but for a label every time", () => {
		const first = backgrounded("shared-prompt");
		expect(first).toContain("Place it too");
		expect(first).toContain("takes:");
		const second = backgrounded("shared-prompt");
		expect(second).not.toContain("Place it too");
		expect(second).toContain("takes:");
	});

	it.each([
		[
			"a create that failed rather than backgrounded",
			'gh issue create --title "x" --body "y"',
			"error fetching labels: non-200 OK status code: 503 Service Unavailable",
		],
		[
			"`gh issue create --help`",
			"gh issue create --help",
			"Create an issue on GitHub.\n\nUSAGE\n  gh issue create [flags]",
		],
	])("stays silent on %s", (_, cmd, stdout) => {
		expect(place({ command: cmd, response: { stdout } })).toBe("");
	});

	it("still names the number when the output does carry one", () => {
		const text = place({ command, response: { stdout: urls(137) } });
		expect(text).toContain("#137");
		expect(text).not.toContain("cannot see which issue it made");
	});
});

describe("a rule fragment it reads, and one it cannot (#6704)", () => {
	const unreadable = () => {
		throw new Error("ENOENT");
	};

	it("cuts a readable placement rule to its first sentence", () => {
		const text = place({ views: { 137: {} } });
		expect(text).toContain("the work it describes is never scheduled.\n\n");
		expect(text).not.toContain("Every issue created mid-session");
	});

	it("prints the placement options from the fragment, naming A and B (#7408)", () => {
		const bullets = readRuleText("issue-parent-unplaced")
			.split("\n")
			.filter((l) => l.startsWith("- "));
		expect(bullets).toHaveLength(3);
		const text = place({ promptId: "options-session", views: { 137: {} } });
		for (const b of bullets) expect(text).toContain(b);
		expect(text).toContain("a new issue B is one of three things:\n- ");
		expect(text).toContain(
			"Here A is #130 and B is #137; A's own parent is gh api repos/{owner}/{repo}/issues/130 --jq .parent_issue_url; B already exists",
		);
		const alone = place({
			promptId: "options-alone",
			sessionIssue: null,
			views: { 137: {} },
		});
		for (const b of bullets) expect(alone).toContain(b);
		expect(alone).toContain(
			"Here B is #137, and A whichever issue spawned it, if any;",
		);
		const bg = place({
			promptId: "options-bg",
			response: { stdout: "", backgroundTaskId: "b1" },
		});
		for (const b of bullets) expect(bg).toContain(b);
	});

	it("keeps the restore line in the placement and takes: asks", () => {
		const text = place({ views: { 137: {} }, ruleText: unreadable });
		expect(text).toContain(
			"Place it before anything else: An issue with no parent sits outside every map; the rule could not be read from docs/agents/rules/issue-parent-unplaced.txt. Restore",
		);
		expect(text).toContain(
			"Pick one — Every issue carries one takes: label; the rule could not be read from docs/agents/rules/takes-value-vocabulary.txt. Restore",
		);
		expect(text).toContain("Here A is #130 and B is #137;");
		expect(text).not.toContain("..");
	});

	it("keeps the restore line in the backgrounded ask", () => {
		const text = place({
			response: { stdout: "", backgroundTaskId: "b1" },
			ruleText: unreadable,
		});
		expect(text).toContain(
			"Pick one: Every issue carries one takes: label; the rule could not be read from docs/agents/rules/takes-value-vocabulary.txt. Restore",
		);
		expect(text).toContain(
			"Place it too: An issue with no parent sits outside every map; the rule could not be read from docs/agents/rules/issue-parent-unplaced.txt. Restore",
		);
		expect(text).not.toContain("..");
	});
});

describe("in a plugin install (#1010)", () => {
	it("names the link script and the tracker rules at the plugin root", () => {
		const core = path.join(dir, "core");
		fs.mkdirSync(path.join(core, "scripts"), { recursive: true });
		fs.mkdirSync(path.join(core, "docs", "agents"), { recursive: true });
		fs.writeFileSync(path.join(core, "scripts", "link-sub-issue.sh"), "");
		fs.writeFileSync(path.join(core, "docs", "agents", "issue-tracker.md"), "");
		vi.stubEnv("WFC_SCRIPT_ROOT", core);
		const text = place({ corePaths: (t) => resolveScriptPaths(t) });
		expect(text).toContain(`${core}/scripts/link-sub-issue.sh <parent>`);
		expect(text).toContain(`Rules: ${core}/docs/agents/issue-tracker.md`);
	});

	it("leaves a checkout's text as it was", () => {
		const text = place({ corePaths: (t) => resolveScriptPaths(t) });
		expect(text).toContain("To link: scripts/link-sub-issue.sh <parent>");
		expect(text).toContain("Rules: docs/agents/issue-tracker.md");
	});
});

describe("through the dispatch", () => {
	it("returns the core's advice as the call's context, marking the prompt", () => {
		const { output } = runCore(
			"place-new-issue",
			{
				session_id: "sid",
				prompt_id: "p1",
				tool_name: "Bash",
				tool_input: { command: `bash -c '"gh" issue create -t x -b y'` },
				tool_response: {
					stdout: "Command running in background with ID: b1",
				},
			},
			{ root: dir, event: "PostToolUse" },
		);
		expect(JSON.stringify(output)).toContain("backgrounded");
		expect(fs.existsSync(path.join(dir, "place-new-issue.p1"))).toBe(true);
	});
});
