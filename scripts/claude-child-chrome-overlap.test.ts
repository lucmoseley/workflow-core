// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildChromeAnswer, buildTabContext } from "./lib/chrome-rows-fake.ts";
import { buildFakeDesktop, buildOpenGroup } from "./lib/chrome-windows-fake.ts";
import {
	buildRunEnv,
	childDirFixture,
	dir,
	oneLine,
	prompt,
	readRecords,
	readStoredRecord,
	SCRIPT,
	SEAT_APP,
	seat,
	signIntoProfile,
	store,
	turnFile,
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

const BLANK = "New tab - Google Chrome";
const SESSION = "00000000-0000-4000-8000-000000008515";
const FOUNDERS = [
	{ hwnd: 1, title: "Inbox - Google Chrome", app: "Chrome" },
	{ hwnd: 2, title: BLANK, app: "Chrome" },
	{ hwnd: 3, title: BLANK, app: SEAT_APP },
];
const SHARED = 40;

const desktop = () => buildFakeDesktop(dir);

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
const DESKTOP = ${JSON.stringify(desktop().file)};
const GROUPS = ${JSON.stringify(desktop().groupsFile)};
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const until = (file) => new Promise((done) => {
	const t = setInterval(() => { if (fs.existsSync(file)) { clearInterval(t); done(); } }, ${WAIT_POLL_MS});
});
const say = (row) => console.log(JSON.stringify(row));
const open = () => {
	const state = read(GROUPS);
	const group = ${JSON.stringify(buildOpenGroup(SHARED, `42.${name}`, `Page ${name}`))};
	fs.writeFileSync(GROUPS, JSON.stringify({ ...state, groups: [...state.groups, group] }));
	const others = read(DESKTOP).filter((w) => w.hwnd !== ${SHARED});
	fs.writeFileSync(DESKTOP, JSON.stringify([...others, { hwnd: ${SHARED}, title: "Page - Google Chrome", app: ${JSON.stringify(SEAT_APP)} }]));
};
process.stdin.on("end", () => process.exit(0));
process.stdin.once("data", async () => {
	await until(${JSON.stringify(gate(`${name}-open`))});
	open();
	${JSON.stringify(buildChromeAnswer(buildTabContext([8, `https://example.com/${name}`, `Page ${name}`])))}.forEach(say);
	fs.writeFileSync(${JSON.stringify(gate(`${name}-opened`))}, "");
	await until(${JSON.stringify(gate(`${name}-close`))});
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
				...env,
			}),
			stdio: ["ignore", "pipe", "ignore"],
		},
	);
	let stdout = "";
	launcher.stdout.on("data", (d) => {
		stdout += d;
	});
	const readRow = () => oneLine({ stdout });
	await reached(gate(`${name}-launched`));
	return {
		launcher,
		async openTab() {
			fs.writeFileSync(gate(`${name}-open`), "");
			await reached(gate(`${name}-opened`));
		},
		readRow,
		async end(): Promise<{ notes: string[] }> {
			fs.writeFileSync(gate(`${name}-close`), "");
			expect(await exitCodeOf(launcher)).toBe(0);
			return readRow();
		},
	};
}

const dropTurnAsOlderInstall = () => fs.rmSync(turnFile());

const sharedRecorded = () =>
	reached(path.join(store(), "windows", `${SHARED}.json`));

beforeEach(() => {
	signIntoProfile(seat);
	desktop().write(FOUNDERS);
	desktop().writeGroups([]);
});

describe("#8515: Chrome children that overlap on one profile share a window, and the last to end closes it", () => {
	it.each(["first", "last"])(
		"leaves only the founder's windows where the child that opened it ends %s",
		async (openerEnds) => {
			const opener = await startChild("a");
			await opener.openTab();
			await sharedRecorded();
			dropTurnAsOlderInstall();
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

	it("reads the windows of a child stopped by SIGTERM before its closer starts, as the closer gives a launcher 5 s to end", async () => {
		const log = path.join(dir, "order.log");
		const logged = path.join(dir, "logged-powershell");
		fs.writeFileSync(
			logged,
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
			WFC_POWERSHELL: logged,
			WFC_USER_MANAGER: "yes",
			WFC_SYSTEMD_RUN: closer,
		});
		await child.openTab();
		await sharedRecorded();
		child.launcher.kill("SIGTERM");
		expect(await exitCodeOf(child.launcher)).toBe(1);
		const row = child.readRow();
		expect(row.subtype).toBe("launcher_killed");
		expect(row.notes).toContainEqual(
			expect.stringContaining("a closer deletes the child's tab group"),
		);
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

	it("deletes, as the next child ends, the group and window of a child killed with its launcher", async () => {
		const killed = await startChild("a");
		await killed.openTab();
		await sharedRecorded();
		const [record = ""] = readRecords();
		const { childPid, seen } = readStoredRecord(record.replace(".json", ""));
		expect(seen).toEqual([{ title: "Page a", url: "https://example.com/a" }]);
		killed.launcher.kill("SIGKILL");
		process.kill(-childPid, "SIGKILL");
		const next = await startChild("b");
		await next.openTab();
		expect((await next.end()).notes).toEqual([]);
		expect(desktop().read()).toEqual(FOUNDERS);
		expect(desktop().readGroups()).toEqual([]);
		expect(readRecords()).toEqual([]);
	});
});
