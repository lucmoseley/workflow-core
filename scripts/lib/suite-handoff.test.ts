// @vitest-environment node

import fs from "node:fs";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { carrying } from "./proc-fake.ts";
import {
	buildLaunchScope,
	fillRunReport,
	launchEnv,
	readCarriedWeight,
	readLaunch,
	takeRunReport,
} from "./suite-handoff.js";

const [KEY] = Object.keys(launchEnv({}));

const LAUNCH = {
	admissible: true,
	isolated: true,
	viaChanged: true,
	touched: true,
	full: true,
	fullCause: "coverage",
	argv: ["--full=coverage"],
	narrowedFrom: ["--full=coverage"],
	resolvedFiles: 485,
	wholeSlot: true,
	leftOut: ["lib/b.test.ts"],
	boundedFrom: 130,
	touchedBase: "head" as const,
	changedPaths: ["lib/a.js", "docs/b.md"],
	base: "b".repeat(40),
	prep: {
		renderS: 2.5,
		deriveCache: "miss" as const,
		filesParsed: 40,
		renderInWaitS: 2.5,
		renders: 1,
		snapshotS: 0.75,
		snapshotInWaitS: 0.75,
	},
};

const ABSENT = {
	admissible: false,
	isolated: false,
	viaChanged: false,
	touched: false,
	full: false,
	fullCause: null,
	argv: null,
	narrowedFrom: null,
	resolvedFiles: null,
	wholeSlot: false,
	leftOut: null,
	boundedFrom: null,
	touchedBase: null,
	changedPaths: null,
	base: null,
	prep: null,
};

const readRaw = (fields: Record<string, unknown>) =>
	readLaunch({ [KEY]: JSON.stringify({ ...LAUNCH, ...fields }) });

describe("the launch record", () => {
	it("round-trips every field through launchEnv and readLaunch", () => {
		expect(readLaunch(launchEnv(LAUNCH))).toEqual(LAUNCH);
	});

	it("writes one key, so the spawn always overwrites an outer run's record", () => {
		expect(Object.keys(launchEnv({}))).toEqual([KEY]);
		expect(readLaunch(launchEnv({}))).toEqual(ABSENT);
	});

	it("reads a missing key, and any value that is not a JSON object, as every field absent", () => {
		expect(readLaunch({})).toEqual(ABSENT);
		expect(readLaunch({ [KEY]: "" })).toEqual(ABSENT);
		expect(readLaunch({ [KEY]: "{" })).toEqual(ABSENT);
		expect(readLaunch({ [KEY]: "null" })).toEqual(ABSENT);
		expect(readLaunch({ [KEY]: '"admissible"' })).toEqual(ABSENT);
	});

	it.each([
		["admissible", "1"],
		["admissible", 1],
		["isolated", "true"],
		["viaChanged", "1"],
		["touched", "true"],
		["full", "everything"],
		["fullCause", "because"],
		["fullCause", 3],
		["argv", "--full"],
		["argv", [1]],
		["narrowedFrom", "scripts/a.test.ts"],
		["narrowedFrom", [1]],
		["resolvedFiles", -1],
		["resolvedFiles", 2.5],
		["resolvedFiles", "40"],
		["wholeSlot", "true"],
		["leftOut", "lib/b.test.ts"],
		["leftOut", [7]],
		["boundedFrom", 0],
		["boundedFrom", 120.5],
		["boundedFrom", "130"],
		["touchedBase", "tip"],
		["changedPaths", "lib/a.js"],
		["changedPaths", ["lib/a.js", null]],
		["base", 42],
		["base", "   "],
		["prep", "fast"],
		["prep", { renderS: -1, deriveCache: "warm", filesParsed: 1.5 }],
	])(
		"reads a forged %s (%j) as absent and leaves the rest standing",
		(field, value) => {
			expect(readRaw({ [field]: value })).toEqual({
				...LAUNCH,
				[field]: ABSENT[field as keyof typeof ABSENT],
			});
		},
	);

	it("keeps the measured part of a half-forged prep (#7925)", () => {
		expect(
			readRaw({ prep: { renderS: "2", deriveCache: "hit", snapshotS: 1 } })
				.prep,
		).toEqual({ deriveCache: "hit", snapshotS: 1 });
	});

	it("puts the prep on the run's scope, and none where nothing was measured (#7925)", () => {
		expect(buildLaunchScope(readLaunch(launchEnv(LAUNCH))).prep).toEqual(
			LAUNCH.prep,
		);
		expect(buildLaunchScope(readLaunch(launchEnv({})))).not.toHaveProperty(
			"prep",
		);
	});

	it("trims the base", () => {
		expect(readRaw({ base: " abc123\n" }).base).toBe("abc123");
	});

	it("never writes a field the reader would refuse", () => {
		expect(
			readLaunch(launchEnv({ full: "everything", argv: [1] } as never)),
		).toEqual(ABSENT);
	});
});

