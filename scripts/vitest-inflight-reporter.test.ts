// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { takeRunReport } from "./lib/suite-handoff.js";
import { notRunIds, TIMINGS_ENV } from "./lib/test-file-timings.js";
import { INFLIGHT_ENV, lastBeat, readRecord } from "./lib/test-inflight.js";
import { main } from "./run-vitest.js";

const REPO = path.resolve(__dirname, "..");
// guess: outlasts the run's start-up silence, #1149
const STALL = 4000;
const PARK = 8000;

let dir: string;

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

function fixture() {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-park-")));
	const at = (name: string) => JSON.stringify(path.join(dir, name));
	fs.writeFileSync(
		path.join(dir, "vitest.config.mjs"),
		`export default { test: { globals: true, environment: "node", pool: "forks",
  maxWorkers: 2, include: ["*.test.mjs"], testTimeout: 60000,
  reporters: ["default", ${JSON.stringify(path.join(REPO, "scripts", "vitest-inflight-reporter.ts"))}] } };\n`,
	);
	fs.writeFileSync(
		path.join(dir, "a-parked.test.mjs"),
		`import fs from "node:fs";
test("parks", async () => {
  while (!fs.existsSync(${at("b-started")})) await new Promise((r) => setTimeout(r, 20));
  fs.writeFileSync(${at("park-start")}, String(Date.now()));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${PARK});
  fs.writeFileSync(${at("park-end")}, String(Date.now()));
});\n`,
	);
	fs.writeFileSync(
		path.join(dir, "b-live.test.mjs"),
		`import fs from "node:fs";
beforeAll(() => fs.writeFileSync(${at("b-started")}, ""));
for (let i = 0; i < 1000; i++)
  test("t" + i, async () => {
    if (fs.existsSync(${at("park-end")})) return;
    await new Promise((r) => setTimeout(r, 100));
  });\n`,
	);
}

it.each([
	"onTestCaseReady",
	"onTestCaseResult",
	"onHookStart",
	"onHookEnd",
] as const)("beats on %s", async (hook) => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-beat-")));
	const file = path.join(dir, "inflight.json");
	vi.stubEnv(INFLIGHT_ENV, file);
	const { default: Reporter } = await import("./vitest-inflight-reporter.ts");
	const reporter = new Reporter();
	reporter.onTestRunStart();
	const past = new Date(Date.now() - 60_000);
	fs.utimesSync(file, past, past);

	reporter[hook]();

	expect(lastBeat(file)).toBeGreaterThan(past.getTime() + 30_000);
});

it("marks the record as tearing down at the run's end, keeping what finished (#7658)", async () => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-end-")));
	const file = path.join(dir, "inflight.json");
	vi.stubEnv(INFLIGHT_ENV, file);
	vi.stubEnv(TIMINGS_ENV, "");
	const { default: Reporter } = await import("./vitest-inflight-reporter.ts");
	const reporter = new Reporter();
	const module = { moduleId: path.join(dir, "a.test.ts") };

	reporter.onTestRunStart();
	reporter.onTestModuleQueued(module);
	reporter.onTestModuleEnd(module);
	reporter.onTestRunEnd();
	takeRunReport();

	expect(readRecord(file)).toMatchObject({
		open: [],
		finished: [module.moduleId],
		teardown: "the reporters' end of run",
	});
});

it("records the files the run scheduled as it starts (#2696)", async () => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-sched-")));
	const file = path.join(dir, "inflight.json");
	vi.stubEnv(INFLIGHT_ENV, file);
	const { default: Reporter } = await import("./vitest-inflight-reporter.ts");
	const reporter = new Reporter();
	const a = path.join(dir, "a.test.ts");
	const b = path.join(dir, "b.test.ts");

	reporter.onTestRunStart([{ moduleId: a }, { moduleId: b }]);

	expect(readRecord(file).scheduled).toEqual([a, b]);
});

it("leaves each file's queued-to-end seconds and its cases that did not run, named by their suite titles as CI's JSON report names them, where the wrapper names a file", async () => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-span-")));
	const file = path.join(dir, "timings.json");
	vi.stubEnv(INFLIGHT_ENV, path.join(dir, "inflight.json"));
	vi.stubEnv(TIMINGS_ENV, file);
	vi.useFakeTimers({ toFake: ["performance"] });
	const { default: Reporter } = await import("./vitest-inflight-reporter.ts");
	const reporter = new Reporter();
	const states = ["passed", "failed", "skipped", "pending"];
	const moduleNode = { type: "module", name: "a.test.ts" };
	const outer = { type: "suite", name: "outer", parent: moduleNode };
	const inner = { type: "suite", name: "inner", parent: outer };
	const module = {
		moduleId: path.join(dir, "a.test.ts"),
		children: {
			allTests: () =>
				states.map((state) => ({
					type: "test",
					name: state,
					parent: state === "pending" ? moduleNode : inner,
					result: () => ({ state }),
				})),
		},
	};

	reporter.onTestRunStart();
	reporter.onTestModuleQueued(module);
	vi.advanceTimersByTime(12_500);
	reporter.onTestModuleCollected(module);
	reporter.onTestModuleEnd(module);
	reporter.onTestRunEnd();

	expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({
		seconds: { [module.moduleId]: 12.5 },
		notRun: {
			[module.moduleId]: notRunIds([
				{ titles: ["outer", "inner", "skipped"], state: "skipped" },
				{ titles: ["pending"], state: "pending" },
			]),
		},
	});
});

it("hands the run's slowest files to the pass marker's run report", async () => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wfc-slow-")));
	vi.stubEnv(INFLIGHT_ENV, path.join(dir, "inflight.json"));
	vi.stubEnv(TIMINGS_ENV, "");
	vi.useFakeTimers({ toFake: ["performance"] });
	const { default: Reporter } = await import("./vitest-inflight-reporter.ts");
	const reporter = new Reporter();
	reporter.onInit({ config: { root: dir } });
	const module = { moduleId: path.join(dir, "lib", "a.test.ts") };

	reporter.onTestRunStart();
	reporter.onTestModuleQueued(module);
	vi.advanceTimersByTime(12_500);
	reporter.onTestModuleEnd(module);
	reporter.onTestRunEnd();

	expect(takeRunReport().slowest).toEqual([
		{ file: path.join("lib", "a.test.ts"), seconds: 12.5 },
	]);
});

it("keeps a run alive on test events alone while another worker is parked", async () => {
	fixture();
	const chunks: number[] = [];
	const said: string[] = [];
	for (const s of [process.stdout, process.stderr])
		vi.spyOn(s, "write").mockImplementation((chunk) => {
			chunks.push(Date.now());
			said.push(String(chunk));
			return true;
		});

	const code = await main(["--shared", "--full=coverage"], {
		root: dir,
		bin: path.join(REPO, "node_modules", ".bin", "vitest"),
		stall: STALL,
		inflightFile: path.join(dir, "inflight.json"),
		out: { write: () => true },
	});
	vi.restoreAllMocks();

	const start = Number(fs.readFileSync(path.join(dir, "park-start"), "utf8"));
	const end = Number(fs.readFileSync(path.join(dir, "park-end"), "utf8"));
	expect(said.join("")).not.toContain("SUITE STALLED");
	expect(code).toBe(0);
	expect(end - start).toBeGreaterThan(STALL);
	expect(chunks.filter((t) => t > start && t < end)).toEqual([]);
}, 120_000);
