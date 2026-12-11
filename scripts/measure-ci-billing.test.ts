// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { withHostConfig } from "./lib/config-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.join(__dirname, "measure-ci-billing.js");

withHostConfig({ tracker: "owner/repo" });

const stubScript = (stubDir: string) => `#!/bin/sh
p="$2"
printf '%s\\n' "$p" >> ${shellQuote(`${stubDir}/calls.log`)}
case "$p" in
*/jobs\\?*)
  id=\${p#*/runs/}; id=\${id%%/jobs*}
  f=${shellQuote(stubDir)}/jobs-"$id".json
  if [ -f "$f" ]; then cat "$f"; else echo '[{"jobs":[]}]'; fi
  ;;
*)
  day=\${p#*created=}; day=\${day%%..*}
  f=${shellQuote(stubDir)}/runs-"$day".json
  if [ -f "$f" ]; then cat "$f"; else echo '[{"total_count":0,"workflow_runs":[]}]'; fi
  ;;
esac
`;

let dir = "";
let gh = "";
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "measure-ci-billing-"));
	gh = stubGhScript(dir, stubScript(dir)).gh;
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const cacheDir = () => path.join(dir, "cache");

const run = (...argv: string[]) =>
	runInProcessAsync(SCRIPT, [...argv, "--cache", cacheDir()], {
		cwd: dir,
		env: {
			...Object.fromEntries(
				Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
			),
			WFC_GH: gh,
		},
	});

const envelope = (stdout: string) =>
	JSON.parse(stdout.slice(stdout.indexOf("{")));

const json = async (...argv: string[]) => {
	const r = await run(...argv, "--json");
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return envelope(r.stdout);
};

const readCalls = () => {
	const log = path.join(dir, "calls.log");
	return fs.existsSync(log)
		? fs.readFileSync(log, "utf8").split("\n").filter(Boolean)
		: [];
};
const readRunsCalls = () => readCalls().filter((c) => !c.includes("/jobs?"));
const readJobsCallIds = () =>
	readCalls()
		.filter((c) => c.includes("/jobs?"))
		.map((c) => c.replace(/.*\/runs\/([^/]+)\/jobs.*/, "$1"));
const readCalledDays = () =>
	readRunsCalls().map((c) => c.replace(/.*created=([0-9-]+)\.\..*/, "$1"));

const buildRunOf = (id: string, day: string, extra: object = {}) => ({
	id,
	event: "push",
	status: "completed",
	name: "ci",
	created_at: `${day}T10:00:00Z`,
	head_sha: `sha-${id}`,
	...extra,
});

const serveDay = (day: string, pages: unknown[] | string) =>
	fs.writeFileSync(
		path.join(dir, `runs-${day}.json`),
		typeof pages === "string" ? pages : JSON.stringify(pages),
	);
const serveJobs = (runId: string, pages: unknown[]) =>
	fs.writeFileSync(path.join(dir, `jobs-${runId}.json`), JSON.stringify(pages));

const serveCount = (
	day: string,
	count: number,
	{ total, event }: { total?: number | null; event?: string } = {},
) => {
	const t = total === undefined ? count : total;
	const counted = t === null ? {} : { total_count: t };
	const runs = Array.from({ length: count }, (_, i) =>
		buildRunOf(`${day}-${i}`, day, event ? { event } : {}),
	);
	const pages = [];
	for (let i = 0; i < runs.length; i += 100)
		pages.push({ ...counted, workflow_runs: runs.slice(i, i + 100) });
	serveDay(day, pages.length > 0 ? pages : [{ ...counted, workflow_runs: [] }]);
};

const readCacheEntries = () =>
	fs.existsSync(cacheDir()) ? fs.readdirSync(cacheDir()) : [];
const readRunsEntries = () =>
	readCacheEntries().filter((f) => !f.includes("_jobs_"));
const readJobsEntries = () =>
	readCacheEntries().filter((f) => f.includes("_jobs_"));

const refuses = async (argv: string[], message: RegExp | string) => {
	const r = await run(...argv);
	expect(r.status).not.toBe(0);
	expect(r.stdout + r.stderr).toMatch(message);
	expect(readCalls()).toEqual([]);
};

