#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { isPrintMode } from "./lib/background-start.js";
import type { OpenTab } from "./lib/chrome-child.js";
import { usedMarker } from "./lib/chrome-used-marker.mts";
import { readText } from "./lib/file-read.js";
import { blockStop, RESEND_LINE } from "./lib/hook-block.js";
import { markersDir } from "./lib/marker-root.js";
import { absoluteScriptPath, scriptPath } from "./lib/script-path.js";
import { onPayloadAsync, type StopPayload } from "./lib/stop-guard.js";

const NAGGED_PREFIX = ".chrome-tabs-nagged-";
const HANDED_PREFIX = ".chrome-tabs-handed-";
const WINDOWS_NAGGED_PREFIX = ".chrome-windows-nagged-";
const URL_ENDS = /^(?:$|[\s)\]>"'`]|[.,;:!?](?:\s|$))/;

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

async function buildReason(unnamed: OpenTab[]): Promise<string> {
	const { isBlankTab, named } = await import("./lib/chrome-child.js");
	const close = `node ${absoluteScriptPath("claude-child.js", process.env)} chrome-close --own`;
	const listed = unnamed.map((t) => `${t.tabId} ${named(t)}`).join(", ");
	if (unnamed.length > 0 && unnamed.every(isBlankTab))
		return [
			`This session's Chrome tab group still holds ${unnamed.length} blank tab(s): ${listed}. Close each with \`tabs_close_mcp\`, then clear the group Chrome may keep of them with \`${close}\`.`,
			RESEND_LINE,
		].join("\n");
	const lines =
		unnamed.length > 0
			? [
					`This session's Chrome tab group still holds ${unnamed.length} tab(s) your reply does not name: ${listed}.`,
					`A session holding the Chrome tools itself leaves nothing in Chrome. Call \`tabs_context_mcp\`, so the command knows the page each tab shows now, then delete the group, every tab in it included, with \`${close}\`.`,
					"Where one tab stays open on purpose for the founder to act in, close the others with `tabs_close_mcp`, never a tab outside your own group, and name it in your reply by title and URL, the URL exactly as listed above; a tab listed with no URL gets one once `tabs_context_mcp` lists it. A tab named once stays passed.",
				]
			: [
					`This session's Chrome tabs are closed, but Chrome keeps a saved "Claude" group of them on the bookmarks bar. Delete it with \`${close}\`.`,
				];
	return [...lines, RESEND_LINE].join("\n");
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
	const { startEntryClock } = await import("./lib/hook-deadline.js");
	startEntryClock("Stop");
	const message = payload.last_assistant_message ?? "";
	const found = readLeftovers({ root, sid, message });
	if (found && "why" in found) {
		const { logError } = await import("./lib/arbiter-core.js");
		logError("guard-chrome-tabs", found.why, "Chrome's windows unjudged", root);
		return;
	}
	if (!found) return;
	const { left, paged, chromeLeft, stranded } = found;
	const isClear = [left, paged, stranded].every((held) => held.length === 0);
	if (isClear && chromeLeft === 0) return;
	const close = `node ${scriptPath("chrome-windows.mts")} close --session ${sid}`;
	const opened = [
		left.length > 0
			? `This session opened ${left.length} Chrome window(s) that are still open: ${left.map(windowLabel).join(", ")}.`
			: `Chrome, which this session started, still runs ${chromeLeft} process(es) with no window open.`,
		`A session closes every Chrome window it opened, and quits Chrome where it started it. Close them with \`${close}\`: it never kills a process, and closes only windows this session opened.`,
		"A Chrome child's blank window is never left open. Where you leave a window showing a page open on purpose for the founder to act in, name it in your reply by its title exactly as listed above; a window named once stays passed.",
	];
	const lines = [
		...(left.length > 0 || chromeLeft > 0 ? opened : []),
		...paged.map(
			(w) =>
				`A Chrome child this session launched opened Chrome window ${windowLabel(w)}, which still shows a page, so no command closes it. Close the page where it is yours, or name the window in your reply by its title exactly as given here; a window named once stays passed.`,
		),
		...stranded.map(
			({ child, window }) =>
				`A Chrome child this session launched ended before it closed its tabs, and ${windowLabel(window)} is still open on its profile. Close its tabs, and the window with them, with \`node ${scriptPath("claude-child.js")} chrome-close --session ${child}\`.`,
		),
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
	const { readSessionTabs } = await import("./lib/chrome-session-tabs.mts");
	const tabs = readSessionTabs(payload, sid);
	if (!tabs || tabs.seen.length + tabs.left.length === 0) return false;
	const { left } = tabs;
	const message = payload.last_assistant_message ?? "";
	const handed = readHanded(root, sid);
	for (const t of left) if (namesUrl(message, t.url)) handed.add(handKey(t));
	writeFileAtomic(handedFile(root, sid), [...handed].join("\n"));
	const unnamed = left.filter((t) => !handed.has(handKey(t)));
	if (left.length > 0 && unnamed.length === 0) return false;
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
