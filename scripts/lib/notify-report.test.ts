// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ageMs,
	base,
	closeRun,
	DEFAULT_STALE_MS,
	isCancelled,
	isStale,
	list,
	loadReport,
	openRun,
	readReport,
	readRun,
	reportFile,
	writeReport,
} from "./notify-report.js";
import { runRecordFile } from "./notify-report-testkit.ts";

const require = createRequire(__filename);
const arbiterStore: typeof import("./arbiter-store.js") = require("./arbiter-store.js");

function mustRead(checker: string) {
	const report = readReport(checker);
	if (report === null) throw new Error(`no report for ${checker}`);
	return report;
}

const buildReportAt = (at: string) => ({
	checker: "c",
	outcome: "OK" as const,
	text: "",
	at,
	durationMs: null,
	stamp: null,
	stamps: {},
	owner: null,
	maxAgeMs: null,
});

let dir = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "notify-report-"));
	const repo = path.join(dir, "repo");
	vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "claude"));
	vi.stubEnv("CLAUDE_PROJECT_DIR", repo);
	vi.stubEnv("WFC_CLAUDE_CONFIG_A", undefined);
	vi.stubEnv("WFC_CLAUDE_CONFIG_B", undefined);
	vi.stubEnv("WFC_CLAUDE_CONFIG_C", undefined);
	fs.mkdirSync(repo, { recursive: true });
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("write / read round-trip", () => {
	it("carries all nine fields intact", () => {
		const finishedAt = new Date("2026-08-30T01:00:00.000Z");
		expect(
			writeReport("check-example", {
				outcome: "WARN",
				text: "two findings",
				finishedAt,
				durationMs: 1234,
				stamp: "sig-abc",
				stamps: { "check-example-sub": "sig-def" },
				owner: "session-a",
				maxAgeMs: 60_000,
			}),
		).toBe(true);

		const report = readReport("check-example");
		expect(report).toEqual({
			checker: "check-example",
			outcome: "WARN",
			text: "two findings",
			at: finishedAt.toISOString(),
			durationMs: 1234,
			stamp: "sig-abc",
			stamps: { "check-example-sub": "sig-def" },
			owner: "session-a",
			maxAgeMs: 60_000,
		});
	});

	it("reads an absent or non-positive maxAgeMs as none", () => {
		for (const bad of [undefined, 0, -5, "7d", null]) {
			writeReport("check-example", { outcome: "WARN", text: "x" });
			const file = reportFile("check-example");
			const raw = JSON.parse(fs.readFileSync(file, "utf8"));
			raw.maxAgeMs = bad;
			fs.writeFileSync(file, JSON.stringify(raw));
			expect(mustRead("check-example").maxAgeMs).toBeNull();
		}
	});

	it("reads a missing, empty or non-string owner as unowned", () => {
		for (const bad of [undefined, "", 5, null]) {
			writeReport("check-example", { outcome: "WARN", text: "x" });
			const file = reportFile("check-example");
			const raw = JSON.parse(fs.readFileSync(file, "utf8"));
			raw.owner = bad;
			fs.writeFileSync(file, JSON.stringify(raw));
			expect(mustRead("check-example").owner).toBeNull();
		}
	});

	it("reads a report whose producer had nothing to stamp as an unstampable one", () => {
		writeReport("check-example", { outcome: "WARN", text: "x" });
		expect(mustRead("check-example").stamp).toBeNull();
		expect(mustRead("check-example").stamps).toEqual({});
	});

	it("drops a stamps value that is not a non-empty string, and a stamps that is not an object", () => {
		writeReport("check-example", { outcome: "WARN", text: "x" });
		const file = reportFile("check-example");

		const raw = JSON.parse(fs.readFileSync(file, "utf8"));
		raw.stamps = { good: "sig", bad: 5, empty: "", nully: null };
		fs.writeFileSync(file, JSON.stringify(raw));
		expect(mustRead("check-example").stamps).toEqual({ good: "sig" });

		raw.stamps = ["not", "an", "object"];
		fs.writeFileSync(file, JSON.stringify(raw));
		expect(mustRead("check-example").stamps).toEqual({});

		raw.stamps = null;
		fs.writeFileSync(file, JSON.stringify(raw));
		expect(mustRead("check-example").stamps).toEqual({});
	});

	it("reads a report whose outcome is no known outcome as absent", () => {
		writeReport("check-example", { outcome: "WARN", text: "x" });
		const file = reportFile("check-example");
		const raw = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify({ ...raw, outcome: "MAYBE" }));
		expect(readReport("check-example")).toBeNull();
	});

	it("writes a file for an OK outcome with empty text, told apart from never-run", () => {
		expect(readReport("never-run")).toBeNull();
		writeReport("check-example", { outcome: "OK" });
		const report = mustRead("check-example");
		expect(report.outcome).toBe("OK");
		expect(report.text).toBe("");
	});
});

