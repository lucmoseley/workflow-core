#!/usr/bin/env node
import { exitWith, parseOrExit, usageRefusal } from "./lib/cli-args.js";
import { openInChrome } from "./lib/open-in-chrome.mts";
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { UUID } from "./lib/session-uuid.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = [
	`Usage: node ${scriptPath("open-in-chrome.mts")} --profile <directory> <url>`,
	"Opens the page in a Chrome window of its own on the founder's desktop and records it as this session's, which closes it once its use ends.",
].join("\n");

function main() {
	const { flags, positionals } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: { "--profile": "value" },
		min: 1,
		max: 1,
	});
	const [url] = positionals;
	const profile = flags["--profile"];
	if (typeof profile !== "string" || url === undefined)
		return exitWith(usageRefusal(USAGE, "--profile is required"));
	const sid = fromEnv();
	if (sid === null || !UUID.test(sid))
		return exitWith(
			usageRefusal(
				USAGE,
				"CLAUDE_CODE_SESSION_ID holds no session to record the window on",
			),
		);
	const page = openInChrome({ url, profile, sid });
	if ("why" in page) {
		writeFd(2, `open-in-chrome: ${page.why}.\n`);
		process.exitCode = 1;
		return;
	}
	const { hwnd } = page.window;
	writeFd(
		1,
		`opened window ${hwnd} in ${profile}\nclose it as soon as its use ends: node ${scriptPath("chrome-windows.mts")} close --window ${hwnd}\n`,
	);
}

main();
