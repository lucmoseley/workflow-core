const fs = require("node:fs");
const path = require("node:path");
const { HOST_SETTINGS, SELF_PLUGIN_HOOKS } = require("./core-hooks.js");
const { dataOrThrow, readJson } = require("./file-read.js");
const { isUnder } = require("./is-under.mts");
const { asObject, objectsIn } = require("./json-shape.mts");

/** @param {string} sandbox */
const guardCodeDirIn = (sandbox) => path.join(sandbox, "guard-code");

/** @param {string} sandbox */
const firedDirIn = (sandbox) => path.join(sandbox, "fired");

/**
 * @param {string} sandbox
 * @returns {{ WFC_GUARD_CODE_DIR: string, WFC_ARM_FIRED_DIR: string }}
 */
const armGuardEnv = (sandbox) => ({
	WFC_GUARD_CODE_DIR: guardCodeDirIn(sandbox),
	WFC_ARM_FIRED_DIR: firedDirIn(sandbox),
});

const PINNED_ENTRY = /run-pinned-guards\.js\s+(\S+)/g;
const VARIABLE = /\$\{(\w+)(?::-([^}]*))?\}|\$(\w+)/g;

/**
 * @param {string} word
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
const expand = (word, env) =>
	word
		.replaceAll('"', "")
		.replace(
			VARIABLE,
			(_, braced, fallback, bare) =>
				env[braced ?? bare] || expand(fallback ?? "", env),
		);

/** @param {string} file @returns {string[]} */
function hookCommandsIn(file) {
	const hooks = asObject(asObject(dataOrThrow(readJson(file)))?.hooks) ?? {};
	return Object.values(hooks)
		.flatMap((groups) => (Array.isArray(groups) ? objectsIn(groups) : []))
		.flatMap((g) => (Array.isArray(g.hooks) ? objectsIn(g.hooks) : []))
		.flatMap((h) => (typeof h.command === "string" ? [h.command] : []));
}

/**
 * @param {{ sandbox: string, repo: string, env: NodeJS.ProcessEnv }} arm
 * @returns {string | null}
 */
function guardCodeRefusal({ sandbox, repo, env }) {
	const root = fs.realpathSync(sandbox);
	const entries = [HOST_SETTINGS, SELF_PLUGIN_HOOKS]
		.flatMap((rel) => hookCommandsIn(path.join(repo, rel)))
		.flatMap((command) => [...command.matchAll(PINNED_ENTRY)])
		.map((m) => expand(m[1] ?? "", env));
	for (const entry of new Set(entries)) {
		if (!fs.existsSync(entry))
			return `the sandbox's hooks run guard code at ${entry}, which is not there, so every call would be refused`;
		const real = fs.realpathSync(entry);
		if (!isUnder(real, [root], path.sep))
			return `the sandbox's hooks run guard code outside the sandbox, at ${entry} (${real}), so a guard removed from this arm would still act`;
	}
	return null;
}

module.exports = { armGuardEnv, firedDirIn, guardCodeDirIn, guardCodeRefusal };
