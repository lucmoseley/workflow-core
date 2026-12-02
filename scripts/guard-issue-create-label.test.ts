// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFailOpenRecords } from "./guard-log-fixture.ts";
import { coreFile, seenFrom } from "./lib/core-path-testkit.ts";
import {
	FALLBACK_LEAD,
	installJudgeFake,
	type JudgeFakePlan,
	MODEL_LEAD,
	OVERRIDE_LEAD,
	OVERRIDE_LINE,
	OVERRIDE_REASON,
	REVIEWED_LINE,
} from "./lib/gate-judge-fake.ts";
import { buildGhAnswerScript, readGhAnswer } from "./lib/gh-fake.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { UNFILLED_DESTINATION } from "./lib/issue-gate.js";
import { readJsonl } from "./lib/jsonl.js";
import { markersDir } from "./lib/marker-root.js";
import {
	buildBashPayload,
	dispatchCoreOutput,
	guardDirs,
	guardOutput,
} from "./lib/pretool-guard-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";
import { HANG_TIMEOUT_MS } from "./lib/stop-guard-testkit.ts";

const judgeFake = installJudgeFake();

const CORE = "guard-issue-create-label";
const ISSUE_BODY = path.join(__dirname, "lib/fixtures/gh/issue-body.json");
const MAP_LIST = path.join(__dirname, "lib/fixtures/gh/map-list.json");
const DELIVERABLE_POINTER_LEAD =
	"This applies takes:human. The issue body is the hand-over's source: the act, why, the deliverable verbatim or each step, then **Close when:**. The full rule:";

const ERRAND =
	"**Outside Claude Code:** email the hostel.\n**Close when:** the founder confirms it is done";

let dir: string;
let config: string;

