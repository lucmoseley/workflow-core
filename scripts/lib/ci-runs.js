const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const {
	CI_COMMANDS,
	CI_WORKFLOW,
	isCoreWorkflow,
} = require("./ci-workflow.js");
const {
	CI_TOOLS,
	CONFIG_PATH,
	readConfig,
} = require("./workflow-core-config.js");
const { scriptOfNpmLine } = require("./npm-options.js");
const { writeFd } = require("./write-fd.js");

const NPM_CALL = /\bnpm(?:[ \t]+[^\s;&|()<>"'`]+)+/g;

/** @typedef {import("./workflow-core-config.js").CiTool} CiTool */

/** @type {Record<CiTool, RegExp>} */
const CI_RUNS = {
	shfmt: /\bshfmt\b|check-shfmt\.js/,
	ruffFormat: /\bruff\s+format\b/,
	ruffCheck: /\bruff\s+check\b/,
	shellcheck: /\bshellcheck\b/,
	actionlint: /\bactionlint\b/,
};

/**
 * @template T
 * @param {() => T} read
 * @param {T} absent
 * @returns {T}
 */
function unlessAbsent(read, absent) {
	try {
		return read();
	} catch (e) {
		if (caught(e).code !== "ENOENT") throw e;
		return absent;
	}
}

/**
 * @param {string} root
 * @returns {Record<CiTool, string[]>}
 */
function readCiRuns(root) {
	const dir = path.join(root, ".github", "workflows");
	const files = unlessAbsent(
		() => fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)),
		/** @type {string[]} */ ([]),
	);
	/** @type {Record<string, unknown>} */
	const scripts = unlessAbsent(
		() =>
			asObject(
				asObject(
					JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")),
				)?.scripts,
			) ?? {},
		{},
	);
	/**
	 * @param {string} text
	 * @param {Set<string>} seen
	 * @returns {string}
	 */
	const expand = (text, seen) =>
		text.replace(NPM_CALL, (call) => {
			const name = scriptOfNpmLine(call);
			const body = name === undefined ? undefined : scripts[name];
			if (name === undefined || typeof body !== "string" || seen.has(name))
				return call;
			seen.add(name);
			return `${call} ${expand(body, seen)}`;
		});
	const cfg = readConfig({ root, quiet: true });
	for (const f of cfg.faults)
		if (f.key === "ciRuns") writeFd(2, `WARN ${CONFIG_PATH}: ${f.text}\n`);
	const { commands } = cfg;
	const coreCommands = [
		...CI_COMMANDS.map((c) => commands[c]),
		commands.full_test ?? commands.test,
	].join("\n");
	const runs = /** @type {Record<CiTool, string[]>} */ (
		Object.fromEntries(CI_TOOLS.map((t) => [t, /** @type {string[]} */ ([])]))
	);
	for (const f of files) {
		const rel = `.github/workflows/${f}`;
		const body = fs.readFileSync(path.join(root, rel), "utf8");
		const generated = rel === CI_WORKFLOW && isCoreWorkflow(body);
		const text = expand(
			[
				...body.split("\n").filter((line) => !/^\s*#/.test(line)),
				generated ? coreCommands : "",
			].join("\n"),
			new Set(),
		);
		for (const tool of CI_TOOLS)
			if (CI_RUNS[tool].test(text)) runs[tool].push(rel);
	}
	for (const tool of cfg.ciRuns ?? [])
		runs[tool].push(`CI, through a script file ${CONFIG_PATH}'s ciRuns names`);
	return runs;
}

/**
 * @param {CiTool} tool
 * @returns {string}
 */
const ciRunsHint = (tool) =>
	`where CI reaches it only through a script file, declare "ciRuns": ["${tool}"] in ${CONFIG_PATH}`;

if (require.main === module) {
	const tool = process.argv[2] ?? "";
	if (process.argv.length !== 3 || !Object.hasOwn(CI_RUNS, tool)) {
		writeFd(2, `usage: node ci-runs.js <${Object.keys(CI_RUNS).join("|")}>\n`);
		process.exit(2);
	}
	const runs = readCiRuns(process.cwd())[/** @type {CiTool} */ (tool)];
	writeFd(1, `ci:${runs.join(", ")}\n`);
}

module.exports = { ciRunsHint, readCiRuns };
