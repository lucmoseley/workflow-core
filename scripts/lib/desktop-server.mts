import net from "node:net";
import { caught, orFallback } from "./caught.js";
import { asObject } from "./json-shape.mts";
import { noop } from "./noop.js";

interface Runs {
	run: (verb: string, args: Record<string, unknown>) => Promise<unknown>;
}

export function serveHelper(
	helper: Runs,
	socketPath: string,
): Promise<{ close: () => Promise<void> }> {
	let queue: Promise<unknown> = Promise.resolve();
	const server = net.createServer((conn) => {
		let text = "";
		conn.setEncoding("utf8");
		conn.on("error", noop);
		conn.on("data", (d: string) => {
			text += d;
			const at = text.indexOf("\n");
			if (at === -1) return;
			const parsed: unknown = orFallback(
				(): unknown => JSON.parse(text.slice(0, at)),
				null,
			);
			const req = asObject(parsed) ?? {};
			const verb = typeof req.verb === "string" ? req.verb : "";
			const args = asObject(req.args) ?? {};
			const turn = queue.then(() => helper.run(verb, args));
			queue = turn.catch(noop);
			turn.then(
				(reply) => conn.end(`${JSON.stringify(reply)}\n`),
				(e: unknown) =>
					conn.end(
						`${JSON.stringify({ ok: false, verb, failed: caught(e).message })}\n`,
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

export function askHelper(
	socketPath: string,
	request: { verb: string; args: Record<string, unknown> },
): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const conn = net.createConnection(socketPath);
		let text = "";
		conn.setEncoding("utf8");
		conn.on("connect", () => conn.write(`${JSON.stringify(request)}\n`));
		conn.on("data", (d: string) => {
			text += d;
		});
		conn.on("error", reject);
		conn.on("end", () => {
			const parsed: unknown = orFallback(
				(): unknown => JSON.parse(text),
				undefined,
			);
			const reply = asObject(parsed);
			if (reply) resolve(reply);
			else
				reject(
					new Error(
						`the helper's reply was not one JSON object: ${text.slice(0, 200)}`,
					),
				);
		});
	});
}
