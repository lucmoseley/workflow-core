const { fenceRun, isFenceClose } = require("./markdown-fence.mts");

/** @typedef {{text: string, opening: string}} Paste */

/**
 * @param {string} body
 * @returns {Paste | null}
 */
function asPaste(body) {
	const lead = body.match(/^\s*!/);
	if (!lead) return null;
	const text = body.slice(lead[0].length);
	return { text, opening: `!${text.trim().split("\n")[0]}` };
}

/**
 * @param {string} message
 * @returns {string[]}
 */
function readCodeBodies(message) {
	const { bodies, prose } = fencedBodies(message);
	return [...bodies, ...spanBodies(prose)];
}

/**
 * @param {string} message
 * @returns {Paste[]}
 */
const parsePastes = (message) =>
	readCodeBodies(message).flatMap((body) => asPaste(body) ?? []);

/**
 * @param {string} message
 * @returns {{bodies: string[], prose: string}}
 */
function fencedBodies(message) {
	/** @type {string[]} */
	const bodies = [];
	const rest = [];
	/** @type {{fence: string, body: string[]} | null} */
	let block = null;
	/** @param {{fence: string, body: string[]}} b */
	const shut = (b) => {
		bodies.push(b.body.join("\n"));
		rest.push("");
	};
	for (const line of message.split("\n")) {
		if (block) {
			if (isFenceClose(block.fence, line)) {
				shut(block);
				block = null;
			} else block.body.push(line);
			continue;
		}
		const open = fenceRun(line);
		if (open) block = { fence: open, body: [] };
		else rest.push(line);
	}
	if (block) shut(block);
	return { bodies, prose: rest.join("\n") };
}

/**
 * @param {string} prose
 * @returns {string[]}
 */
function spanBodies(prose) {
	/** @type {string[]} */
	const out = [];
	const run = /`+/g;
	for (let m = run.exec(prose); m; m = run.exec(prose)) {
		const ticks = m[0];
		const start = m.index + ticks.length;
		const closer = new RegExp(`(?<!\`)${ticks}(?!\`)`, "g");
		closer.lastIndex = start;
		const end = closer.exec(prose);
		if (!end) continue;
		let body = prose.slice(start, end.index).replace(/\n/g, " ");
		if (/^ +[^ ].* $/s.test(body)) body = body.slice(1, -1);
		out.push(body);
		run.lastIndex = end.index + ticks.length;
	}
	return out;
}

module.exports = { parsePastes, readCodeBodies };