describe("atomic write", () => {
	it("a file broken by a non-atomic direct write is read as corrupt, not as a bad document", () => {
		const file = reportFile("check-example");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const whole = `${JSON.stringify({ checker: "check-example", outcome: "OK", text: "x", at: "2026-01-01T00:00:00.000Z", durationMs: null })}\n`;
		fs.writeFileSync(file, whole.slice(0, Math.floor(whole.length / 2)));
		expect(readReport("check-example")).toBeNull();
	});

	it("writes a temp file distinct from the target and renames it into place", () => {
		const target = reportFile("check-example");
		const writeSpy = vi.spyOn(fs, "writeFileSync");
		const renameSpy = vi.spyOn(fs, "renameSync");
		try {
			expect(writeReport("check-example", { outcome: "OK" })).toBe(true);
			expect(writeSpy).toHaveBeenCalledTimes(1);
			const tmpPath = writeSpy.mock.calls[0][0] as string;
			expect(tmpPath).not.toBe(target);
			expect(renameSpy).toHaveBeenCalledWith(tmpPath, target);
		} finally {
			writeSpy.mockRestore();
			renameSpy.mockRestore();
		}
	});
});

describe("open-run records and cancellation", () => {
	it("a record naming a pid with no /proc entry at all reads as cancelled", () => {
		openRun("check-example");
		const run = readRun("check-example");
		expect(run).not.toBeNull();

		fs.writeFileSync(
			runRecordFile("check-example"),
			`${JSON.stringify({ ...run, pid: 4_194_303, procStart: "12345" })}\n`,
		);
		expect(isCancelled(readRun("check-example"))).toBe(true);
	});

	it("a record naming this LIVE pid but the WRONG start token reads as cancelled — the recycled-pid case", () => {
		openRun("check-example");
		const run = readRun("check-example");
		fs.writeFileSync(
			runRecordFile("check-example"),
			`${JSON.stringify({ ...run, procStart: "999999999" })}\n`,
		);
		expect(isCancelled(readRun("check-example"))).toBe(true);
	});

	it("a record from this live process, with its own real token, is not cancelled", () => {
		openRun("check-example");
		const run = readRun("check-example");
		expect(isCancelled(run)).toBe(false);
	});

	it("a record naming this live pid and its real token, but a DIFFERENT boot, reads as cancelled", () => {
		openRun("check-example");
		const run = readRun("check-example");
		fs.writeFileSync(
			runRecordFile("check-example"),
			`${JSON.stringify({ ...run, bootId: "a-boot-that-is-not-this-one" })}\n`,
		);
		expect(isCancelled(readRun("check-example"))).toBe(true);
	});

	it("no open record at all is not a cancellation", () => {
		expect(readRun("check-example")).toBeNull();
		expect(isCancelled(null)).toBe(false);
	});

	it("closeRun removes the record; closing twice is not an error", () => {
		openRun("check-example");
		expect(readRun("check-example")).not.toBeNull();
		closeRun("check-example");
		expect(readRun("check-example")).toBeNull();
		expect(() => closeRun("check-example")).not.toThrow();
	});
});

