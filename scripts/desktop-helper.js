#!/usr/bin/env node
const { scriptPath } = require("./lib/script-path.js");
const { caught } = require("./lib/caught.js");
const { parseOrExit } = require("./lib/cli-args.js");
const { startExecutor } = require("./lib/desktop-executor.js");
const { CHILD_VERBS, createHelper } = require("./lib/desktop-helper.js");
const { askHelper } = require("./lib/desktop-server.js");
const { writeFd } = require("./lib/write-fd.js");

const ME = `node ${scriptPath("desktop-helper.js")}`;
const USAGE = [
	`usage: ${ME} apps [--match <text>]`,
	`       ${ME} launch --app-id <AppID>`,
	`       ${ME} wait (--process <name.exe> | --app-id <AppID>) [--timeout-ms <n>]`,
	`       ${ME} focus --hwnd <n>`,
	"inside the desktop child only:",
	`       ${ME} tree --hwnd <n> [--depth <n>] [--max <n>]`,
	`       ${ME} act --hwnd <n> --path <p> --pattern <Invoke|Toggle|SelectionItem|SetValue|ExpandCollapse> [--value <v>]`,
	`       ${ME} click --hwnd <n> --path <p> [--right]`,
	`       ${ME} type --hwnd <n> --text <text>`,
	`       ${ME} key --hwnd <n> --key <ctrl+s>`,
	`       ${ME} screenshot --hwnd <n>`,
	`       ${ME} browser [--url <https://…>]`,
].join("\n");

/** @type {Record<string, "value" | "boolean">} */
const FLAGS = {
	"--match": "value",
	"--app-id": "value",
	"--process": "value",
	"--timeout-ms": "value",
	"--hwnd": "value",
	"--depth": "value",
	"--max": "value",
	"--path": "value",
	"--pattern": "value",
	"--value": "value",
	"--right": "boolean",
	"--text": "value",
	"--key": "value",
	"--url": "value",
};
const NUMBERS = new Set(["--timeout-ms", "--hwnd", "--depth", "--max"]);

/** @param {Record<string, string | true>} flags */
function argsOf(flags) {
	/** @type {Record<string, unknown>} */
	const args = {};
	for (const [flag, value] of Object.entries(flags)) {
		const key = flag.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
		args[key] =
			NUMBERS.has(flag) && /^\d+$/.test(String(value)) ? Number(value) : value;
	}
	return args;
}

async function main() {
	const commands = Object.fromEntries(
		["apps", "launch", "wait", "focus", "browser", ...CHILD_VERBS].map((c) => [
			c,
			{ usage: USAGE, flags: FLAGS },
		]),
	);
	const { command, flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		commands,
	});
	const verb = String(command);
	const args = argsOf(flags);
	const socket = process.env.WFC_DESKTOP_SOCKET;
	/** @type {Record<string, unknown>} */
	let reply;
	if (socket) reply = await askHelper(socket, { verb, args });
	else if (CHILD_VERBS.has(verb) || verb === "browser") {
		reply = {
			ok: false,
			verb,
			failed: `${verb} runs only inside the desktop child: node ${scriptPath("claude-child.js")} desktop`,
		};
		process.exitCode = 2;
	} else {
		const executor = await startExecutor();
		try {
			reply = await createHelper({ executor }).run(verb, args);
		} finally {
			executor.close();
		}
	}
	writeFd(1, `${JSON.stringify(reply)}\n`);
	process.exitCode ??= reply.ok ? 0 : 1;
}

main().catch((/** @type {unknown} */ e) => {
	writeFd(
		1,
		`${JSON.stringify({ ok: false, failed: `the desktop helper could not start (${caught(e).message})` })}\n`,
	);
	process.exitCode = 1;
});
