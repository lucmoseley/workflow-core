// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { checkNameOf, isBrowserPid } from "./browser-peak.mts";
import { scratchPerCase } from "./git-fixture.ts";

const scratch = scratchPerCase("browser-peak-");

describe("checkNameOf", () => {
	it.each([
		["check-layout.py", ["python3", "-B", "/p/scripts/check-layout.py", "x"]],
		["shoot.mjs", ["env", "A=1", "node", "scripts/shoot.mjs", "--all"]],
		["check-access.py", ["sh", "-c", "python3 scripts/check-access.py x"]],
		["shoot.mjs", ["node", "--import", "./setup.mjs", "scripts/shoot.mjs"]],
		["check:layout", ["npm", "run", "check:layout", "--", "a.html"]],
		["pa11y", ["npx", "--no-install", "pa11y", "http://127.0.0.1/a"]],
		["lighthouse", ["/usr/bin/lighthouse", "http://127.0.0.1/a"]],
	])("names %s", (name, words) => {
		expect(checkNameOf(words)).toBe(name);
	});
});

describe("isBrowserPid", () => {
	it.each([
		["headless_shell", true],
		["chrome", true],
		["firefox-bin", true],
		["python3", false],
	])("reads %s as %s", (comm, browser) => {
		const proc = scratch();
		fs.mkdirSync(path.join(proc, "7"));
		fs.writeFileSync(path.join(proc, "7", "comm"), `${comm}\n`);
		vi.stubEnv("WFC_PROC", proc);
		expect(isBrowserPid(7)).toBe(browser);
		expect(isBrowserPid(8)).toBe(false);
	});
});
