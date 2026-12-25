import { caught } from "./caught.js";
import { profileApp } from "./chrome-child-windows.mts";
import { readChromeProfiles } from "./chrome-profile.mts";
import {
	isWindow,
	type OpenedWindow,
	recordOpened,
	runChromeScript,
} from "./chrome-windows.mts";
import { asObject } from "./json-shape.mts";
import { sessionRoot } from "./session-root.mts";
import { CHROME_EXE, toWin } from "./windows-host.js";

// guess: a window took over 15 s on a paging machine at load 32, fourfold, workflow-core#8524
const OPEN_WAIT_MS = 60_000;

export interface OpenedPage {
	window: OpenedWindow;
	startedChrome: boolean;
}

function refusalFor(url: string, profile: string) {
	if (!/^(?:https?|file):\/\/\S/.test(url) || !URL.canParse(url))
		return "the address is not an http, https or file URL";
	const read = readChromeProfiles();
	if ("why" in read) return `the profile cannot be checked: ${read.why}`;
	if (Object.hasOwn(read.profiles, profile)) return null;
	return `'${profile}' is not a Chrome profile directory; they are ${Object.keys(read.profiles).join(", ") || "none"}`;
}

export function openInChrome({
	url,
	profile,
	sid,
}: {
	url: string;
	profile: string;
	sid: string | null;
}): OpenedPage | { why: string } {
	const refusal = refusalFor(url, profile);
	if (refusal) return { why: refusal };
	let reply: Record<string, unknown> | null;
	try {
		reply = asObject(
			JSON.parse(
				runChromeScript(
					[
						"open",
						"-Exe",
						toWin(CHROME_EXE),
						"-ProfileDirectory",
						profile,
						"-App",
						profileApp(profile),
						"-Url",
						new URL(url).href,
						"-WaitMs",
						String(OPEN_WAIT_MS),
					],
					OPEN_WAIT_MS,
				),
			),
		);
	} catch (e) {
		return {
			why: `Chrome's window was not seen, so a page may be open unrecorded (${caught(e).message})`,
		};
	}
	const opened = reply?.opened;
	if (!isWindow(opened))
		return {
			why: reply?.exit
				? `Chrome exited ${reply.exit} and opened no window`
				: `no window opened in ${OPEN_WAIT_MS / 1000} s, and one that opens later is not recorded`,
		};
	const page = {
		window: { hwnd: opened.hwnd, title: opened.title, profile },
		startedChrome: reply?.wasRunning === false,
	};
	if (sid) recordOpened({ root: sessionRoot(sid), sid, ...page });
	return page;
}