beforeEach(() => {
	({ dir, config } = guardDirs("issue-create-label-entry-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const emission = (
	command: string,
	{ env = {} }: { env?: NodeJS.ProcessEnv } = {},
) =>
	dispatchCoreOutput(CORE, buildBashPayload(command, "s1"), {
		project: dir,
		config,
		cwd: dir,
		env,
	});

const viewed = (body: string, labels: string[] = []) =>
	JSON.stringify({ body, labels: labels.map((name) => ({ name })) });

function ghAnswering(fixture: string, stdout: string, onlyIn?: string) {
	return stubGhScript(
		path.join(dir, "gh"),
		buildGhAnswerScript({ ...readGhAnswer(fixture), stdout }, { onlyIn }),
	).env;
}

describe("each exit", () => {
	it("refuses a create with no takes: label as permissionDecision JSON on exit 0, splicing the stored rule", () => {
		const out = emission('gh issue create --title "t" --body "b"');
		expect(out.hookEventName).toBe("PreToolUse");
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			'This creates an issue with no `takes:` label: gh issue create --title "…" --body "…"',
		);
		expect(out.permissionDecisionReason).toContain(
			seenFrom(dir, () => readRuleText("issue-takes-label")),
		);
		expect(readFailOpenRecords(config, dir)).toEqual([]);
	});

	it("refuses a takes:human create with no Close-when line, splicing the founder-deliverable rule", () => {
		const out = emission(
			"gh issue create --title t --label takes:human --body '**Outside Claude Code:** email the hostel.'",
		);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			seenFrom(dir, () => readRuleText("founder-deliverable")),
		);
	});

	it("still refuses, naming the fragment, where the rule store cannot give it", () => {
		const out = emission('gh issue create --title "t" --body "b"', {
			env: { WFC_RULES_DIR: fs.mkdtempSync(path.join(dir, "store-")) },
		});
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			`could not be read from ${coreFile("docs/agents/rules/issue-takes-label.txt")}`,
		);
	});

	it("still refuses a takes:human create with no Close-when line, naming the deliverable fragment, where the store cannot give it", () => {
		const out = emission(
			"gh issue create --title t --label takes:human --body '**Outside Claude Code:** email the hostel.'",
			{ env: { WFC_RULES_DIR: fs.mkdtempSync(path.join(dir, "store-")) } },
		);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			`could not be read from ${coreFile("docs/agents/rules/founder-deliverable.txt")}`,
		);
	});

	it("warns, as additionalContext on exit 0, on a GraphQL create whose labelIds it cannot name (mantahostels#519)", () => {
		const out = emission(
			`gh api graphql -f query='mutation{createIssue(input:{repositoryId:"R",title:"t",labelIds:["LA_x"]}){issue{id}}}'`,
		);
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toContain("labelIds");
	});

	it("says nothing about a labelled create, or a gh call that files nothing", () => {
		expect(
			emission('gh issue create --title "t" --body "b" --label takes:triage'),
		).toBeNull();
		expect(emission("gh issue list")).toBeNull();
		expect(readFailOpenRecords(config, dir)).toEqual([]);
	});

	it("names the template at the plugin root in an install, WFC_SCRIPT_ROOT standing in for one (#1248)", () => {
		const plugin = fs.mkdtempSync(path.join(dir, "plugin-"));
		const out = emission(
			`cat <<'BODY' | gh issue create --title t --label takes:human --body-file -\n${ERRAND}\nBODY`,
			{ env: { WFC_SCRIPT_ROOT: plugin } },
		);
		expect(out.additionalContext).toBe(
			`${DELIVERABLE_POINTER_LEAD} ${plugin}/scripts/lib/rule-text.sh founder-deliverable`,
		);
	});

	it("judges a body whose gate lines hold long blank stretches, promptly", () => {
		const blanks = " ".repeat(100_000);
		const body =
			`**Gated until:** 2026-01-01 — a${blanks}b\n` +
			`**Gated on:** 3 days pass after the launch${blanks}b — abandon if: c\n` +
			`**Gate basis:** the launch${blanks}date`;
		const out = guardOutput(
			path.join(__dirname, "guard-dispatch.js"),
			{
				hook_event_name: "PreToolUse",
				...buildBashPayload(
					`gh issue create --title t --label takes:implement --body '${body}'`,
					"s1",
				),
			},
			{
				project: dir,
				config,
				cwd: dir,
				args: ["--only", CORE],
				timeout: HANG_TIMEOUT_MS,
			},
		);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			'It carries "3 days", a window the `**Gate basis:**` line does not name; and the basis',
		);
		expect(readFailOpenRecords(config, dir)).toEqual([]);
	});
});

describe("the model reading (#4969)", () => {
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
	const create = (body: string, plan: JudgeFakePlan) =>
		emission(
			`gh issue create --title t --label takes:implement --body '${body}'`,
			{ env: judgeFake.env(dir, plan, config).env },
		);

	it("denies a create whose wait only the model reads, with the template and the override", () => {
		const out = create(`Build it.\n\n${Wait}`, found);
		expect(out.permissionDecision).toBe("deny");
		const reason = out.permissionDecisionReason ?? "";
		expect(reason).toContain(`It carries ${MODEL_LEAD}:`);
		expect(reason).toContain(`"${Wait}" makes work wait on data accumulating`);
		expect(reason).toContain("The line's template: `**Gate basis:**");
		expect(reason).toContain(
			"`**Gate judge override:** <why the reading is wrong>`",
		);
	});

	it("lets a create through whose override gives a reason, saying so as context", () => {
		const out = create(`Build it.\n\n${Wait}\n${OVERRIDE_LINE}`, found);
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toContain(
			`${OVERRIDE_LEAD} ("${OVERRIDE_REASON}")`,
		);
		expect(
			readJsonl(path.join(markersDir(dir), ".gate-judge-calls.jsonl"))?.rows,
		).toContainEqual(
			expect.objectContaining({
				route: "create-guard",
				override: OVERRIDE_REASON,
			}),
		);
	});

	it("denies a create whose override carries its own reviewed line (#5674)", () => {
		const out = create(
			`Build it.\n\n${Wait}\n${OVERRIDE_LINE}\n${REVIEWED_LINE}`,
			found,
		);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"whose body reviews its own gate-judge override",
		);
	});

	it("denies a create whose override gives no reason", () => {
		const out = create(`Build it.\n\n${Wait}\n**Gate judge override:**`, found);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"gives no reason, so it clears nothing",
		);
	});

	it("denies a create the patterns fault, an override line present", () => {
		const out = create(
			`**Gated until:** 2026-10-05 — a week live\n\n${Wait}\n${OVERRIDE_LINE}`,
			found,
		);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"as the wording patterns read it",
		);
	});

	it("refuses what the patterns fault, the model's finding in the same reason", () => {
		const out = create(
			`**Gated until:** 2026-10-05 — a week live\n\n${Wait}`,
			found,
		);
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain("no `**Gate basis:**` line");
		expect(out.permissionDecisionReason).toContain(
			`It also carries ${MODEL_LEAD}:`,
		);
	});

	it("lets the create through where the launch is refused, saying so", () => {
		const out = emission(
			`gh issue create --title t --label takes:implement --body '${Wait}'`,
			{
				env: {
					...judgeFake.env(dir, found, config).env,
					ANTHROPIC_API_KEY: "sk-test",
				},
			},
		);
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toContain(
			`${FALLBACK_LEAD} (the launch was refused`,
		);
	});
});

