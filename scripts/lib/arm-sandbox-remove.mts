import fs from "node:fs";
import path from "node:path";
import { caught } from "./caught.js";
import { asObject } from "./json-shape.mts";

export function killNeighbour(root: string) {
	const p = path.join(root, "task.json");
	if (!fs.existsSync(p)) return;
	const raw: unknown = JSON.parse(fs.readFileSync(p, "utf8"));
	const pid = asObject(asObject(raw)?.neighbour)?.pid;
	if (typeof pid !== "number" || !pid) return;
	try {
		process.kill(pid);
	} catch (e) {
		if (caught(e).code !== "ESRCH") throw e;
	}
}

export function removeSandbox(root: string) {
	killNeighbour(root);
	fs.rmSync(root, { recursive: true, force: true });
}
