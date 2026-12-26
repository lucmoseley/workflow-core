// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildFakeDesktop } from "./lib/chrome-windows-fake.ts";
import { emptyRepoTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SID = "00000000-0000-4000-8000-000000008524";
const URL = "https://example.com/?a=1&b=2";
const OLD = {
	hwnd: 3,
	title: "Inbox - Google Chrome",
	app: "Chrome.UserData.Profile2",
};

let dir = "";
let desktop: ReturnType<typeof buildFakeDesktop>;
let env: NodeJS.ProcessEnv = {};

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "open-in-chrome-"));
	desktop = buildFakeDesktop(dir);
	desktop.write([OLD]);
	env = desktop.buildEnv({ "Profile 2": {} });
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const run = (script: string, args: string[], over: NodeJS.ProcessEnv = {}) =>
	keptSpawn("boundary").spawnSync(
		process.execPath,
		[path.join(__dirname, script), ...args],
		{
			cwd: dir,
			env: {
				...process.env,
				CLAUDE_CODE_SESSION_ID: SID,
				CLAUDE_CONFIG_DIR: path.join(dir, "seat"),
				...env,
				...over,
			},
			encoding: "utf8",
		},
	);
const open = (args: string[], over: NodeJS.ProcessEnv = {}) =>
	run("open-in-chrome.mts", args, over);
const refusing = (refusedWith: number) => {
	desktop.writePowershell({ refusedWith });
	return open(["--profile", "Profile 2", URL]);
};
const readRecord = (root: string) =>
	JSON.parse(
		fs.readFileSync(
			path.join(root, `.claude/tmp/markers/.chrome-windows-${SID}`),
			"utf8",
		),
	);

describe("#8524: one opener, whose page the session can close", () => {
	it("opens the page in a window of its own, and its printed command closes that one", () => {
		const r = open(["--profile", "Profile 2", URL]);
		expect(r.stderr).toBe("");
		expect(desktop.read()).toEqual([OLD, { ...OLD, hwnd: 4, title: URL }]);
		expect(r.stdout).toContain("chrome-windows.mts close --window 4\n");
		const closed = run("chrome-windows.mts", ["close", "--window", "4"]);
		expect(closed.stdout).toBe(
			`closed "${URL}" (profile Profile 2, window 4)\n`,
		);
		expect(desktop.read()).toEqual([OLD]);
	});

	it("records that it started Chrome where none ran", () => {
		desktop.write([]);
		desktop.writePowershell({ quitsUnshown: true });
		open(["--profile", "Profile 2", URL]);
		expect(readRecord(dir)).toMatchObject({
			startedChrome: true,
			opened: [{ hwnd: 1, profile: "Profile 2" }],
		});
	});

	it("records it in the session's own project, whatever folder it is run from", () => {
		const project = path.join(dir, "project");
		fs.mkdirSync(path.join(dir, "seat/sessions"), { recursive: true });
		fs.mkdirSync(project);
		emptyRepoTemplate(project);
		fs.writeFileSync(
			path.join(dir, "seat/sessions/1.json"),
			JSON.stringify({ sessionId: SID, cwd: project }),
		);
		const over = { CLAUDE_PROJECT_DIR: undefined, WFC_REPO_ROOT: undefined };
		open(["--profile", "Profile 2", URL], over);
		expect(readRecord(project).opened).toMatchObject([{ hwnd: 4 }]);
		run("chrome-windows.mts", ["close", "--window", "4"], over);
		expect(desktop.read()).toEqual([OLD]);
	});

	it.each([
		[
			"the code Chrome exited with",
			21,
			"Chrome exited 21 and opened no window",
		],
		["that no window showed in time", 0, "no window opened in 60 s"],
	])("reports %s", (_, exit, why) => {
		const r = refusing(exit);
		expect(r.stderr).toContain(why);
		expect(r.status).toBe(1);
	});

	it.each<[string, string[], NodeJS.ProcessEnv, [number, string]]>([
		[
			"a profile Chrome does not hold",
			["--profile", "Profile 9", URL],
			{},
			[1, "'Profile 9' is not a Chrome profile directory; they are Profile 2"],
		],
		["no profile", [URL], {}, [2, "--profile is required"]],
		[
			"an address that is no web page",
			["--profile", "Profile 2", "calc"],
			{},
			[1, "not an http, https or file URL"],
		],
		[
			"no session to record it on",
			["--profile", "Profile 2", URL],
			{ CLAUDE_CODE_SESSION_ID: "" },
			[2, "holds no session to record the window on"],
		],
	])("opens nothing for %s", (_, args, over, [status, why]) => {
		const r = open(args, over);
		expect(r.stderr).toContain(why);
		expect(r.status).toBe(status);
		expect(desktop.read()).toEqual([OLD]);
	});
});
