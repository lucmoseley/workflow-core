// @vitest-environment node

import { describe, expect, it, onTestFinished, vi } from "vitest";
import { checkNameOf, isBrowserPid } from "./browser-peak.mts";
import { makeProcRoot } from "./proc-fake.ts";

describe("checkNameOf", () => {
	it.each([
		["check-layout.py", ["python3", "-B", "/p/scripts/check-layout.py", "x"]],
		["shoot.mjs", ["env", "A=1", "node", "scripts/shoot.mjs", "--all"]],
		["check-access.py", ["sh", "-c", "python3 scripts/check-access.py x"]],
		["shoot.mjs", ["node", "--import", "./setup.mjs", "scripts/shoot.mjs"]],
		["tools.shoot", ["python3", "-B", "-m", "tools.shoot", "a.html"]],
		["shoot", ["python3", "-m", "coverage", "run", "-m", "shoot"]],
		["env", ["env", "A=1"]],
		["check:layout", ["npm", "run", "check:layout", "--", "a.html"]],
		["pa11y", ["npx", "--no-install", "pa11y", "http://127.0.0.1/a"]],
		["shoot.mjs", ["npx", "-p", "playwright", "node", "scripts/shoot.mjs"]],
		["pa11y-ci", ["npx", "pa11y-ci", "--config", "scripts/pa11y.js"]],
		["lhci", ["npx", "--package", "@lhci/cli", "lhci", "autorun"]],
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
		const fake = makeProcRoot();
		onTestFinished(fake.remove);
		fake.proc(7, { comm });
		vi.stubEnv("WFC_PROC", fake.root);
		expect(isBrowserPid(7)).toBe(browser);
		expect(isBrowserPid(8)).toBe(false);
	});
});
