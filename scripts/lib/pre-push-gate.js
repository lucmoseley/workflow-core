const { readFdAll } = require("./read-fd.js");
const { readTopLevel } = require("./git-tree.js");
const { caught, ignoreFailure } = require("./caught.js");
const { writeFd } = require("./write-fd.js");

const REFUSE = 2;

/** @param {unknown} e */
function exitRefusedOnCrash(e) {
	writeFd(2, `${(e instanceof Error && e.stack) || String(e)}\n`);
	process.exit(REFUSE);
}

/**
 * workflow-core#6812
 * @param {string} text
 * @returns {number}
 */
function refuse(text) {
	if (!process.listeners("uncaughtException").includes(exitRefusedOnCrash))
		process.on("uncaughtException", exitRefusedOnCrash);
	ignoreFailure(() => writeFd(2, text));
	return REFUSE;
}

/**
 * @param {string} gate
 * @param {string} unjudged
 * @returns {(why: string) => void}
 */
const buildUnchecked = (gate, unjudged) => (why) =>
	writeFd(2, `${gate}: ${why} — ${unjudged} not checked.\n`);

/**
 * @param {(why: string) => void} unchecked
 * @param {(stdin: string, tree: string) => number} judge
 * @returns {number}
 */
function runPrePushGate(unchecked, judge) {
	const tree = readTopLevel(process.cwd());
	if (tree === null) {
		unchecked("could not find the pushing tree");
		return 0;
	}
	let stdin = "";
	try {
		stdin = readFdAll(0).toString("utf8");
	} catch (e) {
		unchecked(`could not read the pushed refs (${caught(e).message})`);
		return 0;
	}
	return judge(stdin, tree);
}

module.exports = {
	buildUnchecked,
	REFUSE,
	refuse,
	runPrePushGate,
};