describe("age arithmetic and staleness", () => {
	it("ageMs measures against `now`, and staleness is exposed and configurable", () => {
		const report = buildReportAt(new Date(0).toISOString());
		expect(ageMs(report, 10_000)).toBe(10_000);
		expect(isStale(report, 5000, 10_000)).toBe(true);
		expect(isStale(report, 20_000, 10_000)).toBe(false);
	});

	it("an unparseable timestamp reads as unknown age and as stale, never as fresh", () => {
		const report = buildReportAt("not a date");
		expect(ageMs(report)).toBeNull();
		expect(isStale(report)).toBe(true);
	});

	it("a null report has no age and is stale", () => {
		expect(ageMs(null)).toBeNull();
		expect(isStale(null)).toBe(true);
	});

	it("the bound is exact: equal to the limit is not yet stale", () => {
		const report = buildReportAt(new Date(0).toISOString());
		expect(isStale(report, 10_000, 10_000)).toBe(false);
		expect(isStale(report, 9999, 10_000)).toBe(true);
	});

	it("the exported default bound is what isStale actually uses when none is given", () => {
		const now = 10_000_000;
		const justInside = buildReportAt(
			new Date(now - DEFAULT_STALE_MS + 1).toISOString(),
		);
		const justOutside = buildReportAt(
			new Date(now - DEFAULT_STALE_MS - 1).toISOString(),
		);
		expect(isStale(justInside, undefined, now)).toBe(false);
		expect(isStale(justOutside, undefined, now)).toBe(true);
	});
});

describe("cross-config-dir resolution", () => {
	it("resolves to the pinned arbiter store from a non-first seat, with _A named off the sorted-first position (#385)", () => {
		const first = path.join(dir, "seat-z");
		const claudeB = path.join(dir, "claude2");
		const claudeC = path.join(dir, "claude3");
		vi.stubEnv("WFC_CLAUDE_CONFIG_A", first);
		vi.stubEnv("WFC_CLAUDE_CONFIG_B", claudeB);
		vi.stubEnv("WFC_CLAUDE_CONFIG_C", claudeC);

		vi.stubEnv("CLAUDE_CONFIG_DIR", claudeC);
		const writtenAt = base();
		expect(writtenAt).toBe(
			path.join(arbiterStore.stateDir(), "notify-reports"),
		);
		expect(writtenAt.startsWith(`${first}${path.sep}`)).toBe(true);
		writeReport("check-example", { outcome: "OK", text: "from C" });

		vi.stubEnv("CLAUDE_CONFIG_DIR", claudeB);
		expect(base()).toBe(writtenAt);
		expect(mustRead("check-example").text).toBe("from C");
	});
});

describe("an unwritable store", () => {
	it("falls to the sorted-first config dir that can hold state, which every seat agrees on", () => {
		if (process.getuid && process.getuid() === 0) return;
		const sealed = path.join(dir, "sealed");
		fs.mkdirSync(sealed, { recursive: true, mode: 0o555 });
		const claudeB = path.join(dir, "claude2");
		const claudeC = path.join(dir, "claude3");
		vi.stubEnv("WFC_CLAUDE_CONFIG_A", path.join(sealed, "claude"));
		vi.stubEnv("WFC_CLAUDE_CONFIG_B", claudeB);
		vi.stubEnv("WFC_CLAUDE_CONFIG_C", claudeC);

		vi.stubEnv("CLAUDE_CONFIG_DIR", claudeC);
		const writtenAt = base();
		expect(writtenAt.startsWith(`${claudeB}${path.sep}`)).toBe(true);
		expect(writeReport("check-example", { outcome: "OK" })).toBe(true);

		vi.stubEnv("CLAUDE_CONFIG_DIR", claudeB);
		expect(base()).toBe(writtenAt);
		expect(readReport("check-example")).not.toBeNull();
	});
});

