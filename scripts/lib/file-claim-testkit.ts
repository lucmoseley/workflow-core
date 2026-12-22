import fs from "node:fs";
import path from "node:path";
import { beforeEach, expect } from "vitest";
import { SCRIPT as ARBITER, freshSandbox, live } from "./arbiter-testkit.ts";
import type { FileClaimContext } from "./file-claim.js";
import { dispatchAdmitted, loadedCores } from "./guard-core-testkit.ts";
import { type Adapters, hostAdapters } from "./guard-host-ports.js";
import type { Output } from "./guard-judge.js";
import { writeLatches } from "./guard-render.js";
import { readHookPersistChars } from "./rule-emission.js";
import { runInProcess } from "./run-in-process.js";

type Answer =
	| { ok: true; stdout: string }
	| { ok: false; why: string; stdout: string };
type ArbiterCheck = (args: string[], cwd: string) => Answer;

const CORE_SRC = path.join(__dirname, "file-claim.js");

export const sb = freshSandbox();

export const docMap = () => path.join(sb.repo, "docs/doc-map.md");

export const plainDoc = () => path.join(sb.repo, "docs/plain.md");

const inProcessArbiter: ArbiterCheck = (args, cwd) => {
	const r = runInProcess(ARBITER, args, {
		cwd,
		env: { ...process.env, CLAUDE_CONFIG_DIR: sb.home },
	});
	return r.status === 0
		? { ok: true, stdout: r.stdout }
		: { ok: false, why: `exited ${r.status}`, stdout: r.stdout };
};

export const standIn =
	(stdout = "", seen: string[][] = []): ArbiterCheck =>
	(args) => {
		seen.push(args);
		return { ok: true, stdout };
	};

interface Run {
	output: Output | null;
	logs: string[];
	names: string[];
}

export const run = (
	payload: Record<string, unknown>,
	{
		arbiterCheck = inProcessArbiter,
		root = sb.repo,
		env = {},
	}: {
		arbiterCheck?: ArbiterCheck;
		root?: string;
		env?: Record<string, string>;
	} = {},
): Run => {
	const logs: string[] = [];
	const names: string[] = [];
	const logFor = (name: string) => (what: string) => {
		names.push(name);
		logs.push(what);
	};
	const cores = loadedCores("PreToolUse").filter(
		(c) => c.name === "guard-file-claim",
	);
	expect(cores).toHaveLength(1);
	const adapters: Adapters & Pick<FileClaimContext, "arbiterCheck"> = {
		...hostAdapters(root, logFor("entry")),
		fallbackCwd: root,
		vars: env,
		env,
		arbiterCheck,
	};
	const { output, latches } = dispatchAdmitted(
		cores.map((c) => ({ ...c, host: undefined })),
		{
			payload,
			root,
			adapters,
			logFor,
			disabled: () => false,
			persistChars: readHookPersistChars,
		},
	);
	for (const l of latches)
		writeLatches({ root, payload, log: l.log }, l.latches);
	return { output, logs, names };
};

export const buildWritePayload = (
	file: string,
	extra: Record<string, unknown> = {},
) => ({
	session_id: "s",
	tool_name: "Edit",
	tool_input: { file_path: file },
	...extra,
});

export const expectAllowNoDeny = (r: Run) => {
	if (r.output === null) return;
	expect(Object.keys(r.output)).toEqual(["additionalContext"]);
	expect(typeof r.output.additionalContext).toBe("string");
};

export const CORE_TEXT = fs.readFileSync(CORE_SRC, "utf8");

export const PATH_ROWS: string[][] = [
	["roadmap-edit", "docs/reference-roadmap.html", "roadmap"],
	["manual-sync", "docs/operating-manual.md", "governance", "roadmap"],
];

export const CLAIM_TIER: [string, string[]][] = [
	[
		"file-claim",
		[
			"Writing the file is what takes the claim",
			"detect only",
			"likely meet a merge conflict",
		],
	],
	["claim-release", ["node scripts/session-arbiter.js release <path>"]],
	["claim-bash-route", ["file unrefused", "Read the\nclaims yourself"]],
];

export const injectedOver = (
	file: string,
	sessionId: string,
	writes: number,
) => {
	let seen = "";
	for (let i = 0; i < writes; i++) {
		const { output } = run(buildWritePayload(file, { session_id: sessionId }));
		if (output === null) continue;
		seen += `${output.additionalContext ?? ""}\n`;
	}
	return seen;
};

export const firstEnvelope = (rel: string) => {
	live(sb, "a");
	const r = run(
		buildWritePayload(path.join(sb.repo, rel), { session_id: "a" }),
	);
	expectAllowNoDeny(r);
	return r.output?.additionalContext ?? "";
};

export function fileClaimSandbox() {
	beforeEach(() => {
		fs.mkdirSync(path.join(sb.repo, "app"), { recursive: true });
	});
}
