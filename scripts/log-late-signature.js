#!/usr/bin/env node

const {
	exitWith,
	flagValue,
	parseOrExit,
	usageRefusal,
} = require("./lib/cli-args.js");
const { scriptPath } = require("./lib/script-path.js");
const {
	SECTION_HEADING,
	appendSignatureLine,
	buildSignatureLine,
	heldSignature,
	readDeclared,
	parseSignatureSection,
	replaceNullSignatureLines,
	replaceSignatureLine,
	withSignatureSection,
} = require("./lib/fault-signature.js");
const { SIGNATURE_LABEL } = require("./lib/signature-label.js");
const { gh, ghJson, parseErrLine } = require("./lib/gh.js");
const { asObject } = require("./lib/json-shape.mts");
const { hostRoot, worktreeRoot } = require("./lib/host-root.js");
const { parseQualifiedRef } = require("./lib/issue-ref.mts");
const { writeFd } = require("./lib/write-fd.js");
const { now } = require("./lib/clock.js");
const { readHomeRefusal } = require("./lib/commit-home.mts");

const USAGE = `usage: node ${scriptPath("log-late-signature.js")} --issue <owner/name>#<n> --filed-at <iso> --fault-signature <file>
       node ${scriptPath("log-late-signature.js")} --resign <owner/name>#<n> --fault-signature <file>
       node ${scriptPath("log-late-signature.js")} --restore <owner/name>#<n>`;

/** @param {string} msg @param {1 | 2} code @returns {never} */
function exitSaying(msg, code) {
	writeFd(2, `log-late-signature: ${msg}\n`);
	process.exit(code);
}

/** @param {string} msg @returns {never} */
function fail(msg) {
	return exitSaying(msg, 1);
}

/** @param {string} msg @returns {never} */
function refuseSignature(msg) {
	return exitSaying(msg, 2);
}

/** @param {string} msg @returns {never} */
function refuseUsage(msg) {
	return exitWith(usageRefusal(USAGE, msg));
}

function refuseMainCheckout() {
	const refused = readHomeRefusal(worktreeRoot());
	if (refused !== null) exitSaying(refused, 2);
}

/** @param {{repo: string, number: number}} ref */
function readBody({ repo, number }) {
	try {
		return String(
			asObject(
				ghJson([
					"issue",
					"view",
					String(number),
					"--repo",
					repo,
					"--json",
					"body",
				]),
			)?.body ?? "",
		);
	} catch (e) {
		return fail(`${repo}#${number} unread: ${parseErrLine(e)}`);
	}
}

/** @param {string} issue */
function restore(issue) {
	const ref = parseQualifiedRef(issue);
	if (!ref) refuseUsage("--restore is <owner/name>#<n>.");
	refuseMainCheckout();
	const line = parseSignatureSection(issue, readBody(ref));
	if (!line)
		fail(
			`${issue} has no readable "${SECTION_HEADING}" section, so its line is unrecoverable: re-declare it late with --issue, --filed-at and --fault-signature.`,
		);
	const logged = appendSignatureLine(worktreeRoot(), line);
	writeFd(1, `Restored ${issue}'s line in ${logged}.\n`);
}

/**
 * @param {{repo: string, number: number}} ref
 * @param {string} body
 */
function markIssue(ref, body) {
	try {
		gh(
			[
				"issue",
				"edit",
				String(ref.number),
				"--repo",
				ref.repo,
				"--add-label",
				SIGNATURE_LABEL,
				"--body-file",
				"-",
			],
			{ input: body, stdio: ["pipe", "pipe", "pipe"] },
		);
	} catch (e) {
		fail(
			`${ref.repo}#${ref.number} was not marked (${parseErrLine(e)}), so nothing was logged. Run it again.`,
		);
	}
}

/**
 * @param {string} issue
 * @param {string} file
 */
function resign(issue, file) {
	const ref = parseQualifiedRef(issue);
	if (!ref) refuseUsage("--resign is <owner/name>#<n>.");
	refuseMainCheckout();
	const held = heldSignature(worktreeRoot(), issue);
	if (!held || typeof held.filedAt !== "string")
		fail(
			`${issue} has no signature logged to re-sign; declare one late with --issue, --filed-at and --fault-signature.`,
		);
	const read = readDeclared(file, { root: hostRoot() });
	if ("error" in read) refuseSignature(read.error);
	const line = {
		...buildSignatureLine({
			issue,
			filedAt: held.filedAt,
			declared: read.declared,
			late: held.late === true,
		}),
		resignedAt: new Date(now()).toISOString(),
	};
	markIssue(ref, withSignatureSection(readBody(ref), line));
	const logged = replaceSignatureLine(worktreeRoot(), line);
	writeFd(1, `Re-signed ${issue} in ${logged}.\n`);
}

/**
 * @param {string} issue
 * @param {string} filedAt
 * @param {string} file
 */
function logLate(issue, filedAt, file) {
	const ref = parseQualifiedRef(issue);
	if (!ref) refuseUsage("--issue is <owner/name>#<n>.");
	if (Number.isNaN(Date.parse(filedAt)))
		refuseUsage("--filed-at is the ticket's createdAt, an ISO time.");
	refuseMainCheckout();
	const read = readDeclared(file, { root: hostRoot() });
	if ("error" in read) refuseSignature(read.error);
	const line = buildSignatureLine({
		issue,
		filedAt,
		declared: read.declared,
		late: true,
	});
	if (heldSignature(worktreeRoot(), issue))
		fail(
			`${issue} already has a signature logged; a late one would conflict with it, so nothing was logged. To replace it, --resign it.`,
		);
	markIssue(ref, withSignatureSection(readBody(ref), line));
	const logged = replaceNullSignatureLines(worktreeRoot(), line);
	writeFd(1, `Logged ${issue} late in ${logged}.\n`);
}

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--issue": "value",
			"--filed-at": "value",
			"--fault-signature": "value",
			"--restore": "value",
			"--resign": "value",
		},
	});
	const restoring = flagValue(flags, "--restore");
	const resigning = flagValue(flags, "--resign");
	const issue = flagValue(flags, "--issue");
	const filedAt = flagValue(flags, "--filed-at");
	const file = flagValue(flags, "--fault-signature");
	if (restoring !== undefined) {
		if (issue || filedAt || file || resigning !== undefined)
			refuseUsage("--restore takes no other flag.");
		return restore(restoring);
	}
	if (resigning !== undefined) {
		if (issue || filedAt) refuseUsage("--resign takes only --fault-signature.");
		if (!file) refuseUsage("--fault-signature is required.");
		return resign(resigning, file);
	}
	if (!issue) refuseUsage("--issue is <owner/name>#<n>.");
	if (!filedAt)
		refuseUsage("--filed-at is the ticket's createdAt, an ISO time.");
	if (!file) refuseUsage("--fault-signature is required.");
	logLate(issue, filedAt, file);
}

main();