const args = (...extra: string[]) => [
	"--since",
	"2026-08-12",
	"--until",
	"2026-08-14",
	...extra,
];

describe("the command line", () => {
	it("takes a well-formed window", async () => {
		const a = (await json(...args())).args;
		expect(a.since).toBe("2026-08-12");
		expect(a.until).toBe("2026-08-13");
		expect(a.branch).toBe("all");
		expect(a.attempts).toBe("latest");
		expect(readCalledDays()).toEqual(["2026-08-12", "2026-08-13"]);
	});

	it("requires --since", async () => {
		await refuses(["--until", "2026-08-13"], "--since is required");
	});

	it("rejects an unpadded date, naming the accepted forms, before any API call, rather than projecting from NaN", async () => {
		await refuses(
			["--since", "2026-8-1", "--until", "2026-08-13"],
			/--since takes an RFC 3339 time .*: 2026-8-1/,
		);
	});

	it("rejects a date that is not a real day before making any API call", async () => {
		await refuses(
			["--since", "2026-13-45", "--until", "2026-08-13"],
			/--since takes an RFC 3339 time .*: 2026-13-45/,
		);
	});

	it("rejects a reversed or empty window before making any API call", async () => {
		await refuses(
			["--since", "2026-08-13", "--until", "2026-08-01"],
			"--since must fall before --until",
		);
		await refuses(
			["--since", "2026-08-13", "--until", "2026-08-13"],
			"--since must fall before --until",
		);
	});

	it.each([
		["--since", "2026-08-12T06:00:00Z", "2026-08-14"],
		["--until", "2026-08-12", "2026-08-14T00:00:01+00:00"],
		["--since", "2026-08-12T00:00:00+08:00", "2026-08-14"],
	])(
		"refuses a %s off 00:00 UTC, naming whole days, before any API call (#7554)",
		async (flag, since, until) => {
			await refuses(
				["--since", since, "--until", until],
				`${flag} ${flag === "--since" ? since : until} does not fall on 00:00 UTC; this program counts whole UTC days`,
			);
		},
	);

	it("takes an RFC 3339 bound on 00:00 UTC, its offset converted", async () => {
		await json(
			"--since",
			"2026-08-12T08:00:00+08:00",
			"--until",
			"2026-08-14T00:00:00Z",
		);
		expect(readCalledDays()).toEqual(["2026-08-12", "2026-08-13"]);
	});

	it("reads --until half-open, so 1 to 8 December bills 1-7 December (#7554)", async () => {
		vi.stubEnv("WFC_NOW", "2026-12-11T12:00:00Z");
		const out = await json("--since", "2026-12-01", "--until", "2026-12-08");
		expect(out.args.until).toBe("2026-12-07");
		expect(out.args.window).toEqual({
			since: "2026-12-01T00:00:00.000Z",
			until: "2026-12-08T00:00:00.000Z",
			label: "from 2026-12-01T00:00:00.000Z to 2026-12-08T00:00:00.000Z",
		});
		expect(readCalledDays()).toEqual([
			"2026-12-01",
			"2026-12-02",
			"2026-12-03",
			"2026-12-04",
			"2026-12-05",
			"2026-12-06",
			"2026-12-07",
		]);
	});

	it("accepts a single-day window", async () => {
		const out = await json("--since", "2026-08-13", "--until", "2026-08-14");
		expect(out.args.since).toBe("2026-08-13");
		expect(readCalledDays()).toEqual(["2026-08-13"]);
	});

	it("rejects an --attempts value the jobs API does not have, naming the two it does, before any API call", async () => {
		await refuses(args("--attempts", "newest"), /latest\|all/);
		expect((await json(...args("--attempts", "all"))).args.attempts).toBe(
			"all",
		);
	});

	it("asks the jobs API for the attempts it was given", async () => {
		serveCount("2026-08-13", 1);
		await json(...args("--attempts", "all"));
		expect(readCalls().find((c) => c.includes("/jobs?"))).toContain(
			"filter=all",
		);
	});

	it("rejects a non-numeric or negative cache age before making any API call", async () => {
		await refuses(args("--max-cache-age", "forever"), /non-negative/);
		await refuses(args("--max-cache-age", "-1"), /non-negative/);
	});

	it("converts the cache age to milliseconds", async () => {
		expect(
			(await json(...args("--max-cache-age", "2"))).args.maxCacheAgeMs,
		).toBe(2 * 86_400_000);
		expect((await json(...args())).args.maxCacheAgeMs).toBe(7 * 86_400_000);
	});

	it("takes the boolean flags without consuming the next argument", async () => {
		const a = (await json(...args("--refresh"))).args;
		expect(a.refresh).toBe(true);
		expect(a.json).toBe(true);
		expect(a.until).toBe("2026-08-13");
	});

	it("takes --branch main, narrowing off the all-branch default", async () => {
		expect((await json(...args("--branch", "main"))).args.branch).toBe("main");
	});

	it("collects a repeated --exclude-event, and excludes nothing by default", async () => {
		expect((await json(...args())).args.excludeEvents).toEqual([]);
		expect(
			(
				await json(
					...args(
						"--exclude-event",
						"pull_request",
						"--exclude-event",
						"schedule",
					),
				)
			).args.excludeEvents,
		).toEqual(["pull_request", "schedule"]);
	});

	it("takes a value joined by =", async () => {
		expect((await json(...args("--branch=all"))).args.branch).toBe("all");
		expect(
			(await json(...args("--exclude-event=pull_request"))).args.excludeEvents,
		).toEqual(["pull_request"]);
	});

	it("refuses to swallow the following flag as a value, naming the flag that needs one, before any API call", async () => {
		await refuses(args("--branch", "--json"), "--branch needs a value");
		await refuses(args("--cache"), "--cache needs a value");
		await refuses(args("--exclude-event"), /needs a value/);
		await refuses(args("--exclude-event="), /event name/);
	});

	it("takes --no-git without consuming the next argument", async () => {
		const a = (await json(...args("--no-git"))).args;
		expect(a.git).toBe(false);
		expect(a.json).toBe(true);
		expect((await json(...args())).args.git).toBe(true);
	});
});

