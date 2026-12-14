#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { isPrintMode } from "./lib/background-start.js";
import type { OpenTab } from "./lib/chrome-child.js";
import { readText } from "./lib/file-read.js";
import { blockStop, RESEND_LINE } from "./lib/hook-block.js";
import { markersDir } from "./lib/marker-root.js";
import { onPayloadAsync, type StopPayload } from "./lib/stop-guard.js";

const USED_PREFIX = ".chrome-tools-used-";
const NAGGED_PREFIX = ".chrome-tabs-nagged-";
const HANDED_PREFIX = ".chrome-tabs-handed-";
const URL_ENDS = /^(?:$|[\s)\]>"'`]|[.,;:!?](?:\s|$))/;

const usedMarker = (root: string, sid: string) =>
	path.join(markersDir(root), USED_PREFIX + sid);

const handedFile = (root: string, sid: string) =>
	path.join(markersDir(root), HANDED_PREFIX + sid);

const handKey = (t: OpenTab) => `${t.tabId} ${t.url}`;

function readHanded(root: string, sid: string): Set<string> {
	const read = readText(handedFile(root, sid));
	if (read.state === "unreadable") throw read.error;
	return new Set(read.state === "read" ? read.data.split("\n") : []);
}

function namesUrl(message: string, url: string): boolean {
	if (url === "") return false;
	for (
		let at = message.indexOf(url);
		at !== -1;
		at = message.indexOf(url, at + 1)
	)
		if (URL_ENDS.test(message.slice(at + url.length))) return true;
	return false;
}

async function readTabsLeft(
	payload: StopPayload,
	sid: string,
): Promise<OpenTab[] | null> {
	const { resolve } = await import("./lib/session-transcript.js");
	const { streamRecords } = await import("./lib/encoding-use.js");
	const { createTabTally } = await import("./lib/chrome-child.js");
	const file = resolve(payload, sid);
	if (!file) return null;
	const tally = createTabTally({ missingIsEmpty: true });
	for (const row of streamRecords(file, "main")) tally.read(row);
	return tally.left();
}

async function buildReason(unnamed: OpenTab[]): Promise<string> {
	const { named } = await import("./lib/chrome-child.js");
	return [
		`This session's Chrome tab group still holds ${unnamed.length} tab(s) your reply does not name: ${unnamed.map((t) => `${t.tabId} ${named(t)}`).join(", ")}.`,
		"A session holding the Chrome tools itself closes every tab it opened, the one `tabs_context_mcp` made included, until its group is gone (browser-ladder skill §Safety). Close each with `tabs_close_mcp`, and never a tab outside your own group.",
		"Where you leave one open on purpose for the founder to act in, name it in your reply by title and URL, the URL exactly as listed above; a tab listed with no URL gets one once `tabs_context_mcp` lists it. A tab named once stays passed.",
		RESEND_LINE,
	].join("\n");
}

function recordChromeUse(root: string, sid: string): void {
	if (!isPrintMode(process.env)) writeFileAtomic(usedMarker(root, sid), "");
}

async function judgeStop(
	root: string,
	sid: string,
	payload: StopPayload,
): Promise<void> {
	if (!fs.existsSync(usedMarker(root, sid))) return;
	const left = await readTabsLeft(payload, sid);
	if (!left || left.length === 0) return;
	const message = payload.last_assistant_message ?? "";
	const handed = readHanded(root, sid);
	for (const t of left) if (namesUrl(message, t.url)) handed.add(handKey(t));
	writeFileAtomic(handedFile(root, sid), [...handed].join("\n"));
	const unnamed = left.filter((t) => !handed.has(handKey(t)));
	if (unnamed.length === 0) return;
	blockStop({
		prefix: NAGGED_PREFIX,
		sessionId: sid,
		reason: await buildReason(unnamed),
	});
}

await onPayloadAsync({
	review: async ({ sessionId, payload, root }) => {
		if (payload.hook_event_name === "PostToolUse")
			recordChromeUse(root, sessionId);
		else await judgeStop(root, sessionId, payload);
	},
});
