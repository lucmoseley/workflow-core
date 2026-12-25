const os = require("node:os");
const path = require("node:path");
const { trimEndRun } = require("./trim-run.mts");
const { relativeUnder } = require("./is-under.mts");
const { escapeRe } = require("./regex-group.mts");
const { shellQuote } = require("./sh-quote.mts");

const homeDir = () => process.env.HOME || os.homedir();

/**
 * @param {string} p
 * @param {string | null | undefined} home
 * @returns {string | null}
 */
function expandHome(p, home) {
	if (p !== "~" && !p.startsWith("~/")) return p;
	if (!home || !path.isAbsolute(home)) return null;
	return trimEndRun(home, "/") + p.slice(1) || "/";
}

/**
 * @param {string} word
 * @param {string | null | undefined} home
 * @returns {string | null}
 */
function expandTildeWord(word, home) {
	if (!word.startsWith("~")) return word;
	if (word !== "~" && !word.startsWith("~/")) return null;
	return home == null ? null : home + word.slice(1);
}

/**
 * @param {string} word
 * @param {string | null | undefined} home
 * @returns {string | null}
 */
const expandShellHome = (word, home) =>
	expandHome(word.replace(/^\$(HOME|\{HOME\})(?=\/|$)/, "~"), home);

/**
 * @param {string} p
 * @param {string} home
 * @returns {string | null}
 */
const underHome = (p, home) =>
	path.isAbsolute(p) && path.isAbsolute(home) ? relativeUnder(home, p) : null;

/**
 * @param {string} p
 * @param {string} [home]
 * @returns {string}
 */
function foldHome(p, home = homeDir()) {
	const rel = underHome(p, home);
	if (rel === null) return p;
	return rel ? `~/${rel}` : "~";
}

/**
 * @param {string} p
 * @param {string} [home]
 * @returns {string}
 */
function foldHomeWord(p, home = homeDir()) {
	const rel = underHome(p, home);
	if (rel === null) return shellQuote(p);
	return rel ? `~/${shellQuote(rel)}` : "~";
}

/**
 * @param {string} text
 * @param {string} [home]
 * @returns {string}
 */
function foldHomeText(text, home = homeDir()) {
	const root = trimEndRun(home, "/");
	if (!root || !path.isAbsolute(root)) return text;
	return text
		.replace(new RegExp(`'${escapeRe(root)}(?:/([^']*))?'`, "g"), (_, rest) =>
			rest ? `~/${shellQuote(rest)}` : "~",
		)
		.replace(
			new RegExp(`(?<![\\w.~/-])${escapeRe(root)}(?![\\w.-])`, "g"),
			"~",
		);
}

module.exports = {
	homeDir,
	foldHome,
	foldHomeText,
	foldHomeWord,
	expandHome,
	expandShellHome,
	expandTildeWord,
};
