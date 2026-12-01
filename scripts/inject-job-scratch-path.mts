#!/usr/bin/env node
// workflow-core#6217
import fs from "node:fs";
import path from "node:path";
import { ignoreFailure } from "./lib/caught.js";
import { envelope } from "./lib/hook-envelope.js";
import { sessionDir, sessionTree } from "./lib/host-root.js";
import { readJobDir, shortJobId } from "./lib/job-paths.js";
import { asObject } from "./lib/json-shape.mts";
import { readFdAll } from "./lib/read-fd.js";
import { SCRATCH_DIR } from "./lib/scratch-dir.js";
import { writeFd } from "./lib/write-fd.js";

const NO_ID = "<first eight characters of your session id>";

async function logFailOpen(what: string, err: unknown): Promise<void> {
	const core = await import("./lib/arbiter-core.js").catch(() => null);
	if (core)
		ignoreFailure(() => core.logError(`inject-job-scratch-path ${what}`, err));
}

function notice({
	jobDir,
	root,
	sid,
}: {
	jobDir: string;
	root: string;
	sid: string;
}): string {
	const jobTmp = `${jobDir}/tmp/`;
	return `Background-job scratch: your preamble names ${jobTmp}, but a write straight into it is refused. Write scratch to ${root}/${SCRATCH_DIR} instead, each name ending in the session id's first eight characters before the extension: notes-${sid}.md. A fixture or child-session folder that must sit outside the repo may use a subfolder of that tmp/ (tmp/<name>/).`;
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

async function main(raw: string): Promise<void> {
	const declared = readJobDir(process.env);
	if (declared === null) return;
	let payload: Record<string, unknown> | null;
	try {
		payload = asObject(JSON.parse(raw));
	} catch (err) {
		return logFailOpen("payload unreadable", err);
	}
	if (payload === null)
		return logFailOpen("payload unreadable", new Error("not a JSON object"));
	const jobDir = path.resolve(declared);
	const fault = dirFault(jobDir);
	if (fault) return logFailOpen("job directory unreadable", fault);
	const cwd = sessionDir(payload);
	const root = sessionTree({ cwd });
	if (root === null)
		return logFailOpen(
			"tree root unresolved",
			new Error(`git names no top level for ${cwd}`),
		);
	const id = payload.session_id;
	const sid = typeof id === "string" && id !== "" ? shortJobId(id) : NO_ID;
	writeFd(
		1,
		JSON.stringify(
			envelope("SessionStart", {
				additionalContext: notice({ jobDir, root, sid }),
			}),
		),
	);
}

if (import.meta.main) {
	try {
		await main(readFdAll(0).toString("utf8"));
	} catch (err) {
		await logFailOpen("crashed", err);
	}
}
