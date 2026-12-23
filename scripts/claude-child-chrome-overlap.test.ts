// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildFakeDesktop } from "./lib/chrome-windows-fake.ts";
import {
	buildRunEnv,
	CLOSED_ROW,
	childDirFixture,
	dir,
	OPEN_8,
	oneLine,
	prompt,
	readRecords,
	readStoredRecord,
	SCRIPT,
	seat,
	store,
} from "./lib/claude-child-testkit.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import {
	buildHeadlessBranch,
	buildResultRow,
} from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { exitCodeOf } from "./lib/process-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { WAIT_POLL_MS, waitUntil } from "./lib/wait-for.ts";

childDirFixture();

const SEAT_APP = "Chrome.UserData.Profile1";
const BLANK = "New tab - Google Chrome";
const SESSION = "00000000-0000-4000-8000-000000008515";
const FOUNDERS = [
	{ hwnd: 1, title: "Inbox - Google Chrome", app: "Chrome" },
	{ hwnd: 2, title: BLANK, app: "Chrome" },
	{ hwnd: 3, title: BLANK, app: SEAT_APP },
];
const FOUNDERS_LATER = { hwnd: 4, title: BLANK, app: SEAT_APP };
const SHARED = 40;

const desktop = () => buildFakeDesktop(dir);
const tabsFile = () => path.join(dir, "tabs.json");

const gate = (name: string) => path.join(dir, `gate-${name}`);
const reached = (file: string) =>
	waitUntil(`${path.basename(file)} to appear`, () => {
		if (!fs.existsSync(file)) throw new Error("not yet");
	});

const writeChild = (name: string) => {
	const fake = path.join(dir, `fake-child-${name}.js`);
	fs.writeFileSync(
		fake,
		`#!/usr/bin/env node
const fs = require("node:fs");
const NAME = ${JSON.stringify(name)};
const DESKTOP = ${JSON.stringify(desktop().file)};
const TABS = ${JSON.stringify(tabsFile())};
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const until = (file) => new Promise((done) => {
	const t = setInterval(() => { if (fs.existsSync(file)) { clearInterval(t); done(); } }, ${WAIT_POLL_MS});
});
const say = (row) => console.log(JSON.stringify(row));
const change = (tabsOf) => {
	const tabs = tabsOf(read(TABS));
	fs.writeFileSync(TABS, JSON.stringify(tabs));
	const title = tabs.length > 0 ? "Page - Google Chrome" : ${JSON.stringify(BLANK)};
	const others = read(DESKTOP).filter((w) => w.hwnd !== ${SHARED});
	fs.writeFileSync(DESKTOP, JSON.stringify([...others, { hwnd: ${SHARED}, title, app: ${JSON.stringify(SEAT_APP)} }]));
};
process.stdin.on("end", () => process.exit(0));
process.stdin.once("data", async () => {
	await until(${JSON.stringify(gate(`${name}-open`))});
	change((tabs) => [...tabs, NAME]);
	say(${JSON.stringify(OPEN_8)});
	fs.writeFileSync(${JSON.stringify(gate(`${name}-opened`))}, "");
	await until(${JSON.stringify(gate(`${name}-close`))});
	change((tabs) => tabs.filter((t) => t !== NAME));
	say(${JSON.stringify(CLOSED_ROW)});
	say(${JSON.stringify(buildResultRow())});
});
`,
		{ mode: 0o755 },
	);
	return writeClaudeStub(path.join(dir, `claude-${name}`), [
		buildHeadlessBranch(fake, `touch ${shellQuote(gate(`${name}-launched`))};`),
	]);
};

async function startChild(name: string, env: NodeJS.ProcessEnv = {}) {
	const launcher = keptSpawn("concurrent").spawn(
		process.execPath,
		[
			SCRIPT,
			"chrome",
			"--config-dir",
			seat,
			"--pages",
			"1",
			"--prompt-file",
			prompt(),
		],
		{
			env: buildRunEnv({
				CLAUDE_CODE_SESSION_ID: SESSION,
				WFC_CLAUDE_BIN: writeChild(name),
				WFC_POWERSHELL: desktop().writePowershell(),
				BROWSER_GUARD_WINDOWS_USERS: path.join(dir, "Users"),
				...env,
			}),
			stdio: ["ignore", "pipe", "ignore"],
		},
	);
	let stdout = "";
	launcher.stdout.on("data", (d) => {
		stdout += d;
	});
	await reached(gate(`${name}-launched`));
	return {
		launcher,
		async openTab() {
			fs.writeFileSync(gate(`${name}-open`), "");
			await reached(gate(`${name}-opened`));
		},
		async end(): Promise<{ notes: string[] }> {
			fs.writeFileSync(gate(`${name}-close`), "");
			expect(await exitCodeOf(launcher)).toBe(0);
			return oneLine({ stdout });
		},
	};
}