describe("fetching the window", () => {
	const window = ["--since", "2026-08-14", "--until", "2026-08-17", "--no-git"];

	it("asks for one day at a time rather than the whole window", async () => {
		await json(...window);
		const asked = readRunsCalls();
		expect(asked).toHaveLength(3);
		expect(asked[0]).toContain("created=2026-08-14..2026-08-14");
		expect(asked[1]).toContain("created=2026-08-15..2026-08-15");
		expect(asked[2]).toContain("created=2026-08-16..2026-08-16");
	});

	it("concatenates the days into one run set, oldest day first", async () => {
		serveCount("2026-08-14", 2);
		serveCount("2026-08-15", 1);
		serveCount("2026-08-16", 3);
		const out = await json(...window);
		expect(out.summary.runs).toBe(6);
		expect(readJobsCallIds()).toEqual([
			"2026-08-14-0",
			"2026-08-14-1",
			"2026-08-15-0",
			"2026-08-16-0",
			"2026-08-16-1",
			"2026-08-16-2",
		]);
		expect(out.totalCount).toBe(6);
	});

	it("keeps every page of a day that needed more than one", async () => {
		serveCount("2026-08-14", 131);
		const out = await json(...window);
		expect(out.summary.runs).toBe(131);
		expect(readJobsCallIds().at(-1)).toBe("2026-08-14-130");
		expect(out.totalCount).toBe(131);
	});

	it("reports nothing truncated when every day arrived whole", async () => {
		serveCount("2026-08-14", 250, { event: "schedule" });
		const out = await json(...window, "--exclude-event", "schedule");
		expect(out.truncated).toBe(false);
		expect(out.truncatedDays).toEqual([]);
		expect(out.totalCount).toBe(250);
	});

	it("catches a day one run short, not just one wildly short", async () => {
		serveCount("2026-08-14", 120, { total: 121, event: "schedule" });
		const out = await json(...window, "--exclude-event", "schedule");
		expect(out.truncatedDays).toEqual(["2026-08-14"]);
	});

	it("names the day that hit the cap, not the window", async () => {
		serveCount("2026-08-14", 2, { event: "schedule" });
		serveCount("2026-08-15", 1000, { total: 1400, event: "schedule" });
		serveCount("2026-08-16", 3, { event: "schedule" });
		const r = await run(...window, "--exclude-event", "schedule");
		expect(r.status).toBe(0);
		const line = r.stdout.split("\n").find((l) => l.includes("TRUNCATED"));
		expect(line).toContain("returned 1005 of 1405 runs");
		expect(line).toMatch(/cap on 2026-08-15[;,]/);
	});

	it("counts a run returned on two days once, and says it happened", async () => {
		serveDay("2026-08-14", [
			{ total_count: 1, workflow_runs: [buildRunOf("a", "2026-08-14")] },
		]);
		serveDay("2026-08-15", [
			{ total_count: 1, workflow_runs: [buildRunOf("a", "2026-08-14")] },
		]);
		serveDay("2026-08-16", [
			{ total_count: 1, workflow_runs: [buildRunOf("b", "2026-08-16")] },
		]);
		const out = await json(...window);
		expect(readJobsCallIds()).toEqual(["a", "b"]);
		expect(out.summary.runs).toBe(2);
		expect(out.duplicates).toBe(1);
	});

	it("leaves the total null when no response carried one", async () => {
		serveDay("2026-08-14", [
			{ workflow_runs: [buildRunOf("a", "2026-08-14")] },
		]);
		serveDay("2026-08-15", [{ workflow_runs: [] }]);
		serveDay("2026-08-16", [{ workflow_runs: [] }]);
		const out = await json(...window);
		expect(out.totalCount).toBeNull();
		expect(out.truncated).toBe(false);
	});

	it("leaves the total null when only SOME days carried one", async () => {
		serveCount("2026-08-14", 200, { event: "schedule" });
		serveCount("2026-08-15", 100, { total: null, event: "schedule" });
		const r = await run(...window, "--exclude-event", "schedule", "--json");
		const out = envelope(r.stdout);
		expect(out.totalCount).toBeNull();
		expect(out.truncated).toBe(false);
	});

	it("scopes to one branch unless the scope is every branch", async () => {
		await json(...window, "--branch", "main");
		expect(readRunsCalls()[0]).toContain("branch=main&");
		fs.rmSync(path.join(dir, "calls.log"));
		await json(...window);
		expect(readRunsCalls()[0]).not.toContain("branch=");
	});
});

