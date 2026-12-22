const path = require("node:path");
const { parseErrorText } = require("./caught.js");
const { spawnRaw } = require("./child-spawn.js");
const { parseFiledLine } = require("./filed-line.js");
const { buildScriptFilerArgv } = require("./script-filer-argv.js");
const { parseFirstLine } = require("./first-line.js");
const { GH_TIMEOUT_MS, gh, ghIssueListAll, ghJson } = require("./gh.js");
const { asObject, objectsOrThrow, stringMembers } = require("./json-shape.mts");
const { gateLinesOf } = require("./issue-gate.js");
const { buildStandaloneLine } = require("./standalone-line.js");
const { fileDistinctFromSimilar } = require("./similar-titles.js");
const { refresh: refreshBody } = require("./tracking-issue.js");
const { takesLabel } = require("./takes-label.js");
const { tickBeforeClose } = require("./ticket-criteria.js");
const { URGENT_LABEL } = require("./urgent-label.js");
const { requireKey } = require("./workflow-core-config.js");

const LABELS = [URGENT_LABEL, "bug", takesLabel("implement"), "kind:ticket"];

/**
 * @typedef {object} QueueIssueDeps
 * @property {(title: string) =>
 *   {number: number, labels: string[], body: string}|null} openIssue
 * @property {(args: string[], input: string) =>
 *   import("./fix-ticket.js").Ran} fileIssue
 * @property {(n: number, body: string) => string} refresh
 * @property {(n: number, labels: string[]) => void} addLabels
 * @property {(n: number, comment: string) => void} close
 * @typedef {{line: string, n: number}} FiledIssue
 * @typedef {object} QueueIssue
 * @property {string} title
 * @property {string} standalone
 * @property {string} noun
 * @property {string} subject
 * @property {string} origin
 * @property {string} [severe]
 */

/**
 * @param {QueueIssueDeps} deps
 * @returns {(issue: QueueIssue, body: string) => FiledIssue}
 */
function queueIssueFiler({ openIssue, fileIssue, refresh, addLabels }) {
	return ({ title, standalone, noun, subject, origin, severe }, text) => {
		const body = `${text.trimEnd()}\n\n${buildStandaloneLine(standalone)}\n`;
		const found = openIssue(title);
		if (found !== null) {
			const gateLines = gateLinesOf(found.body, "on");
			const kept = gateLines === null ? body : `${body}\n${gateLines}\n`;
			return {
				line: `${noun}: ${refresh(found.number, kept)}${relabel(found, addLabels)}`,
				n: found.number,
			};
		}
		const args = buildScriptFilerArgv({
			title,
			labels: LABELS,
			placement: { standalone },
			origin,
			...(severe !== undefined && { severe }),
		});
		const ran = fileDistinctFromSimilar(args, (a) => fileIssue(a, body));
		if (ran.status === 0) return parseFiledLine(ran.stdout);
		throw new Error(
			`file-issue refused it for ${subject}: ${parseFirstLine(ran.stderr)}`,
		);
	};
}

/**
 * @param {Pick<QueueIssueDeps, "openIssue" | "refresh" | "close">} deps
 * @returns {(title: string, criterion: string,
 *   why: (body: string) => string|null) => number|null}
 */
function queueIssueCloser({ openIssue, refresh, close }) {
	return (title, criterion, why) => {
		const found = openIssue(title);
		const comment = found === null ? null : why(found.body);
		if (found === null || comment === null) return null;
		tickBeforeClose(found.number, found.body, criterion, refresh);
		close(found.number, comment);
		return found.number;
	};
}

/**
 * @param {{number: number, labels: string[]}} found
 * @param {QueueIssueDeps["addLabels"]} addLabels
 */
function relabel({ number, labels }, addLabels) {
	const missing = LABELS.filter((l) => !labels.includes(l));
	if (missing.length === 0) return "";
	try {
		addLabels(number, missing);
	} catch (e) {
		return ` Could not re-add ${missing.join(", ")}: ${parseFirstLine(parseErrorText(e))}`;
	}
	return ` Re-added ${missing.join(", ")}.`;
}

// guess, workflow-core#5644: a filing's create and its parent link, each one gh call
const FILING_TIMEOUT_MS = 2 * GH_TIMEOUT_MS;

/**
 * @param {string} root
 * @returns {QueueIssueDeps["fileIssue"]}
 */
const fileIssueIn = (root) => (args, input) => {
	const r = spawnRaw(
		process.execPath,
		[path.join(__dirname, "..", "file-issue.js"), ...args],
		{ cwd: root, input, timeout: FILING_TIMEOUT_MS },
	);
	return {
		status: r.status,
		stdout: r.stdout,
		stderr: r.stderr || r.error?.message || "",
	};
};

/**
 * @param {string} root
 * @returns {import("./census-fails-open-issue.mts").FailsOpenDeps}
 */
function liveFailsOpenDeps(root) {
	const repo = () => requireKey("tracker", { root });
	return {
		...liveQueueDeps(root),
		readIssueTexts: (n) => {
			const issue =
				asObject(
					ghJson([
						"issue",
						"view",
						String(n),
						"--repo",
						repo(),
						"--json",
						"body,comments",
					]),
				) ?? {};
			return stringMembers([
				issue.body,
				...objectsOrThrow(issue.comments, `#${n}'s comments`).map(
					(c) => c.body,
				),
			]);
		},
		comment: (n, text) => {
			gh(["issue", "comment", String(n), "--repo", repo(), "--body", text]);
		},
	};
}

/**
 * @param {string} root
 * @returns {QueueIssueDeps}
 */
function liveQueueDeps(root) {
	const repo = () => requireKey("tracker", { root });
	return {
		openIssue: (title) => {
			const found = objectsOrThrow(
				ghIssueListAll("issues", [
					"--repo",
					repo(),
					"--state",
					"open",
					"--json",
					"number,title,labels,body",
				]),
				"open issues",
				{ number: "number" },
			).find((r) => r.title === title);
			return found
				? {
						number: found.number,
						labels: stringMembers(
							objectsOrThrow(found.labels, `#${found.number}'s labels`).map(
								(l) => l.name,
							),
						),
						body: typeof found.body === "string" ? found.body : "",
					}
				: null;
		},
		fileIssue: fileIssueIn(root),
		refresh: (n, body) => refreshBody(n, body, { repo: repo() }),
		addLabels: (n, labels) => {
			gh([
				"issue",
				"edit",
				String(n),
				"--repo",
				repo(),
				...labels.flatMap((l) => ["--add-label", l]),
			]);
		},
		close: (n, comment) => {
			gh(["issue", "close", String(n), "--repo", repo(), "--comment", comment]);
		},
	};
}

module.exports = {
	FILING_TIMEOUT_MS,
	queueIssueFiler,
	queueIssueCloser,
	liveFailsOpenDeps,
	liveQueueDeps,
};
