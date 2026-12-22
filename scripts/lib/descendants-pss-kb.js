/**
 * @param {string} pid
 * @param {Map<string, string[]>} children
 * @param {Set<string>} [stopPids]
 * @returns {string[]}
 */
function listDescendants(pid, children, stopPids = new Set()) {
	/** @type {string[]} */
	const found = [];
	const queue = [...(children.get(pid) ?? [])];
	for (let d = queue.shift(); d !== undefined; d = queue.shift()) {
		if (stopPids.has(d)) continue;
		found.push(d);
		queue.push(...(children.get(d) ?? []));
	}
	return found;
}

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

module.exports = { descendantsPssKb, listDescendants };
