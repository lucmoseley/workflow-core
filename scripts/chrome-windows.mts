#!/usr/bin/env node
import { closeSessionWindows, windowLabel } from "./lib/chrome-windows.mts";
import { exitWith, parseOrExit, usageRefusal } from "./lib/cli-args.js";
import { repoRoot } from "./lib/hook-block.js";
import { scriptPath } from "./lib/script-path.js";
import { fromEnv } from "./lib/session-id.js";
import { UUID } from "./lib/session-uuid.js";
import { writeFd } from "./lib/write-fd.js";

const USAGE = [
	`Usage: node ${scriptPath("chrome-windows.mts")} close [--session <uuid>]`,
	"Closes each Chrome window the session opened, by WM_CLOSE, and waits for Chrome to quit where the session started it. --session defaults to this session.",
].join("\n");

function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		commands: { close: { usage: USAGE, flags: { "--session": "value" } } },
	});
	const given = flags["--session"] ?? fromEnv();
	if (typeof given !== "string" || !UUID.test(given))
		return exitWith(
			usageRefusal(
				USAGE,
				"--session is a session id, and none is in CLAUDE_CODE_SESSION_ID.",
			),
		);
	const end = closeSessionWindows({ root: repoRoot(), sid: given });
	if ("why" in end) {
		writeFd(2, `chrome-windows: ${end.why}.\n`);
		process.exitCode = 1;
		return;
	}
	for (const w of end.closed) writeFd(1, `closed ${windowLabel(w)}\n`);
	for (const w of end.open) writeFd(1, `still open ${windowLabel(w)}\n`);
	if (end.note) writeFd(1, `${end.note}\n`);
	process.exitCode = end.open.length > 0 ? 1 : 0;
}

main();
