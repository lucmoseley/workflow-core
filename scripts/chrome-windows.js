#!/usr/bin/env node
const { scriptPath } = require("./lib/script-path.js");
const { exitWith, parseOrExit, usageRefusal } = require("./lib/cli-args.js");
const { closeSessionWindows, describe } = require("./lib/chrome-windows.js");
const { repoRoot } = require("./lib/hook-block.js");
const { fromEnv } = require("./lib/session-id.js");
const { UUID } = require("./lib/session-uuid.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE = [
	`Usage: node ${scriptPath("chrome-windows.js")} close [--session <uuid>]`,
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
	for (const w of end.closed) writeFd(1, `closed ${describe(w)}\n`);
	for (const w of end.open) writeFd(1, `still open ${describe(w)}\n`);
	if (end.note) writeFd(1, `${end.note}\n`);
	process.exitCode = end.open.length > 0 ? 1 : 0;
}

main();
