const { caught } = require("./caught.js");
const { lookup } = require("./pass-store.js");
const { repoRoot } = require("./test-pass-marker.js");
const { selectTouched } = require("./touched-tests.js");
const { scriptPath } = require("./script-path.js");
const { readDeclaredCommand } = require("./workflow-core-config.js");

/**
 * @typedef {{ files: [], touched: number, notice: string|null }
 *   | { files: string[], touched: number, notice: string|null, command: string }
 *   | { why: string }} Coverage
 */

/**
 * @param {string} dir
 * @param {{ select?: (dir: string) => { files: string[] },
 *   look?: typeof lookup, storeRoot?: string|null,
 *   readTestCommand?: (dir: string) => string|null }} [seams]
 * @returns {Coverage}
 */
function readUncovered(
	dir,
	{
		select = selectTouched,
		look = lookup,
		storeRoot = repoRoot(dir) || null,
		readTestCommand = (root) => readDeclaredCommand("test", { root }),
	} = {},
) {
	let files;
	try {
		({ files } = select(dir));
	} catch (err) {
		return { why: caught(err).message.trim() };
	}
	if (files.length === 0) return { files: [], touched: 0, notice: null };
	const found = look(files, { root: dir, storeRoot });
	if (found.refused.length > 0)
		return {
			why: `${found.refused.join(", ")} carr${found.refused.length === 1 ? "ies" : "y"} an \`uncached:\` pragma naming no reason, which the pass store refuses`,
		};
	if (found.run.length === 0)
		return { files: [], touched: files.length, notice: found.notice };
	return {
		files: found.run,
		touched: files.length,
		notice: found.notice,
		command: readTestCommand(dir) ?? `node ${scriptPath("run-vitest.js")}`,
	};
}

/**
 * @param {Coverage} c
 * @returns {string|null}
 */
function buildCoverageWarning(c) {
	if ("why" in c)
		return `warning: which touched tests a local pass covers could not be read (${c.why}), so any of them may first run in the lander (workflow-core#5016)`;
	if (!("command" in c)) return null;
	return [
		`warning: no local pass covers ${c.files.length} of the ${c.touched} test file${c.touched === 1 ? "" : "s"} your work touches, so the lander runs ${c.files.length === 1 ? "it" : "them"} first, and a red there costs a lander run and a drop (workflow-core#5016):`,
		...c.files.map((f) => `  ${f}`),
		...(c.notice ? [c.notice] : []),
		`Run them with \`${c.command}\`. The push stands: the lander still runs the full suite.`,
	].join("\n");
}

module.exports = { buildCoverageWarning, readUncovered };
