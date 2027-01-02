const { listDescendants } = require("./list-descendants.mts");

/**
 * @param {string} pid
 * @param {{ children: Map<string, string[]>, stopPids: Set<string>, pssKbOf: (pid: string) => number | null }} tree
 * @param {string[]} reached
 */
function descendantsPssKb(pid, { children, stopPids, pssKbOf }, reached) {
	let kb = 0;
	for (const d of listDescendants(pid, children, stopPids)) {
		reached.push(d);
		kb += pssKbOf(d) ?? 0;
	}
	return kb;
}

module.exports = { descendantsPssKb };
