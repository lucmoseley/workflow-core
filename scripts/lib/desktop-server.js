const net = require("node:net");
const { noop } = require("./noop.js");

/**
 * @param {{run: (verb: string, args: Record<string, unknown>) => Promise<unknown>}} helper
 * @param {string} socketPath
 * @returns {Promise<{close: () => Promise<void>}>}
 */
function serveHelper(helper, socketPath) {
	/** @type {Promise<unknown>} */
	let queue = Promise.resolve();
	const server = net.createServer((conn) => {
		let text = "";
		conn.setEncoding("utf8");
		conn.on("error", noop);
		conn.on("data", (d) => {
			text += d;
			const at = text.indexOf("\n");
			if (at === -1) return;
			/** @type {{verb?: unknown, args?: unknown}} */
			let req = {};
			try {
				req = JSON.parse(text.slice(0, at));
			} catch {
				req = {};
			}
			const verb = typeof req.verb === "string" ? req.verb : "";
			const args =
				req.args && typeof req.args === "object"
					? /** @type {Record<string, unknown>} */ (req.args)
					: {};
			const turn = queue.then(() => helper.run(verb, args));
			queue = turn.catch(noop);
			turn.then(
				(reply) => conn.end(`${JSON.stringify(reply)}\n`),
				(e) =>
					conn.end(
						`${JSON.stringify({ ok: false, verb, failed: String(e) })}\n`,
					),
			);
		});
	});
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () =>
			resolve({
				close: () =>
					new Promise((done) => {
						server.close(() => done());
					}),
			}),
		);
	});
}

/**
 * @param {string} socketPath
 * @param {{verb: string, args: Record<string, unknown>}} request
 * @returns {Promise<Record<string, unknown>>}
 */
function askHelper(socketPath, request) {
	return new Promise((resolve, reject) => {
		const conn = net.createConnection(socketPath);
		let text = "";
		conn.setEncoding("utf8");
		conn.on("connect", () => conn.write(`${JSON.stringify(request)}\n`));
		conn.on("data", (d) => {
			text += d;
		});
		conn.on("error", reject);
		conn.on("end", () => {
			try {
				resolve(JSON.parse(text));
			} catch {
				reject(
					new Error(`the helper's reply was not JSON: ${text.slice(0, 200)}`),
				);
			}
		});
	});
}

module.exports = { askHelper, serveHelper };
