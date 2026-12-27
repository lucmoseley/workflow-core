#!/usr/bin/env node
// workflow-core#7728
import path from "node:path";
import { prefixedFailOpenLogger } from "./lib/fail-open-logger.js";
import { readText } from "./lib/file-read.js";
import { isFounderTyping } from "./lib/founder-typing.js";
import { readPayload, transcriptPath } from "./lib/hook-message.js";
import { hostRoot } from "./lib/host-root.js";
import {
	addDebt,
	lastReply,
	pointerDebt,
	readOwed,
	roundDebt,
} from "./lib/rulings-owed.mts";
import { fromPayload } from "./lib/session-id.js";
import { guardDisabled } from "./lib/workflow-core-config.js";

const logFailOpen = prefixedFailOpenLogger("mark-ruling-owed");

function main(): void {
	if (guardDisabled(path.basename(import.meta.filename), { root: hostRoot() }))
		return;
	const payload = readPayload();
	if (!isFounderTyping(payload)) return;
	const sid = fromPayload(payload);
	if (!sid) return;
	const transcript = readText(transcriptPath(payload, sid));
	if (transcript.state === "unreadable")
		logFailOpen("transcript unreadable", new Error(transcript.message));
	if (transcript.state !== "read") return;
	const reply = lastReply(transcript.data);
	const debt =
		roundDebt(reply) ?? pointerDebt(reply, readOwed(sid), transcript.data);
	if (debt) addDebt(sid, debt);
}

if (import.meta.main) {
	try {
		main();
	} catch (err) {
		logFailOpen("crashed", err);
	}
}
