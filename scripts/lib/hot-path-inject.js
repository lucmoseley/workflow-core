const path = require("node:path");
const {
	PROGRAM_SPELLING,
	hotPathSet,
	isHookRegistration,
} = require("./hot-path-set.js");
const { CODE_EXTENSION } = require("./code-file-ext.mts");
const { isTestKind } = require("./test-kind.mts");
const { dataOrThrow } = require("./file-read.js");
const { treeOrHost } = require("./tree-or.js");

const INJECT = { injectRules: ["hot-path-cost"] };

/**
 * @param {string} rel
 * @param {() => string | null} text
 */
function isSpeltAsProgram(rel, text) {
	if (isTestKind(rel) || !PROGRAM_SPELLING.test(rel)) return false;
	return CODE_EXTENSION.test(rel) || (text() ?? "").startsWith("#!");
}

/**
 * @param {string} file
 * @param {import("./core-contract.js").CoreContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(file, ctx) {
	if (ctx.readLatch("hot-path-cost") !== null) return null;
	const tree = treeOrHost(ctx);
	const rel = tree.repoRel(file);
	if (rel === null) return null;
	if (isHookRegistration(rel)) return INJECT;
	const written = () =>
		typeof ctx.input.content === "string"
			? ctx.input.content
			: dataOrThrow(tree.read(rel));
	if (!isSpeltAsProgram(rel, written)) return null;
	const set = hotPathSet(tree.root, {
		read: tree.read,
		isFile: (p) => ctx.isFile(path.join(tree.root, p)),
	});
	return set.includes(rel) ? INJECT : null;
}

module.exports = {
	field: ["file_path", "notebook_path"],
	noun: "write",
	decide,
};
