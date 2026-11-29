// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readStopGuardBlock, type StopRun } from "./lib/stop-guard-testkit";
import { buildBashCall } from "./lib/transcript-testkit";

const hookRecord = createRequire(__filename)("./lib/hook-record.js");
const { markersDir } = createRequire(__filename)("./lib/marker-root.js");

const GUARD = path.join(__dirname, "guard-automode-refusal.js");

const DENIAL =
	"Permission for this action was denied by the Claude Code auto mode classifier. Reason: [Auto-Mode Bypass]. If you have other tasks that don't depend on this action, continue working on those.";

let dir: string;
let sid: string;

const buildPrompt = (text = "do the thing") => ({
	type: "user",
	message: { role: "user", content: text },
});

const buildResult = (id: string, content: unknown, over: object = {}) => ({
	type: "user",
	message: {
		role: "user",
		content: [{ type: "tool_result", tool_use_id: id, content, ...over }],
	},
});

const buildRefusedResult = (id: string) => ({
	...buildResult(id, DENIAL, { is_error: true }),
	toolDenialKind: "automode-blocked",
});

const transcript = (records: object[]) =>
	fs.writeFileSync(
		path.join(dir, `${sid}.jsonl`),
		`${records.map((r) => JSON.stringify(r)).join("\n")}\n`,
	);

const run = (over: Partial<StopRun> = {}) => {
	const block = readStopGuardBlock(GUARD, {
		dir,
		sid,
		config: dir,
		transcript: path.join(dir, `${sid}.jsonl`),
		...over,
	});
	return { blocked: block !== null, reason: block?.reason ?? "" };
};

const readCrumb = () => {
	const lines = fs
		.readFileSync(
			path.join(
				hookRecord.recordsDir(dir),
				`.hook-ran-guard-automode-refusal-${sid}`,
			),
			"utf8",
		)
		.split("\n")
		.filter((l) => l.trim());
	return JSON.parse(lines.at(-1) ?? "");
};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "automode-refusal-"));
	sid = "s-automode-refusal";
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("a turn carrying a refusal", () => {
	it("blocks with the founder's refusal paragraph, the call and its reason", () => {
		transcript([
			buildPrompt(),
			buildBashCall("git push", "toolu_A"),
			buildRefusedResult("toolu_A"),
		]);

		const r = run();

		expect(r.blocked).toBe(true);
		expect(r.reason).toContain("THE AUTO-MODE CLASSIFIER REFUSED A CALL");
		expect(r.reason).toContain("Bash: git push");
		expect(r.reason).toContain("Reason: [Auto-Mode Bypass]");
		expect(r.reason).toContain("AN AUTO-MODE REFUSAL");
		expect(r.reason).not.toContain("A SECRET he must supply");
		expect(readCrumb()).toMatchObject({ outcome: "message" });
	});

	it("carries #1023's bare re-run clause, with its three limits and its pointer", () => {
		transcript([
			buildPrompt(),
			buildBashCall("git push", "toolu_A"),
			buildRefusedResult("toolu_A"),
		]);

		const r = run();

		expect(r.reason).toContain("matches a `permissions.allow` rule");
		expect(r.reason).toContain("re-run that command once, on its own");
		expect(r.reason).toContain("Never re-chain it");
		expect(r.reason).toContain("§Auto mode's permission classifier");
	});

	it("carries #3922's clause: a refused file write remade through Write or Edit is the same act", () => {
		transcript([
			buildPrompt(),
			buildBashCall("git push", "toolu_A"),
			buildRefusedResult("toolu_A"),
		]);

		const r = run();

		expect(r.reason).toContain(
			"a refused file write remade through Write or Edit",
		);
		expect(r.reason).toContain("once you have said what the objection was");
	});

	it("knows the refusal by its sentence alone, untagged and as text blocks", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildResult("toolu_A", [{ type: "text", text: `Error: ${DENIAL}` }], {
				is_error: true,
			}),
		]);

		expect(run().blocked).toBe(true);
	});

	it("knows it by the harness's tag alone, whatever the wording", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			{
				...buildResult("toolu_A", "Blocked.", { is_error: true }),
				toolDenialKind: "automode-blocked",
			},
		]);

		expect(run().reason).toContain("Reason: none given");
	});

	it("still blocks while another Stop hook has sent the turn back", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildRefusedResult("toolu_A"),
		]);

		expect(run({ payload: { stop_hook_active: true } }).blocked).toBe(true);
	});
});

