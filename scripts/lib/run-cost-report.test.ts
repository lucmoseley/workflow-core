// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { coreFile } from "./core-path-testkit.ts";
import { buildPrintedAnswer, stubGhRoutes } from "./gh-stub.ts";
import { reportForRun, reportForVitestTimings } from "./run-cost-report.js";
import { runInProcess } from "./run-in-process.js";

const PROGRAM = path.join(__dirname, "run-cost-report.js");
const GB = 1024 ** 3;
const LOADED = {
	platform: "linux",
	loadavg: () => [1.5, 1, 1],
	freemem: () => 4 * GB,
};

let repo: string;
let base: string;
let record: string;

const cleanEnv = () =>
	Object.fromEntries(
		Object.entries(process.env).filter(
			([k]) =>
				!k.startsWith("GIT_") && k !== "CI" && k !== "CLAUDE_PROJECT_DIR",
		),
	);
const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
		cwd: repo,
		encoding: "utf8",
		env: cleanEnv(),
	}).trim();
const put = (rel: string) => fs.writeFileSync(path.join(repo, rel), "x\n");
const CI_RUN = "CI run 41 at a21957804bab";

beforeAll(() => {
	repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "run-cost-")));
	record = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "run-cost-record-")),
		"timings.csv",
	);
	fs.writeFileSync(
		record,
		"# run: 41\n# sha: a21957804bab1b9a5f2cad86422dda877968fdae\nfile,seconds,tests,status,notRun\nold.test.ts,8.00,3,passed,\nsame.test.ts,5.00,2,passed,\ncited.test.ts,4.00,1,passed,\nlive.contract.test.ts,0.50,6,passed,live1 live2\nfull.test.ts,4.00,1,passed,\n",
	);
	git("init", "-q", "-b", "main");
	put("old.test.ts");
	put("bare.test.ts");
	put("same.test.ts");
	put("live.contract.test.ts");
	put("full.test.ts");
	fs.writeFileSync(
		path.join(repo, "kept.test.py"),
		"#!/usr/bin/env python3\n\n# acme/tracker#432 #733\n# full-sweep-only: #5\nimport os\n# #99\n",
	);
	fs.writeFileSync(path.join(repo, "cited.test.ts"), "// #733\n");
	git("add", ".");
	git("commit", "-qm", "base");
	base = git("rev-parse", "HEAD");
	git("update-ref", "refs/remotes/origin/main", base);
	fs.appendFileSync(path.join(repo, "old.test.ts"), "y\n");
	fs.appendFileSync(path.join(repo, "bare.test.ts"), "y\n");
	fs.appendFileSync(path.join(repo, "kept.test.py"), "y = 1\n");
	fs.appendFileSync(path.join(repo, "live.contract.test.ts"), "y\n");
	fs.appendFileSync(path.join(repo, "full.test.ts"), "y\n");
	put("committed.test.ts");
	put("a.test.ts");
	put("b.test.ts");
	fs.appendFileSync(path.join(repo, "cited.test.ts"), "y\n");
	fs.writeFileSync(
		path.join(repo, "new-cited.test.ts"),
		"// acme/tracker#432\n",
	);
	git("add", ".");
	git("commit", "-qm", "since");
	put("fresh.test.ts");
});
afterAll(() => {
	fs.rmSync(repo, { recursive: true, force: true });
	fs.rmSync(path.dirname(record), { recursive: true, force: true });
});