describe("the window that can be measured today", () => {
	const noon = Date.parse("2026-09-10T12:00:00Z");
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(noon);
	});
	afterEach(() => {
		vi.useRealTimers();
	});
	const isoDay = (offset: number) =>
		new Date(noon + offset * 86_400_000).toISOString().slice(0, 10);

	it("leaves a window that already closed alone", async () => {
		const r = await run(
			"--since",
			isoDay(-3),
			"--until",
			isoDay(-1),
			"--no-git",
		);
		expect(r.status).toBe(0);
		expect(readCalledDays()).toEqual([isoDay(-3), isoDay(-2)]);
	});

	it("defaults --until to now, billing through the last finished day", async () => {
		const r = await run("--since", isoDay(-2), "--no-git");
		expect(r.status).toBe(0);
		expect(readCalledDays()).toEqual([isoDay(-2), isoDay(-1)]);
	});

	it("refuses a --since of today, whose billing is not final", async () => {
		await refuses(
			["--since", isoDay(0)],
			"the last day whose billing is final",
		);
	});

	it("refuses an --until after now before any API call", async () => {
		await refuses(
			["--since", isoDay(-2), "--until", isoDay(5)],
			"--until must be no later than now",
		);
	});
});

describe("pushes against this checkout's history", () => {
	const day = "2026-08-14";
	const gitAt = (
		cwd: string,
		gitArgs: string[],
		date = "2020-01-01T00:00:00Z",
	) =>
		execFileSync(
			"git",
			["-c", "user.name=t", "-c", "user.email=t@example.com", ...gitArgs],
			{
				cwd,
				encoding: "utf8",
				env: {
					...Object.fromEntries(
						Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")),
					),
					GIT_AUTHOR_DATE: date,
					GIT_COMMITTER_DATE: date,
				},
			},
		).trim();
	const git = (gitArgs: string[], date: string) => gitAt(dir, gitArgs, date);
	const seeded = defineTemplate((at) => {
		gitAt(at, ["init", "-q"]);
		gitAt(at, ["commit", "-q", "--allow-empty", "-m", "seed"]);
	});
	const commit = (file: string, date: string) => {
		fs.writeFileSync(path.join(dir, file), date);
		git(["add", file], date);
		git(["commit", "-q", "-m", file], date);
		return git(["rev-parse", "HEAD"], date);
	};
	beforeEach(() => {
		seeded.instantiate(dir);
		gh = stubGhScript(dir, stubScript(dir)).gh;
	});

	it("takes each push run's head commit, once, and no other event's", async () => {
		serveDay(day, [
			{
				total_count: 4,
				workflow_runs: [
					buildRunOf("1", day, { head_sha: "aaa" }),
					buildRunOf("2", day, { head_sha: "aaa" }),
					buildRunOf("3", day, { event: "schedule", head_sha: "sss" }),
					buildRunOf("4", day, { head_sha: "bbb" }),
				],
			},
		]);
		const out = await json("--since", day, "--until", "2026-08-15");
		expect(out.gitError).toBeNull();
		expect(out.pushCommits.missingHeads).toBe(2);
	});

	it("skips a push run with no head commit rather than counting undefined", async () => {
		serveDay(day, [
			{
				total_count: 1,
				workflow_runs: [buildRunOf("1", day, { head_sha: undefined })],
			},
		]);
		const out = await json("--since", day, "--until", "2026-08-15");
		expect(out.pushCommits.missingHeads).toBe(0);
	});

	it("folds the window's commits into the pushes whose heads they reach", async () => {
		const first = commit("a.md", `${day}T09:00:00Z`);
		commit("b.js", `${day}T10:00:00Z`);
		const third = commit("c.md", `${day}T11:00:00Z`);
		serveDay(day, [
			{
				total_count: 2,
				workflow_runs: [
					buildRunOf("1", day, { head_sha: first }),
					buildRunOf("2", day, { head_sha: third }),
				],
			},
		]);
		const out = await json("--since", day, "--until", "2026-08-15");
		expect(out.pushCommits).toMatchObject({
			pushes: 1,
			commits: 2,
			truncatedFirstPush: 1,
			missingHeads: 0,
			unpushedCommits: 0,
			docsOnlyShare: 0,
		});
	});
});

