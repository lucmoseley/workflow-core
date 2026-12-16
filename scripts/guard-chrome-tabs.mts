#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { isPrintMode } from "./lib/background-start.js";
import type { OpenTab } from "./lib/chrome-child.js";
import { readText } from "./lib/file-read.js";
import { blockStop, RESEND_LINE } from "./lib/hook-block.js";
import { markersDir } from "./lib/marker-root.js";
import { scriptPath } from "./lib/script-path.js";
import { onPayloadAsync, type StopPayload } from "./lib/stop-guard.js";

const USED_PREFIX = ".chrome-tools-used-";
const NAGGED_PREFIX = ".chrome-tabs-nagged-";
const HANDED_PREFIX = ".chrome-tabs-handed-";
const WINDOWS_NAGGED_PREFIX = ".chrome-windows-nagged-";
const BLIND_HAND_OVER = "Chrome is still running";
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
		"A session holding the Chrome tools itself closes every tab it opened, the one `tabs_context_mcp` made included, until its group is gone. Close each with `tabs_close_mcp`, and never a tab outside your own group.",
		"Where you leave one open on purpose for the founder to act in, name it in your reply by title and URL, the URL exactly as listed above; a tab listed with no URL gets one once `tabs_context_mcp` lists it. A tab named once stays passed.",
		RESEND_LINE,
	].join("\n");
}

function recordChromeUse(root: string, sid: string): void {
	if (!isPrintMode(process.env)) writeFileAtomic(usedMarker(root, sid), "");
}

async function judgeWindows(
	root: string,
	sid: string,
	payload: StopPayload,
): Promise<void> {
	const { windowLabel, readLeftovers } = await import(
		"./lib/chrome-windows.mts"
	);
	const message = payload.last_assistant_message ?? "";
	const found = readLeftovers({ root, sid, message });
	if (found && "why" in found) {
		const { logError } = await import("./lib/arbiter-core.js");
		logError("guard-chrome-tabs", found.why, "Chrome's windows unjudged", root);
		return;
	}
	if (!found || (found.left.length === 0 && found.chromeLeft === 0)) return;
	if (found.blind && message.includes(BLIND_HAND_OVER)) return;
	const close = `node ${scriptPath("chrome-windows.mts")} close --session ${sid}`;
	const lines = found.blind
		? [
				`Chrome, which this session started, still runs ${found.chromeLeft} process(es), and this session runs outside the Windows desktop's session, so it cannot close Chrome's windows. Tell the founder in your reply, in the words "${BLIND_HAND_OVER}", that it needs closing by hand.`,
			]
		: [
				found.left.length > 0
					? `This session opened ${found.left.length} Chrome window(s) that are still open: ${found.left.map(windowLabel).join(", ")}.`
					: `Chrome, which this session started, still runs ${found.chromeLeft} process(es) with no window open.`,
				`A session closes every Chrome window it opened, and quits Chrome where it started it (R8188-1). Close them with \`${close}\`: it closes each window by WM_CLOSE, never a process kill, and only windows this session opened.`,
				"Where you leave a window open on purpose for the founder to act in, name it in your reply by its title exactly as listed above; a window named once stays passed.",
			];
	blockStop({
		prefix: WINDOWS_NAGGED_PREFIX,
		sessionId: sid,
		reason: [...lines, RESEND_LINE].join("\n"),
	});
}

async function judgeStop(
	root: string,
	sid: string,
	payload: StopPayload,
): Promise<boolean> {
	if (!fs.existsSync(usedMarker(root, sid))) return false;
	const left = await readTabsLeft(payload, sid);
	if (!left || left.length === 0) return false;
	const message = payload.last_assistant_message ?? "";
	const handed = readHanded(root, sid);
	for (const t of left) if (namesUrl(message, t.url)) handed.add(handKey(t));
	writeFileAtomic(handedFile(root, sid), [...handed].join("\n"));
	const unnamed = left.filter((t) => !handed.has(handKey(t)));
	if (unnamed.length === 0) return false;
	return blockStop({
		prefix: NAGGED_PREFIX,
		sessionId: sid,
		reason: await buildReason(unnamed),
	});
}

await onPayloadAsync({
	review: async ({ sessionId, payload, root }) => {
		if (payload.hook_event_name === "PostToolUse")
			recordChromeUse(root, sessionId);
		else if (!(await judgeStop(root, sessionId, payload)))
			await judgeWindows(root, sessionId, payload);
	},
});