describe("reportForRun", () => {
	beforeEach(() => {
		for (const key of Object.keys(process.env))
			if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
		vi.stubEnv("CI", "");
		vi.stubEnv("WFC_SHARD_TIMINGS", record);
	});

	type Found =
		| {
				tickets: { number: number; title: string }[];
				rolling: { number: number; title: string } | null;
		  }
		| { failed: string };
	const None: Found = { tickets: [], rolling: null };

	const report = (
		timings: Record<string, number>,
		{
			unit = undefined as "seconds" | "worker-seconds" | undefined,
			machine = {} as Partial<typeof LOADED>,
			found = None as Found,
			notRun = {} as Record<string, string[]>,
		} = {},
	) =>
		reportForRun(repo, timings, {
			notRun,
			machine: { ...LOADED, ...machine },
			findTicket: () => found,
			...(unit ? { unit } : {}),
		});

	it("names a new or changed file over budget and not one at it, with a summary counting both", () => {
		expect(report({ "a.test.ts": 9.96, "b.test.ts": 10.2 })).toEqual([
			`RUN COST: b.test.ts took 10.2 s, over the 10 s budget — new since ${base}: make it cheaper, or say why in its header (base §X8 (5)).`,
			`RUN COST: 1 of 2 new or changed test file(s) over the 10 s budget, 0 grown past 2.5x their CI record and 0 pre-existing without one, against ${base}; load 1.50 (1 min), 4.0 GB available. A report, never a refusal (mantahostels#2255).`,
		]);
	});

	it("leaves a file at exactly the budget unnamed", () => {
		expect(report({ "a.test.ts": 10 })).toHaveLength(1);
	});

	it("excepts a pre-existing file at exactly 2.5x its CI record, naming its open ticket, and marks a file absent from the base new", () => {
		const lines = report(
			{ "old.test.ts": 20, "a.test.ts": 12 },
			{
				found: {
					tickets: [{ number: 7, title: "Cut old.test.ts" }],
					rolling: null,
				},
			},
		);
		expect(lines[0]).toBe(
			`RUN COST: old.test.ts took 20.0 s, over the 10 s budget — pre-existing at ${base}, within 2.5x of its 8.0 s on ${CI_RUN}, so base §X8 (5) excepts it; its speed-up's open ticket: #7 (Cut old.test.ts).`,
		);
		expect(lines[1]).toContain("a.test.ts took 12.0 s");
		expect(lines[1]).toContain(`new since ${base}`);
	});

	it("points a pre-existing file no ticket names at the open rolling ticket, filing none of its own", () => {
		const [line] = report(
			{ "old.test.ts": 20 },
			{
				found: {
					tickets: [],
					rolling: { number: 9, title: "Test files over their speed budget" },
				},
			},
		);
		expect(line).toContain(
			"its speed-up's open ticket: none of its own: it belongs on #9 (Test files over their speed budget), which the daily repo-checks run rewrites from CI times — file no ticket for it.",
		);
	});

	it("names a pre-existing file past 2.5x its CI record as grown, with both times, and counts it", () => {
		const lines = report({ "old.test.ts": 20.1 });
		expect(lines).toEqual([
			`RUN COST: old.test.ts took 20.1 s, 2.51x its 8.0 s on ${CI_RUN} — grown past the 2.5x noise band: make it cheaper, or say why in its header (base §X8 (5)).`,
			`RUN COST: 1 of 1 new or changed test file(s) over the 10 s budget, 1 grown past 2.5x their CI record and 0 pre-existing without one, against ${base}; load 1.50 (1 min), 4.0 GB available. A report, never a refusal (mantahostels#2255).`,
		]);
	});

	it("never calls a file grown whose live cases CI skipped, as gh.contract.test.ts's are: the two times are not like for like (#6398)", () => {
		expect(
			report(
				{ "live.contract.test.ts": 53.7 },
				{ notRun: { "live.contract.test.ts": [] } },
			),
		).toEqual([
			`RUN COST: live.contract.test.ts took 53.7 s, over the 10 s budget — pre-existing at ${base}, unjudged, this run running 2 of the 2 cases ${CI_RUN} did not, so the two timed different cases; its speed-up's open ticket: none of its own: the daily repo-checks run lists it on the one rolling ticket, "Test files over their speed budget" once 7 of its last 8 CI runs are over budget, unless a comment there says why it needs the time — file no ticket for it.`,
			`RUN COST: 1 of 1 new or changed test file(s) over the 10 s budget, 0 grown past 2.5x their CI record and 0 pre-existing without one and 1 not like for like with their CI row, against ${base}; load 1.50 (1 min), 4.0 GB available. A report, never a refusal (mantahostels#2255).`,
		]);
	});

	it("never calls a name-filtered run grown that ran CI's skipped live cases, however many others it skipped (#6410)", () => {
		expect(
			report(
				{ "live.contract.test.ts": 53.7 },
				{
					notRun: {
						"live.contract.test.ts": ["off1", "off2", "off3", "off4"],
					},
				},
			)[0],
		).toContain(
			`unjudged, this run running 2 of the 2 cases ${CI_RUN} did not, so the two timed different cases;`,
		);
	});

	it("judges a file whose run skipped every case CI skipped, so its growth still shows", () => {
		for (const notRun of [
			["live1", "live2"],
			["live1", "live2", "off1"],
		])
			expect(
				report(
					{ "live.contract.test.ts": 12 },
					{ notRun: { "live.contract.test.ts": notRun } },
				)[0],
			).toContain("24.00x its 0.5 s");
	});

	it("calls a file unjudged where this run named none of its cases not run, as a runner of the CLI's does, never grown", () => {
		expect(report({ "live.contract.test.ts": 53.7 })[0]).toContain(
			`unjudged, ${CI_RUN} not running 2 of its cases and this run naming none of its own, so the two may have timed different cases;`,
		);
	});

	it("judges a file whose CI row ran every case, whatever this run skipped", () => {
		expect(report({ "full.test.ts": 30 })[0]).toContain("7.50x its 4.0 s");
	});

	it("calls a file unjudged where its CI record names no cases not run, as one written before #6410 does, never grown", () => {
		const old = path.join(path.dirname(record), "old.csv");
		fs.writeFileSync(
			old,
			"# run: 41\n# sha: a21957804bab1b9a5f2cad86422dda877968fdae\nfile,seconds,tests,status,skipped\nfull.test.ts,4.00,1,passed,0\n",
		);
		vi.stubEnv("WFC_SHARD_TIMINGS", old);
		expect(report({ "full.test.ts": 30 })[0]).toContain(
			`unjudged, ${CI_RUN} naming none of its cases that did not run, so the two may have timed different cases;`,
		);
	});

	it("never calls a file under the budget grown, however far past its record", () => {
		expect(report({ "old.test.ts": 9.9 })[0]).toContain(
			"0 of 1 new or changed test file(s) over the 10 s budget, 0 grown",
		);
	});

	it("calls a pre-existing file with no record unjudged, never excepted, and says no open ticket's title names it", () => {
		expect(report({ "bare.test.ts": 15 })[0]).toBe(
			`RUN COST: bare.test.ts took 15.0 s, over the 10 s budget — pre-existing at ${base}, unjudged, ${CI_RUN} holding no row for it; its speed-up's open ticket: none of its own: the daily repo-checks run lists it on the one rolling ticket, "Test files over their speed budget" once 7 of its last 8 CI runs are over budget, unless a comment there says why it needs the time — file no ticket for it.`,
		);
	});

	it("names the issues a pre-existing file's header cites where no open ticket names it, skipping a directive and any line past the first code", () => {
		expect(report({ "kept.test.py": 15 })[0]).toBe(
			`RUN COST: kept.test.py took 15.0 s, over the 10 s budget — pre-existing at ${base}, unjudged, ${CI_RUN} holding no row for it; its speed-up's open ticket: none of its own: the daily repo-checks run lists it on the one rolling ticket, "Test files over their speed budget" once 7 of its last 8 CI runs are over budget, unless a comment there says why it needs the time — file no ticket for it; its header cites acme/tracker#432, #733.`,
		);
	});

	it("names the issues a new or grown file's header cites, after the ask to make it cheaper", () => {
		expect(report({ "new-cited.test.ts": 12 })[0]).toBe(
			`RUN COST: new-cited.test.ts took 12.0 s, over the 10 s budget — new since ${base}: make it cheaper, or say why in its header (base §X8 (5)); its header cites acme/tracker#432.`,
		);
		expect(report({ "cited.test.ts": 11 })[0]).toBe(
			`RUN COST: cited.test.ts took 11.0 s, 2.75x its 4.0 s on ${CI_RUN} — grown past the 2.5x noise band: make it cheaper, or say why in its header (base §X8 (5)); its header cites #733.`,
		);
	});

	it("names the header's issues where the ticket lookup failed, and only the open ticket where one names the file", () => {
		expect(
			report({ "kept.test.py": 15 }, { found: { failed: "gh: offline" } })[0],
		).toMatch(
			/open ticket: unknown: the open-ticket lookup failed \(gh: offline\); its header cites acme\/tracker#432, #733\.$/,
		);
		expect(
			report(
				{ "kept.test.py": 15 },
				{
					found: {
						tickets: [{ number: 8, title: "Cut kept.test.py" }],
						rolling: null,
					},
				},
			)[0],
		).toMatch(/open ticket: #8 \(Cut kept\.test\.py\)\.$/);
	});

	it("calls a pre-existing file unjudged, saying no record was read, where none can be", () => {
		vi.stubEnv("WFC_SHARD_TIMINGS", path.join(repo, "absent.csv"));
		expect(report({ "old.test.ts": 25 })[0]).toBe(
			`RUN COST: old.test.ts took 25.0 s, over the 10 s budget — pre-existing at ${base}, unjudged, no CI record read; its speed-up's open ticket: none of its own: the daily repo-checks run lists it on the one rolling ticket, "Test files over their speed budget" once 7 of its last 8 CI runs are over budget, unless a comment there says why it needs the time — file no ticket for it.`,
		);
	});

	it("reads CI's empty dataset as no record, never as a run named none", () => {
		const empty = path.join(path.dirname(record), "empty.csv");
		fs.writeFileSync(empty, "# run: none\nfile,seconds,tests,status\n");
		vi.stubEnv("WFC_SHARD_TIMINGS", empty);
		expect(report({ "old.test.ts": 25 })[0]).toContain(
			"unjudged, no CI record read;",
		);
	});

	it("says why the CI record was not refreshed, in its summary", () => {
		vi.stubEnv("WFC_SHARD_TIMINGS", "");
		const lines = reportForRun(
			repo,
			{ "old.test.ts": 25 },
			{
				machine: LOADED,
				findTicket: () => None,
				timings: {
					now: Date.parse("2026-11-09T00:00:00Z"),
					fetch: () => {
						throw new Error("HTTP 502: Bad Gateway");
					},
				},
			},
		);
		expect(lines[0]).toContain("unjudged, no CI record read;");
		expect(lines[1]).toContain(
			"against " +
				base +
				"; CI record not refreshed (HTTP 502: Bad Gateway); load 1.50",
		);
		fs.rmSync(path.join(repo, ".git", "workflow-core"), {
			recursive: true,
			force: true,
		});
	});

	it("names every open ticket, and says so where the lookup failed", () => {
		const two = {
			tickets: [
				{ number: 3, title: "Cut old.test.ts" },
				{ number: 9, title: "Split old.test.ts" },
			],
			rolling: null,
		};
		expect(report({ "old.test.ts": 15 }, { found: two })[0]).toMatch(
			/open ticket: #3 \(Cut old\.test\.ts\), #9 \(Split old\.test\.ts\)\.$/,
		);
		expect(
			report({ "old.test.ts": 15 }, { found: { failed: "gh: offline" } })[0],
		).toMatch(
			/open ticket: unknown: the open-ticket lookup failed \(gh: offline\)\.$/,
		);
	});

	it("prints the summary with zero over budget, so none-over reads apart from no report", () => {
		expect(report({ "a.test.ts": 2 })).toEqual([
			`RUN COST: 0 of 1 new or changed test file(s) over the 10 s budget, 0 grown past 2.5x their CI record and 0 pre-existing without one, against ${base}; load 1.50 (1 min), 4.0 GB available. A report, never a refusal (mantahostels#2255).`,
		]);
	});

	it("prints nothing where the run timed no new or changed file, however slow a reader of the diff was", () => {
		expect(report({ "same.test.ts": 60 })).toEqual([]);
	});

	it("asks a slow pytest file for a comment on the rolling ticket, which no CI sweep fills", () => {
		const [line] = report(
			{ "old.test.ts": 20 },
			{
				unit: "worker-seconds",
				found: {
					tickets: [],
					rolling: { number: 9, title: "Test files over their speed budget" },
				},
			},
		);
		expect(line).toContain(
			"none of its own: no CI sweep times a pytest file, so comment a line naming it on #9 (Test files over their speed budget) — file no ticket for it.",
		);
	});

	it("labels a pytest figure worker-seconds", () => {
		expect(
			report({ "a.test.ts": 11 }, { unit: "worker-seconds" })[0],
		).toContain("a.test.ts took 11.0 worker-seconds, over the 10 s budget");
	});

	it("says load and memory are unknown where the platform gives neither", () => {
		const unknown = "load unknown (1 min), available memory unknown.";
		expect(
			report(
				{ "a.test.ts": 1 },
				{
					machine: {
						platform: "win32",
						loadavg: () => [0, 0, 0],
						freemem: () => Number.NaN,
					},
				},
			)[0],
		).toContain(unknown);
		expect(
			report(
				{ "a.test.ts": 1 },
				{ machine: { loadavg: () => [], freemem: () => 0 } },
			)[0],
		).toContain(unknown);
	});

	it("under CI judges every file the record holds, changed or not, printing only the grown ones and never a ticket", () => {
		vi.stubEnv("CI", "true");
		const findTicket = vi.fn(() => None);
		const lines = reportForRun(
			repo,
			{
				"same.test.ts": 12.6,
				"old.test.ts": 15,
				"a.test.ts": 30,
				"b.test.ts": 1,
			},
			{ machine: LOADED, findTicket },
		);
		expect(lines).toEqual([
			`RUN COST: same.test.ts took 12.6 s, 2.52x its 5.0 s on ${CI_RUN} — grown past the 2.5x noise band: make it cheaper, or say why in its header (base §X8 (5)).`,
			`RUN COST: 1 of 2 test file(s) in ${CI_RUN} grown past 2.5x their row, against ${base}; load 1.50 (1 min), 4.0 GB available. A report, never a refusal (mantahostels#2255).`,
		]);
		expect(findTicket).not.toHaveBeenCalled();
	});

	it("under CI prints nothing where the run timed no file the record holds", () => {
		vi.stubEnv("CI", "true");
		expect(report({ "a.test.ts": 30 })).toEqual([]);
	});

	it("turns a failure inside into one fail-open line rather than a throw", () => {
		const freemem = () => {
			throw new Error("no meminfo");
		};
		expect(report({ "a.test.ts": 1 }, { machine: { freemem } })).toEqual([
			"RUN COST: the report failed and printed nothing else; the suite's verdict stands (#1880): no meminfo",
		]);
	});
});

describe("reportForVitestTimings", () => {
	let scratch: string;

	beforeEach(() => {
		for (const key of Object.keys(process.env))
			if (key.startsWith("GIT_")) vi.stubEnv(key, undefined);
		vi.stubEnv("CI", "");
		vi.stubEnv("WFC_SHARD_TIMINGS", record);
		vi.stubEnv("WFC_GH", "/nonexistent/gh");
		scratch = fs.mkdtempSync(path.join(os.tmpdir(), "run-cost-record-"));
		return () => fs.rmSync(scratch, { recursive: true, force: true });
	});

	const recordOf = (body: string) => {
		const file = path.join(scratch, "timings.json");
		fs.writeFileSync(file, body);
		return reportForVitestTimings(repo, file);
	};

	it("reads each file's cases not run beside its seconds, judging growth like for like", () => {
		expect(
			recordOf(
				JSON.stringify({
					seconds: { "live.contract.test.ts": 12 },
					notRun: { "live.contract.test.ts": ["live1", "live2"] },
				}),
			)[0],
		).toContain("live.contract.test.ts took 12.0 s, 24.00x its 0.5 s");
	});

	it.each([
		[
			"an array",
			"[]",
			"the timings are not a JSON object of seconds and cases not run",
		],
		[
			"cases not run that are not an object",
			JSON.stringify({ seconds: {}, notRun: [] }),
			"the cases not run are not a JSON object of file to list of case ids",
		],
		[
			"cases not run that are not a list of ids",
			JSON.stringify({ seconds: {}, notRun: { "a.test.ts": 2 } }),
			"a.test.ts's cases not run are not a list of case ids",
		],
	])("fails open on %s, naming the fault", (_what, body, fault) => {
		expect(recordOf(body)).toEqual([
			`RUN COST: the report failed and printed nothing else; the suite's verdict stands (#1880): ${fault}`,
		]);
	});
});

describe("the program entry", () => {
	let scratch: string;

	beforeEach(() => {
		scratch = fs.mkdtempSync(path.join(os.tmpdir(), "run-cost-timings-"));
		return () => fs.rmSync(scratch, { recursive: true, force: true });
	});

	const routes = {
		"issue list --state open --limit 1000 --json number,title":
			buildPrintedAnswer(
				JSON.stringify([
					{ number: 12, title: "Cut old.test.ts" },
					{ number: 13, title: "Cut bold.test.tsx" },
					{ number: 14, title: "Something else" },
				]),
			),
	};

	const run = (
		body: string,
		argv?: string[],
		{
			extraEnv = {} as Record<string, string>,
			ghFailing = false,
			log = undefined as string | undefined,
		} = {},
	) => {
		const file = path.join(scratch, "timings.json");
		fs.writeFileSync(file, body);
		const stub = stubGhRoutes(scratch, routes, { failing: ghFailing, log });
		return runInProcess(PROGRAM, argv ?? [file], {
			cwd: repo,
			env: {
				...cleanEnv(),
				...stub.env,
				WFC_SHARD_TIMINGS: record,
				...extraEnv,
			},
		});
	};

	it("names new, committed and untracked files against the merge-base, marks the changed one pre-existing, and skips an unchanged reader", () => {
		const r = run(
			JSON.stringify({
				"old.test.ts": 20,
				"committed.test.ts": 15,
				[path.join(repo, "fresh.test.ts")]: 12,
				"same.test.ts": 99,
			}),
		);
		expect(r.status).toBe(0);
		const lines = r.stdout.trimEnd().split("\n");
		expect(lines).toHaveLength(4);
		expect(lines[0]).toContain(
			`old.test.ts took 20.0 s, over the 10 s budget — pre-existing at ${base}`,
		);
		expect(lines[0]).toContain("open ticket: #12 (Cut old.test.ts).");
		expect(lines[1]).toContain(
			`committed.test.ts took 15.0 s, over the 10 s budget — new since ${base}`,
		);
		expect(lines[2]).toContain(
			`fresh.test.ts took 12.0 s, over the 10 s budget — new since ${base}`,
		);
		expect(lines[3]).toMatch(
			new RegExp(
				`^RUN COST: 3 of 3 new or changed test file\\(s\\) over the 10 s budget, 0 grown past 2\\.5x their CI record and 0 pre-existing without one, against ${base}; `,
			),
		);
		expect(r.stdout).not.toContain("same.test.ts");
	});

	it("fails open on malformed JSON with one line and exit 0", () => {
		const r = run("{not json");
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(
			/^RUN COST: the report failed and printed nothing else; the suite's verdict stands \(#1880\): the timings are not JSON/,
		);
		expect(r.stdout.trimEnd().split("\n")).toHaveLength(1);
	});

	it("prints its fail-open line under CI too, and still exits 0", () => {
		const r = run("{not json", undefined, { extraEnv: { CI: "true" } });
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^RUN COST: the report failed/);
	});

	it("lists the open issues once for every pre-existing file over budget", () => {
		const log = path.join(scratch, "gh.log");
		const r = run(
			JSON.stringify({ "old.test.ts": 20, "bare.test.ts": 15 }),
			undefined,
			{ log },
		);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("open ticket: #12 (Cut old.test.ts).");
		expect(r.stdout).toContain(
			"bare.test.ts took 15.0 s, over the 10 s budget — pre-existing",
		);
		expect(r.stdout).toContain("none of its own");
		expect(fs.readFileSync(log, "utf8").trimEnd().split("\n")).toHaveLength(1);
	});

	it("says the ticket lookup failed where gh cannot answer, and still exits 0", () => {
		const r = run(JSON.stringify({ "bare.test.ts": 15 }), undefined, {
			ghFailing: true,
		});
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"open ticket: unknown: the open-ticket lookup failed (",
		);
	});

	it("fails open on a figure that is not a number, naming the file", () => {
		const r = run(JSON.stringify({ "old.test.ts": "slow" }));
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("old.test.ts's seconds are not a number");
	});

	it("fails open with its usage on a missing argument, still exiting 0", () => {
		const r = run("{}", []);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`usage: node ${coreFile("scripts/lib/run-cost-report.js")} <timings.json>`,
		);
	});
});
