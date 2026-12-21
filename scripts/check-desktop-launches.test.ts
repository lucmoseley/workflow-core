// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-desktop-launches.js");
const HOST = `const powershellBin = () =>
	process.env.WFC_POWERSHELL ||
	"/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const CHROME_EXE = "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe";
const schtasksBin = () =>
	process.env.WFC_SCHTASKS || "/mnt/c/Windows/System32/schtasks.exe";
`;

let root: string;

const write = (rel: string, body: string) => {
	const at = path.join(root, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};

const run = () => {
	const r = runInProcess(SCRIPT, [], {
		cwd: root,
		env: { ...process.env, GITHUB_ACTIONS: "", CLAUDE_PROJECT_DIR: root },
	});
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};

beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "desktop-launches-"));
	write("scripts/lib/windows-host.js", HOST);
	write(
		"scripts/desktop-helper.ps1",
		"Add-Type -AssemblyName UIAutomationClient\n",
	);
	write("scripts/console.ps1", "Get-Process | Measure-Object\n");
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("check-desktop-launches", () => {
	it("FAILs a direct Chrome spawn, naming file, line and the relay", () => {
		write(
			"scripts/open.js",
			'"use strict";\nspawn("/mnt/c/Program Files/Google/Chrome/Application/chrome.exe", ["--new-window"]);\n',
		);
		const r = run();
		expect(r.status).toBe(1);
		expect(r.out).toContain("scripts/open.js:2");
		expect(r.out).toContain(
			"build the launch with inDesktopSession from scripts/lib/desktop-session.js",
		);
	});

	it.each([
		[
			"Chrome through windows-host's constant",
			'const { CHROME_EXE } = require("./lib/windows-host.js");\nspawnSync(CHROME_EXE, []);\n',
		],
		[
			"an unlisted GUI program",
			'execFile("/mnt/c/Windows/notepad.exe", ["a.txt"]);\n',
		],
		[
			"PowerShell whose script, read over stdin, is a UI Automation one",
			'const SCRIPT = "desktop-helper.ps1";\nconst bin = opts.bin ?? powershellBin();\nspawn(bin, ["-Command", "-"]);\n',
		],
		[
			"PowerShell whose command opens a Windows dialog",
			'spawnSync(powershellBin(), ["-Command", "(New-Object -ComObject Shell.Application).FileRun()"]);\n',
		],
	])("FAILs %s", (_, body) => {
		write("scripts/launch.js", body);
		expect(run().status).toBe(1);
	});

	it.each([
		["a console program", 'spawnRaw(schtasksBin(), ["/Run", "/TN", "x"]);\n'],
		[
			"a console PowerShell script",
			'const SCRIPT = "console.ps1";\nspawnSync(powershellBin(), ["-File", SCRIPT]);\n',
		],
		[
			"a launch the relay builds",
			'const launch = inDesktopSession(["chrome.exe", "--new-window"]);\nspawn(launch.bin, launch.args);\n',
		],
		[
			"Chrome named outside a launch",
			'const isChrome = (w) => w.process === "chrome.exe";\n',
		],
	])("passes %s", (_, body) => {
		write("scripts/launch.js", body);
		const r = run();
		expect(r.out).toContain(
			"every Windows GUI launch through the desktop-session relay",
		);
		expect(r.status).toBe(0);
	});

	it("leaves tests and the relay itself alone", () => {
		write("scripts/a.test.ts", 'spawn("chrome.exe", []);\n');
		write("scripts/lib/desktop-session.js", 'spawn("chrome.exe", []);\n');
		expect(run().status).toBe(0);
	});
});
