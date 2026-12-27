const path = require("node:path");
const { SPEC: CLOSES } = require("../check-commit-message-closes.js");
const { SPEC: MACHINERY } = require("../check-machinery-assessment.mts");
const { SPEC: ANCHORS } = require("../check-ruling-anchors.mts");
const { SPEC: RULINGS } = require("../check-rulings-trailer.mts");
const { SPEC: WEAKENS } = require("../check-weakens-line.js");
const { checkInProcess } = require("./check.js");
const { checkSubject } = require("./commit-subject.js");

/**
 * @typedef {import("./precommit-dispatch.js").RowResult} RowResult
 * @typedef {import("./precommit-dispatch.js").Row & {
 *   script: string,
 *   run: (file: string) => RowResult | Promise<RowResult>,
 * }} CommitMsgRow
 */

/** @param {{ code: number, stderr: string }} r */
const asRow = (r) => ({ exit: r.code, stdout: "", stderr: r.stderr });

/** @type {CommitMsgRow[]} */
const ROWS = [
	{
		id: "closing-keyword",
		script: "scripts/check-commit-message-closes.js",
		arm: { always: true },
		when: { unlessRoutes: ["replay"] },
		policy: "gate",
		quietPass: true,
		run: (file) =>
			checkInProcess(CLOSES, [file, "commit-msg"], {
				script: path.join(__dirname, "..", "check-commit-message-closes.js"),
			}),
	},
	{
		id: "subject",
		script: "scripts/lib/commit-subject.js",
		arm: { always: true },
		when: { unlessRoutes: ["replay"] },
		policy: "gate",
		run: (file) => asRow(checkSubject([file, "commit-msg"])),
	},
	{
		id: "weakens-line",
		script: "scripts/check-weakens-line.js",
		arm: { always: true },
		when: { unlessRoutes: ["replay", "merge"] },
		policy: "gate",
		run: (file) =>
			checkInProcess(WEAKENS, [file], {
				script: path.join(__dirname, "..", "check-weakens-line.js"),
			}),
	},
	{
		id: "rulings-trailer",
		script: "scripts/check-rulings-trailer.mts",
		arm: { always: true },
		when: { unlessRoutes: ["replay", "merge"] },
		policy: "gate",
		quietPass: true,
		run: (file) =>
			checkInProcess(RULINGS, [file], {
				script: path.join(__dirname, "..", "check-rulings-trailer.mts"),
				releases: true,
			}),
	},
	{
		id: "ruling-anchors",
		script: "scripts/check-ruling-anchors.mts",
		arm: { always: true },
		when: { unlessRoutes: ["replay", "merge"] },
		policy: "gate",
		quietPass: true,
		run: (file) =>
			checkInProcess(ANCHORS, [file], {
				script: path.join(__dirname, "..", "check-ruling-anchors.mts"),
			}),
	},
	{
		id: "machinery-assessment",
		script: "scripts/check-machinery-assessment.mts",
		arm: { always: true },
		when: { unlessRoutes: ["replay", "merge"] },
		policy: "gate",
		quietPass: true,
		run: (file) =>
			checkInProcess(MACHINERY, [file], {
				script: path.join(__dirname, "..", "check-machinery-assessment.mts"),
			}),
	},
];

module.exports = { ROWS };
