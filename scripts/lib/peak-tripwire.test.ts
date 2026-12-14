// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Kill, TestRun } from "./earlyoom-kills.js";
import type { IncidentReader, RunReader } from "./peak-tripwire.js";
import { armTripwire, gateTripwire, readTripwire } from "./peak-tripwire.js";
import { present } from "./present-testkit.ts";
import type { RunFile } from "./run-memory.js";

const T0 = Date.parse("2026-11-17T03:00:00Z");
const CHECK_MS = 30 * 1000;
const YEAR_MS = 365 * 24 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

let dir: string;
let file: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "peak-tripwire-"));
	file = path.join(dir, "peak-tripwire.json");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const TEST_RUN: TestRun = {
	role: "worker",
	session: "s-killed",
	kind: "named",
	argv: ["a.test.ts"],
	files: ["a.test.ts"],
	fileCount: 1,
	repo: "workflow-core",
};

function buildKill(at: number, over: Partial<Kill> = {}): Kill {
	return {
		at: iso(at),
		pid: 4242,
		uid: 1000,
		name: "MainThread",
		kind: "test run",
		jobId: null,
		testRun: TEST_RUN,
		gateRun: null,
		badness: 700,
		rssMiB: 900,
		availMiB: 700,
		swapFreeMiB: 0,
		signals: 1,
		...over,
	};
}

const fakeIncidents =
	(first: Kill, ...rest: Kill[]): IncidentReader =>
	() => ({
		incidents: [
			{
				kills: [first, ...rest],
				first: first.at,
				last: (rest.at(-1) ?? first).at,
				unjoined: null,
				testUnjoined: null,
			},
		],
		why: null,
	});

function buildRunFile(
	mode: RunFile["mode"],
	from: number,
	to: number,
): RunFile {
	return {
		session: `s-${mode}`,
		kind: "named",
		argv: [],
		files: [],
		fileCount: 1,
		repo: "workflow-core",
		pids: { wrapper: 10, main: 11, workers: [] },
		peaksMiB: { wrapper: 0, main: 0, worker: 0, sum: 0 },
		workerFile: null,
		at: iso(from),
		bootId: "b",
		sampledAt: iso(to),
		workersSeenAt: {},
		...(mode === undefined ? {} : { mode }),
	};
}
const fakeRunStore =
	(...runs: RunFile[]): RunReader =>
	() => ({ runs, why: null });

const buildNoIncidents: IncidentReader = () => ({ incidents: [], why: null });

