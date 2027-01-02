// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildFakeDesktop } from "./lib/chrome-windows-fake.ts";
import {
	buildRunEnv,
	buildShutChromeEnv,
	childDirFixture,
	chrome,
	dir,
	OPEN_8,
	oneLine,
	prompt,
	readRecords,
	SCRIPT,
	seat,
	store,
	writeClaudeCopying,
	writeTurns,
} from "./lib/claude-child-testkit.ts";
import { buildResultRow } from "./lib/headless-run-fake.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { exitCodeOf } from "./lib/process-fixture.ts";
import { waitUntil } from "./lib/wait-for.ts";

childDirFixture();

describe("the Chrome windows of a child", () => {
	const buildAtLaunch = () => {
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
		const { desktop, env } = buildAtLaunch();
		expect(oneLine(chrome(env)).notes).toEqual([]);
		expect(desktop.read()).toEqual([]);
	});

	const restoredWindows = ["Bank", "Draft letter"].map((page, i) => ({
		hwnd: 21 + i,
		title: `${page} - Google Chrome`,
		app: "Chrome.UserData.Profile1",
	}));

	const buildShutChrome = () => {
		const { desktop, env } = buildAtLaunch();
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
					// guess, #8755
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
		const { desktop, env } = buildAtLaunch();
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
});