describe("a turn it passes", () => {
	it("passes a turn with no refusal", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildResult("toolu_A", "a b c"),
		]);

		expect(run().blocked).toBe(false);
		expect(readCrumb()).toMatchObject({ outcome: "no-finding" });
	});

	it("passes a refusal from before the last human prompt", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildRefusedResult("toolu_A"),
			buildPrompt("next"),
		]);

		expect(run().blocked).toBe(false);
	});

	it("counts a Stop hook's own feedback as the same turn", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildRefusedResult("toolu_A"),
			{
				type: "user",
				isMeta: true,
				message: { content: "Stop hook feedback:\nx" },
			},
		]);

		expect(run().blocked).toBe(true);
	});

	it("passes the classifier giving no verdict, which is no refusal (#5422)", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			{
				...buildResult(
					"toolu_A",
					"The server-side auto mode classifier gave no verdict (error). This is a transient failure of the check, not a judgment about the action.",
					{ is_error: true },
				),
				toolDenialKind: "automode-unavailable",
			},
		]);

		expect(run().blocked).toBe(false);
	});

	it("passes a no-verdict record even where its text is the denial sentence", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			{
				...buildRefusedResult("toolu_A"),
				toolDenialKind: "automode-unavailable",
			},
		]);

		expect(run().blocked).toBe(false);
	});

	it("lists only the refused call where a no-verdict one shares its turn", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			{
				...buildResult("toolu_A", "No verdict.", { is_error: true }),
				toolDenialKind: "automode-unavailable",
			},
			buildBashCall("vercel deploy --prod", "toolu_B"),
			buildRefusedResult("toolu_B"),
		]);

		const { reason } = run();
		expect(reason).toContain("REFUSED A CALL THIS TURN");
		expect(reason).toContain("vercel deploy --prod");
		expect(reason).not.toContain("Bash: ls");
	});

	it("passes a result that merely quotes the denial sentence", () => {
		transcript([
			buildPrompt(),
			buildBashCall("grep -r classifier ~/.claude3/projects", "toolu_A"),
			buildResult("toolu_A", `Exit code 1\nx.jsonl: "${DENIAL}"`, {
				is_error: true,
			}),
		]);

		expect(run().blocked).toBe(false);
	});
});

describe("the latch", () => {
	it("shows each refused call once and never again", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildRefusedResult("toolu_A"),
		]);

		expect(run().blocked).toBe(true);
		expect(run().blocked).toBe(false);
	});

	it("shows a later refusal in the same turn, and only that one", () => {
		const records = [
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildRefusedResult("toolu_A"),
		];
		transcript(records);
		run();

		transcript([
			...records,
			buildBashCall("git push", "toolu_B"),
			buildRefusedResult("toolu_B"),
		]);
		const r = run();

		expect(r.blocked).toBe(true);
		expect(r.reason).toContain("git push");
		expect(r.reason).not.toContain("Bash: ls");
	});
});