describe("degradation on failure", () => {
	it("an unwritable state directory costs a report, never a throw", () => {
		const root = path.join(dir, "sealed");
		fs.mkdirSync(root, { recursive: true, mode: 0o555 });
		if (process.getuid && process.getuid() === 0) {
			return;
		}
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(root, "claude"));
		vi.stubEnv("WFC_CLAUDE_CONFIG_A", path.join(root, "claude"));
		vi.stubEnv("WFC_CLAUDE_CONFIG_B", path.join(root, "claude2"));
		vi.stubEnv("WFC_CLAUDE_CONFIG_C", path.join(root, "claude3"));
		expect(() => writeReport("check-example", { outcome: "OK" })).not.toThrow();
		expect(writeReport("check-example", { outcome: "OK" })).toBe(false);
		expect(() => readReport("check-example")).not.toThrow();
		expect(readReport("check-example")).toBeNull();
	});

	it("a corrupt report file reads as absent, not as a throw", () => {
		const file = reportFile("check-example");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "{not json");
		expect(() => readReport("check-example")).not.toThrow();
		expect(readReport("check-example")).toBeNull();
	});

	it("loadReport tells an absent report from a torn, a misshapen and an unopenable one", () => {
		expect(loadReport("check-example").state).toBe("absent");
		const file = reportFile("check-example");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "{not json");
		expect(loadReport("check-example").state).toBe("unreadable");
		fs.writeFileSync(file, JSON.stringify({ outcome: "OK" }));
		expect(loadReport("check-example")).toMatchObject({
			state: "unreadable",
			message: `${file} is not a report`,
		});
		fs.rmSync(file);
		fs.mkdirSync(file);
		expect(loadReport("check-example").state).toBe("unreadable");
		fs.rmdirSync(file);
		writeReport("check-example", { outcome: "OK", text: "x" });
		expect(loadReport("check-example")).toMatchObject({
			state: "read",
			data: { checker: "check-example", outcome: "OK", text: "x" },
		});
	});

	it("a missing report file reads as absent, not as a throw", () => {
		expect(() => readReport("nothing-here")).not.toThrow();
		expect(readReport("nothing-here")).toBeNull();
	});

	it("a missing or corrupt run record both read as no run in progress", () => {
		expect(readRun("nothing-here")).toBeNull();
		const file = runRecordFile("check-example");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, "{not json");
		expect(readRun("check-example")).toBeNull();
	});

	it("well-formed JSON of the wrong shape is rejected by both readers, not just torn JSON", () => {
		fs.mkdirSync(path.dirname(reportFile("check-example")), {
			recursive: true,
		});
		fs.writeFileSync(
			reportFile("check-example"),
			`${JSON.stringify({ checker: "check-example", outcome: "OK" })}\n`,
		);
		expect(readReport("check-example")).toBeNull();

		fs.writeFileSync(
			runRecordFile("check-example"),
			`${JSON.stringify({ checker: "check-example", pid: 123 })}\n`,
		);
		expect(readRun("check-example")).toBeNull();
	});

	it("a store that cannot be resolved at all still yields a usable, in-sandbox base, never a throw", () => {
		const spy = vi.spyOn(arbiterStore, "stateDir").mockImplementation(() => {
			throw new Error("registry unreadable");
		});
		try {
			expect(() =>
				writeReport("check-example", { outcome: "OK" }),
			).not.toThrow();
			expect(reportFile("check-example").startsWith(dir)).toBe(true);
			expect(readReport("check-example")).not.toBeNull();
		} finally {
			spy.mockRestore();
		}
	});
});

describe("list", () => {
	it("names every checker with a report or an open run record, once, sorted", () => {
		writeReport("ghost-jobs", { outcome: "OK" });
		writeReport("ci-status", { outcome: "WARN", text: "red" });
		openRun("ci-status");
		openRun("reap-finished-sessions");

		expect(list()).toEqual([
			"ci-status",
			"ghost-jobs",
			"reap-finished-sessions",
		]);
	});

	it("ignores anything that is not a record, and an absent directory", () => {
		fs.mkdirSync(base(), { recursive: true });
		fs.writeFileSync(path.join(base(), "replay-starts.json"), "{}");
		fs.writeFileSync(path.join(base(), "ghost-jobs.shown.json"), "{}");
		fs.writeFileSync(path.join(base(), "ci-status.notified"), "sig");
		expect(list()).toEqual([]);

		fs.rmSync(base(), { recursive: true, force: true });
		expect(list()).toEqual([]);
	});
});