describe("the response cache", () => {
	const day = "2026-08-14";
	const window = ["--since", day, "--until", "2026-08-15", "--no-git"];
	const completed = [{ total_count: 1, workflow_runs: [buildRunOf("1", day)] }];
	const inFlight = [
		{
			total_count: 1,
			workflow_runs: [buildRunOf("1", day, { status: "in_progress" })],
		},
	];

	describe("caches only a response whose every item has finished", () => {
		it("caches a runs response whose every run has completed", async () => {
			serveDay(day, completed);
			const out = await json(...window);
			expect(readRunsEntries()).toHaveLength(1);
			expect(out.inFlightSkipped).toBe(0);
		});

		it("refuses a runs response carrying one run still in progress, but still counts it", async () => {
			serveDay(day, inFlight);
			const out = await json(...window);
			expect(readRunsEntries()).toEqual([]);
			expect(out.inFlightSkipped).toBe(1);
			expect(out.summary.runs).toBe(1);
		});

		it("refuses a queued run on a later page, not just the first", async () => {
			serveDay(day, [
				{ total_count: 2, workflow_runs: [buildRunOf("1", day)] },
				{
					total_count: 2,
					workflow_runs: [buildRunOf("2", day, { status: "queued" })],
				},
			]);
			await json(...window);
			expect(readRunsEntries()).toEqual([]);
		});

		it("caches a jobs response whose every job has completed", async () => {
			serveDay(day, completed);
			serveJobs("1", [{ jobs: [{ status: "completed" }] }]);
			await json(...window);
			expect(readJobsEntries()).toHaveLength(1);
		});

		it("refuses a jobs response carrying one job still queued", async () => {
			serveDay(day, completed);
			serveJobs("1", [
				{ jobs: [{ status: "completed" }, { status: "queued" }] },
			]);
			const out = await json(...window);
			expect(readJobsEntries()).toEqual([]);
			expect(out.inFlightSkipped).toBe(1);
		});

		it("caches a day that ran nothing", async () => {
			await json(...window);
			expect(readRunsEntries()).toHaveLength(1);
		});

		it("refuses an error body, which says nothing about finality", async () => {
			serveDay(day, [{ message: "Not Found" }]);
			await json(...window);
			expect(readRunsEntries()).toEqual([]);
		});

		it("refuses a slurp that returned no pages at all", async () => {
			serveDay(day, "");
			await json(...window);
			expect(readRunsEntries()).toEqual([]);
		});
	});

	it("counts each uncached in-flight response, and warns of the floor", async () => {
		serveDay("2026-08-14", inFlight);
		serveDay("2026-08-15", [
			{
				total_count: 1,
				workflow_runs: [buildRunOf("2", "2026-08-15", { status: "queued" })],
			},
		]);
		const r = await run(
			"--since",
			"2026-08-14",
			"--until",
			"2026-08-16",
			"--no-git",
		);
		expect(r.stdout).toContain(
			"2 response(s) covered runs that had not finished",
		);
	});

	it("prints the billed window as UTC instants beside its whole days (#7554)", async () => {
		serveDay(day, completed);
		const r = await run(...window);
		expect(r.stdout).toContain(" 2026-08-14..2026-08-14 ");
		expect(r.stdout).toContain(
			"  window from 2026-08-14T00:00:00.000Z to 2026-08-15T00:00:00.000Z, half-open\n",
		);
	});

	it("serves a fresh cache entry without fetching again", async () => {
		serveDay(day, completed);
		const first = await json(...window);
		const fetched = readCalls().length;
		const second = await json(...window);
		expect(readCalls()).toHaveLength(fetched);
		expect(second.summary).toEqual(first.summary);
	});

	const corruptRunsEntry = (content: string) => {
		const [entry] = readRunsEntries();
		fs.writeFileSync(path.join(cacheDir(), entry), content);
	};

	it("refetches an entry left by an older build that cached a partial answer", async () => {
		serveDay(day, completed);
		await json(...window);
		corruptRunsEntry(JSON.stringify(inFlight));
		const out = await json(...window);
		expect(readRunsCalls()).toHaveLength(2);
		expect(out.inFlightSkipped).toBe(0);
	});

	it("refetches an entry whose pages are not page objects, rather than serving it", async () => {
		serveDay(day, completed);
		await json(...window);
		corruptRunsEntry("[null]");
		await json(...window);
		corruptRunsEntry(JSON.stringify([[{ status: "completed" }]]));
		await json(...window);
		expect(readRunsCalls()).toHaveLength(3);
	});

	it("never caches a fresh answer whose page is not a page object", async () => {
		serveDay(day, [[{ status: "completed" }]]);
		const out = await json(...window);
		expect(out.inFlightSkipped).toBe(1);
		expect(readRunsEntries()).toEqual([]);
	});

	it("drops a run row that is not an object only as an in-flight floor, never silently", async () => {
		serveDay(day, [
			{ total_count: 2, workflow_runs: [buildRunOf("1", day), "junk"] },
		]);
		const out = await json(...window);
		expect(out.summary.runs).toBe(1);
		expect(out.inFlightSkipped).toBe(1);
		expect(out.truncatedDays).toEqual([day]);
		expect(readRunsEntries()).toEqual([]);
	});

	it("refetches past --max-cache-age rather than serving a stale entry", async () => {
		serveDay(day, completed);
		await json(...window);
		const yesterday = Date.now() / 1000 - 86_400;
		for (const f of readCacheEntries())
			fs.utimesSync(path.join(cacheDir(), f), yesterday, yesterday);
		await json(...window, "--max-cache-age", "0.04");
		expect(readRunsCalls()).toHaveLength(2);
	});

	it("--refresh bypasses the entry it then overwrites", async () => {
		serveDay(day, completed);
		await json(...window);
		const entries = readCacheEntries();
		await json(...window, "--refresh");
		expect(readRunsCalls()).toHaveLength(2);
		expect(readCacheEntries()).toEqual(entries);
	});
});
