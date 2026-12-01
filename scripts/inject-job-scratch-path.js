#!/usr/bin/env node
// #6217
const fs = require("node:fs");
const path = require("node:path");
const { asObject } = require("./lib/json-shape.mts");
const { readFdAll } = require("./lib/read-fd.js");
const { readJobDir, shortJobId } = require("./lib/job-paths.js");
const { SCRATCH_DIR } = require("./lib/scratch-dir.js");
const { sessionDir, sessionTree } = require("./lib/host-root.js");
const { ignoreFailure } = require("./lib/caught.js");
const { envelope } = require("./lib/hook-envelope.js");
const { writeFd } = require("./lib/write-fd.js");

const NO_ID = "<first eight characters of your session id>";

/** @param {string} what @param {unknown} err */
function logFailOpen(what, err) {
	ignoreFailure(() =>
		require("./lib/arbiter-core").logError(
			`inject-job-scratch-path ${what}`,
			err,
		),
	);
}

/**
 * @param {{ jobDir: string, root: string, sid: string }} at
 * @returns {string}
 */
function notice({ jobDir, root, sid }) {
	const jobTmp = `${jobDir}/tmp/`;
	return `Background-job scratch: your preamble names ${jobTmp}, but a write straight into it is refused. Write scratch to ${root}/${SCRATCH_DIR} instead, each name ending in the session id's first eight characters before the extension: notes-${sid}.md. A fixture or child-session folder that must sit outside the repo may use a subfolder of that tmp/ (tmp/<name>/).`;
}

/**
 * @param {string} dir
 * @returns {unknown}
 */
function dirFault(dir) {
	try {
		fs.accessSync(dir, fs.constants.R_OK);
		return fs.statSync(dir).isDirectory()
			? null
			: new Error(`${dir} is not a directory`);
	} catch (err) {
		return err;
	}
}

/** @param {string} raw */
function main(raw) {
	const declared = readJobDir(process.env);
	if (declared === null) return;
	let payload;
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
	const jobDir = path.resolve(declared);
	const fault = dirFault(jobDir);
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

if (require.main === module) {
	try {
		main(readFdAll(0).toString("utf8"));
	} catch (err) {
		logFailOpen("crashed", err);
	}
}
