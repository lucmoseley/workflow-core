const fs = require("node:fs");
const path = require("node:path");
const { relativeUnder } = require("./is-under.mts");
const { SELF_PLUGIN_HOOKS } = require("./self-plugin-paths.mts");

const BASE_REL = path.posix.join("docs", "code-standards-base.md");
const LOCAL_REL = "docs/code-standards.md";
const GLOSSARY_REL = "GLOSSARY.md";

/** @param {string} p */
const isFile = (p) =>
	fs.statSync(p, { throwIfNoEntry: false })?.isFile() ?? false;

/** @param {string} hostRoot */
const isCoreSource = (hostRoot) => isFile(`${hostRoot}/${SELF_PLUGIN_HOOKS}`);

/**
 * @param {string} coreRoot
 * @param {string} hostRoot
 */
function standardsBase(coreRoot, hostRoot) {
	const coreBase = `${coreRoot}/${BASE_REL}`;
	if (hostRoot === coreRoot) return coreBase; // (workflow-core#6334)
	const hostBase = `${hostRoot}/${BASE_REL}`;
	return isCoreSource(hostRoot) && isFile(hostBase) ? hostBase : coreBase;
}

/**
 * @param {string} hostRoot
 * @returns {string | null}
 */
function standardsGlossary(hostRoot) {
	const glossary = `${hostRoot}/${GLOSSARY_REL}`;
	return isFile(glossary) ? glossary : null;
}

/**
 * @param {string} p
 * @param {string} hostRoot
 */
const standardsShown = (p, hostRoot) => relativeUnder(hostRoot, p) || p;

/** @param {string} hostRoot */
function standardsGlossaryLine(hostRoot) {
	const glossary = standardsGlossary(hostRoot);
	return glossary === null
		? ""
		: ` Hand the Standards axis \`${standardsShown(glossary, hostRoot)}\` too, for base §G8.`;
}

/**
 * @param {string} coreRoot
 * @param {string} hostRoot
 * @returns {"both" | "base" | "local" | "neither"}
 */
function standardsState(coreRoot, hostRoot) {
	const base = isFile(standardsBase(coreRoot, hostRoot));
	const local = isFile(`${hostRoot}/${LOCAL_REL}`);
	if (base) return local ? "both" : "base";
	return local ? "local" : "neither";
}

/**
 * @param {string} coreRoot
 * @param {string} hostRoot
 * @returns {{ what: string, detail: string } | null}
 */
function missingBase(coreRoot, hostRoot) {
	const base = standardsBase(coreRoot, hostRoot);
	return isFile(base)
		? null
		: {
				what: "standards base absent — Standards axis reviewed without it",
				detail: base,
			};
}

module.exports = {
	BASE_REL,
	LOCAL_REL,
	GLOSSARY_REL,
	missingBase,
	standardsBase,
	standardsGlossary,
	standardsGlossaryLine,
	standardsShown,
	standardsState,
};
