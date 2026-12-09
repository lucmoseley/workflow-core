const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { caught, orFallback } = require("./caught.js");
const { asObject, objectsIn } = require("./json-shape.mts");

/**
 * @param {string} file
 * @returns {Record<string, unknown> | null}
 */
const readJsonObject = (file) =>
	asObject(orFallback(() => JSON.parse(fs.readFileSync(file, "utf8")), null));

/** @param {Record<string, unknown> | null} v */
const nameOf = (v) => (typeof v?.name === "string" ? v.name : "");

/** @param {string} session */
function readSessionName(session) {
	const jobDir = process.env.CLAUDE_JOB_DIR;
	const job = jobDir
		? nameOf(readJsonObject(path.join(jobDir, "state.json")))
		: "";
	if (job || !session) return job;
	// #2095
	const dir = path.join(require("./config-dir.js").configDir(), "sessions");
	const files = orFallback(
		() => fs.readdirSync(dir),
		/** @type {string[]} */ ([]),
	);
	for (const f of files) {
		if (!f.endsWith(".json")) continue;
		const entry = readJsonObject(path.join(dir, f));
		if (entry?.sessionId === session && nameOf(entry)) return nameOf(entry);
	}
	return "";
}

/**
 * @param {string} n
 * @param {string} fields
 * @param {number} timeoutMs
 * @returns {import("./issue-placement.js").IssueView | null}
 */
function readIssueView(n, fields, timeoutMs) {
	/** @type {unknown} */
	const parsed = orFallback(
		() =>
			JSON.parse(
				require("./gh.js").gh(["issue", "view", n, "--json", fields], {
					timeout: timeoutMs,
				}),
			),
		null,
	);
	const view = asObject(parsed);
	if (!view) return null;
	return {
		title: typeof view.title === "string" ? view.title : "",
		labels: objectsIn(view.labels).map(nameOf).filter(Boolean),
	};
}

/** @param {string} promptId */
function claimFirstInPrompt(promptId) {
	const marker = path.join(
		os.tmpdir(),
		`place-new-issue.${promptId.replace(/[^A-Za-z0-9_.-]/g, "_")}`,
	);
	try {
		fs.writeFileSync(marker, "", { flag: "wx" });
	} catch (e) {
		return caught(e).code !== "EEXIST";
	}
	return true;
}

/** @returns {import("./issue-placement.js").PlacementPorts} */
const buildHostPorts = () => ({
	viewIssue: readIssueView,
	sessionName: readSessionName,
	claimFirstInPrompt,
});

module.exports = { buildHostPorts };
