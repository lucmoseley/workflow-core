#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { isPrintMode } from "./lib/background-start.js";
import type { OpenTab } from "./lib/chrome-child.js";
import { prefixedFailOpenLogger } from "./lib/fail-open-logger.js";
import { blockStop, RESEND_LINE, repoRoot } from "./lib/hook-block.js";
import { readPayload } from "./lib/hook-message.js";
import { markersDir } from "./lib/marker-root.js";
import { fromPayload } from "./lib/session-id.js";
import type { StopPayload } from "./lib/stop-guard.js";
import { guardDisabled } from "./lib/workflow-core-config.js";

const USED_PREFIX = ".chrome-tools-used-";
const NAGGED_PREFIX = ".chrome-tabs-nagged-";

const logFailOpen = prefixedFailOpenLogger("guard-chrome-tabs");

const usedMarker = (root: string, sid: string) =>
	path.join(markersDir(root), USED_PREFIX + sid);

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
		"Where you leave one open on purpose for the founder to act in, name it in your reply by title and URL, the URL exactly as listed above.",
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
	const unnamed = left.filter((t) => t.url === "" || !message.includes(t.url));
	if (unnamed.length === 0) return;
	blockStop({
		prefix: NAGGED_PREFIX,
		sessionId: sid,
		reason: await buildReason(unnamed),
	});
}

async function main(): Promise<void> {
	const root = repoRoot();
	if (guardDisabled(path.basename(import.meta.filename), { root })) return;
	const payload: StopPayload | null = readPayload();
	const sid = fromPayload(payload);
	if (!payload || !sid) return;
	if (payload.hook_event_name === "PostToolUse") recordChromeUse(root, sid);
	else await judgeStop(root, sid, payload);
}

await main().catch((err: unknown) => logFailOpen("run", err));
