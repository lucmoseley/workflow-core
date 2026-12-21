import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PICK_NEXT_TIMEOUT_MS, spawnOrThrow } from "./child-spawn.js";
import { implementTickets, type Ticket } from "./duet-dispatch.mts";
import { readText } from "./file-read.js";

export function frontierTickets(
	root: string,
	spawn: typeof spawnOrThrow = spawnOrThrow,
): Ticket[] {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duet-pick-"));
	try {
		const out = spawn(
			process.env.WFC_NODE || process.execPath,
			[
				path.join(import.meta.dirname, "..", "pick-next.js"),
				"--json",
				"--no-log",
				"--no-prewarm",
				"--dump-bodies",
				dir,
			],
			{ cwd: root, timeout: PICK_NEXT_TIMEOUT_MS },
		);
		return implementTickets(JSON.parse(out), (n) => {
			const body = readText(path.join(dir, `${n}.md`));
			if (body.state !== "read")
				throw new Error(`pick-next.js dumped no readable body for #${n}`);
			return body.data;
		});
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}
