// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildChromeAnswer, buildTabContext } from "./lib/chrome-rows-fake.ts";
import { writeFakeBin } from "./lib/fake-bin.ts";
import { spawnStopGuard } from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-chrome-tabs.mts");
const PLAN = "https://claude.ai/artifact/plan";
const DOCS = "https://example.com/docs";

let dir = "";
let sid = "";
let transcript = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "chrome-tabs-"));
	sid = `s-${path.basename(dir)}`;
	transcript = path.join(dir, "session.jsonl");
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const writeTranscript = (...results: string[][]) =>
	fs.writeFileSync(
		transcript,
		`${results
			.flatMap((texts) => buildChromeAnswer(...texts))
			.map((row) => JSON.stringify(row))
			.join("\n")}\n`,
	);

const callChrome = (entrypoint = "cli") =>
	spawnStopGuard(GUARD, {
		dir,
		sid,
		transcript,
		env: { CLAUDE_CODE_ENTRYPOINT: entrypoint },
		payload: {
			hook_event_name: "PostToolUse",
			tool_name: "mcp__claude-in-chrome__tabs_create_mcp",
		},
	});

const stop = (message = "result: done.") =>
	spawnStopGuard(GUARD, {
		dir,
		sid,
		transcript,
		message,
		env: { CLAUDE_CODE_ENTRYPOINT: "cli" },
	});

