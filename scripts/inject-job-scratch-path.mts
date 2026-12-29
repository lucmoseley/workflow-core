#!/usr/bin/env node
// workflow-core#6217
import fs from "node:fs";
import path from "node:path";
import { prefixedFailOpenLogger } from "./lib/fail-open-logger.js";
import { envelope } from "./lib/hook-envelope.js";
import { sessionDir, sessionTree } from "./lib/host-root.js";
import { trimSlash } from "./lib/job-dir.js";
import { readJobDir, SHORT_ID_LENGTH, shortJobId } from "./lib/job-paths.js";
import { asObject } from "./lib/json-shape.mts";
import { readFdAll } from "./lib/read-fd.js";
import { SCRATCH_DIR } from "./lib/scratch-dir.js";
import { agentStem } from "./lib/scratch-stem.mts";
import { writeFd } from "./lib/write-fd.js";

const SID_PLACEHOLDER = `<first ${SHORT_ID_LENGTH} characters of your session id>`;
const SESSION_ENDING_PHRASE = `the session id's first ${SHORT_ID_LENGTH} characters`;

const logFailOpen = prefixedFailOpenLogger("inject-job-scratch-path");

interface NameEnding {
	endingPhrase: string;
	stem: string;
}

function buildNameEnding(payload: Record<string, unknown>): NameEnding {
	const { session_id: session, agent_id: agentId } = payload;
	if (typeof session !== "string" || session === "")
		return { endingPhrase: SESSION_ENDING_PHRASE, stem: SID_PLACEHOLDER };
	const own = typeof agentId === "string" ? agentStem(session, agentId) : null;
	return own
		? { endingPhrase: "your own scratch stem", stem: own }
		: { endingPhrase: SESSION_ENDING_PHRASE, stem: shortJobId(session) };
}

function notice({
	jobDir,
	root,
	endingPhrase,
	stem,
}: { jobDir: string; root: string } & NameEnding): string {
	const jobTmp = `${jobDir}/tmp/`;
	return `Background-job scratch: your preamble names ${jobTmp}, but a write straight into it is refused. Write scratch to ${root}/${SCRATCH_DIR} instead, each name ending in "-" and ${endingPhrase} before the extension: notes-${stem}.md. A fixture or child-session folder that must sit outside the repo may use a subfolder of that tmp/ (tmp/<name>/).`;
}

function dirFault(dir: string): unknown {
	try {
		fs.accessSync(dir, fs.constants.R_OK);
		return fs.statSync(dir).isDirectory()
			? null
			: new Error(`${dir} is not a directory`);
	} catch (err) {
		return err;
	}
}

function main(raw: string): void {
	const declared = readJobDir(process.env);
	if (declared === null) return;
	let payload: Record<string, unknown> | null;
	try {
		payload = asObject(JSON.parse(raw));
	} catch (err) {
		logFailOpen("payload unreadable", err);
		return;
	}
	if (payload === null) {
		logFailOpen("payload unreadable", new Error("not a JSON object"));
		return;
	}
	const fault = dirFault(path.resolve(declared));
	if (fault) {
		logFailOpen("job directory unreadable", fault);
		return;
	}
	const cwd = sessionDir(payload);
	const root = sessionTree({ cwd });
	if (root === null) {
		logFailOpen(
			"tree root unresolved",
			new Error(`git names no top level for ${cwd}`),
		);
		return;
	}
	const jobDir = trimSlash(declared);
	writeFd(
		1,
		JSON.stringify(
			envelope("SessionStart", {
				additionalContext: notice({
					jobDir,
					root,
					...buildNameEnding(payload),
				}),
			}),
		),
	);
}

if (import.meta.main) {
	try {
		main(readFdAll(0).toString("utf8"));
	} catch (err) {
		logFailOpen("crashed", err);
	}
}
