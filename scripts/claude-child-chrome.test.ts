// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { chromeStandingLines } from "./lib/chrome-child.js";
import { buildSavedGroup } from "./lib/chrome-windows-fake.ts";
import {
	buildRunEnv,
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
	TAB_8,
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
