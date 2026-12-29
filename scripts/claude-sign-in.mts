#!/usr/bin/env node
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { spawnRaw } from "./lib/child-spawn.js";
import { findChromeProfile } from "./lib/chrome-profile.mts";
import { COMMAND_START_MS, closeOpenedWindow } from "./lib/chrome-windows.mts";
import { claudeBin } from "./lib/claude-bin.js";
import { exitWith, parseOrExit, usageRefusal } from "./lib/cli-args.js";
import { inDesktopSession } from "./lib/desktop-session.mts";
import { expandShellHome, homeDir } from "./lib/home-path.js";
import { repoRoot } from "./lib/hook-block.js";
import { readAuthStatus } from "./lib/launch-auth.js";
import { noop } from "./lib/noop.js";
import { type OpenedPage, openInChrome } from "./lib/open-in-chrome.mts";
import { requiredGroup } from "./lib/regex-group.mts";
import { scriptPath } from "./lib/script-path.js";
import { buildSeatEnv } from "./lib/seat-claude.js";
import { fromEnv } from "./lib/session-id.js";
import { toWin } from "./lib/windows-host.js";
import { writeFd } from "./lib/write-fd.js";

// guess: the 15 minutes Microsoft gives a device sign-in, workflow-core#8524
const CLICK_WAIT_S = 900;
// guess: a login prints its link within a second or two, workflow-core#8524
const LINK_WAIT_MS = 30_000;
// guess: a login trades its code for a token in a second or two, workflow-core#8524
const SETTLE_WAIT_MS = 30_000;

const CODE = /^CODE (\S+)\s/m;
const LINK = /https:\/\/\S*oauth\/authorize\S*(?=\s)/;
const READER = path.join(import.meta.dirname, "copied-code.ps1");
const USAGE = [
	`Usage: node ${scriptPath("claude-sign-in.mts")} --config-dir <dir> --account <email>`,
	`       node ${scriptPath("claude-sign-in.mts")} --config-dir <dir> --check`,
	`Signs a Claude config folder in to an account: opens the sign-in page in the Chrome profile of that account, waits ${CLICK_WAIT_S / 60} minutes at most for the founder to press Authorize and Copy code, then closes the page. Run it in the background, and tell him the page is open.`,
	"--check opens nothing: it prints `met:` where the folder is signed in and `unmet:` where it is not or could not be read, for a `**Gated on:**` line.",
].join("\n");

const say = (line: string) => writeFd(1, `${line}\n`);

function follow(child: ChildProcessWithoutNullStreams) {
	let text = "";
	let isOver = false;
	const read = (chunk: string) => {
		text += chunk;
	};
	for (const stream of [child.stdout, child.stderr]) {
		stream.setEncoding("utf8");
		stream.on("data", read);
	}
	child.stdin.on("error", noop);
	const ended = new Promise<void>((resolve) => {
		const end = () => {
			isOver = true;
			resolve();
		};
		child.on("error", end);
		child.on("close", end);
	});
	const find = (pattern: RegExp) =>
		new Promise<RegExpExecArray | null>((resolve) => {
			const look = () => {
				const found = pattern.exec(text);
				if (found || isOver) resolve(found);
			};
			for (const stream of [child.stdout, child.stderr])
				stream.on("data", look);
			ended.then(look, noop);
			look();
		});
	return { child, ended, find };
}

function startReader() {
	const launch = inDesktopSession(
		[
			"powershell.exe",
			"-NoProfile",
			"-ExecutionPolicy",
			"Bypass",
			"-File",
			toWin(READER),
			"-WaitSeconds",
			String(CLICK_WAIT_S),
		],
		{ relayMs: COMMAND_START_MS },
	);
	return follow(spawn(launch.bin, launch.args, { stdio: "pipe" }));
}

type Account = { why: string } | { email: string | null };

const readSeat = (env: NodeJS.ProcessEnv) =>
	readAuthStatus({
		bin: claudeBin(env),
		env,
		cwd: repoRoot(),
		spawn: spawnRaw,
	});

