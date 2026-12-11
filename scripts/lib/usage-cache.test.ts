// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasResetPassed, readUsageCache } from "./usage-cache.js";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-cache-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (body: string) =>
	fs.writeFileSync(path.join(dir, ".claude.json"), body);

describe("readUsageCache (#377 ruling 3)", () => {
	it("reads missing where there is no .claude.json", () => {
		expect(readUsageCache(dir)).toEqual({ state: "missing" });
	});

	it("reads unreadable on bad JSON and on a file with no cachedUsageUtilization", () => {
		write('{"cach');
		expect(readUsageCache(dir)).toEqual({ state: "unreadable" });
		write("{}");
		expect(readUsageCache(dir)).toEqual({ state: "unreadable" });
	});

	it("reads unreadable where cachedUsageUtilization is a list, not an object", () => {
		write(JSON.stringify({ cachedUsageUtilization: [] }));
		expect(readUsageCache(dir)).toEqual({ state: "unreadable" });
	});

	it("returns every limits[] entry normalised, mistyped fields as null", () => {
		write(
			JSON.stringify({
				cachedUsageUtilization: {
					fetchedAtMs: 5,
					accountUuid: "u",
					utilization: {
						limits: [
							{
								kind: "session",
								percent: 6,
								resets_at: "R",
								severity: "normal",
							},
							{
								kind: "weekly_scoped",
								percent: "41",
								scope: { model: { display_name: "Fable" } },
							},
						],
					},
				},
			}),
		);
		expect(readUsageCache(dir)).toEqual({
			state: "ok",
			fetchedAtMs: 5,
			accountUuid: "u",
			bars: [
				{
					kind: "session",
					percent: 6,
					severity: "normal",
					resetsAt: "R",
					model: null,
				},
				{
					kind: "weekly_scoped",
					percent: null,
					severity: null,
					resetsAt: null,
					model: "Fable",
				},
			],
		});
	});
});

describe("readUsageCache on the default seat (#7717)", () => {
	const cacheAt = (file: string, fetchedAtMs: number) => {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			JSON.stringify({
				cachedUsageUtilization: {
					fetchedAtMs,
					utilization: { limits: [] },
				},
			}),
		);
	};
	const bare = () => path.join(dir, ".claude.json");
	const inner = () => path.join(dir, ".claude", ".claude.json");
	const stampOf = (value: string | undefined) => {
		const got = readUsageCache(value, dir);
		return got.state === "ok" ? got.fetchedAtMs : got.state;
	};

	it("reads the later fetchedAtMs of ~/.claude.json and ~/.claude/.claude.json, for the dir and for an unset value alike", () => {
		cacheAt(inner(), 1);
		cacheAt(bare(), 2);
		expect(stampOf(path.join(dir, ".claude"))).toBe(2);
		expect(stampOf(undefined)).toBe(2);
		cacheAt(inner(), 3);
		expect(stampOf(path.join(dir, ".claude"))).toBe(3);
	});

	it("goes by fetchedAtMs, not by which file was written last", () => {
		cacheAt(inner(), 5);
		cacheAt(bare(), 4);
		expect(stampOf(path.join(dir, ".claude"))).toBe(5);
	});

	it("reads the one file that holds a cache where the other is absent or unreadable", () => {
		cacheAt(inner(), 1);
		expect(stampOf(path.join(dir, ".claude"))).toBe(1);
		fs.writeFileSync(bare(), "{}");
		expect(stampOf(path.join(dir, ".claude"))).toBe(1);
	});

	it("reads only a named seat's own file", () => {
		cacheAt(bare(), 9);
		expect(stampOf(path.join(dir, ".claude2"))).toBe("missing");
	});
});

describe("hasResetPassed (#377 ruling 2)", () => {
	const at = "2026-09-26T12:00:00Z";
	it("is true at and after the reset, false before it", () => {
		expect(hasResetPassed(at, Date.parse(at))).toBe(true);
		expect(hasResetPassed(at, Date.parse(at) - 1)).toBe(false);
	});

	it("is false where the reset is null or will not parse", () => {
		expect(hasResetPassed(null, Date.now())).toBe(false);
		expect(hasResetPassed("soon", Date.now())).toBe(false);
	});
});