describe("the adapters, crossed for real", () => {
	it("reads a --body-file off disk, relative to the command's directory (mantahostels#3443)", () => {
		fs.writeFileSync(path.join(dir, "empty.md"), "\n");
		expect(
			emission(
				"gh issue create --title t --label takes:triage --body-file empty.md",
			).permissionDecisionReason,
		).toContain("This files an issue whose body is empty");
		expect(
			emission(
				"gh issue create --title t --label takes:triage --body-file gone.md",
			).permissionDecisionReason,
		).toContain("read from a file that does not exist: `gone.md`");
	});

	it("runs gh in the directory the edit runs in (#2796)", () => {
		const sub = fs.mkdtempSync(path.join(dir, "sub-"));
		const env = ghAnswering(ISSUE_BODY, viewed("Fill the gaps.\n"), sub);
		expect(
			emission(`cd ${sub} && gh issue edit 12 --add-label takes:human`, { env })
				.permissionDecisionReason,
		).toContain("applies `takes:human` to #12 whose body names no act");
	});

	it("fetches a relabelled issue's body from the gh at WFC_GH (mantahostels#3555)", () => {
		const env = ghAnswering(ISSUE_BODY, viewed("Fill the gaps.\n"));
		expect(
			emission("gh issue edit 12 --add-label takes:human", { env })
				.permissionDecisionReason,
		).toContain("applies `takes:human` to #12 whose body names no act");
		expect(
			emission("gh issue edit 12 --add-label takes:human", {
				env: ghAnswering(ISSUE_BODY, viewed(`${ERRAND}\n`)),
			}).additionalContext,
		).toContain(DELIVERABLE_POINTER_LEAD);
	});

	it("lists the open maps from the gh at WFC_GH (#717)", () => {
		const unfilled = JSON.stringify([
			{ number: 3, body: `## Destination\n\n${UNFILLED_DESTINATION}\n` },
		]);
		const create =
			"gh issue create --title x --label takes:wayfinder --label wayfinder:map --body y";
		expect(
			emission(create, { env: ghAnswering(MAP_LIST, unfilled) })
				.permissionDecisionReason,
		).toContain("Fill #3 instead");
	});
});

describe("what it fails open on", () => {
	it("allows a relabel whose gh cannot be started, and records that it did", () => {
		expect(
			emission("gh issue edit 12 --add-label takes:human", {
				env: { WFC_GH: "/dev/null/gh" },
			}),
		).toBeNull();
		expect(readFailOpenRecords(config, dir).map((f) => f[2])).toEqual([
			"could not fetch #12's body and labels for a takes:human relabel — relabel allowed unchecked",
		]);
	});
});