describe("#4977: a session holding the Chrome tools is told of tabs left open", () => {
	it("refuses the stop while the last tab listing holds a tab, naming it and the way out", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN, "Health plan"])]);
		expect(await callChrome()).toBeNull();
		const out = await stop();
		expect(out?.decision).toBe("block");
		expect(out?.reason).toContain(`11 "Health plan" (${PLAN})`);
		expect(out?.reason).toContain(
			`node ${path.join(__dirname, "claude-child.js")} chrome-close --own\``,
		);
		expect(out?.reason).toContain("name it in your reply by title and URL");
	});

	it("passes a tab the reply names by URL, and refuses the one it does not", async () => {
		writeTranscript([
			"Done.",
			buildTabContext([11, PLAN, "Health plan"], [12, DOCS]),
		]);
		await callChrome();
		const partial = await stop(
			`result: plan left open for you: "Health plan" (${PLAN}).`,
		);
		expect(partial?.reason).toContain(DOCS);
		expect(partial?.reason).not.toContain(PLAN);
		expect(
			await stop(`result: left open for you: ${PLAN} and ${DOCS}.`),
		).toBeNull();
	});

	it("keeps passing a tab named once, at a later Stop whose reply does not name it", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN, "Health plan"])]);
		await callChrome();
		expect(await stop(`result: left open for you: ${PLAN}`)).toBeNull();
		expect(await stop("result: next thing done.")).toBeNull();
	});

	it("refuses a tab whose URL the reply carries only as the start of a longer one", async () => {
		writeTranscript(["Done.", buildTabContext([14, "https://example.com/"])]);
		await callChrome();
		expect(
			(await stop("result: see https://example.com/docs."))?.reason,
		).toContain("14");
		expect(
			await stop("result: left open for you: https://example.com/."),
		).toBeNull();
	});

	it("refuses the stop once every tab is closed, for the saved group Chrome keeps", async () => {
		writeTranscript(
			["Done.", buildTabContext([11, PLAN])],
			["Closed tab 11. Group is now empty (auto-removed)."],
		);
		await callChrome();
		const out = await stop();
		expect(out?.reason).toContain('keeps a saved "Claude" group');
		expect(out?.reason).toContain("chrome-close --own");
	});

	it("asks for blank tabs to be closed before `--own`, which cannot tell them from another session's", async () => {
		writeTranscript([
			"Done.",
			buildTabContext([11, "chrome://newtab/", "New tab"]),
		]);
		await callChrome();
		const out = await stop();
		expect(out?.reason).toContain("1 blank tab(s): 11");
		expect(out?.reason).toMatch(/`tabs_close_mcp`, then .*--own`/);
	});

	it("refuses a created tab the tally knows no URL for, whatever the reply says", async () => {
		writeTranscript(["Created new tab. Tab ID: 13"]);
		await callChrome();
		expect((await stop("result: left open for you."))?.reason).toContain(
			"13 an untitled tab",
		);
	});
});

describe("what passes", () => {
	it("passes a session that never called a Chrome tool, whatever its transcript holds", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN])]);
		expect(await stop()).toBeNull();
	});

	it("passes a session whose Chrome calls listed no tab", async () => {
		writeTranscript(["Navigated."]);
		await callChrome();
		expect(await stop()).toBeNull();
	});

	it("passes a print-mode session, which a launcher accounts for", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN])]);
		await callChrome("sdk-cli");
		expect(await stop()).toBeNull();
	});
});

describe("#8188: a session that launched Chrome is told of the windows it left open", () => {
	const seedWindows = (marker: object, host: object) => {
		const markers = path.join(dir, ".claude", "tmp", "markers");
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, `.chrome-windows-${sid}`),
			JSON.stringify(marker),
		);
		const bins = path.join(dir, "bin");
		return {
			WFC_POWERSHELL: writeFakeBin(
				bins,
				"powershell.exe",
				`echo '${JSON.stringify(host)}'`,
			),
			WFC_WSLPATH: writeFakeBin(bins, "wslpath", 'echo "$2"'),
		};
	};
	const stopWith = (env: NodeJS.ProcessEnv, message = "result: done.") =>
		spawnStopGuard(GUARD, {
			dir,
			sid,
			transcript,
			message,
			env: { CLAUDE_CODE_ENTRYPOINT: "cli", ...env },
		});
	const opened = {
		startedChrome: true,
		launches: [
			{
				profile: "Profile 2",
				wasRunning: false,
			},
		],
		opened: [
			{
				hwnd: 7,
				title: "Example Domain - Google Chrome",
				profile: "Profile 2",
			},
		],
		handed: [],
	};

	it("refuses the stop, naming the window by title and profile and the close command", async () => {
		const env = seedWindows(opened, {
			processes: 11,
			windows: [{ hwnd: 7, title: "Example Domain - Google Chrome" }],
		});
		const out = await stopWith(env);
		expect(out?.decision).toBe("block");
		expect(out?.reason).toContain(
			'"Example Domain - Google Chrome" (profile Profile 2, window 7)',
		);
		expect(out?.reason).toContain(`chrome-windows.mts close --session ${sid}`);
	});

	it("blocks once a turn, on the tabs first, where both tabs and windows are left", async () => {
		writeTranscript(["Done.", buildTabContext([11, PLAN, "Health plan"])]);
		expect(await callChrome()).toBeNull();
		const env = seedWindows(opened, {
			processes: 11,
			windows: [{ hwnd: 7, title: "Example Domain - Google Chrome" }],
		});
		const out = await stopWith(env);
		expect(out?.reason).toContain("Health plan");
		expect(out?.reason).not.toContain("window 7");
	});

	const seedChildWindow = () => {
		const env = seedWindows(
			{ ...opened, opened: [] },
			{
				processes: 11,
				windows: [
					{
						hwnd: 9,
						title: "Plans - Google Chrome",
						app: "Chrome.UserData.Profile1",
					},
				],
			},
		);
		const store = path.join(dir, "seat/chrome-children");
		fs.mkdirSync(path.join(store, "windows"), { recursive: true });
		fs.writeFileSync(
			path.join(store, "windows/9.json"),
			JSON.stringify({
				hwnd: 9,
				profile: "Profile 1",
				session: sid,
				startedChrome: false,
			}),
		);
		return {
			store,
			env: { ...env, CLAUDE_CONFIG_DIR: path.join(dir, "seat") },
		};
	};
	const ChildWindow = '"Plans - Google Chrome" (profile Profile 1, window 9)';

	it("refuses the stop for a killed child's window, naming the command that closes its tabs (#8515)", async () => {
		const { store, env } = seedChildWindow();
		const child = "00000000-0000-4000-8000-0000000000c1";
		fs.writeFileSync(
			path.join(store, `${child}.json`),
			JSON.stringify({ sessionId: child, profile: "Profile 1", session: sid }),
		);
		const out = await stopWith(env);
		expect(out?.reason).toContain(ChildWindow);
		expect(out?.reason).toContain(`chrome-close --session ${child}`);
		expect(out?.reason).not.toContain("chrome-windows.mts close");
	});

	it("asks for a child's window that shows a page by name, giving no command that would leave it open (#8515)", async () => {
		const out = await stopWith(seedChildWindow().env);
		expect(out?.reason).toContain(ChildWindow);
		expect(out?.reason).toContain("name the window in your reply");
		expect(out?.reason).not.toContain("chrome-windows.mts close");
	});

	it("passes once the window is closed and Chrome, which it started, is gone", async () => {
		const env = seedWindows(opened, {
			processes: 0,
			windows: [],
		});
		expect(await stopWith(env)).toBeNull();
	});

	it("passes a window the reply hands over by title", async () => {
		const env = seedWindows(opened, {
			processes: 11,
			windows: [{ hwnd: 7, title: "Example Domain - Google Chrome" }],
		});
		expect(
			await stopWith(
				env,
				'needs input: act in "Example Domain - Google Chrome".',
			),
		).toBeNull();
	});

	it("passes where Chrome's read returns no window list, its failure logged rather than judged", async () => {
		const env = seedWindows(opened, { processes: 4 });
		expect(await stopWith(env)).toBeNull();
	});
});