describe("the peak tripwire", () => {
	it("starts armed where no state file exists", () => {
		expect(readTripwire({ file }).tripwire.state).toBe("armed");
		expect(
			gateTripwire({
				file,
				now: T0,
				readIncidents: buildNoIncidents,
				readRunFiles: fakeRunStore(),
			}),
		).toBeNull();
	});

	it("trips on a test-run kill while a peak run is live, recording the kill and the runs", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		const log = vi.fn();
		const got = gateTripwire({
			file,
			now: T0 + 10_000,
			readIncidents: fakeIncidents(buildKill(T0)),
			readRunFiles: fakeRunStore(
				buildRunFile("peak", T0 - 30_000, T0 + 5000),
				buildRunFile("ladder", T0 - 30_000, T0 + 5000),
			),
			log,
		});
		expect(got).toMatchObject({ cause: "tripped" });
		expect(present(got).why).toContain("pid 4242");
		const { tripwire } = readTripwire({ file });
		expect(tripwire).toMatchObject({
			state: "tripped",
			trip: { pid: 4242, name: "MainThread", rssMiB: 900, testRun: TEST_RUN },
			trippedAt: iso(T0 + 10_000),
		});
		expect(tripwire.liveRuns).toEqual([
			{
				at: iso(T0 - 30_000),
				session: "s-peak",
				kind: "named",
				fileCount: 1,
				repo: "workflow-core",
			},
		]);
		expect(log).toHaveBeenCalled();
	});

	it("trips on a test-run kill while a run capped at its repo's whole-run peak is live (#5812)", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		const capped: RunFile = {
			...buildRunFile("ladder", T0 - 30_000, T0 + 5000),
			session: "s-capped",
			admission: {
				mode: "ladder",
				cause: "unsized",
				rungMb: 3400,
				climbMb: 0,
				capMb: 2340,
			},
		};
		expect(
			gateTripwire({
				file,
				now: T0 + 10_000,
				readIncidents: fakeIncidents(buildKill(T0)),
				readRunFiles: () => ({ runs: [capped], why: null }),
			}),
		).toMatchObject({ cause: "tripped" });
		expect(readTripwire({ file }).tripwire.liveRuns).toEqual([
			expect.objectContaining({ session: "s-capped" }),
		]);
	});

	it("counts a peak run live only from its start to its last sample plus the store's slack", () => {
		armTripwire({ session: "s0", now: T0 - 600_000, file });
		const at = (from: number, to: number) => {
			fs.rmSync(file, { force: true });
			armTripwire({ session: "s0", now: T0 - 600_000, file });
			return gateTripwire({
				file,
				now: T0 + 10_000,
				readIncidents: fakeIncidents(buildKill(T0)),
				readRunFiles: fakeRunStore(buildRunFile("peak", from, to)),
			});
		};
		expect(at(T0 - 60_000, T0 - 1000)).toMatchObject({ cause: "tripped" });
		expect(at(T0 - 60_000, T0 - 30_000)).toBeNull();
		expect(at(T0 + 2000, T0 + 9000)).toBeNull();
	});

	it("stays armed on a kill with only ladder runs live, and on a kill that is no test run", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		expect(
			gateTripwire({
				file,
				now: T0 + 10_000,
				readIncidents: fakeIncidents(buildKill(T0)),
				readRunFiles: fakeRunStore(
					buildRunFile("ladder", T0 - 30_000, T0 + 5000),
					buildRunFile(undefined, T0 - 30_000, T0 + 5000),
				),
			}),
		).toBeNull();
		expect(
			gateTripwire({
				file,
				now: T0 + 50_000,
				readIncidents: fakeIncidents(
					buildKill(T0 + 40_000, {
						kind: "node or python process",
						testRun: null,
					}),
				),
				readRunFiles: fakeRunStore(buildRunFile("peak", T0, T0 + 45_000)),
			}),
		).toBeNull();
		expect(readTripwire({ file }).tripwire.state).toBe("armed");
	});

	it("persists a trip across reads, and a later clean journal does not clear it", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		gateTripwire({
			file,
			now: T0 + 10_000,
			readIncidents: fakeIncidents(buildKill(T0)),
			readRunFiles: fakeRunStore(buildRunFile("peak", T0 - 30_000, T0 + 5000)),
		});
		const later = gateTripwire({
			file,
			now: T0 + 3_600_000,
			readIncidents: buildNoIncidents,
			readRunFiles: fakeRunStore(),
		});
		expect(later).toMatchObject({ cause: "tripped" });
		expect(present(readTripwire({ file }).tripwire.trip).pid).toBe(4242);
	});

	it("re-arming resets the state and advances the cursor past the old kill", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		const tripping = {
			readIncidents: fakeIncidents(buildKill(T0)),
			readRunFiles: fakeRunStore(buildRunFile("peak", T0 - 30_000, T0 + 5000)),
		};
		gateTripwire({ file, now: T0 + 10_000, ...tripping });
		const armed = armTripwire({
			session: "s-reader",
			now: T0 + 20_000,
			file,
		});
		expect(armed).toMatchObject({
			state: "armed",
			trip: null,
			liveRuns: [],
			trippedAt: null,
			checkedThrough: iso(T0 + 20_000),
			armedBy: "s-reader",
			armedAt: iso(T0 + 20_000),
		});
		expect(gateTripwire({ file, now: T0 + 60_000, ...tripping })).toBeNull();
	});

	it("reads the journal at most once per 30 s, by the last check", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		const readIncidents = vi.fn(buildNoIncidents);
		const ports = { file, readIncidents, readRunFiles: fakeRunStore() };
		gateTripwire({ ...ports, now: T0 });
		gateTripwire({ ...ports, now: T0 + CHECK_MS - 1 });
		expect(readIncidents).toHaveBeenCalledTimes(1);
		gateTripwire({ ...ports, now: T0 + CHECK_MS });
		expect(readIncidents).toHaveBeenCalledTimes(2);
		expect(readIncidents).toHaveBeenLastCalledWith(T0);
	});

	it("checks on the next poll where a clock ahead stamped the state, reading from the file's last real write, where a stamp within 30 s skips (#7332)", () => {
		const written = T0 - 13 * 24 * 3_600_000;
		armTripwire({ session: "s0", now: written + YEAR_MS, file });
		fs.utimesSync(file, written / 1000, written / 1000);
		const readIncidents = vi.fn(fakeIncidents(buildKill(T0 - 3_600_000)));
		const got = gateTripwire({
			file,
			now: T0,
			readIncidents,
			readRunFiles: fakeRunStore(
				buildRunFile("peak", T0 - 3_700_000, T0 - 3_500_000),
			),
		});
		expect(readIncidents).toHaveBeenCalledWith(written);
		expect(got).toMatchObject({ cause: "tripped" });
		expect(readTripwire({ file }).tripwire).toMatchObject({
			checkedAt: iso(T0),
			checkedThrough: iso(T0),
		});
	});

	it("reads no later than 30 s back where a future cursor's file was written later than that", () => {
		const gateWrote = T0 - 5000;
		fs.writeFileSync(
			file,
			JSON.stringify({ state: "armed", checkedThrough: iso(T0 + 60_000) }),
		);
		fs.utimesSync(file, gateWrote / 1000, gateWrote / 1000);
		const readIncidents = vi.fn(buildNoIncidents);
		gateTripwire({
			file,
			now: T0,
			readIncidents,
			readRunFiles: fakeRunStore(),
		});
		expect(readIncidents).toHaveBeenCalledWith(T0 - CHECK_MS);
	});

	it("keeps the clamped cursor through a blind first check after a future stamp", () => {
		const written = T0 - 3_600_000;
		armTripwire({ session: "s0", now: T0 + 60_000, file });
		fs.utimesSync(file, written / 1000, written / 1000);
		const buildBlind: IncidentReader = () => ({
			incidents: [],
			why: "journal",
		});
		gateTripwire({
			file,
			now: T0,
			readIncidents: buildBlind,
			readRunFiles: fakeRunStore(),
		});
		const readIncidents = vi.fn(buildNoIncidents);
		gateTripwire({
			file,
			now: T0 + CHECK_MS,
			readIncidents,
			readRunFiles: fakeRunStore(),
		});
		expect(readIncidents).toHaveBeenCalledWith(written);
	});

	it("reports blind on an unreadable journal, keeps the cursor, and clears on a readable check", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		const log = vi.fn();
		const blind = gateTripwire({
			file,
			now: T0,
			readIncidents: () => ({
				incidents: [],
				why: "journalctl _SYSTEMD_UNIT=earlyoom.service: denied",
			}),
			readRunFiles: fakeRunStore(),
			log,
		});
		expect(blind).toEqual({
			cause: "journal-unread",
			why: "journalctl _SYSTEMD_UNIT=earlyoom.service: denied",
		});
		expect(log).toHaveBeenCalled();
		const between = gateTripwire({
			file,
			now: T0 + 1000,
			readIncidents: buildNoIncidents,
			readRunFiles: fakeRunStore(),
		});
		expect(between).toMatchObject({ cause: "journal-unread" });
		const { tripwire } = readTripwire({ file });
		expect(tripwire.checkedThrough).toBe(iso(T0 - 60_000));
		expect(tripwire.unread).toEqual({
			at: iso(T0),
			why: "journalctl _SYSTEMD_UNIT=earlyoom.service: denied",
		});
		const readIncidents = vi.fn(buildNoIncidents);
		expect(
			gateTripwire({
				file,
				now: T0 + CHECK_MS,
				readIncidents,
				readRunFiles: fakeRunStore(),
			}),
		).toBeNull();
		expect(readIncidents).toHaveBeenCalledWith(T0 - 60_000);
		expect(readTripwire({ file }).tripwire.unread).toBeNull();
	});

	it("reads blind where a test-run kill meets a run store that will not read", () => {
		armTripwire({ session: "s0", now: T0 - 60_000, file });
		expect(
			gateTripwire({
				file,
				now: T0 + 10_000,
				readIncidents: fakeIncidents(buildKill(T0)),
				readRunFiles: () => ({ runs: [], why: "the test run store: EIO" }),
			}),
		).toEqual({ cause: "journal-unread", why: "the test run store: EIO" });
	});

	describe("an incident whose kills could not all be joined to their runs (#6149)", () => {
		const fakeUnjoinedIncidents =
			(
				testUnjoined: string | null,
				first: Kill,
				...rest: Kill[]
			): IncidentReader =>
			() => ({
				incidents: [
					{
						kills: [first, ...rest],
						first: first.at,
						last: (rest.at(-1) ?? first).at,
						unjoined: testUnjoined ?? "gate seats: EIO",
						testUnjoined,
					},
				],
				why: null,
			});
		const nodeKill = {
			kind: "node or python process",
			testRun: null,
		} as const;

		it("reads blind on a node kill the test-run join could not weigh, logging the journal-unread line", () => {
			armTripwire({ session: "s0", now: T0 - 60_000, file });
			const log = vi.fn();
			const got = gateTripwire({
				file,
				now: T0 + 10_000,
				readIncidents: fakeUnjoinedIncidents(
					"the headless run store: x is not JSON",
					buildKill(T0, nodeKill),
				),
				readRunFiles: fakeRunStore(
					buildRunFile("peak", T0 - 30_000, T0 + 5000),
				),
				log,
			});
			expect(got).toEqual({
				cause: "journal-unread",
				why: `earlyoom's kill of pid 4242 (MainThread) at ${iso(T0)} not joined to a test run: the headless run store: x is not JSON`,
			});
			const { tripwire } = readTripwire({ file });
			expect(tripwire.state).toBe("armed");
			expect(tripwire.unread?.why).toBe(got?.why);
			expect(tripwire.checkedThrough).toBe(iso(T0 - 60_000));
			expect(log).toHaveBeenCalledWith(
				"earlyoom journal unread: part-suites judged on the ladder",
				got?.why,
			);
		});

		it("reads blind on a gate-run kill of a node process, which a blocked test-run join left to the gate", () => {
			armTripwire({ session: "s0", now: T0 - 60_000, file });
			expect(
				gateTripwire({
					file,
					now: T0 + 10_000,
					readIncidents: fakeUnjoinedIncidents(
						"the test run store: EIO",
						buildKill(T0, { kind: "gate run", testRun: null }),
					),
					readRunFiles: fakeRunStore(),
				}),
			).toMatchObject({ cause: "journal-unread" });
		});

		it("trips rather than reading blind where a joined test-run kill meets a live peak run", () => {
			armTripwire({ session: "s0", now: T0 - 60_000, file });
			expect(
				gateTripwire({
					file,
					now: T0 + 10_000,
					readIncidents: fakeUnjoinedIncidents(
						"the test run store: EIO",
						buildKill(T0 - 1000, { ...nodeKill, pid: 7 }),
						buildKill(T0),
					),
					readRunFiles: fakeRunStore(
						buildRunFile("peak", T0 - 30_000, T0 + 5000),
					),
				}),
			).toMatchObject({ cause: "tripped" });
		});

		it("stays armed where the test-run join was weighed, or the only unweighed kills are no node process or fell before the cursor", () => {
			const at = (testUnjoined: string | null, ...kills: Kill[]) => {
				fs.rmSync(file, { force: true });
				armTripwire({ session: "s0", now: T0 - 60_000, file });
				return gateTripwire({
					file,
					now: T0 + 10_000,
					readIncidents: fakeUnjoinedIncidents(
						testUnjoined,
						kills[0],
						...kills.slice(1),
					),
					readRunFiles: fakeRunStore(
						buildRunFile("ladder", T0 - 30_000, T0 + 5000),
					),
				});
			};
			expect(at(null, buildKill(T0, nodeKill))).toBeNull();
			expect(
				at(
					"the test run store: EIO",
					buildKill(T0 - 120_000, nodeKill),
					buildKill(T0, {
						name: "headless_shell",
						kind: "Chromium",
						testRun: null,
					}),
					buildKill(T0, {
						name: "claude",
						kind: "headless run",
						jobId: "0aaaaaaa",
						testRun: null,
					}),
				),
			).toBeNull();
		});
	});

	it("reads a state file whose trip is not a recorded kill as corrupt", () => {
		fs.writeFileSync(
			file,
			JSON.stringify({ state: "tripped", trip: { pid: "x" } }),
		);
		const got = readTripwire({ file });
		expect(got.tripwire.state).toBe("armed");
		expect(got.corrupt).toContain("peak-tripwire.json");
	});

	it("reads a corrupt state file as `state-unread`, leaves it for `arm`, and never throws", () => {
		fs.writeFileSync(file, "{ torn");
		const readIncidents = vi.fn(buildNoIncidents);
		const got = gateTripwire({
			file,
			now: T0,
			readIncidents,
			readRunFiles: fakeRunStore(),
		});
		expect(got?.cause).toBe("state-unread");
		expect(got?.why).toContain("peak-tripwire.json");
		expect(readIncidents).not.toHaveBeenCalled();
		expect(fs.readFileSync(file, "utf8")).toBe("{ torn");
		armTripwire({ session: "s-reader", now: T0, file });
		expect(
			gateTripwire({
				file,
				now: T0 + 1000,
				readIncidents,
				readRunFiles: fakeRunStore(),
			}),
		).toBeNull();
		expect(
			gateTripwire({
				file,
				now: T0 + 1000 + CHECK_MS,
				readIncidents: () => {
					throw new Error("boom");
				},
				readRunFiles: fakeRunStore(),
			}),
		).toEqual({
			cause: "journal-unread",
			why: "peak tripwire check failed: boom",
		});
	});
});

describe("one state for the host, as earlyoom's kill is host-wide (#7853)", () => {
	it("clears, by one `arm` from another repo, a trip a gate in one repo recorded", () => {
		const [repoA, repoB] = ["a", "b"].map((name) => {
			const repo = path.join(dir, name);
			fs.mkdirSync(repo);
			return repo;
		});
		vi.stubEnv("WFC_REFILL_DIR", path.join(dir, "host"));
		vi.stubEnv("CLAUDE_PROJECT_DIR", repoA);
		expect(
			gateTripwire({
				now: T0 + 10_000,
				readIncidents: fakeIncidents(buildKill(T0)),
				readRunFiles: fakeRunStore(
					buildRunFile("peak", T0 - 30_000, T0 + 5000),
				),
			}),
		).toMatchObject({ cause: "tripped" });
		vi.stubEnv("CLAUDE_PROJECT_DIR", repoB);
		expect(readTripwire().tripwire.state).toBe("tripped");
		armTripwire({ session: "s-rearm", now: T0 + 20_000 });
		vi.stubEnv("CLAUDE_PROJECT_DIR", repoA);
		expect(readTripwire().tripwire).toMatchObject({
			state: "armed",
			armedBy: "s-rearm",
		});
	});
});
