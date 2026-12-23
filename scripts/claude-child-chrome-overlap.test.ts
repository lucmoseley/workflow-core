// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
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
import { writeFakeBin } from "./lib/fake-bin.ts";
import {
	buildHeadlessBranch,
	buildResultRow,
} from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { exitCodeOf } from "./lib/process-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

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

interface Desktop {
	windows: { hwnd: number; title: string; app: string }[];
	tabs: string[];
}
const desktopFile = () => path.join(dir, "desktop.json");
const readDesktop = (): Desktop =>
	JSON.parse(fs.readFileSync(desktopFile(), "utf8"));
const writeDesktop = (d: Desktop) =>
	fs.writeFileSync(desktopFile(), JSON.stringify(d));

const gate = (name: string) => path.join(dir, `gate-${name}`);
const reached = (file: string) =>
	waitUntil(`${path.basename(file)} to appear`, () => {
		if (!fs.existsSync(file)) throw new Error("not yet");
	});

const writeNode = (name: string, body: string) => {
	const file = path.join(dir, name);
	fs.writeFileSync(
		file,
		`#!/usr/bin/env node
const fs = require("node:fs");
const FILE = ${JSON.stringify(desktopFile())};
const read = () => JSON.parse(fs.readFileSync(FILE, "utf8"));
const write = (d) => fs.writeFileSync(FILE, JSON.stringify(d));
${body}`,
		{ mode: 0o755 },
	);
	return file;
};

const writePowershell = () =>
	writeFakeBin(
		path.join(dir, "bin"),
		"powershell",
		`exec node ${shellQuote(
			writeNode(
				"fake-powershell.js",
				`
const argv = JSON.parse(Buffer.from(process.argv[process.argv.indexOf("-Argv") + 1], "base64").toString("utf8"));
const args = argv.slice(argv.indexOf("-File") + 2);
const d = read();
if (args[0] === "close") {
	d.windows = d.windows.filter((w) => !args.slice(1).includes(String(w.hwnd)));
	write(d);
}
console.log(JSON.stringify({ processes: 9, windows: d.windows }));
`,
			),
		)} "$@"`,
	);

const writeChild = (name: string) => {
	const fake = writeNode(
		`fake-child-${name}.js`,
		`
const NAME = ${JSON.stringify(name)};
const until = (file) => new Promise((done) => {
	const t = setInterval(() => { if (fs.existsSync(file)) { clearInterval(t); done(); } }, 20);
});
const say = (row) => console.log(JSON.stringify(row));
const change = (tabsOf) => {
	const d = read();
	if (!d.windows.some((w) => w.hwnd === ${SHARED}))
		d.windows.push({ hwnd: ${SHARED}, title: "", app: ${JSON.stringify(SEAT_APP)} });
	d.tabs = tabsOf(d.tabs);
	const title = d.tabs.length > 0 ? "Page - Google Chrome" : ${JSON.stringify(BLANK)};
	d.windows = d.windows.map((w) => (w.hwnd === ${SHARED} ? { ...w, title } : w));
	write(d);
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
	);
	return writeClaudeStub(path.join(dir, `claude-${name}`), [
		buildHeadlessBranch(fake, `touch ${shellQuote(gate(`${name}-launched`))};`),
	]);
};

async function startChild(name: string) {
	const launcher = keptSpawn("fd").spawn(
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
				WFC_POWERSHELL: writePowershell(),
				BROWSER_GUARD_WINDOWS_USERS: path.join(dir, "Users"),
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
			await exitCodeOf(launcher);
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
	writeDesktop({ windows: FOUNDERS, tabs: [] });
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
			expect(readDesktop().windows.map((w) => w.hwnd)).toEqual([
				1,
				2,
				3,
				SHARED,
			]);
			const late = await last.end();
			expect(readDesktop().windows).toEqual(FOUNDERS);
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
		const d = readDesktop();
		writeDesktop({ ...d, windows: [...d.windows, FOUNDERS_LATER] });
		await child.end();
		expect(readDesktop().windows).toEqual([...FOUNDERS, FOUNDERS_LATER]);
	});

	it("closes, as the next child ends, the blank window of a child killed with its launcher", async () => {
		const killed = await startChild("a");
		await killed.openTab();
		await sharedRecorded();
		const [record = ""] = readRecords();
		const { childPid } = readStoredRecord(record.replace(".json", ""));
		killed.launcher.kill("SIGKILL");
		process.kill(-childPid, "SIGKILL");
		writeDesktop({ ...readDesktop(), tabs: [] });
		const next = await startChild("b");
		await next.openTab();
		expect((await next.end()).notes).toEqual([]);
		expect(readDesktop().windows).toEqual(FOUNDERS);
	});
});
