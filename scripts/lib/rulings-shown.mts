import fs from "node:fs";
import { caught } from "./caught.js";
import { MAIN_READER, readCommitReader } from "./commit-reader.mts";
import { dataOrThrow, readText } from "./file-read.js";
import { hostRoot } from "./host-root.js";
import { agentKey, latchPath } from "./kit-context.js";
import { noop } from "./noop.js";
import { digestOf, type Entry } from "./rulings.mts";
import { fromEnv } from "./session-id.js";

const LATCH = "rulings-shown";

export interface RulingList {
	has: (e: Entry) => boolean;
	add: (entries: readonly Entry[]) => void;
}
export interface UsableShown extends RulingList {
	unusable: null;
}
export type Shown = UsableShown | { unusable: string };

const lineOf = (e: Entry) => `${e.id} ${digestOf(e.statement)}`;

function openList(file: string): RulingList {
	const lines = new Set((dataOrThrow(readText(file)) ?? "").split("\n"));
	return {
		has: (e) => lines.has(lineOf(e)),
		add: (entries) => {
			const added = entries.map(lineOf).filter((l) => !lines.has(l));
			fs.appendFileSync(file, added.map((l) => `${l}\n`).join(""));
			for (const l of added) lines.add(l);
		},
	};
}

// workflow-core#8591
export function openPassed(): RulingList {
	const file = process.env.WFC_RULINGS_PASSED;
	return file ? openList(file) : { has: () => false, add: noop };
}

function findFile(): { file: string } | { unusable: string } {
	const session = fromEnv();
	if (!session) return { unusable: "no session id reaches this commit" };
	const reader = readCommitReader(session);
	if ("unknown" in reader) return { unusable: reader.unknown };
	const key = agentKey({
		session_id: session,
		...(reader.agent === MAIN_READER ? {} : { agent_id: reader.agent }),
	});
	if (key === null) return { unusable: "no session id reaches this commit" };
	const host = hostRoot(reader.launchedIn, { env: {} });
	return { file: latchPath(host, LATCH, key) };
}

export function openShown(): Shown {
	try {
		const found = findFile();
		if ("unusable" in found) return found;
		fs.appendFileSync(found.file, "");
		return { unusable: null, ...openList(found.file) };
	} catch (e) {
		return { unusable: caught(e).message };
	}
}