describe("the weight a running process carries (#2931)", () => {
	const proc = mkScratchDir("proc-");
	afterAll(() => fs.rmSync(proc, { recursive: true, force: true }));

	it("reads the resolved count and slot off the launch record", () => {
		const pid = carrying(proc, 11, { resolvedFiles: 40, wholeSlot: false });
		expect(readCarriedWeight(pid, proc)).toEqual({
			resolvedFiles: 40,
			wholeSlot: false,
		});
	});

	it("reads an unresolved whole run as carried", () => {
		const pid = carrying(proc, 12, { resolvedFiles: null, wholeSlot: true });
		expect(readCarriedWeight(pid, proc)).toEqual({
			resolvedFiles: null,
			wholeSlot: true,
		});
	});

	it.each([
		["no record", 13, null],
		["a record carrying no weight", 14, { isolated: true }],
	])("reads %s as none, for the argv to weigh", (_what, pid, launch) => {
		expect(readCarriedWeight(carrying(proc, pid, launch), proc)).toBeNull();
	});

	it("reads an unreadable or absent process as none", () => {
		expect(readCarriedWeight(99, proc)).toBeNull();
		expect(readCarriedWeight(null, proc)).toBeNull();
	});
});

describe("the run report", () => {
	afterEach(() => {
		takeRunReport();
	});

	const filled = {
		outcome: true,
		scope: { modulesRun: 1, modulesTotal: 1 },
		attestation: { closure: "*" },
		startedAtMs: 1000,
		elapsedMs: 1000,
		machineStart: { jiffies: { user: 1 }, total: 1, load1: null },
		machineEnd: { jiffies: { user: 2 }, total: 2, load1: null },
		endedAtMs: 2000,
		slowest: [{ file: "a.test.ts", seconds: 1 }],
		files: { results: [], shared: [], clean: true },
	};

	it("gives one take every field filled, and a second take nothing", () => {
		fillRunReport({ startedAtMs: 1000, machineStart: filled.machineStart });
		fillRunReport({
			endedAtMs: 2000,
			elapsedMs: 1000,
			machineEnd: filled.machineEnd,
		});
		fillRunReport({ outcome: true });
		fillRunReport({ scope: filled.scope as never });
		fillRunReport({ attestation: filled.attestation as never });
		fillRunReport({ slowest: filled.slowest });
		fillRunReport({ files: filled.files });
		expect(takeRunReport()).toEqual(filled);
		expect(Object.values(takeRunReport()).every((v) => v === null)).toBe(true);
	});

	it("gives a null outcome where nothing filled it", () => {
		expect(takeRunReport().outcome).toBeNull();
	});

	it("keeps the last fill of a field, as a watch session's last re-run", () => {
		fillRunReport({ startedAtMs: 1000 });
		fillRunReport({ startedAtMs: 2000 });
		expect(takeRunReport().startedAtMs).toBe(2000);
	});

	it("refuses a field the report does not carry", () => {
		expect(() => fillRunReport({ outcom: true } as never)).toThrow(/outcom/);
	});
});