const sharedRecorded = () =>
	reached(path.join(store(), "windows", `${SHARED}.json`));

beforeEach(() => {
	fs.writeFileSync(
		path.join(seat, ".claude.json"),
		JSON.stringify({ oauthAccount: { emailAddress: "seat@example.com" } }),
	);
	const data = path.join(dir, "Users/me/AppData/Local/Google/Chrome/User Data");
	fs.mkdirSync(data, { recursive: true });
	fs.writeFileSync(
		path.join(data, "Local State"),
		JSON.stringify({
			profile: {
				info_cache: { "Profile 1": { user_name: "seat@example.com" } },
			},
		}),
	);
	desktop().write(FOUNDERS);
	fs.writeFileSync(tabsFile(), "[]");
});

describe("#8515: Chrome children that overlap on one profile share a window, and the last to end closes it", () => {
	it.each(["first", "last"])(
		"leaves only the founder's windows where the child that opened it ends %s",
		async (openerEnds) => {
			const opener = await startChild("a");
			await opener.openTab();
			const sharer = await startChild("b");
			await sharer.openTab();
			const [first, last] =
				openerEnds === "first" ? [opener, sharer] : [sharer, opener];
			const early = await first.end();
			expect(
				desktop()
					.read()
					.map((w) => w.hwnd),
			).toEqual([1, 2, 3, SHARED]);
			const late = await last.end();
			expect(desktop().read()).toEqual(FOUNDERS);
			expect(early.notes).toEqual([
				expect.stringContaining(`window ${SHARED}`),
			]);
			expect(late.notes).toEqual([]);
		},
	);

	it("leaves a blank window the founder opens in the seat's profile once the child is at work", async () => {
		const child = await startChild("a");
		await child.openTab();
		await sharedRecorded();
		desktop().write([...desktop().read(), FOUNDERS_LATER]);
		await child.end();
		expect(desktop().read()).toEqual([...FOUNDERS, FOUNDERS_LATER]);
	});

	it("reads the windows of a child stopped by SIGTERM before its closer starts, as the closer gives a launcher 5 s to end", async () => {
		const log = path.join(dir, "order.log");
		const slow = path.join(dir, "slow-powershell");
		fs.writeFileSync(
			slow,
			`#!/bin/bash\n${shellQuote(desktop().writePowershell())} "$@"\necho read >> ${shellQuote(log)}\n`,
			{ mode: 0o755 },
		);
		const closer = path.join(dir, "closer");
		fs.writeFileSync(
			closer,
			`#!/bin/bash\necho closer >> ${shellQuote(log)}\n`,
			{ mode: 0o755 },
		);
		const child = await startChild("a", {
			WFC_POWERSHELL: slow,
			WFC_USER_MANAGER: "yes",
			WFC_SYSTEMD_RUN: closer,
		});
		await child.openTab();
		await sharedRecorded();
		child.launcher.kill("SIGTERM");
		expect(await exitCodeOf(child.launcher)).toBe(1);
		const read = () => fs.readFileSync(log, "utf8").trim().split("\n");
		await waitUntil("the closer to start", () =>
			expect(read()).toContain("closer"),
		);
		expect(read().at(-1)).toBe("closer");
		const [record = ""] = readRecords();
		expect(readStoredRecord(record.replace(".json", "")).tabWindows).toEqual([
			3,
			SHARED,
		]);
	});

	it("closes, as the next child ends, the blank window of a child killed with its launcher", async () => {
		const killed = await startChild("a");
		await killed.openTab();
		await sharedRecorded();
		const [record = ""] = readRecords();
		const { childPid } = readStoredRecord(record.replace(".json", ""));
		killed.launcher.kill("SIGKILL");
		process.kill(-childPid, "SIGKILL");
		fs.writeFileSync(tabsFile(), "[]");
		const next = await startChild("b");
		await next.openTab();
		expect((await next.end()).notes).toEqual([]);
		expect(desktop().read()).toEqual(FOUNDERS);
	});
});
