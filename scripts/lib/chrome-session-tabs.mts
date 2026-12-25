import path from "node:path";
import { createTabTally } from "./chrome-child.js";
import { readLastCloses } from "./chrome-child-store.js";
import { streamRecords } from "./encoding-use.js";
import { markersDir } from "./marker-root.js";
import { resolve } from "./session-transcript.js";

const USED_PREFIX = ".chrome-tools-used-";

export const usedMarker = (root: string, sid: string) =>
	path.join(markersDir(root), USED_PREFIX + sid);

export function readSessionTabs(
	payload: { transcript_path?: unknown },
	sid: string,
) {
	const file = resolve(payload, sid);
	if (!file) return null;
	const tally = createTabTally(readLastCloses().get(sid));
	for (const row of streamRecords(file, "main")) tally.read(row);
	return { left: tally.left(), seen: tally.seen() };
}
