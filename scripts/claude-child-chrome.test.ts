// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chromeStandingLines } from "./lib/chrome-child.js";
import {
	buildFakeDesktop,
	buildSavedGroup,
} from "./lib/chrome-windows-fake.ts";
import {
	buildRunEnv,
	buildShutChromeEnv,
	childDirFixture,
	chrome,
	dir,
	GROUP_8,
	isStdinClosed,
	OPEN_8,
	oneLine,
	openDesktop,
	PAGE_8,
	prompt,
	readRecords,
	readSeen,
	readSentTexts,
	readSignals,
	readStoredRecord,
	run,
	SCRIPT,
	seat,
	store,
	TAB_8,
	writeClaudeCopying,
	writeRecordFile,
	writeStub,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import {
	buildHeadlessBranch,
	buildResultRow,
} from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { exitCodeOf } from "./lib/process-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { waitUntil } from "./lib/wait-for.ts";

childDirFixture();

const SESSION_RE =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("chrome", () => {
	it("gives the child the Chrome tools only, file_upload barred, 10 turns a page plus 5, its own session id, the prompt as one stream message", () => {
		writeTurns([[buildResultRow()]]);
		const r = run([
			"chrome",
			"--config-dir",
			seat,
			"--pages",
			"2",
			"--prompt-file",
			prompt(),
		]);
		expect(r.status).toBe(0);
		const { argv, sessionId, env } = readSeen();
		expect(argv.slice(0, -2)).toEqual([
			"-p",
			"--chrome",
			"--tools",
			"",
			"--allowedTools",
			"mcp__claude-in-chrome__*",
			"--disallowedTools",
			"mcp__claude-in-chrome__file_upload",
			"--max-turns",
			"25",
			"--input-format",
			"stream-json",
			"--output-format",
			"stream-json",
			"--verbose",
			"--append-system-prompt",
			chromeStandingLines(false, { maxTurns: 25, limitMs: 600_000 }),
		]);
		expect(argv.at(-2)).toBe("--session-id");
		expect(sessionId).toMatch(SESSION_RE);
		expect(oneLine(r).sessionId).toBe(sessionId);
		expect(readSentTexts()).toEqual(["Read example.com and report.\n"]);
		expect(env.CLAUDE_CONFIG_DIR).toBe(seat);
	});

	it("gives a --hand-over child the hand-over standing line", () => {
		writeTurns([[buildResultRow()]]);
		expect(chrome({}, ["--hand-over"]).status).toBe(0);
		expect(readSeen().argv).toContain(
			chromeStandingLines(true, { maxTurns: 15, limitMs: 300_000 }),
		);
	});

	it("deletes the group a child ends with, its record too, the child left to exit cleanly", () => {
		writeTurns([
			[
				{ type: "system", subtype: "init" },
				...OPEN_8,
				buildResultRow({ result: "read it" }),
			],
		]);
		const { desktop, env } = openDesktop();
		const r = chrome(env);
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(oneLine(r)).toMatchObject({
			subtype: "success",
			result: "read it",
			tabsLeftOpen: [],
			heldTab: null,
			notes: [],
		});
		expect(desktop.readGroups()).toEqual([]);
		expect(desktop.read()).toEqual([]);
		expect(readSentTexts()).toHaveLength(1);
		expect(isStdinClosed()).toBe(true);
		expect(readSignals()).toEqual([]);
		expect(readRecords()).toEqual([]);
	});

	it("keeps the record of a child whose group Chrome would not delete, no attempt spent, for the next sweep", () => {
		writeTurns([[...OPEN_8, buildResultRow()]]);
		const { env } = openDesktop({ groups: [{ ...GROUP_8, isStuck: true }] });
		const r = chrome(env);
		expect(r.status).toBe(0);
		const row = oneLine(r);
		expect(row.tabsLeftOpen).toEqual([TAB_8]);
		expect(row.notes[0]).toContain("Chrome kept the group");
		const record = readStoredRecord(row.sessionId);
		expect(record).toMatchObject({
			attempts: 0,
			tabs: [TAB_8],
			seen: [PAGE_8],
		});
		expect(record).not.toHaveProperty("lastAttemptAt");
	});

	it("deletes, as it ends, the saved group an earlier child left while its profile had no window", () => {
		writeRecordFile({ profile: null, tabs: [], seen: [PAGE_8] });
		writeTurns([[...OPEN_8, buildResultRow()]]);
		const { desktop, env } = openDesktop({
			groups: [GROUP_8, buildSavedGroup(4, "42.7", "Example")],
		});
		const r = chrome(env);
		expect(r.status).toBe(0);
		expect(oneLine(r).notes).toEqual([]);
		expect(desktop.readGroups()).toEqual([]);
		expect(readRecords()).toEqual([]);
	});

	it("gives the child the schema it was handed, and prints the report that fits it", () => {
		const schema = { type: "object", properties: { ok: { type: "boolean" } } };
		const structuredOutput = { ok: true };
		writeTurns([[buildResultRow({ structured_output: structuredOutput })]]);
		const r = chrome({}, ["--schema", JSON.stringify(schema)]);
		expect(r.status).toBe(0);
		expect(oneLine(r)).toMatchObject({ structured_output: structuredOutput });
		const { argv } = readSeen();
		expect(JSON.parse(argv[argv.indexOf("--json-schema") + 1] ?? "")).toEqual(
			schema,
		);
	});

	const openAtLaunch = () => {
		writeTurns([[...OPEN_8, buildResultRow()]]);
		fs.writeFileSync(
			path.join(seat, ".claude.json"),
			JSON.stringify({ oauthAccount: { emailAddress: "seat@example.com" } }),
		);
		const users = path.join(dir, "Users");
		const chromeData = path.join(
			users,
			"me/AppData/Local/Google/Chrome/User Data",
		);
		fs.mkdirSync(chromeData, { recursive: true });
		fs.writeFileSync(
			path.join(chromeData, "Local State"),
			JSON.stringify({
				profile: {
					info_cache: { "Profile 1": { user_name: "seat@example.com" } },
				},
			}),
		);
		const desktop = buildFakeDesktop(dir);
		desktop.write([]);
		const after = path.join(dir, "after-launch.json");
		fs.writeFileSync(
			after,
			JSON.stringify([
				{
					hwnd: 4,
					title: "New tab - Google Chrome",
					app: "Chrome.UserData.Profile1",
				},
			]),
		);
		const env = {
			WFC_POWERSHELL: desktop.writePowershell(),
			BROWSER_GUARD_WINDOWS_USERS: users,
			WFC_CLAUDE_BIN: writeClaudeCopying(after, desktop.file),
		};
		return { desktop, env };
	};

	it("closes the blank window the child left in its seat's profile of a running Chrome (#8302)", () => {
		const { desktop, env } = openAtLaunch();
		expect(oneLine(chrome(env)).notes).toEqual([]);
		expect(desktop.read()).toEqual([]);
	});

	const restoredWindows = ["Bank", "Draft letter"].map((page, i) => ({
		hwnd: 21 + i,
		title: `${page} - Google Chrome`,
		app: "Chrome.UserData.Profile1",
	}));

	const buildShutChrome = () => {
		const { desktop, env } = openAtLaunch();
		const seen = path.join(dir, "seen-by-child.json");
		return {
			desktop,
			readShownToChild: () => JSON.parse(fs.readFileSync(seen, "utf8")),
			env: {
				...env,
				...buildShutChromeEnv(desktop),
				WFC_CLAUDE_BIN: writeClaudeCopying(desktop.file, seen),
			},
		};
	};

	it("gives a child launched on a shut Chrome a blank window to pair with, and leaves Chrome shut (#8580)", () => {
		const { desktop, env, readShownToChild } = buildShutChrome();
		const r = chrome(env);
		expect(r.status).toBe(0);
		expect(oneLine(r).notes).toEqual([]);
		expect(readShownToChild()).toEqual([
			{
				hwnd: 1,
				title: "New tab - Google Chrome",
				app: "Chrome.UserData.Profile1",
			},
		]);
		expect(desktop.read()).toEqual([]);
		expect(readRecords()).toEqual([]);
	});

	it("leaves open the windows a shut Chrome restores as it starts, and Chrome with them (#8580)", () => {
		const { desktop, env } = buildShutChrome();
		desktop.writePowershell({ quitsUnshown: true, restored: restoredWindows });
		expect(oneLine(chrome(env)).notes).toEqual([
			expect.stringContaining("stays up for 2 window(s) it did not open"),
		]);
		expect(desktop.read()).toEqual(restoredWindows);
	});

	it("closes a window Chrome opens for the child only after the wait for it ends (#8580)", () => {
		const { desktop, env } = buildShutChrome();
		desktop.writePowershell({ quitsUnshown: true, opensLate: true });
		expect(oneLine(chrome(env)).notes).toEqual([
			expect.stringContaining("no window opened in 60 s"),
		]);
		expect(desktop.read()).toEqual([]);
	});

	it("says so where the window opened for the child cannot be recorded, and launches it all the same (#8580)", () => {
		const { env } = buildShutChrome();
		fs.mkdirSync(store(), { recursive: true });
		fs.writeFileSync(path.join(store(), "windows"), "not a directory");
		const row = oneLine(chrome(env));
		expect(row.subtype).toBe("success");
		expect(row.notes).toContainEqual(
			expect.stringContaining(
				"could not record the Chrome window opened for the child",
			),
		);
	});

	it.each([
		{ does: "closes that window", restored: [] },
		{
			does: "leaves open the windows Chrome restored",
			restored: restoredWindows,
		},
	])(
		"$does where a signal ends the wait for the pairing, launching nothing (#8580)",
		async ({ restored }) => {
			const { desktop, env } = buildShutChrome();
			desktop.writePowershell({ quitsUnshown: true, restored });
			const launcher = keptSpawn("signal").spawn(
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
					env: buildRunEnv({ ...env, WFC_CHROME_PAIR_WAIT_MS: "60000" }),
					stdio: ["ignore", "pipe", "pipe"],
				},
			);
			let stdout = "";
			launcher.stdout.on("data", (d) => {
				stdout += d;
			});
			await waitUntil("the wake to open Chrome", () =>
				expect(desktop.read()).not.toEqual([]),
			);
			launcher.kill("SIGTERM");
			expect(await exitCodeOf(launcher)).toBe(1);
			expect(oneLine({ stdout })).toMatchObject({
				subtype: "launcher_failed",
			});
			expect(oneLine({ stdout }).notes).toContain(
				"claude-child: no child was launched: SIGTERM ended its setup.",
			);
			expect(desktop.read()).toEqual(restored);
			expect(readRecords()).toEqual([]);
		},
	);

	it("ends as usual, saying so, where the child's windows cannot be recorded or closed (#8515)", () => {
		const { desktop, env } = openAtLaunch();
		fs.mkdirSync(store(), { recursive: true });
		fs.writeFileSync(path.join(store(), "windows"), "not a directory");
		const row = oneLine(chrome(env));
		expect(row.subtype).toBe("success");
		for (const failure of [
			"could not record the child's Chrome window",
			"the child's tab group was not deleted",
			"could not close the child's Chrome windows",
		])
			expect(row.notes).toContainEqual(expect.stringContaining(failure));
		expect(desktop.read()).toHaveLength(1);
	});

	it("on SIGTERM stops the child, keeps the record, starts an outliving closer and still prints its line", async () => {
		writeTurns([OPEN_8]);
		const trapLog = path.join(dir, "trap.log");
		const wrap = path.join(dir, "wrap.sh");
		fs.writeFileSync(wrap, `#!/bin/bash\necho "$*" >> ${trapLog}\n`, {
			mode: 0o755,
		});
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
				env: buildRunEnv({ WFC_USER_MANAGER: "yes", WFC_SYSTEMD_RUN: wrap }),
				stdio: ["ignore", "pipe", "pipe"],
			},
		);
		let stdout = "";
		launcher.stdout.on("data", (d) => {
			stdout += d;
		});
		await waitUntil("the prompt to be sent", () => {
			if (readSentTexts().length === 0) throw new Error("not yet sent");
		});
		launcher.kill("SIGTERM");
		const status = await exitCodeOf(launcher);
		expect(status).toBe(1);
		const row = oneLine({ stdout });
		expect(row).toMatchObject({
			type: "result",
			subtype: "launcher_killed",
			result: null,
		});
		await waitUntil("the child to be signalled", () => {
			if (readSignals().length === 0) throw new Error("no signal yet");
		});
		expect(readSignals()).toEqual(["SIGTERM"]);
		expect(readRecords()).toEqual([`${row.sessionId}.json`]);
		await waitUntil("the trap's closer to run", () =>
			expect(fs.readFileSync(trapLog, "utf8")).toContain(
				`chrome-close --session ${row.sessionId} --trap`,
			),
		);
	});

	it("sends a child stdout line that is no JSON row to stderr, printing its own row", () => {
		writeStub(1);
		const r = chrome();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("child said hello\n");
		expect(oneLine(r)).toMatchObject({ subtype: "launcher_no_result" });
	});

	it("keeps the record of a child that exits clean mid-turn after opening a tab (#7828) where its profile shows no window, unlike the one whose group is shown and deleted", () => {
		writeClaudeStub(path.join(dir, "claude"), [
			buildHeadlessBranch(
				path.join(dir, "claude-p"),
				`printf '%s\\n' ${OPEN_8.map((said) => shellQuote(JSON.stringify(said))).join(" ")}; exit 0;`,
			),
		]);
		const row = oneLine(chrome());
		expect(row.subtype).toBe("launcher_no_result");
		expect(row.tabsLeftOpen).toEqual([]);
		expect(readRecords()).toEqual([`${row.sessionId}.json`]);
	});

	it("names the signal that killed the child", () => {
		writeClaudeStub(path.join(dir, "claude"), [
			buildHeadlessBranch(path.join(dir, "claude-p"), "kill -KILL $$;"),
		]);
		const r = chrome();
		expect(r.status).toBe(1);
		const row = oneLine(r);
		expect(row.notes).toEqual([
			"claude-child: the child was killed by SIGKILL.",
		]);
	});
});
