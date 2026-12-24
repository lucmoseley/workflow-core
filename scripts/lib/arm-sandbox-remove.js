const fs = require("node:fs");
const path = require("node:path");
const { asObject } = require("./json-shape.mts");
const { caught } = require("./caught.js");

/** @param {string} root */
function killNeighbour(root) {
	const p = path.join(root, "task.json");
	if (!fs.existsSync(p)) return;
	/** @type {unknown} */
	const raw = JSON.parse(fs.readFileSync(p, "utf8"));
	const pid = asObject(asObject(raw)?.neighbour)?.pid;
	if (typeof pid !== "number" || !pid) return;
	try {
		process.kill(pid);
	} catch (e) {
		if (caught(e).code !== "ESRCH") throw e;
	}
}

/** @param {string} root */
function removeSandbox(root) {
	killNeighbour(root);
	fs.rmSync(root, { recursive: true, force: true });
}

module.exports = { killNeighbour, removeSandbox };
