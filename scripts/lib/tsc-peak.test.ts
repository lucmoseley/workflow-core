// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import {
	buildMeasuredArgv,
	isCold,
	outgrown,
	peakMbOf,
	readTscPeaks,
} from "./tsc-peak.js";
import { managerAnswersOnce } from "./user-scope.js";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-peak-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const wrapper = (words: string[]) => {
	const argv = buildMeasuredArgv(words);
	return argv.slice(argv.indexOf("--") + 1);
};

const runWrapped = (
	words: string[],
	{
		signal,
		scoped = false,
	}: { signal?: NodeJS.Signals; scoped?: boolean } = {},
) =>
	new Promise<{ code: number | null; peak: string; out: string }>((resolve) => {
		const [cmd = "", ...args] = scoped
			? buildMeasuredArgv(words)
			: wrapper(words);
		const child = keptSpawn(signal ? "signal" : "fd").spawn(cmd, args, {
			stdio: ["ignore", "pipe", "ignore", "pipe"],
		});
		let peak = "";
		let out = "";
		child.stdio[3]?.on("data", (d) => {
			peak += String(d);
		});
		child.stdout?.on("data", (d) => {
			out += String(d);
			if (signal && out === "ready\n") child.kill(signal);
		});
		child.on("close", (code) => resolve({ code, peak, out }));
	});

describe("the in-scope wrapper", () => {
	it("passes the command's exit status through and keeps fd 3 from it", async () => {
		const r = await runWrapped([
			"sh",
			"-c",
			"[ -e /proc/self/fd/3 ] && echo fd3-open; exit 5",
		]);
		expect(r.code).toBe(5);
		expect(r.out).toBe("");
		expect(r.peak).toMatch(/^(\d+\n)?$/);
	});

	it("forwards SIGTERM to the command and exits on its status", async () => {
		const r = await runWrapped(
			[
				"sh",
				"-c",
				'trap "echo got-term; exit 9" TERM; echo ready; sleep 5 >/dev/null & wait',
			],
			{ signal: "SIGTERM" },
		);
		expect(r.out).toBe("ready\ngot-term\n");
		expect(r.code).toBe(9);
	});

	it("stops the command on SIGINT, which a background job of sh ignores, by sending it SIGTERM", async () => {
		const r = await runWrapped(
			[
				"sh",
				"-c",
				'trap "echo got-term; exit 9" TERM; echo ready; sleep 5 >/dev/null & wait',
			],
			{ signal: "SIGINT" },
		);
		expect(r.out).toBe("ready\ngot-term\n");
		expect(r.code).toBe(9);
	});

	it.skipIf(!managerAnswersOnce())(
		"reads a positive memory.peak from a real user scope (skipped where no user manager answers)",
		async () => {
			const r = await runWrapped(["sh", "-c", "exit 4"], { scoped: true });
			expect(r.code).toBe(4);
			expect(peakMbOf(r.peak) ?? 0).toBeGreaterThan(0);
		},
	);
});

describe("peakMbOf", () => {
	it("reads memory.peak's bytes as MiB, rounded", () => {
		expect(peakMbOf("1938911232\n")).toBe(1849);
	});

	it.each(["", "\n", "max\n", "-1", "12.5"])("reads %j as no peak", (t) => {
		expect(peakMbOf(t)).toBeNull();
	});
});

describe("isCold", () => {
	it("is cold with no *.tsbuildinfo in the directory, warm with one", () => {
		fs.writeFileSync(path.join(dir, "tsconfig.json"), "{}");
		expect(isCold(dir)).toBe(true);
		fs.writeFileSync(path.join(dir, "tsconfig.strict.tsbuildinfo"), "{}");
		expect(isCold(dir)).toBe(false);
	});

	it("is not called cold where the directory will not read", () => {
		expect(isCold(path.join(dir, "absent"))).toBe(false);
	});
});

const buildRow = (peakMb: number, cold: boolean, major: number | null = 7) => ({
	at: "2026-11-30T00:00:00.000Z",
	session: "s1",
	peakMb,
	cold,
	major,
	chargeMb: 1849,
	code: 0,
	wallS: 12,
	command: "sh -c tsc",
});

describe("outgrown", () => {
	it("flags any run, cold or warm, whose peak is above its major's charge today", () => {
		const charge = (major: number | null) => (major === 5 ? 2045 : 1849);
		const rows = [
			buildRow(1850, true),
			buildRow(1849, true),
			buildRow(2000, false),
			buildRow(2000, true, 5),
		];
		expect(outgrown(rows, charge)).toEqual([
			{ ...rows[0], nowMb: 1849 },
			{ ...rows[2], nowMb: 1849 },
		]);
	});
});

describe("readTscPeaks", () => {
	it("is null where no log exists, and counts rows without a peak as bad", () => {
		const file = path.join(dir, "peaks.jsonl");
		expect(readTscPeaks(file)).toBeNull();
		fs.writeFileSync(
			file,
			`${JSON.stringify(buildRow(1, true))}\n{"at":"x"}\nnot json\n`,
		);
		expect(readTscPeaks(file)).toEqual({ rows: [buildRow(1, true)], bad: 2 });
	});
});
