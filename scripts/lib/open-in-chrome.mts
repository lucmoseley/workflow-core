import { readChromeProfiles } from "./chrome-profile.mts";
import {
	launchChromeWindow,
	type OpenedWindow,
	recordOpened,
} from "./chrome-windows.mts";
import { sessionRoot } from "./session-root.mts";
import { CHROME_EXE } from "./windows-host.js";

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
	const launched = launchChromeWindow("open", {
		exe: CHROME_EXE,
		profile,
		url: new URL(url).href,
	});
	if ("why" in launched) return launched;
	const { window, startedChrome } = launched;
	if (window === null) return { why: "Chrome opened no window" };
	const page = { window: { ...window, profile }, startedChrome };
	if (sid) recordOpened({ root: sessionRoot(sid), sid, ...page });
	return page;
}
