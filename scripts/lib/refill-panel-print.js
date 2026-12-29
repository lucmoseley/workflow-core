const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { childFailure } = require("./child-failure.js");
const { runTickChild } = require("./child-spawn.js");
const { procRoot } = require("./proc-root.mts");
const { readProcTable } = require("./proc-table.js");
const { buildScreenLines } = require("./screen-lines.js");
const { noop } = require("./noop.js");
const {
	buildFrame,
	countUnscrolledHeight,
	createPanel,
} = require("./refill-panel.js");

const PANEL_SCRIPT = "refill-panel.js";

/**
 * @typedef {{pid: number, tty: string, rows: number, columns: number}} PanelSize
 * @typedef {{pid: number, why: string}} UnsizedPanel
 */

/**
 * @param {{root?: string, readSize?: (tty: string) => string}} [deps]
 * @returns {{sizes: PanelSize[], unsized: UnsizedPanel[]}}
 */
function findPanelSizes({
	root = procRoot(),
	readSize = (tty) => {
		const r = runTickChild("stty", ["-F", tty, "size"]);
		const failed = childFailure(r);
		if (failed) throw new Error(failed);
		return r.stdout;
	},
} = {}) {
	/** @type {PanelSize[]} */
	const sizes = [];
	/** @type {UnsizedPanel[]} */
	const unsized = [];
	for (const { pid, argv } of readProcTable(root)?.procs.values() ?? []) {
		const [, script, ...rest] = argv;
		if (path.basename(script ?? "") !== PANEL_SCRIPT) continue;
		if (rest.includes("--print")) continue;
		try {
			const tty = fs.readlinkSync(path.join(root, String(pid), "fd", "1"));
			const [rows, columns] = readSize(tty).trim().split(/\s+/).map(Number);
			if (rows && columns) sizes.push({ pid, tty, rows, columns });
			else unsized.push({ pid, why: `${tty} reads no size` });
		} catch (err) {
			unsized.push({ pid, why: caught(err).message.split("\n")[0] ?? "" });
		}
	}
	return { sizes: sizes.sort((a, b) => a.pid - b.pid), unsized };
}

/**
 * @param {{columns: number, rows: number|null, pid?: number, tty?: string}[]} sizes
 * @param {{run: import("./refill-panel.js").Runner,
 *   runBurn: import("./refill-panel.js").Runner, now: () => number}} deps
 * @returns {Promise<{text: string, readError: string|null}>}
 */
async function buildScreensText(sizes, { run, runBurn, now }) {
	let columns = 0;
	let shownRows = Number.POSITIVE_INFINITY;
	const panel = createPanel({
		run,
		runBurn,
		now,
		resolveTopic: async () => {
			throw new Error("a print resolves no topic");
		},
		returnFocus: async () => ({ code: 0, stdout: "", stderr: "" }),
		height: () => shownRows,
		columns: () => columns,
		onChange: noop,
	});
	await panel.refreshStatus();
	const screens = sizes.map((size) => {
		columns = size.columns;
		shownRows = size.rows ?? Number.POSITIVE_INFINITY;
		const rows = panel.buildViewRows();
		const height = size.rows ?? countUnscrolledHeight(rows.length);
		const lines = buildScreenLines(buildFrame(rows, columns, height), height);
		const heading =
			sizes.length > 1
				? [`── panel ${size.pid} on ${size.tty}, ${size.rows}×${columns} ──`]
				: [];
		return [...heading, ...lines].join("\n");
	});
	return { text: `${screens.join("\n\n")}\n`, readError: panel.view.readError };
}

module.exports = { buildScreensText, findPanelSizes };
