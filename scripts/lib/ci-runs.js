const fs = require("node:fs");
const path = require("node:path");
const { CI_COMMANDS, isCoreWorkflow } = require("./adopter-ci.js");
const { caught } = require("./caught.js");
const { CONFIG_PATH, readConfig } = require("./workflow-core-config.js");
const { writeFd } = require("./write-fd.js");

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
			JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"))
				.scripts ?? {},
		{},
	);
	/**
	 * @param {string} text
	 * @param {Set<string>} seen
	 * @returns {string}
	 */
	const expand = (text, seen) =>
		text.replace(/\bnpm\s+run(?:-script)?\s+([\w:.-]+)/g, (call, name) => {
			const body = scripts[name];
			if (typeof body !== "string" || seen.has(name)) return call;
			seen.add(name);
			return `${call} ${expand(body, seen)}`;
		});
	const cfg = readConfig({ root, quiet: true });
	// #6001
	const coreCommands = CI_COMMANDS.map((c) => cfg.commands[c] ?? "").join("\n");
	const tools = /** @type {CiTool[]} */ (Object.keys(CI_RUNS));
	const runs = /** @type {Record<CiTool, string[]>} */ (
		Object.fromEntries(tools.map((t) => [t, /** @type {string[]} */ ([])]))
	);
	for (const f of files) {
		const body = fs.readFileSync(path.join(dir, f), "utf8");
		const text = expand(
			[
				...body.split("\n").filter((line) => !/^\s*#/.test(line)),
				isCoreWorkflow(body) ? coreCommands : "",
			].join("\n"),
			new Set(),
		);
		for (const tool of tools)
			if (CI_RUNS[tool].test(text)) runs[tool].push(`.github/workflows/${f}`);
	}
	for (const tool of cfg.ciRuns ?? []) runs[tool].push(`${CONFIG_PATH} ciRuns`);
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
