#!/usr/bin/env node
import { closeSessionWindows, windowLabel } from "./lib/chrome-windows.mts";
import { exitWith, parseOrExit, usageRefusal } from "./lib/cli-args.js";
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { sessionRoot } from "./lib/session-root.mts";
import { UUID } from "./lib/session-uuid.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = [
	`Usage: node ${scriptPath("chrome-windows.mts")} close [--window <number>] [--session <uuid>]`,
	"Closes each Chrome window the session opened, or the one --window names, and waits for Chrome to quit where the session started it. --session defaults to this session.",
].join("\n");

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		commands: {
			close: {
				usage: USAGE,
				flags: { "--session": "value", "--window": "value" },
			},
		},
	});
	const given = flags["--session"] ?? fromEnv();
	if (typeof given !== "string" || !UUID.test(given))
		return exitWith(
			usageRefusal(
				USAGE,
				"--session is a session id, and none is in CLAUDE_CODE_SESSION_ID.",
			),
		);
	const only = flags["--window"];
	if (only !== undefined && !/^\d+$/.test(String(only)))
		return exitWith(
			usageRefusal(USAGE, "--window is the number open-in-chrome.mts printed."),
		);
	const end = closeSessionWindows({
		root: sessionRoot(given),
		sid: given,
		...(only === undefined ? {} : { only: Number(only) }),
	});
	if ("why" in end) {
		writeFd(2, `chrome-windows: ${end.why}.\n`);
		process.exitCode = 1;
		return;
	}
	for (const w of end.closed) writeFd(1, `closed ${windowLabel(w)}\n`);
	for (const w of end.open) writeFd(1, `still open ${windowLabel(w)}\n`);
	for (const line of end.notes) writeFd(1, `${line}\n`);
	process.exitCode = end.open.length > 0 ? 1 : 0;
}

main();
