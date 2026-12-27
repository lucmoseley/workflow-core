import { createTabTally } from "./chrome-child.js";
import { readLastCloses } from "./chrome-child-store.js";
import { streamRecords } from "./encoding-use.js";
import { resolve } from "./session-transcript.js";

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
