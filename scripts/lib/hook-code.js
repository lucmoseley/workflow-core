const path = require("node:path");
const { dataOrThrow, readText } = require("./file-read.js");
const {
	flattenHooks,
	HOST_SETTINGS,
	parseHooks,
	SELF_PLUGIN_HOOKS,
} = require("./core-hooks.js");
const {
	DISPATCH_ENTRY,
	manifestAt,
	readDispatchedCores,
} = require("./guard-cores.js");
const { readRunReach } = require("./code-edges.js");
const { noop } = require("./noop.js");
const { requiredGroup } = require("./regex-group.mts");

const REGISTRATIONS = ["hooks/hooks.json", SELF_PLUGIN_HOOKS, HOST_SETTINGS];

const COMMAND_SCRIPT = /(?<![\w.-])(scripts\/[\w./-]+\.(?:[cm]?[jt]s|sh|py))/g;

/**
 * @param {string} root
 * @param {string} [event]
 * @returns {string[]}
 */
function readEntryScripts(root, event) {
	/** @type {string[]} */
	const out = [];
	for (const rel of REGISTRATIONS) {
		const text = dataOrThrow(readText(path.join(root, rel)));
		if (text === null) continue;
		const hooks = parseHooks(text, {
			rel,
			where: root,
			optional: true,
		});
		for (const hook of flattenHooks(hooks))
			if (event === undefined || hook.event === event)
				out.push(...parseCommandScripts(hook.command));
	}
	return out;
}

/**
 * @param {unknown} command
 * @returns {string[]}
 */
const parseCommandScripts = (command) =>
	typeof command === "string"
		? [...command.matchAll(COMMAND_SCRIPT)].map((m) =>
				requiredGroup(m, 1, COMMAND_SCRIPT),
			)
		: [];

/**
 * @param {string} root
 * @param {string} [event]
 * @returns {Set<string>}
 */
function readHookCode(root, event) {
	const entries = readEntryScripts(root, event);
	if (entries.includes(DISPATCH_ENTRY))
		entries.push(...readDispatchedCores(manifestAt(root)));
	const runReach = readRunReach(root);
	/** @type {Set<string>} */
	const code = new Set();
	for (const entry of entries)
		for (const rel of runReach(entry, noop).files)
			if (rel.startsWith("scripts/")) code.add(rel);
	return code;
}

module.exports = { readHookCode };
