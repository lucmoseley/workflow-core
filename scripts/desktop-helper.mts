#!/usr/bin/env node
import { caught } from "./lib/caught.js";
import { parseOrExit } from "./lib/cli-args.js";
import { startExecutor } from "./lib/desktop-executor.mts";
import { CHILD_VERBS, createHelper, VERBS } from "./lib/desktop-helper.mts";
import { askHelper } from "./lib/desktop-server.mts";
import { readText } from "./lib/file-read.js";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const ME = `node ${scriptPath("desktop-helper.mts")}`;
const USAGE = [
	`usage: ${ME} apps [--match <text>]`,
	`       ${ME} launch --app-id <AppID>`,
	`       ${ME} wait (--process <name.exe> | --app-id <AppID>) [--timeout-ms <n>]`,
	`       ${ME} focus --hwnd <n>`,
	"inside the desktop child only:",
	"       any verb [--done <n>]: this call finishes brief step n",
	`       ${ME} tree --hwnd <n> [--depth <n>] [--max <n>]`,
	`       ${ME} act --hwnd <n> --path <p> --pattern <Invoke|Toggle|SelectionItem|SetValue|ExpandCollapse> [--value <v> | --value-file <path>]`,
	`       ${ME} click --hwnd <n> --path <p> [--right]`,
	`       ${ME} type --hwnd <n> --text <text>`,
	`       ${ME} key --hwnd <n> --key <ctrl+s>`,
	`       ${ME} screenshot --hwnd <n>`,
	`       ${ME} browser [--url <https://…>]`,
].join("\n");

const FLAGS: Record<string, "value" | "boolean"> = {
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
	"--value-file": "value",
	"--right": "boolean",
	"--text": "value",
	"--key": "value",
	"--url": "value",
	"--done": "value",
};
const NUMBERS = new Set([
	"--timeout-ms",
	"--hwnd",
	"--depth",
	"--max",
	"--done",
]);

function argsOf(flags: Record<string, string | true>): Record<string, unknown> {
	const args: Record<string, unknown> = {};
	for (const [flag, value] of Object.entries(flags)) {
		const key = flag
			.slice(2)
			.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
		args[key] =
			NUMBERS.has(flag) && /^\d+$/.test(String(value)) ? Number(value) : value;
	}
	return args;
}

type ValueRead =
	| { ok: true; args: Record<string, unknown> }
	| { ok: false; failed: string; exitCode: number };

function readValueFile(args: Record<string, unknown>): ValueRead {
	const { valueFile, ...rest } = args;
	if (valueFile === undefined) return { ok: true, args };
	if (rest.value !== undefined)
		return {
			ok: false,
			failed: "give --value or --value-file, not both",
			exitCode: 2,
		};
	const got = readText(String(valueFile));
	if (got.state === "read")
		return {
			ok: true,
			args: { ...rest, value: got.data.replace(/\r?\n$/, "") },
		};
	const why = got.state === "absent" ? "no such file" : got.message;
	return {
		ok: false,
		failed: `--value-file ${valueFile} could not be read (${why})`,
		exitCode: 1,
	};
}

async function main() {
	const commands = Object.fromEntries(
		VERBS.map((c) => [c, { usage: USAGE, flags: FLAGS }]),
	);
	const { command, flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		commands,
	});
	const verb = String(command);
	const read = readValueFile(argsOf(flags));
	const socket = process.env.WFC_DESKTOP_SOCKET;
	let reply: Record<string, unknown>;
	if (!read.ok) {
		reply = { ok: false, verb, failed: read.failed };
		process.exitCode = read.exitCode;
	} else if (socket) reply = await askHelper(socket, { verb, args: read.args });
	else if (CHILD_VERBS.has(verb)) {
		reply = {
			ok: false,
			verb,
			failed: `${verb} runs only inside the desktop child: node ${scriptPath("claude-child.js")} desktop`,
		};
		process.exitCode = 2;
	} else {
		const executor = await startExecutor();
		try {
			reply = await createHelper({ executor }).run(verb, read.args);
		} finally {
			executor.close();
		}
	}
	writeFd(1, `${JSON.stringify(reply)}\n`);
	process.exitCode ??= reply.ok ? 0 : 1;
}

main().catch((e: unknown) => {
	writeFd(
		1,
		`${JSON.stringify({ ok: false, failed: `the desktop helper could not start (${caught(e).message})` })}\n`,
	);
	process.exitCode = 1;
});