describe("the cap", () => {
	it("stops blocking once the session has had its turns, and marks nothing shown", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildRefusedResult("toolu_A"),
		]);
		fs.mkdirSync(markersDir(dir), { recursive: true });
		fs.writeFileSync(
			path.join(markersDir(dir), `.automode-refusal-nagged-${sid}`),
			"3\n",
		);

		expect(run().blocked).toBe(false);
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.automode-refusal-seen-${sid}`),
			),
		).toBe(false);
	});
});

describe("failing open", () => {
	it("passes and crumbs where the transcript is not there", () => {
		expect(run().blocked).toBe(false);
		expect(readCrumb()).toMatchObject({ outcome: "no-transcript" });
	});

	it("passes where the transcript is not a file it can read", () => {
		fs.mkdirSync(path.join(dir, `${sid}.jsonl`));

		expect(run().blocked).toBe(false);
		expect(readCrumb()).toMatchObject({ outcome: "unreadable-transcript" });
	});

	it("points at the rule, never paraphrases it, where the fragment cannot be read", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_A"),
			buildRefusedResult("toolu_A"),
		]);

		const r = run({
			env: { WFC_RULES_DIR: dir, WFC_RULES_FALLBACK_DIR: undefined },
		});

		expect(r.blocked).toBe(true);
		expect(r.reason).toContain("rule-text.sh founder-handover");
		expect(r.reason).not.toContain("never the end of the work");
	});
});

describe("a subagent's stop", () => {
	const agent = "a31a1d0c342581619";
	const agentFile = () =>
		path.join(dir, sid, "subagents", `agent-${agent}.jsonl`);
	const agentTranscript = (records: object[]) => {
		fs.mkdirSync(path.dirname(agentFile()), { recursive: true });
		fs.writeFileSync(
			agentFile(),
			`${records.map((r) => JSON.stringify({ ...r, isSidechain: true })).join("\n")}\n`,
		);
	};
	const subagentRun = (over: Record<string, unknown> = {}) =>
		run({
			payload: {
				hook_event_name: "SubagentStop",
				agent_id: agent,
				agent_transcript_path: agentFile(),
				...over,
			},
		});

	it("blocks on a refusal in the subagent's own transcript, the parent's holding none", () => {
		transcript([
			buildPrompt(),
			buildBashCall("ls", "toolu_P"),
			buildResult("toolu_P", "ok"),
		]);
		agentTranscript([
			buildPrompt("sweep the hooks"),
			buildBashCall("sed -i '' .husky/pre-commit", "toolu_S"),
			buildRefusedResult("toolu_S"),
		]);

		const r = subagentRun();

		expect(r.blocked).toBe(true);
		expect(r.reason).toContain("Bash: sed -i '' .husky/pre-commit");
		expect(r.reason).toContain("AN AUTO-MODE REFUSAL");
		expect(r.reason).toContain("turns a subagent");
	});

	it("passes where only the parent's transcript carries a refusal", () => {
		transcript([
			buildPrompt(),
			buildBashCall("git push", "toolu_P"),
			buildRefusedResult("toolu_P"),
		]);
		agentTranscript([
			buildPrompt("sweep the hooks"),
			buildBashCall("ls", "toolu_S"),
			buildResult("toolu_S", "ok"),
		]);

		expect(subagentRun().blocked).toBe(false);
	});

	it("passes, never reading the parent's transcript, where the payload names no agent transcript", () => {
		transcript([
			buildPrompt(),
			buildBashCall("git push", "toolu_P"),
			buildRefusedResult("toolu_P"),
		]);

		expect(subagentRun({ agent_transcript_path: undefined }).blocked).toBe(
			false,
		);
	});

	it("passes an agent id that is no safe file-name part", () => {
		agentTranscript([
			buildPrompt(),
			buildBashCall("ls", "toolu_S"),
			buildRefusedResult("toolu_S"),
		]);

		expect(subagentRun({ agent_id: "../escape" }).blocked).toBe(false);
	});

	it("spends its own block budget, not the parent's", () => {
		agentTranscript([
			buildPrompt(),
			buildBashCall("ls", "toolu_S"),
			buildRefusedResult("toolu_S"),
		]);
		fs.mkdirSync(markersDir(dir), { recursive: true });
		fs.writeFileSync(
			path.join(markersDir(dir), `.automode-refusal-nagged-${sid}`),
			"3\n",
		);

		expect(subagentRun().blocked).toBe(true);
		expect(
			fs.readFileSync(
				path.join(markersDir(dir), `.automode-refusal-nagged-${sid}-${agent}`),
				"utf8",
			),
		).toBe("1\n");
	});
});
