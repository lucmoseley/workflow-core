// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const MODULES = ["./hook-deadline.js", "./git.js", "./gh-binary.js", "./gh.js"];

let d: typeof import("./hook-deadline.js");

const drop = () => {
	for (const m of MODULES) delete require.cache[require.resolve(m)];
};

beforeEach(() => {
	drop();
	const fresh: typeof import("./hook-deadline.js") = require("./hook-deadline.js");
	d = fresh;
});

afterEach(() => {
	vi.restoreAllMocks();
	drop();
});

describe("budgetMs", () => {
	it("gives the cap alone where no entry started the clock", () => {
		expect(d.budgetMs(3000, 1e12)).toBe(3000);
	});

	it("cuts the cap to what the event's budget leaves since the process started", () => {
		vi.spyOn(process, "uptime").mockReturnValue(1);
		d.startEntryClock("PostToolUse", 10_000);
		expect(d.budgetMs(3000, 10_000)).toBe(3000);
		expect(d.budgetMs(8000, 10_000)).toBe(d.ENTRY_BUDGET_MS.PostToolUse - 1000);
		expect(d.budgetMs(3000, 15_500)).toBe(d.ENTRY_BUDGET_MS.PostToolUse - 6500);
	});

	it("gives a PreToolUse entry its own, longer budget", () => {
		vi.spyOn(process, "uptime").mockReturnValue(0);
		d.startEntryClock("PreToolUse", 0);
		expect(d.budgetMs(60_000, 10_000)).toBe(
			d.ENTRY_BUDGET_MS.PreToolUse - 10_000,
		);
	});

	it("never answers 0, which child_process reads as no timeout", () => {
		vi.spyOn(process, "uptime").mockReturnValue(0);
		d.startEntryClock("PostToolUse", 0);
		expect(d.budgetMs(3000, 8000)).toBe(1);
		expect(d.budgetMs(3000, 60_000)).toBe(1);
	});
});

const SELF_HOOKS = path.join(
	__dirname,
	"..",
	"..",
	"self-plugin",
	"hooks",
	"hooks.json",
);
const PLUGIN_HOOKS = path.join(__dirname, "..", "..", "hooks", "hooks.json");

const halfTimeouts = (file: string, script: string) => {
	const hooks = JSON.parse(fs.readFileSync(file, "utf8")).hooks as Record<
		string,
		{ hooks: { command: string; timeout: number }[] }[]
	>;
	return Object.fromEntries(
		Object.entries(hooks).flatMap(([event, groups]) =>
			groups
				.flatMap((g) => g.hooks)
				.filter((h) => h.command.includes(script))
				.map((h) => [event, (h.timeout * 1000) / 2]),
		),
	);
};

describe("ENTRY_BUDGET_MS", () => {
	it("is half each dispatcher registration's timeout", () => {
		const {
			Stop: _stop,
			SessionStart: _start,
			...dispatcher
		} = d.ENTRY_BUDGET_MS;
		expect(dispatcher).toEqual(halfTimeouts(SELF_HOOKS, "guard-dispatch.js"));
	});

	it.each([
		["guard-uncommitted-work.js", "Stop"],
		["guard-plugin-gap.js", "SessionStart"],
	] as const)(
		"leaves %s 3 s of its %s timeout to report (#7557)",
		(guard, event) => {
			const half = halfTimeouts(SELF_HOOKS, guard);
			expect(half).toEqual(halfTimeouts(PLUGIN_HOOKS, guard));
			expect(d.ENTRY_BUDGET_MS[event]).toBe(half[event] * 2 - 3000);
		},
	);
});

describe("the git and gh seams", () => {
	let dir: string;

	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(100_000);
		vi.spyOn(process, "uptime").mockReturnValue(0);
		d.startEntryClock("PostToolUse", 100_000 - 7000);
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "hook-deadline-"));
	});

	afterEach(() => {
		vi.useRealTimers();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("cut a git call's timeout, or its lack of one, to what is left", () => {
		const { gitSpawnOptions }: typeof import("./git.js") = require("./git.js");
		expect(gitSpawnOptions({ timeout: 3000 }, ["status"]).timeout).toBe(500);
		expect(gitSpawnOptions({}, ["status"]).timeout).toBe(500);
	});

	it("cut a gh call's timeout to what is left", () => {
		const stub = path.join(dir, "gh");
		fs.writeFileSync(stub, "#!/bin/sh\nsleep 5\n", { mode: 0o755 });
		vi.stubEnv("WFC_GH", stub);
		const { gh }: typeof import("./gh.js") = require("./gh.js");
		expect(() => gh(["api", "user"], { timeout: 3000 })).toThrow(
			expect.objectContaining({ code: "ETIMEDOUT" }),
		);
	});
});
