#!/usr/bin/env node

const { scriptPath } = require("./lib/script-path.js");
const { parseOrExit } = require("./lib/cli-args.js");
const { parseIssueNumber } = require("./lib/issue-number.js");
const { worktreeRoot } = require("./lib/host-root.js");
const { writeFd } = require("./lib/write-fd.js");
const {
	DECLINES_REL,
	DISPOSITIONS,
	appendDecline,
	normalisePath,
	rowFaults,
} = require("./lib/declines.js");

const USAGE = `usage: node ${scriptPath("record-decline.js")} <ticket> --path <repo-relative file or folder> [--path …] --route <critic route, e.g. code-review> --finding "<what fails, and where>" --disposition ${DISPOSITIONS.join("|")} --reason "<why it was not fixed>" [--criterion "<rule failed>"] [--effect "<effect on the user>"] [--owner "<who owns it>"] [--workaround "<how to live with it>"] [--review-point "<when it is looked at again>"] [--link <url or #n>]. Appends one row to ${DECLINES_REL} for a critic finding not fixed before an approval, and prints its id, D<ticket>-<n>, for the approval question's **Declined:** block.`;

const TEXT = {
	"--route": "route",
	"--finding": "finding",
	"--disposition": "disposition",
	"--reason": "reason",
	"--criterion": "criterion",
	"--effect": "effect",
	"--owner": "owner",
	"--workaround": "workaround",
	"--review-point": "reviewPoint",
	"--link": "link",
};

/**
 * @param {string} text
 * @param {number} code
 * @returns {never}
 */
function fail(text, code) {
	writeFd(2, `record-decline: ${text}\n`);
	process.exit(code);
}

function main() {
	const { flags, lists, positionals } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--path": "list",
			...Object.fromEntries(Object.keys(TEXT).map((f) => [f, "value"])),
		},
		min: 1,
	});
	const ticket = parseIssueNumber(positionals[0]);
	if (ticket === null)
		fail(`'${positionals[0]}' is not an issue number. ${USAGE}`, 2);
	const given = lists["--path"] ?? [];
	/** @type {Record<string, unknown>} */
	const row = {
		ticket,
		paths: given.map((p) => normalisePath(p) ?? p),
		...Object.fromEntries(
			Object.entries(TEXT).map(([flag, key]) => {
				const v = flags[flag];
				return [key, typeof v === "string" ? v.trim() : ""];
			}),
		),
		acceptedBy: "",
		date: new Date().toISOString().slice(0, 10),
	};
	const faults = rowFaults(row);
	if (faults.length > 0)
		fail(
			`refused, nothing written:\n${faults.map((f) => `  - ${f}`).join("\n")}\n${USAGE}`,
			2,
		);
	const written = appendDecline(
		worktreeRoot(),
		/** @type {Omit<import("./lib/declines.js").DeclineRow, "id">} */ (row),
	);
	writeFd(1, `${written.id}\n`);
}

main();
