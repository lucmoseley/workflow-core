import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";

export const SCRIPT = path.resolve(__dirname, "..", "retro-transcript.js");

export const SID = "11111111-2222-3333-4444-555555555555";

export let repo: string;

export let logs: string;

const emptyRepo = defineTemplate(emptyRepoTemplate);

beforeEach(() => {
	repo = emptyRepo.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "retro-tx-"))),
	);
	logs = path.join(repo, "logs");
	fs.mkdirSync(logs);
});

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

export const run = (args: string[]) =>
	runInProcess(SCRIPT, args, {
		cwd: repo,
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: repo,
			WFC_SECRETS_FILE: path.join(repo, "secrets.env"),
		},
	});

export const writeLog = (file: string, records: unknown[]) =>
	fs.writeFileSync(
		file,
		`${records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n")}\n`,
	);

export const sessionLog = (records: unknown[]) => {
	const file = path.join(logs, `${SID}.jsonl`);
	writeLog(file, records);
	return file;
};

export const readTranscript = (stdout: string) =>
	fs.readFileSync(stdout.replace(/\n.*/s, ""), "utf8").trimEnd().split("\n");

export const T = "2026-10-08T09:00:00.000Z";

export const buildUser = (
	content: unknown,
	extra: Record<string, unknown> = {},
) => ({
	type: "user",
	timestamp: T,
	message: { role: "user", content },
	...extra,
});

export const buildAssistant = (
	content: unknown[],
	extra: Record<string, unknown> = {},
) => ({
	type: "assistant",
	timestamp: T,
	message: { role: "assistant", content },
	...extra,
});

export const toolUse = (
	id: string,
	name: string,
	input: Record<string, unknown>,
) => buildAssistant([{ type: "tool_use", id, name, input }]);

export const toolResult = (content: unknown, isError = false) =>
	buildUser([
		{ type: "tool_result", tool_use_id: "t", content, is_error: isError },
	]);
