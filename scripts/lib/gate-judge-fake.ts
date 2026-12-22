import fs from "node:fs";
import path from "node:path";
import { buildAuthStatusHandlerBranch } from "./auth-status-fake.ts";
import { recorded as headless } from "./headless-run-fake.ts";
import { hostRoot } from "./host-root.js";
import { overrideFingerprint } from "./issue-gate.js";
import { readJsonl } from "./jsonl.js";
import { markersDir } from "./marker-root.js";
import { buildServerClient } from "./stub-server.js";
import { installStubServer } from "./stub-server-kit.ts";

export const MODEL_LEAD = "faults the model reading of this body raises";
export const OVERRIDE_LEAD = "Gate judge override honoured";
export const OVERRIDE_REASON = "the records build up on demand";
export const OVERRIDE_LINE = `**Gate judge override:** ${OVERRIDE_REASON}`;
export const REVIEWED_LINE = `**Gate judge override reviewed:** ${overrideFingerprint(OVERRIDE_REASON)} — 2026-11-23 — #251`;
export const FALLBACK_LEAD = "The model reading of this body did not run";

// guess, #5156
export const LAUNCHED_BOUND_MS = 60_000;

export const callLogPath = () =>
	path.join(markersDir(hostRoot()), ".gate-judge-calls.jsonl");

export const recorded: {
	harness: string;
	body: string;
	result: Record<string, unknown>;
	observed: Record<string, unknown>;
} = JSON.parse(
	fs.readFileSync(
		path.join(__dirname, "..", "fixtures", "gate-judge-reply.json"),
		"utf8",
	),
);

export const NO_ARRIVAL = { at: null, words: "" };

export const buildReplyRow = (given: object) => {
	const reading = { arrival: NO_ARRIVAL, ...given };
	return {
		...recorded.result,
		result: JSON.stringify(reading),
		structured_output: reading,
	};
};

export type JudgeFakePlan =
	| { reading: object }
	| { stdout: string }
	| { exit: number }
	| { hang: true };

export interface JudgeCall {
	argv: string[];
	stdin: string;
	cwd: string;
	cwdEntries: string[];
	configDir: string | null;
}

function planStdout(plan: JudgeFakePlan) {
	if ("reading" in plan) return JSON.stringify(buildReplyRow(plan.reading));
	return "stdout" in plan ? plan.stdout : "";
}

export function judgeServe(
	plan: Exclude<JudgeFakePlan, { hang: true }>,
	prompts: string[],
) {
	return (prompt: string) => {
		prompts.push(prompt);
		return {
			status: "exit" in plan ? plan.exit : 0,
			signal: null,
			stdout: planStdout(plan),
			stderr: "",
		};
	};
}

const JUDGE_HANDLER = `const fs = require("node:fs");
${buildAuthStatusHandlerBranch()}
const { parseArgv } = require(${JSON.stringify(path.join(__dirname, "headless-argv-fake.js"))});
const read = parseArgv(${JSON.stringify(headless.options)}, argv);
if ("error" in read) {
	err(read.error + "\\n");
	exit(1);
}
const plan = JSON.parse(fs.readFileSync(env.WFC_JUDGE_FAKE_PLAN, "utf8"));
fs.appendFileSync(plan.log, JSON.stringify({
	argv,
	stdin,
	cwd,
	cwdEntries: fs.readdirSync(cwd),
	configDir: env.CLAUDE_CONFIG_DIR ?? null,
}) + "\\n");
if (plan.hang) hold();
out(plan.stdout);
exit(plan.exit);
`;

export interface JudgeFake {
	write: (file: string, log: string, plan: JudgeFakePlan) => string;
	env: (
		dir: string,
		plan: JudgeFakePlan,
		configDir?: string,
	) => {
		log: string;
		env: {
			WFC_GATE_JUDGE: string;
			WFC_CLAUDE_BIN: string;
			WFC_CLAUDE_CONFIG_A: string;
		};
	};
}

const JUDGE_LABEL = "claude judge fake";

export function installJudgeFake(): JudgeFake {
	const server = installStubServer(JUDGE_HANDLER, { label: JUDGE_LABEL });
	const write = (file: string, log: string, plan: JudgeFakePlan) => {
		const planFile = `${file}.plan.json`;
		fs.writeFileSync(
			planFile,
			JSON.stringify({
				log,
				hang: "hang" in plan,
				stdout: planStdout(plan),
				exit: "exit" in plan ? plan.exit : 0,
			}),
		);
		fs.writeFileSync(
			file,
			buildServerClient(server().port, {
				label: JUDGE_LABEL,
				stdin: "always",
				env: { WFC_JUDGE_FAKE_PLAN: planFile },
			}),
			{ mode: 0o755 },
		);
		return file;
	};
	return {
		write,
		env: (dir, plan, configDir = process.env.CLAUDE_CONFIG_DIR ?? "") => {
			const log = path.join(dir, "judge-calls.jsonl");
			return {
				log,
				env: {
					WFC_GATE_JUDGE: "",
					WFC_CLAUDE_BIN: write(path.join(dir, "claude-judge"), log, plan),
					WFC_CLAUDE_CONFIG_A: configDir,
				},
			};
		},
	};
}

export const readJudgeCalls = (log: string) =>
	(readJsonl(log)?.rows ?? []) as unknown as JudgeCall[];