function readAccount(env: NodeJS.ProcessEnv): Account {
	const read = readSeat(env);
	if ("why" in read) return read;
	const { loggedIn, email } = read.status;
	if (!loggedIn) return { email: null };
	if (email === undefined)
		return { why: "the folder is signed in, to an account it does not name" };
	return { email };
}

function readVerdict(env: NodeJS.ProcessEnv, dir: string): string {
	const read = readSeat(env);
	if ("why" in read) return `unmet: ${dir} could not be read: ${read.why}`;
	return read.status.loggedIn
		? `met: ${dir} is signed in`
		: `unmet: ${dir} is signed out`;
}

async function runLogin(
	{
		env,
		account,
		profile,
	}: { env: NodeJS.ProcessEnv; account: string; profile: string },
	signal: AbortSignal,
): Promise<string> {
	const within = <T,>(wait: Promise<T>, ms: number) =>
		Promise.race([wait, sleep(ms, null, { ref: false, signal })]);
	const login = follow(
		spawn(claudeBin(env), ["auth", "login", "--claudeai", "--email", account], {
			env,
			stdio: "pipe",
		}),
	);
	let reader: ReturnType<typeof follow> | null = null;
	let page: OpenedPage | null = null;
	try {
		const link = await within(login.find(LINK), LINK_WAIT_MS);
		if (!link) return "the login printed no sign-in link";
		reader = startReader();
		if (!(await within(reader.find(/^READY/m), COMMAND_START_MS)))
			return "the desktop's clipboard could not be read";
		const opened = openInChrome({
			url: link[0],
			profile,
			sid: fromEnv(),
		});
		if ("why" in opened) return opened.why;
		page = opened;
		say(
			`page open in ${account}'s Chrome: the founder presses Authorize, then Copy code`,
		);
		const code = await within(
			Promise.race([reader.find(CODE), login.ended.then(() => null)]),
			CLICK_WAIT_S * 1000,
		);
		if (!code) return "no code was copied";
		login.child.stdin.write(`${requiredGroup(code, 1, CODE)}\n`);
		await within(login.ended, SETTLE_WAIT_MS);
		return "the login did not take the copied code";
	} finally {
		login.child.kill();
		reader?.child.kill();
		if (page) {
			const end = closeOpenedWindow(page.window, page.startedChrome);
			for (const note of end.notes) say(note);
		}
	}
}

async function main() {
	const { flags } = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		flags: {
			"--config-dir": "value",
			"--account": "value",
			"--check": "boolean",
		},
	});
	const { "--config-dir": dir, "--account": email } = flags;
	const isLogin = typeof email === "string";
	if (typeof dir !== "string" || isLogin === (flags["--check"] === true))
		return exitWith(
			usageRefusal(
				USAGE,
				"--config-dir is required, with one of --account and --check",
			),
		);
	const fail = (reason: string) => {
		writeFd(2, `claude-sign-in: ${reason}.\n`);
		process.exitCode = 1;
	};
	const folder = expandShellHome(dir, homeDir());
	if (folder === null) return fail(`no home folder to read ${dir} from`);
	const env = buildSeatEnv(process.env, path.resolve(folder), {
		BROWSER: "C:\\Windows\\System32\\where.exe",
		WSLENV: "BROWSER/w",
	});
	if (typeof email !== "string")
		return say(
			existsSync(folder)
				? readVerdict(env, dir)
				: `unmet: ${dir} does not exist`,
		);
	const isAccount = (read: Account) =>
		"email" in read && read.email?.toLowerCase() === email.toLowerCase();
	const already = readAccount(env);
	if ("why" in already) return fail(already.why);
	if (isAccount(already)) return say(`${dir} is already signed in`);
	if (already.email !== null)
		return fail(`${dir} is signed in to another account; sign it out first`);
	const found = findChromeProfile(email);
	if ("why" in found) return fail(found.why);

	const stop = new AbortController();
	for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
		process.once(name, () => stop.abort());
	let why: string;
	try {
		why = await runLogin(
			{ env, account: email, profile: found.profile },
			stop.signal,
		);
	} catch (e) {
		if (!stop.signal.aborted) throw e;
		why = "stopped before the sign-in finished";
	}
	if (isAccount(readAccount(env))) return say(`${dir} is signed in`);
	fail(`${dir} is not signed in: ${why}`);
}

await main();
