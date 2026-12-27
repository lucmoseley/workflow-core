import fs from "node:fs";
import path from "node:path";
import { stateDirFor } from "./arbiter-core.js";
import { caught } from "./caught.js";
import { now } from "./clock.js";
import { readText } from "./file-read.js";
import { hostRoot } from "./host-root.js";
import { parseJsonl } from "./jsonl.js";
import { fromEnv } from "./session-id.js";

type Row = Record<string, unknown>;

export interface ShadowLog {
	file: string;
	keysOf: (row: Row) => string[];
	say: (why: string) => void;
}

export function appendShadowRows(
	root: string,
	{ file: name, keysOf, say }: ShadowLog,
	buildUnseen: (seen: ReadonlySet<string>) => Row[],
): void {
	try {
		const host = hostRoot(root);
		const file = path.join(stateDirFor(host), name);
		const had = readText(file);
		const logged = had.state === "read" ? parseJsonl(had.data).rows : [];
		const rows = buildUnseen(new Set(logged.flatMap(keysOf)));
		if (rows.length === 0) return;
		const stamp = {
			repo: path.basename(host),
			session: fromEnv(),
			at: new Date(now()).toISOString(),
		};
		const lines = rows.map(
			(row) => `${JSON.stringify({ ...row, ...stamp })}\n`,
		);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, lines.join(""));
	} catch (e) {
		say(`shadow row not written (${caught(e).message}).`);
	}
}
