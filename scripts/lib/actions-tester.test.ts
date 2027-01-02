// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	adopterTester,
	type Job,
	queueTester,
	type Rival,
	type Run,
} from "./actions-tester.js";
import { RECORDED_SHAPES } from "./gh-fake.js";
import { installGhStubServer } from "./gh-stub.js";
import { defineTemplate } from "./git-fixture.ts";
import { readJsonl } from "./jsonl.js";
import {
	ADOPTER_WORKFLOWS,
	GROUP_STEP,
	RETRY_STEP,
	shardJobName,
} from "./lander-job-names.js";
import { markersDir } from "./marker-root.js";
import { noop } from "./noop.js";
import type { Placement } from "./queue-lander.js";
import { CLEARED, STILL_FAILING } from "./suite-output.js";
import { loadWorkflow } from "./workflow-yaml-testkit.ts";

const require = createRequire(__filename);
const {
	PushRefused,
}: typeof import("./network-fault.js") = require("./network-fault.js");

const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

const BATCH0 = { kind: "batch", slot: 0 } as const;
const ISO1 = { kind: "iso", k: 1 } as const;
const BASE = { kind: "iso", k: "base" } as const;

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
${RECORDED_SHAPES}
const at = (f) => path.join(env.GH_STUB_DIR, f);
const a = JSON.parse(fs.readFileSync(at("gh-stub.json"), "utf8"));
const print = (kind, v) => out(asRecorded(kind, v));
if (a.stub === "failedRun") {
	out(argv[1] === "list" ? asRecorded("runList", a.list) : argv.includes("--log-failed") ? a.log : asRecorded("runJobs", a.jobs));
} else if (a.stub === "isoSuite") {
	const filtered = ["--branch", "--event", "--commit"].some((f) => argv.includes(f));
	if (argv[0] === "run" && argv[1] === "cancel") {
		fs.writeFileSync(at("cancelled"), argv[2]);
	} else if (argv[0] === "workflow") {
		const field = (k) => argv.find((x) => x.startsWith(k + "=")).slice(k.length + 1);
		fs.writeFileSync(at("nonce"), field("sha") + " " + field("nonce"));
	} else if (argv[1] === "list" && argv.includes("named-rerun.yml")) {
		if (filtered) exit(1);
		print("runList", [{ databaseId: 8, conclusion: "success",
			displayTitle: "named-rerun " + fs.readFileSync(at("nonce"), "utf8") }]);
	} else if (argv[1] === "list") {
		if (filtered) exit(1);
		print("runList", [...a.suite, ...a.list]);
	} else print("runJobs", a.jobs);
} else if (a.stub === "adopter") {
	fs.appendFileSync(at("argv.log"), argv.join(" ") + "\\n");
	if (argv[0] === "workflow") { err("HTTP 403: Resource not accessible by integration"); exit(1); }
	if (argv[1] === "list") print("runList", a.list);
	else print("runJobs", { jobs: [{ name: "Vitest (1/1)", conclusion: "success" }, { name: "Suite passed", conclusion: "success" }] });
} else {
	err("gh stub: no fixture named " + a.stub + "\\n");
	exit(1);
}
`);

const stubGh = (
	dir: string,
	fixture: { stub: "failedRun" | "isoSuite" | "adopter"; [k: string]: unknown },
) => {
	fs.writeFileSync(path.join(dir, "gh-stub.json"), JSON.stringify(fixture));
	vi.stubEnv("WFC_GH", serveGh(dir).gh);
};

let tmp: string | null = null;
const namedRoots: string[] = [];
afterEach(() => {
	for (const dir of [tmp, ...namedRoots.splice(0)])
		if (dir) fs.rmSync(dir, { recursive: true, force: true });
	tmp = null;
});

const buildRun = (
	id: number,
	conclusion: string | null,
	{ headSha = SHA, attempt = 1 } = {},
): Run => ({ databaseId: id, headSha, attempt, conclusion });

const STARTED = "2026-12-02T19:00:00Z";
const buildPushTo = (headBranch: string) => ({
	headBranch,
	event: "push",
	startedAt: STARTED,
});

const shards = (...conclusions: (string | null)[]): Job[] =>
	conclusions.map((conclusion, i) => ({
		name: `Full suite / Vitest (${i + 1}/${conclusions.length})`,
		conclusion,
	}));

const SUITE_PASSED: Job = { name: "Suite passed", conclusion: "success" };

const FAILED_LOG = [
	"Full suite / Vitest (2/6)\tVitest\t2026-10-27T08:30:01.1234567Z \u001b[31m FAIL \u001b[39m scripts/lib/a.test.ts > a > b",
	"Full suite / Vitest (2/6)\tVitest\t2026-10-27T08:30:01.2Z  FAIL  scripts/fixture-only.test.ts > printed by a test",
	"Full suite / Python\tPytest\t2026-10-27T08:30:02.0Z FAILED scripts/test_b.py::test_c - assert 1",
].join("\n");

const ONE_SHARD_LOG = FAILED_LOG.replaceAll(
	"Full suite / Vitest (2/6)",
	"Vitest (1/1)",
);

const reads = (
	listings: (() => Run[])[],
	jobs: Job[] = [...shards("success", "success"), SUITE_PASSED],
	present = ["scripts/lib/a.test.ts", "scripts/test_b.py"],
) => {
	let n = 0;
	const reran: number[] = [];
	const repushed: string[] = [];
	return {
		runs: () => {
			const next = listings[Math.min(n, listings.length - 1)];
			n++;
			if (!next) throw new Error("no listing");
			return next();
		},
		jobsOf: (_run: number) => jobs,
		failedLogOf: () => FAILED_LOG,
		jobLogOf: (_job: number) => "",
		presentAt: (_: string, files: string[]) =>
			files.filter((f) => present.includes(f)),
		rerun: (id: number) => {
			reran.push(id);
		},
		repush: (branch: string, sha: string) => {
			repushed.push(`${branch}@${sha}`);
			return true;
		},
		calls: () => n,
		reran,
		repushed,
	};
};

const clock = (start = 0) => {
	let t = start;
	return {
		now: () => t,
		wait: async (ms: number) => {
			t += ms;
		},
	};
};

const verdictOf = (
	r: ReturnType<typeof reads>,
	extra: Pick<
		Parameters<typeof queueTester>[0],
		"workflows" | "record" | "fallback"
	> = {},
) =>
	queueTester({
		root: "/",
		...extra,
		reads: {
			...r,
			push: noop,
			runsOn: () => r.runs(),
			runsAt: () => [],
			hasMainSuite: () => false,
			cancel: noop,
			namedRuns: () => [],
			dispatch: noop,
		},
		...clock(),
	}).verdict(BATCH0, SHA);

it("retries a run read the network dropped, never reading it as no verdict", async () => {
	const jobs = [{ name: "Full suite / Vitest (1/1)", conclusion: "failure" }];
	const r = reads(
		[() => [buildRun(1, "failure")], () => [buildRun(1, "failure")]],
		jobs,
	);
	const log = r.failedLogOf;
	let dropped = false;
	r.failedLogOf = () => {
		if (dropped) return log();
		dropped = true;
		throw Object.assign(new Error("gh failed"), {
			stderr:
				"failed to get run log: http2: server sent GOAWAY and closed the connection",
		});
	};
	expect(await verdictOf(r)).toMatchObject({
		kind: "red",
		files: ["scripts/lib/a.test.ts", "scripts/test_b.py"],
	});
});

it("reads a run read that fails on anything but the network as no verdict", async () => {
	const r = reads([() => [buildRun(1, "failure")]], shards("failure"));
	r.failedLogOf = () => {
		throw Object.assign(new Error("gh failed"), {
			stderr: "HTTP 404: Not Found",
		});
	};
	expect(await verdictOf(r)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/runs unreadable: HTTP 404/),
	});
});

it("reads a successful run at the sha as green, naming the run", async () => {
	expect(await verdictOf(reads([() => [buildRun(1, "success")]]))).toEqual({
		kind: "green",
		run: 1,
	});
});

it("reads a failed run as red, naming its failing jobs and the tree's failing files (#2410)", async () => {
	const jobs = [
		{ name: "Full suite / Vitest (2/6)", conclusion: "failure" },
		{ name: "Full suite / Vitest (1/6)", conclusion: "success" },
		{ name: "Full suite / Python", conclusion: "failure" },
	];
	expect(
		await verdictOf(reads([() => [buildRun(1, "failure")]], jobs)),
	).toEqual({
		kind: "red",
		run: 1,
		files: ["scripts/lib/a.test.ts", "scripts/test_b.py"],
		jobs: ["Full suite / Vitest (2/6)", "Full suite / Python"],
		failures: [
			{ file: "scripts/lib/a.test.ts", test: "a > b" },
			{
				file: "scripts/test_b.py",
				test: "test_c",
				message: "assert 1",
				signature: expect.any(String),
			},
		],
	});
});

it("marks a red retried where every failed job failed at its in-job retry, naming only the files it failed again (#4545)", async () => {
	const buildRetry = (step: string): Job => ({
		name: "Full suite / Vitest (1/2)",
		conclusion: "failure",
		steps: [
			{ name: "Vitest", conclusion: "failure" },
			{ name: step, conclusion: "failure" },
		],
	});
	const retriedLog = `${FAILED_LOG}
Full suite / Vitest (1/2)\tRetry failed files\t2026-10-27T08:31:00.0Z retry-failed-files: still failing after one retry: scripts/test_b.py`;
	const verdictWith = (job: Job, log = retriedLog, present?: string[]) => {
		const summary: Job = {
			name: "Suite passed",
			conclusion: "failure",
			steps: [{ name: "Run echo", conclusion: "failure" }],
		};
		const r = reads([() => [buildRun(1, "failure")]], [job, summary], present);
		r.failedLogOf = () => log;
		return verdictOf(r);
	};
	expect(await verdictWith(buildRetry("Retry failed files"))).toMatchObject({
		kind: "red",
		files: ["scripts/test_b.py"],
		retried: true,
	});
	expect(await verdictWith(buildRetry("Vitest"))).not.toHaveProperty("retried");
	const crashed = `${FAILED_LOG}
x\tRetry failed files\tT retry-failed-files: still failing after one retry: none`;
	expect(
		await verdictWith(buildRetry("Retry failed files"), crashed),
	).not.toHaveProperty("retried");
});

it("finds ci.yml's retry step under RETRY_STEP, the name it reads a retried red and a cleared green by", () => {
	const ci = loadWorkflow(
		path.join(__dirname, "..", "..", ".github", "workflows", "ci.yml"),
	);
	const retrySteps = Object.values(ci.jobs).flatMap((j) =>
		(j.steps ?? []).filter((s) => s.run?.includes("retry-failed-files.js")),
	);
	expect(retrySteps.map((s) => s.name)).toEqual([RETRY_STEP]);
});

it("names on a batch's whole-suite green the files its in-job retry cleared, off each retried shard's retry step, as its flakes (#4558)", async () => {
	const buildShard = (k: number, retry: string | null): Job => ({
		name: `Full suite / Vitest (${k}/2)`,
		conclusion: "success",
		databaseId: 100 + k,
		steps: [
			{ name: "Vitest", conclusion: "success" },
			{ name: "Retry failed files", conclusion: retry },
		],
	});
	const logs: Record<number, string> = {
		101: [
			"Full suite / Vitest (1/2)\tVitest\t2026-11-09T03:59:00.0Z retry-failed-files: cleared by one retry: scripts/test_b.py",
			"Full suite / Vitest (1/2)\tRetry failed files\t2026-11-09T04:00:00.0Z retry-failed-files: cleared by one retry: scripts/lib/a.test.ts, scripts/fixture-only.test.ts",
		].join("\n"),
	};
	const r = reads(
		[() => [buildRun(1, "success")]],
		[buildShard(1, "success"), buildShard(2, "skipped"), SUITE_PASSED],
	);
	const read: number[] = [];
	r.jobLogOf = (job: number) => {
		read.push(job);
		return logs[job] ?? "";
	};
	expect(await verdictOf(r)).toEqual({
		kind: "green",
		run: 1,
		cleared: ["scripts/lib/a.test.ts"],
	});
	expect(read).toEqual([101]);
	expect(
		await queueTester({
			root: "/",
			reads: {
				...r,
				push: noop,
				runsOn: () => r.runs(),
				runsAt: () => [],
				hasMainSuite: () => false,
				cancel: noop,
				namedRuns: () => [],
				dispatch: noop,
			},
			...clock(),
		}).verdict(BATCH0, SHA, ["scripts/lib/a.test.ts"]),
	).toEqual({ kind: "green", run: 1 });
	r.jobLogOf = () => {
		throw new Error("HTTP 502");
	};
	expect(await verdictOf(r)).toEqual({ kind: "green", run: 1 });
});

describe("an adopter shard's in-job retry, read off ADOPTER_WORKFLOWS (#7423)", () => {
	const buildTimedStep = (
		name: string,
		conclusion: string,
		seconds: number,
	) => ({
		name,
		conclusion,
		startedAt: "2026-12-09T03:00:00Z",
		completedAt: new Date(
			Date.parse("2026-12-09T03:00:00Z") + seconds * 1000,
		).toISOString(),
	});
	const buildShard = (k: number, conclusion: string, retry: string): Job => ({
		name: shardJobName(k, 2),
		conclusion,
		databaseId: 100 + k,
		steps: [
			buildTimedStep(GROUP_STEP, "success", 60),
			buildTimedStep(RETRY_STEP, retry, 30),
		],
	});
	const suiteSecondsOf = (recorded: unknown[]) =>
		(recorded as { suiteSeconds: number }[]).map((l) => l.suiteSeconds);
	const fellBack: unknown[][] = [];
	const fallback = {
		verdict: async (...a: unknown[]) => {
			fellBack.push(a);
			return { kind: "green" as const };
		},
	};
	beforeEach(() => {
		fellBack.length = 0;
	});
	const buildRetryRedReads = (failedLog: string) => {
		const r = reads(
			[() => [buildRun(1, "failure")]],
			[
				buildShard(1, "failure", "failure"),
				buildShard(2, "success", "skipped"),
				{ name: "Suite passed", conclusion: "failure", steps: [] },
			],
		);
		r.failedLogOf = () => failedLog;
		return r;
	};

	it("marks a shard failed at its retry step retried, blaming only the files its STILL_FAILING line names, and times the group step alone", async () => {
		const failedLog = [
			`${shardJobName(1, 2)}\t${RETRY_STEP}\t2026-12-09T03:01:00.0Z  FAIL  scripts/lib/a.test.ts > a > b`,
			`${shardJobName(1, 2)}\t${RETRY_STEP}\t2026-12-09T03:01:01.0Z  FAIL  scripts/test_b.py > fixture`,
			`${shardJobName(1, 2)}\t${RETRY_STEP}\t2026-12-09T03:01:02.0Z ${STILL_FAILING} scripts/lib/a.test.ts`,
		].join("\n");
		const recorded: unknown[] = [];
		expect(
			await verdictOf(buildRetryRedReads(failedLog), {
				workflows: ADOPTER_WORKFLOWS,
				record: (l) => recorded.push(l),
				fallback,
			}),
		).toMatchObject({
			kind: "red",
			files: ["scripts/lib/a.test.ts"],
			retried: true,
		});
		expect(suiteSecondsOf(recorded)).toEqual([120]);
		expect(fellBack).toEqual([]);
	});

	it('marks a shard retried, never falling back to a local run, where its rerun failed naming no file and STILL_FAILING names every listed one, paired with "marks a shard failed at its retry step retried" (#7423 (a retried adopter red fell back to a local run))', async () => {
		const failedLog = [
			`${shardJobName(1, 2)}\t${RETRY_STEP}\t2026-12-09T03:01:00.0Z Killed`,
			`${shardJobName(1, 2)}\t${RETRY_STEP}\t2026-12-09T03:01:01.0Z ${STILL_FAILING} scripts/lib/a.test.ts`,
		].join("\n");
		expect(
			await verdictOf(buildRetryRedReads(failedLog), {
				workflows: ADOPTER_WORKFLOWS,
				fallback,
			}),
		).toMatchObject({
			kind: "red",
			files: ["scripts/lib/a.test.ts"],
			retried: true,
		});
		expect(fellBack).toEqual([]);
	});

	it("names on a green the files a shard's succeeded retry step cleared, and times the group step alone", async () => {
		const r = reads(
			[() => [buildRun(1, "success")]],
			[
				buildShard(1, "success", "success"),
				buildShard(2, "success", "skipped"),
				SUITE_PASSED,
			],
		);
		r.jobLogOf = (job: number) =>
			job === 101
				? `${shardJobName(1, 2)}\t${RETRY_STEP}\t2026-12-09T03:01:00.0Z ${CLEARED} scripts/lib/a.test.ts`
				: "";
		const recorded: unknown[] = [];
		expect(
			await verdictOf(r, {
				workflows: ADOPTER_WORKFLOWS,
				record: (l) => recorded.push(l),
			}),
		).toEqual({ kind: "green", run: 1, cleared: ["scripts/lib/a.test.ts"] });
		expect(suiteSecondsOf(recorded)).toEqual([120]);
	});
});

it("names a failing file from a log whose colour codes gh printed as literal caret text (#3529)", async () => {
	const log =
		"Full suite / Vitest (8/8)\tUNKNOWN STEP\t2026-10-28T20:01:13.4874989Z ^[[41m^[[1m FAIL ^[[22m^[[49m scripts/refill-loop-run.test.ts^[[2m > ^[[22mrun (#2435)^[[2m > ^[[22mends at the tick whose dispatch a stop landed in, recorded explicit";
	const r = {
		...reads(
			[() => [buildRun(1, "failure")]],
			[{ name: "Full suite / Vitest (8/8)", conclusion: "failure" }],
			["scripts/refill-loop-run.test.ts"],
		),
		failedLogOf: () => log,
	};
	expect(await verdictOf(r)).toMatchObject({
		kind: "red",
		files: ["scripts/refill-loop-run.test.ts"],
	});
});

it("judges the newest run at the sha, never another sha's", async () => {
	const runs = [
		buildRun(3, "success", { headSha: OTHER }),
		buildRun(1, "success"),
		buildRun(2, "failure"),
	];
	expect((await verdictOf(reads([() => runs], shards("failure")))).kind).toBe(
		"red",
	);
});

it.each(["cancelled", "timed_out", "startup_failure", "skipped"])(
	"reads a run that ended %s as unknown, never green",
	async (conclusion) => {
		expect(
			(await verdictOf(reads([() => [buildRun(1, conclusion)]]))).kind,
		).toBe("unknown");
	},
);

it.each([
	["shard jobs are skipped", [...shards("success", "skipped"), SUITE_PASSED]],
	[
		"shard jobs are missing",
		[...shards("success", "success").slice(0, 1), SUITE_PASSED],
	],
	[
		"shard jobs are absent altogether",
		[{ name: "Lint and types", conclusion: "success" }, SUITE_PASSED],
	],
	[
		"Suite passed job is skipped (#3329)",
		[...shards("success"), { name: "Suite passed", conclusion: "skipped" }],
	],
	["Suite passed job is missing (#3329)", shards("success", "success")],
])(
	"reads a successful run whose %s as unknown, never green",
	async (_, jobs) => {
		const v = await verdictOf(reads([() => [buildRun(1, "success")]], jobs));
		expect(v).toMatchObject({ kind: "unknown" });
	},
);

it.each([
	["a shard", [...shards("success", ""), SUITE_PASSED]],
	[
		"Suite passed",
		[
			...shards("success", "success"),
			{ name: "Suite passed", conclusion: null },
		],
	],
])(
	"waits out a concluded run whose %s job still runs, never reading it as unknown (#4347)",
	async (_, early) => {
		const r = reads([() => [buildRun(1, "success")]]);
		let n = 0;
		r.jobsOf = () =>
			n++ === 0 ? early : [...shards("success", "success"), SUITE_PASSED];
		expect(await verdictOf(r)).toEqual({ kind: "green", run: 1 });
		expect(n).toBe(2);
	},
);

it("waits out an unfinished run and returns its verdict", async () => {
	const r = reads([
		() => [],
		() => [buildRun(1, null)],
		() => [buildRun(1, "success")],
	]);
	expect(await verdictOf(r)).toEqual({ kind: "green", run: 1 });
	expect(r.calls()).toBe(3);
});

it("reads a run still in progress at the bound as unknown", async () => {
	const v = await verdictOf(reads([() => [buildRun(4, null)]]));
	expect(v).toMatchObject({ kind: "unknown" });
	expect(v.kind === "unknown" && v.reason).toMatch(/run 4 unfinished/);
});

it("reads an unreadable listing as unknown, never green", async () => {
	const v = await verdictOf(
		reads([
			() => {
				throw new Error("HTTP 403: Resource not accessible");
			},
		]),
	);
	expect(v).toMatchObject({ kind: "unknown" });
	expect(v.kind === "unknown" && v.reason).toMatch(/403/);
});

const unreadied = (step: string, vitest = "success"): Job[] => [
	{
		name: "Full suite / Vitest (1/2)",
		conclusion: "failure",
		steps: [
			{ name: step, conclusion: "failure" },
			{ name: "Vitest", conclusion: vitest },
		],
	},
	{ name: "Full suite / Vitest (2/2)", conclusion: "success" },
	{ name: "Suite passed", conclusion: "failure" },
];

it("reruns a run whose runner failed to ready, judging the new attempt and never the tests it ran", async () => {
	const r = {
		...reads([
			() => [buildRun(5, "failure")],
			() => [buildRun(5, "success", { attempt: 2 })],
		]),
	};
	let attempt = 0;
	r.jobsOf = () =>
		attempt++ === 0
			? unreadied("Install test tools", "failure")
			: [...shards("success", "success"), SUITE_PASSED];
	expect(await verdictOf(r)).toEqual({ kind: "green", run: 5 });
	expect(r.reran).toEqual([5]);
});

it("is no verdict where the runner fails to ready on every attempt, naming the step", async () => {
	const r = reads(
		[
			() => [buildRun(5, "failure")],
			() => [buildRun(5, "failure", { attempt: 2 })],
			() => [buildRun(5, "failure", { attempt: 3 })],
		],
		unreadied("Install test tools"),
	);
	expect(await verdictOf(r)).toEqual({
		kind: "unknown",
		reason:
			"run 5's Full suite / Vitest (1/2) job failed at its 'Install test tools' step, which judges no code, on 3 attempts",
	});
	expect(r.reran).toEqual([5, 5]);
});

const partlyCreated = (): Job[] => shards("success", "success", "success");

it("pushes the ref again over a failed run whose created jobs all passed, judging only the newer run and never a red (#4827)", async () => {
	const r = reads([
		() => [buildRun(5, "failure")],
		() => [buildRun(9, "success"), buildRun(5, "failure")],
	]);
	r.jobsOf = (id: number) =>
		id === 5
			? partlyCreated()
			: [...shards("success", "success"), SUITE_PASSED];
	expect(await verdictOf(r)).toEqual({ kind: "green", run: 9 });
	expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
	expect(r.reran).toEqual([]);
});

it("is no verdict where the run after the push again also fails listing no failed job (#4827)", async () => {
	const r = reads(
		[
			() => [buildRun(5, "failure")],
			() => [buildRun(9, "failure"), buildRun(5, "failure")],
		],
		partlyCreated(),
	);
	expect(await verdictOf(r)).toEqual({
		kind: "unknown",
		reason:
			"run 9 failed listing no failed job, which judges no code, after lander/batch-0 was pushed again",
	});
	expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
});

it("pushes the ref again over a failed run whose only failed job is Suite passed, and reads no run after it as no verdict, never a red (#4827)", async () => {
	const r = reads(
		[() => [buildRun(5, "failure")]],
		[...shards("success"), { name: "Suite passed", conclusion: "failure" }],
	);
	expect(await verdictOf(r)).toEqual({
		kind: "unknown",
		reason:
			"run 5 failed only at its Suite passed job, and no run followed lander/batch-0 pushed again",
	});
	expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
});

it("reads a run red only at Suite passed again after the ref is pushed again as a red at that job, never a repeated no verdict (#6416)", async () => {
	const r = reads(
		[
			() => [buildRun(5, "failure")],
			() => [buildRun(9, "failure"), buildRun(5, "failure")],
		],
		[...shards("success"), { name: "Suite passed", conclusion: "failure" }],
	);
	expect(await verdictOf(r)).toEqual({
		kind: "red",
		files: [],
		run: 9,
		jobs: ["Suite passed"],
	});
	expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
	expect(r.reran).toEqual([]);
});

it("reads a run red only at Suite passed again after GitHub reruns it as a red at that job, pushing the ref no further, recording the attempt it judged (#6416, #6794)", async () => {
	const root = namedRoot();
	const r = queueReads([
		() => [buildRun(4, "failure")],
		() => [buildRun(4, "failure", { attempt: 2 })],
	]);
	r.jobsOf = () => [
		...shards("success"),
		{ name: "Suite passed", conclusion: "failure" },
	];
	expect(await queueOf(r, root).verdict(BATCH0, SHA, [], true)).toEqual({
		kind: "red",
		files: [],
		run: 4,
		jobs: ["Suite passed"],
	});
	expect(r.reran).toEqual([4]);
	expect(r.repushed).toEqual([]);
	expect(
		readJsonl(path.join(markersDir(root), ".lander-runs.jsonl"))?.rows,
	).toMatchObject([{ verdict: "red", run: 4, attempt: 2 }]);
});

it("reruns a run whose Suite passed job failed at a runner step, never reading it as red at that job (#6416)", async () => {
	const unready: Job = {
		name: "Suite passed",
		conclusion: "failure",
		steps: [{ name: "Set up job", conclusion: "failure" }],
	};
	const r = reads([
		() => [buildRun(5, "failure")],
		() => [buildRun(5, "success", { attempt: 2 })],
	]);
	r.jobsOf = (_run: number) => [
		...shards("success"),
		r.reran.length === 0 ? unready : SUITE_PASSED,
	];
	expect(await verdictOf(r)).toEqual({ kind: "green", run: 5 });
	expect(r.reran).toEqual([5]);
	expect(r.repushed).toEqual([]);
});

it("pushes the ref again over a run red only at Suite passed after a runner rerun, never reading that one run as red (#6416)", async () => {
	const r = reads([
		() => [buildRun(5, "failure")],
		() => [buildRun(5, "failure", { attempt: 2 })],
		() => [buildRun(9, "success"), buildRun(5, "failure", { attempt: 2 })],
	]);
	const red: Job = { name: "Suite passed", conclusion: "failure" };
	r.jobsOf = (run: number) => {
		if (run === 9) return [...shards("success"), SUITE_PASSED];
		return r.reran.length === 0
			? [...unreadied("Install test tools"), red]
			: [...shards("success"), red];
	};
	expect(await verdictOf(r)).toEqual({ kind: "green", run: 9 });
	expect(r.reran).toEqual([5]);
	expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
});

it("reads a failed run whose job was cancelled as red, a hang being the code's (#4827)", async () => {
	const r = reads(
		[() => [buildRun(5, "failure")]],
		[
			...shards("success", "cancelled"),
			{ name: "Suite passed", conclusion: "failure" },
		],
	);
	expect(await verdictOf(r)).toMatchObject({ kind: "red" });
	expect(r.repushed).toEqual([]);
});

it("reads a failed dependency install as red, a broken lockfile being the code's", async () => {
	const r = reads(
		[() => [buildRun(5, "failure")]],
		unreadied("Install dependencies"),
	);
	expect(await verdictOf(r)).toMatchObject({ kind: "red" });
	expect(r.reran).toEqual([]);
});

it("names on a red that failed the step ci.yml runs the type-check at the first ten tsc errors that step printed, and none on a red that passed it (#4800)", async () => {
	const ci = fs.readFileSync(
		path.join(__dirname, "..", "..", ".github", "workflows", "ci.yml"),
		"utf8",
	);
	const typecheckStep =
		/\n\s+- name: (.+)\n(?:\s+if: .+\n)?\s+run: npm run typecheck\n/.exec(
			ci,
		)?.[1] ?? "no step of ci.yml runs the type-check";
	const buildLint = (step: string): Job => ({
		name: "Full suite / Lint and types",
		conclusion: "failure",
		steps: [
			{ name: "ESLint", conclusion: "success" },
			{ name: step, conclusion: "failure" },
		],
	});
	const errors = Array.from(
		{ length: 12 },
		(_, i) => `scripts/a.js(${i + 1},5): error TS2304: Cannot find name 'c'.`,
	);
	const logOf = (step: string) =>
		[
			`Full suite / Vitest (1/2)\t${step}\t2026-11-10T08:30:00.0Z fixture.js(1,1): error TS1: another job's`,
			`Full suite / Lint and types\tESLint\t2026-11-10T08:30:00.5Z fixture.js(2,2): error TS2: another step's`,
			`Full suite / Lint and types\t${step}\t2026-11-10T08:30:01.0Z > workflow-core@0.1.0 typecheck`,
			...errors.map(
				(e) =>
					`Full suite / Lint and types\t${step}\t2026-11-10T08:30:01.5Z ${e}`,
			),
			`Full suite / Lint and types\t${step}\t2026-11-10T08:30:02.0Z ##[error]Process completed with exit code 2.`,
		].join("\n");
	let typedLog = logOf(typecheckStep);
	const verdictWith = (step: string) => {
		const r = reads([() => [buildRun(6, "failure")]], [buildLint(step)]);
		r.failedLogOf = () => typedLog;
		return verdictOf(r);
	};

	expect(await verdictWith(typecheckStep)).toEqual({
		kind: "red",
		run: 6,
		files: [],
		jobs: ["Full suite / Lint and types"],
		typecheck: errors.slice(0, 10),
	});
	typedLog = logOf("UNKNOWN STEP");
	expect(await verdictWith(typecheckStep)).toMatchObject({
		typecheck: errors.slice(0, 10),
	});
	expect(await verdictWith("Biome ci")).toEqual({
		kind: "red",
		files: [],
		run: 6,
		jobs: ["Full suite / Lint and types"],
	});
});

const batchRepo = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
	git("init", "-q");
	git("remote", "add", "origin", dir);
	fs.mkdirSync(path.join(dir, "scripts", "lib"), { recursive: true });
	fs.writeFileSync(path.join(dir, "scripts", "lib", "a.test.ts"), "");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
	git("update-ref", "refs/heads/lander/batch-0", "HEAD");
});

it("reads a failed run through gh and the tree through git", async () => {
	tmp = batchRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "actions-tester-")),
	);
	const sha = execFileSync("git", ["rev-parse", "HEAD"], {
		cwd: tmp,
		encoding: "utf8",
	}).trim();
	const answers = {
		list: [
			{
				...buildRun(7, "failure", { headSha: sha }),
				...buildPushTo("lander/batch-0"),
			},
		],
		jobs: {
			jobs: [{ name: "Full suite / Vitest (2/6)", conclusion: "failure" }],
		},
		log: FAILED_LOG,
	};
	stubGh(tmp, { stub: "failedRun", ...answers });
	const v = await queueTester({ root: tmp, ...clock() }).verdict(BATCH0, sha);
	expect(v).toEqual({
		kind: "red",
		run: 7,
		files: ["scripts/lib/a.test.ts"],
		jobs: ["Full suite / Vitest (2/6)"],
		failures: [{ file: "scripts/lib/a.test.ts", test: "a > b" }],
	});
});

const fakeNamedReads = (
	outcome: { conclusion: string | null } | "unlisted",
	{
		jobs = [{ name: "Named files", conclusion: "success" }] as Job[],
		log = FAILED_LOG,
		dispatch = noop,
	}: { jobs?: Job[]; log?: string; dispatch?: () => void } = {},
) => {
	const dispatched: { sha: string; files: string[]; nonce: string }[] = [];
	const decoy = {
		databaseId: 1,
		displayTitle: `named-rerun ${SHA} another-dispatch`,
		conclusion: "failure",
	};
	return {
		dispatched,
		reads: {
			dispatch: (d: { sha: string; files: string[]; nonce: string }) => {
				dispatch();
				dispatched.push(d);
			},
			namedRuns: () =>
				outcome === "unlisted"
					? [decoy]
					: [
							decoy,
							{
								databaseId: 7,
								displayTitle: `named-rerun ${SHA} ${dispatched[0]?.nonce}`,
								conclusion: outcome.conclusion,
							},
						],
			jobsOf: () => jobs,
			failedLogOf: () => log,
			jobLogOf: () => "",
			presentAt: (_: string, files: string[]) =>
				files.filter((f) => f !== "scripts/fixture-only.test.ts"),
		},
	};
};

const namedRoot = () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "named-rerun-"));
	namedRoots.push(dir);
	return dir;
};

const askNamed = (
	r: ReturnType<typeof fakeNamedReads>,
	{ root = namedRoot(), start = 0, place = ISO1 as Placement } = {},
) => {
	const time = clock(start);
	return queueTester({
		root,
		reads: {
			...r.reads,
			rerun: noop,
			repush: () => true,
			push: noop,
			runsOn: () => [],
			runsAt: () => [],
			hasMainSuite: () => false,
			cancel: noop,
		},
		wait: time.wait,
		now: time.now,
	}).verdict(place, SHA, ["scripts/lib/a.test.ts"]);
};

it("dispatches the named files at the sha and reads its own run's green, naming it as a named run, which lands nothing (#3764)", async () => {
	const r = fakeNamedReads({ conclusion: "success" });
	expect(await askNamed(r)).toEqual({ kind: "green", named: 7 });
	expect(r.dispatched).toEqual([
		{
			sha: SHA,
			files: ["scripts/lib/a.test.ts"],
			nonce: expect.any(String),
		},
	]);
});

it("waits out a named run concluded with its job still running (#4347)", async () => {
	const r = fakeNamedReads({ conclusion: "success" });
	let n = 0;
	r.reads.jobsOf = () => [
		{ name: "Named files", conclusion: n++ === 0 ? "" : "success" },
	];
	expect(await askNamed(r)).toEqual({ kind: "green", named: 7 });
	expect(n).toBe(2);
});

it("judges only the files the tree at the sha holds, green with no dispatch where it holds none (#4347)", async () => {
	const absent = fakeNamedReads({ conclusion: "failure" });
	absent.reads.presentAt = () => [];
	expect(await askNamed(absent)).toEqual({ kind: "green" });
	expect(absent.dispatched).toEqual([]);
	const some = fakeNamedReads({ conclusion: "success" });
	const ask = queueTester({
		root: namedRoot(),
		reads: {
			...some.reads,
			presentAt: (_: string, files: string[]) =>
				files.filter((f) => f === "scripts/lib/a.test.ts"),
			rerun: noop,
			repush: () => true,
			push: noop,
			runsOn: () => [],
			runsAt: () => [],
			hasMainSuite: () => false,
			cancel: noop,
		},
		...clock(),
	}).verdict(ISO1, SHA, ["scripts/lib/a.test.ts", "scripts/new.test.ts"]);
	expect(await ask).toEqual({ kind: "green", named: 7 });
	expect(some.dispatched.map((d) => d.files)).toEqual([
		["scripts/lib/a.test.ts"],
	]);
	const unread = fakeNamedReads({ conclusion: "success" });
	unread.reads.presentAt = () => {
		throw new Error("fatal: not a tree object");
	};
	const v = await askNamed(unread);
	expect(v).toMatchObject({ kind: "unknown" });
	expect(v.kind === "unknown" && v.reason).toMatch(/tree at a+ unread/);
	expect(unread.dispatched).toEqual([]);
});

it("reads a failed named run as red on the tree's failing files, and one naming none as no verdict (#3764)", async () => {
	expect(await askNamed(fakeNamedReads({ conclusion: "failure" }))).toEqual({
		kind: "red",
		run: 7,
		files: ["scripts/lib/a.test.ts", "scripts/test_b.py"],
		failures: [
			{ file: "scripts/lib/a.test.ts", test: "a > b" },
			{
				file: "scripts/test_b.py",
				test: "test_c",
				message: "assert 1",
				signature: expect.any(String),
			},
		],
	});
	expect(
		await askNamed(
			fakeNamedReads({ conclusion: "failure" }, { log: "npm ci failed" }),
		),
	).toEqual({
		kind: "unknown",
		reason:
			"run 7 failed naming no failing test file in the tree, its last line: npm ci failed",
	});
});

it.each([
	[
		"a job its `if:` skipped",
		fakeNamedReads(
			{ conclusion: "success" },
			{ jobs: [{ name: "Named files", conclusion: "skipped" }] },
		),
		/run 7 passed, but its Named files job is skipped/,
	],
	[
		"a cancelled run",
		fakeNamedReads({ conclusion: "cancelled" }),
		/run 7 ended cancelled/,
	],
	[
		"a run never finished",
		fakeNamedReads({ conclusion: null }),
		/run 7 unfinished/,
	],
	[
		"only another dispatch's run",
		fakeNamedReads("unlisted"),
		/listed no run titled/,
	],
	[
		"a refused dispatch",
		fakeNamedReads(
			{ conclusion: "success" },
			{
				dispatch: () => {
					throw new Error("HTTP 404: workflow not found");
				},
			},
		),
		/named-rerun\.yml did not dispatch: HTTP 404/,
	],
])("reads %s as no verdict (#3764)", async (_, r, why) => {
	expect(await askNamed(r)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(why),
	});
});

it("stops dispatching at the cap for a UTC day, and a new day has its own (#3764)", async () => {
	const root = namedRoot();
	const r = fakeNamedReads({ conclusion: "success" });
	const DayOne = Date.parse("2026-11-01T23:00:00Z");
	const ask = (nowMs: number) =>
		askNamed(r, { root, start: nowMs, place: BATCH0 });
	for (let i = 0; i < 12; i++) {
		r.dispatched.length = 0;
		expect(await ask(DayOne)).toEqual({ kind: "green", named: 7 });
	}
	r.dispatched.length = 0;
	expect(await ask(DayOne)).toEqual({
		kind: "unknown",
		reason: "named-rerun.yml's 12-a-day cap is spent",
	});
	expect(r.dispatched).toEqual([]);
	expect(await ask(DayOne + 2 * 60 * 60 * 1000)).toEqual({
		kind: "green",
		named: 7,
	});
	expect(r.dispatched).toHaveLength(1);
});

const DOLLAR = "$";

it("finds its run by the title named-rerun.yml gives it, and reads the job it names (#3764)", () => {
	const workflow = fs.readFileSync(
		path.join(import.meta.dirname, "../../.github/workflows/named-rerun.yml"),
		"utf8",
	);
	expect(workflow).toContain(
		`run-name: named-rerun ${DOLLAR}{{ inputs.sha }} ${DOLLAR}{{ inputs.nonce }}\n`,
	);
	expect(workflow).toContain("    name: Named files\n");
});

const NAMED_OK: Job = { name: "Named files", conclusion: "success" };
const ISO = "c".repeat(40);

const queueReads = (
	listings: (() => Run[])[],
	{
		runsOn = (_: string): Run[] => [],
		runsAt = (_: string): Rival[] => [],
		named = "success" as string | null,
		listed = true,
		mainSuite = false,
	} = {},
) => {
	const r = reads(listings, [
		...shards("success", "success"),
		SUITE_PASSED,
		NAMED_OK,
	]);
	const dispatched: { sha: string; files: string[]; nonce: string }[] = [];
	const cancelled: number[] = [];
	const pushed: string[] = [];
	return {
		...r,
		dispatched,
		cancelled,
		pushed,
		push: (branch: string, sha: string) => {
			pushed.push(`${branch}@${sha}`);
		},
		runsOn: (branch: string) =>
			branch === "lander/batch-0" ? r.runs() : runsOn(branch),
		runsAt,
		hasMainSuite: () => mainSuite,
		cancel: (id: number) => {
			cancelled.push(id);
		},
		dispatch: (d: { sha: string; files: string[]; nonce: string }) => {
			dispatched.push(d);
		},
		namedRuns: () =>
			listed
				? dispatched.map((d, i) => ({
						databaseId: 100 + i,
						displayTitle: `named-rerun ${d.sha} ${d.nonce}`,
						conclusion: named,
					}))
				: [],
	};
};

const wallClock = () => {
	let t = Date.now();
	return {
		now: () => t,
		wait: async (ms: number) => {
			t += ms;
		},
	};
};

const queueOf = (r: ReturnType<typeof queueReads>, root = namedRoot()) =>
	queueTester({ root, reads: r, ...wallClock() });

it("reads a batch green only once every run at the sha, from any branch or event, has concluded and none started later ended otherwise, as main's ruleset reads it (#6417)", async () => {
	const buildRival = (
		id: number,
		conclusion: string | null,
		startedAt: string,
	) => ({
		databaseId: id,
		conclusion,
		startedAt,
	});
	const read = buildRival(4, "success", "2026-12-02T19:17:00Z");
	const olderRed = buildRival(2, "failure", "2026-12-02T18:29:00Z");
	const waits = queueReads([() => [buildRun(4, "success")]], {
		runsAt: () =>
			waits.calls() < 3
				? [read, olderRed, buildRival(9, null, "2026-12-02T19:32:00Z")]
				: [read, olderRed, buildRival(9, "success", "2026-12-02T19:32:00Z")],
	});
	expect(await queueOf(waits).verdict(BATCH0, SHA)).toEqual({
		kind: "green",
		run: 4,
	});
	expect(waits.calls()).toBe(3);

	const rerunRed = queueReads([() => [buildRun(4, "success")]], {
		runsAt: () => [read, buildRival(2, "failure", "2026-12-02T19:29:00Z")],
	});
	expect(await queueOf(rerunRed).verdict(BATCH0, SHA)).toEqual({
		kind: "unknown",
		reason:
			"run 4 passed, but run 2 at the sha, started later, ended failure, and main's ruleset reads the newest",
	});

	const base = queueReads([], {
		runsOn: () => [buildRun(4, "success")],
		runsAt: () => [read, buildRival(9, null, "2026-12-02T19:32:00Z")],
	});
	expect(await queueOf(base).verdict(BASE, SHA)).toEqual({
		kind: "green",
		run: 4,
	});
});

it("reads the whole suite at a batch slot off the push run on its lander/batch-<k> ref, pushing the sha there first, a file list empty or absent (#4458, #4556, #4910)", async () => {
	const r = queueReads([() => [buildRun(1, "success")]]);
	const tester = queueOf(r);
	expect(await tester.verdict(BATCH0, SHA)).toEqual({ kind: "green", run: 1 });
	expect(await tester.verdict(BATCH0, SHA, [])).toEqual({
		kind: "green",
		run: 1,
	});
	expect(r.pushed).toEqual([`lander/batch-0@${SHA}`, `lander/batch-0@${SHA}`]);
	expect(tester.requiresRun).toBe(true);
	expect(tester.repeatsGates).toBe(true);
	expect(r.dispatched).toEqual([]);
});

it("reads the whole suite of a run alone off the lander/iso-suite-<k> ref it pushes, never the batch's run at the same sha (#4485, #4910)", async () => {
	const r = queueReads([() => [buildRun(1, "success")]], {
		runsOn: () => [buildRun(7, "success")],
	});
	expect(await queueOf(r).verdict(BASE, SHA)).toEqual({
		kind: "green",
		run: 7,
	});
	expect(await queueOf(r).verdict({ kind: "iso", k: 2 }, SHA)).toEqual({
		kind: "green",
		run: 7,
	});
	expect(r.pushed).toEqual([
		`lander/iso-suite-base@${SHA}`,
		`lander/iso-suite-2@${SHA}`,
	]);
	expect(r.calls()).toBe(0);
});

it("starts a batch's run by pushing its sha to the slot's ref, pushes named files alone to lander/iso-<k> before dispatching them, and pushes nothing for a batch's named files (#4573, #4910)", async () => {
	const r = queueReads([() => [buildRun(1, "success")]]);
	const tester = queueOf(r);
	tester.start?.({ kind: "batch", slot: 3 }, SHA);
	expect(r.pushed).toEqual([`lander/batch-3@${SHA}`]);
	expect(await tester.verdict(ISO1, ISO, ["scripts/lib/a.test.ts"])).toEqual({
		kind: "green",
		named: 100,
	});
	expect(await tester.verdict(BATCH0, SHA, ["scripts/lib/a.test.ts"])).toEqual({
		kind: "green",
		run: 1,
	});
	expect(r.pushed).toEqual([`lander/batch-3@${SHA}`, `lander/iso-1@${ISO}`]);
	const unpushed = queueReads([() => []]);
	unpushed.push = () => {
		throw new Error("pre-receive hook declined");
	};
	expect(
		await queueOf(unpushed).verdict(ISO1, ISO, ["scripts/lib/a.test.ts"]),
	).toEqual({
		kind: "unknown",
		reason: `lander/iso-1 not pushed at ${ISO.slice(0, 9)}: pre-receive hook declined`,
	});
	expect(unpushed.dispatched).toEqual([]);
	const failing = queueReads([() => []]);
	failing.push = () => {
		throw new Error("network down");
	};
	expect(() => queueOf(failing).start?.(BATCH0, SHA)).toThrow("network down");
});

it("reads a whole-suite push the remote refuses as no verdict, transient only for the network, reading no run (#4910)", async () => {
	const at = (fault: Error) => {
		const r = queueReads([() => [buildRun(1, "success")]]);
		r.push = () => {
			throw fault;
		};
		return { r, v: queueOf(r).verdict(BATCH0, SHA) };
	};
	const refused = at(
		new PushRefused("push", {
			cause: Object.assign(new Error("push"), {
				status: 1,
				stderr: "test said: Connection reset\nerror: failed to push some refs",
			}),
		}),
	);
	const v = await refused.v;
	expect(v).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(
			/^lander\/batch-0 not pushed at aaaaaaaaa: .*failed to push some refs/s,
		),
	});
	expect(v).not.toHaveProperty("transient");
	expect(refused.r.calls()).toBe(0);
	expect(
		await at(Object.assign(new Error("push"), { code: "ETIMEDOUT" })).v,
	).toMatchObject({ kind: "unknown", transient: true });
});

it("reads a batch run never listed on lander/batch-<k> as a red naming no file, its tree firing no run, and a listing it cannot read as unknown (#4458, #4571)", async () => {
	expect(await queueOf(queueReads([() => []])).verdict(BATCH0, SHA)).toEqual({
		kind: "red",
		files: [],
		noRun: true,
	});
	expect(await queueOf(queueReads([])).verdict(BATCH0, SHA)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/runs unreadable: no listing/),
	});
});

it("reruns a batch run whose runner failed to ready, never reading it red (#4458)", async () => {
	const r = queueReads([
		() => [buildRun(5, "failure")],
		() => [buildRun(5, "success", { attempt: 2 })],
	]);
	let attempt = 0;
	r.jobsOf = () =>
		attempt++ === 0
			? unreadied("Install test tools", "failure")
			: [...shards("success", "success"), SUITE_PASSED];
	expect(await queueOf(r).verdict(BATCH0, SHA)).toEqual({
		kind: "green",
		run: 5,
	});
	expect(r.reran).toEqual([5]);
});

it("reruns a failed batch run's failed jobs for named files at its sha, so a green names the run main takes (#3329, #4458)", async () => {
	const r = queueReads([
		() => [buildRun(1, "failure")],
		() => [buildRun(1, "success", { attempt: 2 })],
	]);
	expect(
		await queueOf(r).verdict(BATCH0, SHA, ["scripts/lib/a.test.ts"]),
	).toEqual({
		kind: "green",
		run: 1,
	});
	expect(r.reran).toEqual([1]);
	expect(r.dispatched).toEqual([]);
	expect(r.pushed).toEqual([]);
});

it("dispatches named files at an isolation sha to named-rerun.yml, red naming the tree's failing files (#4458)", async () => {
	const r = queueReads([() => []], { named: "failure" });
	expect(
		await queueOf(r).verdict(ISO1, ISO, ["scripts/lib/a.test.ts"]),
	).toEqual({
		kind: "red",
		run: 100,
		files: ["scripts/lib/a.test.ts", "scripts/test_b.py"],
		failures: [
			{ file: "scripts/lib/a.test.ts", test: "a > b" },
			{
				file: "scripts/test_b.py",
				test: "test_c",
				message: "assert 1",
				signature: expect.any(String),
			},
		],
	});
	expect(r.dispatched).toEqual([
		{ sha: ISO, files: ["scripts/lib/a.test.ts"], nonce: expect.any(String) },
	]);
	expect(r.reran).toEqual([]);
});

it("exempts isolation dispatches from the daily cap, and counts a dispatch at main against it (#4458)", async () => {
	const r = queueReads([() => []]);
	const tester = queueOf(r);
	const files = ["scripts/lib/a.test.ts"];
	const Batch1 = { kind: "batch", slot: 1 } as const;
	for (let i = 0; i < 3; i++)
		expect(await tester.verdict(ISO1, ISO, files)).toEqual({
			kind: "green",
			named: expect.any(Number),
		});
	for (let i = 0; i < 12; i++)
		expect(await tester.verdict(Batch1, OTHER, files)).toEqual({
			kind: "green",
			named: expect.any(Number),
		});
	expect(await tester.verdict(Batch1, OTHER, files)).toEqual({
		kind: "unknown",
		reason: "named-rerun.yml's 12-a-day cap is spent",
	});
	expect(await tester.verdict(ISO1, ISO, files)).toEqual({
		kind: "green",
		named: expect.any(Number),
	});
	expect(r.dispatched.filter((d) => d.sha === ISO)).toHaveLength(4);
	expect(r.dispatched.filter((d) => d.sha === OTHER)).toHaveLength(12);
});

it("reads a named run never listed as unknown (#4458)", async () => {
	expect(
		await queueOf(queueReads([() => []], { listed: false })).verdict(
			ISO1,
			ISO,
			["scripts/lib/a.test.ts"],
		),
	).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/^named-rerun\.yml listed no run titled /),
	});
});

it("runs named files at main's sha for its base check anew, cap-exempt, never reading the batch run that landed it (#4485)", async () => {
	const r = queueReads([() => [buildRun(1, "success")]], { named: "failure" });
	const files = ["scripts/lib/a.test.ts"];
	expect(await queueOf(r).verdict(BASE, SHA, files)).toMatchObject({
		kind: "red",
		files: ["scripts/lib/a.test.ts", "scripts/test_b.py"],
	});
	expect(r.dispatched).toEqual([
		{ sha: SHA, files, nonce: expect.any(String) },
	]);
	expect(r.calls()).toBe(0);
});

it("reads the whole suite of a run alone off its lander/iso-suite-* ref's push run, rerunning its failed jobs asked again (#4485)", async () => {
	let listed = 0;
	const branches: string[] = [];
	const r = queueReads([() => [buildRun(1, "success")]], {
		runsOn: (branch) => {
			branches.push(branch);
			return listed++ === 0
				? [buildRun(7, "failure")]
				: [buildRun(7, "success", { attempt: 2 })];
		},
	});
	expect(
		await queueOf(r).verdict({ kind: "iso", k: 0 }, SHA, [], true),
	).toEqual({
		kind: "green",
		run: 7,
	});
	expect(r.reran).toEqual([7]);
	expect(new Set(branches)).toEqual(new Set(["lander/iso-suite-0"]));
	expect(r.calls()).toBe(0);
});

it("reruns the failed jobs of the whole suite's batch run asked again, and reads a first ask as it stands (#4485)", async () => {
	const again = queueReads([
		() => [buildRun(4, "failure")],
		() => [buildRun(4, "success", { attempt: 2 })],
	]);
	expect(await queueOf(again).verdict(BATCH0, SHA, [], true)).toEqual({
		kind: "green",
		run: 4,
	});
	expect(again.reran).toEqual([4]);
	const first = queueReads([() => [buildRun(4, "failure")]]);
	first.jobsOf = () => shards("failure");
	expect(await queueOf(first).verdict(BATCH0, SHA, [])).toMatchObject({
		kind: "red",
	});
	expect(first.reran).toEqual([]);
});

it("waits on a rerun run until its attempt moves past the one it reran, yet judges a newer run at the sha as it concludes: asked again, or after a runner that failed to ready (#8255)", async () => {
	const same = queueReads([
		() => [buildRun(4, "failure", { attempt: 2 })],
		() => [buildRun(4, "failure", { attempt: 2 })],
		() => [buildRun(4, "success", { attempt: 3 })],
	]);
	expect(await queueOf(same).verdict(BATCH0, SHA, [], true)).toEqual({
		kind: "green",
		run: 4,
	});
	expect(same.calls()).toBe(3);

	const newer = queueReads([
		() => [buildRun(4, "failure", { attempt: 2 })],
		() => [buildRun(9, "success"), buildRun(4, null, { attempt: 3 })],
	]);
	expect(await queueOf(newer).verdict(BATCH0, SHA, [], true)).toEqual({
		kind: "green",
		run: 9,
	});
	expect(newer.reran).toEqual([4]);
	expect(newer.calls()).toBe(2);

	const runner = reads([
		() => [buildRun(5, "failure")],
		() => [buildRun(9, "success"), buildRun(5, null, { attempt: 2 })],
	]);
	runner.jobsOf = (run: number) =>
		run === 5
			? unreadied("Install test tools", "failure")
			: [...shards("success", "success"), SUITE_PASSED];
	expect(await verdictOf(runner)).toEqual({ kind: "green", run: 9 });
	expect(runner.reran).toEqual([5]);
});

it("pushes the ref again over a failed run GitHub will not retry, judging only a newer run: asked again, for named files, or a runner that failed to ready (#4823)", async () => {
	const refusal = (runnerFault: boolean) => {
		const failed = buildRun(4, "failure");
		const r = queueReads([
			() =>
				r.repushed.length === 0 ? [failed] : [buildRun(5, "success"), failed],
		]);
		r.jobsOf = (id: number) =>
			runnerFault && id === 4
				? unreadied("Install test tools", "failure")
				: [...shards("success", "success"), SUITE_PASSED];
		r.rerun = () => {
			throw Object.assign(new Error("gh failed"), {
				stderr: "run 4 cannot be rerun; This workflow run cannot be retried",
			});
		};
		return r;
	};
	const asks: [
		boolean,
		(r: ReturnType<typeof queueReads>) => Promise<unknown>,
	][] = [
		[false, (r) => queueOf(r).verdict(BATCH0, SHA, [], true)],
		[false, (r) => queueOf(r).verdict(BATCH0, SHA, ["scripts/lib/a.test.ts"])],
		[true, (r) => queueOf(r).verdict(BATCH0, SHA)],
	];
	for (const [runnerFault, ask] of asks) {
		const r = refusal(runnerFault);
		expect(await ask(r)).toEqual({ kind: "green", run: 5 });
		expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
		expect(r.dispatched).toEqual([]);
	}
});

it("counts each push again for a runner GitHub will not retry against the runner's rerun bound (#4823)", async () => {
	const r = queueReads([() => [buildRun(10 + r.repushed.length, "failure")]]);
	r.jobsOf = () => unreadied("Install test tools", "failure");
	r.rerun = () => {
		throw Object.assign(new Error("gh failed"), {
			stderr: "run 10 cannot be rerun; This workflow run cannot be retried",
		});
	};
	expect(await queueOf(r).verdict(BATCH0, SHA)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/on 3 attempts$/),
	});
	expect(r.repushed).toHaveLength(2);
});

it("pushes the ref again for the whole suite asked again over a run at the sha that did not fail, judging only a newer run (#4524)", async () => {
	const SuiteBase = "lander/iso-suite-base";
	const earlier = buildRun(7, "success");
	const fresh = queueReads([], {
		runsOn: () =>
			fresh.repushed.length === 0
				? [earlier]
				: [buildRun(9, "success"), earlier],
	});
	expect(await queueOf(fresh).verdict(BASE, SHA, [], true)).toEqual({
		kind: "green",
		run: 9,
	});
	expect(fresh.repushed).toEqual([`${SuiteBase}@${SHA}`]);
	expect(fresh.reran).toEqual([]);

	const none = queueReads([], { runsOn: () => [earlier] });
	expect(await queueOf(none).verdict(BASE, SHA, [], true)).toEqual({
		kind: "unknown",
		reason: `run 7 at ${SHA.slice(0, 9)} was asked again, and no run followed ${SuiteBase} pushed again`,
	});
	expect(none.repushed).toEqual([`${SuiteBase}@${SHA}`]);
});

const REFUSED =
	"run 42671573799 cannot be rerun; This workflow run cannot be retried";

it('reads no run after a push again over a run listed at the sha as Actions\', never a red: a rerun refused, or the whole suite asked again; paired with "pushes the ref again where GitHub refuses to rerun a failed batch run, judging only the newer run that push starts" (#6400)', async () => {
	const buildRefusedReads = (runnerFault: boolean) => {
		const r = queueReads([() => [buildRun(4, "failure")]]);
		r.jobsOf = () =>
			runnerFault
				? unreadied("Install test tools", "failure")
				: [...shards("failure", "success"), SUITE_PASSED];
		r.rerun = () => {
			throw new Error(REFUSED);
		};
		return r;
	};
	const asks: [
		ReturnType<typeof queueReads>,
		() => Promise<unknown>,
		RegExp,
	][] = [];
	const failed = buildRefusedReads(false);
	asks.push([
		failed,
		() => queueOf(failed).verdict(BATCH0, SHA, [], true),
		/^run 4 failed and GitHub would not rerun it, and no run followed lander\/batch-0 pushed again$/,
	]);
	const runner = buildRefusedReads(true);
	asks.push([
		runner,
		() => queueOf(runner).verdict(BATCH0, SHA),
		/^run 4's .*Install test tools.*; GitHub would not rerun it, and no run followed lander\/batch-0 pushed again$/,
	]);
	for (const [r, ask, reason] of asks) {
		expect(await ask()).toEqual({
			kind: "unknown",
			reason: expect.stringMatching(reason),
		});
		expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
	}
	const asked: unknown[][] = [];
	const local = queueTester({
		root: namedRoot(),
		reads: buildRefusedReads(false),
		fallback: {
			verdict: async (...a: unknown[]) => {
				asked.push(a);
				return { kind: "green" };
			},
		},
		say: noop,
		...wallClock(),
	});
	expect(await local.verdict(BATCH0, SHA, [], true)).toEqual({ kind: "green" });
	expect(asked).toEqual([[BATCH0, SHA, [], true]]);
});

it("pushes again once, then reads a run that never appeared as Actions behind, not a red, where the tree's suite workflow is main's (#6364)", async () => {
	const behind = queueReads([], { runsOn: () => [], mainSuite: true });
	expect(await queueOf(behind).verdict(BASE, SHA)).toEqual({
		kind: "unknown",
		reason: `no run was listed at ${SHA.slice(0, 9)} within 3 min of either push, though its scheduled-checks.yml and the workflows it calls are main's: Actions is behind, not the tree`,
	});
	const asked: unknown[][] = [];
	const local = queueTester({
		root: namedRoot(),
		reads: queueReads([], { runsOn: () => [], mainSuite: true }),
		fallback: {
			verdict: async (...a: unknown[]) => {
				asked.push(a);
				return { kind: "green" };
			},
		},
		say: noop,
		...wallClock(),
	});
	expect(await local.verdict(BASE, SHA)).toEqual({ kind: "green" });
	expect(asked).toEqual([[BASE, SHA, [], false]]);
	expect(behind.repushed).toEqual([`lander/iso-suite-base@${SHA}`]);
	const dropped = queueReads([], {
		runsOn: () =>
			dropped.repushed.length === 0 ? [] : [buildRun(9, "success")],
		mainSuite: true,
	});
	expect(await queueOf(dropped).verdict(BASE, SHA)).toEqual({
		kind: "green",
		run: 9,
	});
	const changed = queueReads([], { runsOn: () => [] });
	expect(await queueOf(changed).verdict(BASE, SHA)).toEqual({
		kind: "red",
		files: [],
		noRun: true,
	});
	expect(changed.repushed).toEqual([]);
});

it("never reads the whole suite asked again off a run older than the branch's newest at the ask, though none was at the sha (#4524)", async () => {
	const atAsk = buildRun(8, "success", { headSha: OTHER });
	const listing = (after: Run) => {
		let n = 0;
		return queueReads([], {
			runsOn: () => (n++ === 0 ? [atAsk] : [after, atAsk]),
		});
	};
	const stale = listing(buildRun(7, "success"));
	expect(await queueOf(stale).verdict(BASE, SHA, [], true)).toEqual({
		kind: "red",
		files: [],
		noRun: true,
	});
	const pushed = listing(buildRun(9, "success"));
	expect(await queueOf(pushed).verdict(BASE, SHA, [], true)).toEqual({
		kind: "green",
		run: 9,
	});
	expect(pushed.repushed).toEqual([]);
	expect(stale.repushed).toEqual([`lander/iso-suite-base@${SHA}`]);
});

it("pushes the ref again once for the whole suite asked again where no run at the sha was ever listed, judging the run that push starts (#4572)", async () => {
	const SuiteBase = "lander/iso-suite-base";
	const atAsk = buildRun(8, "success", { headSha: OTHER });
	const recovered = queueReads([], {
		runsOn: () =>
			recovered.repushed.length === 0
				? [atAsk]
				: [buildRun(9, "success"), atAsk],
	});
	expect(await queueOf(recovered).verdict(BASE, SHA, [], true)).toEqual({
		kind: "green",
		run: 9,
	});
	expect(recovered.repushed).toEqual([`${SuiteBase}@${SHA}`]);

	const outage = queueReads([], {
		runsOn: () => [atAsk],
	});
	expect(await queueOf(outage).verdict(BASE, SHA, [], true)).toEqual({
		kind: "red",
		files: [],
		noRun: true,
	});
	expect(outage.repushed).toEqual([`${SuiteBase}@${SHA}`]);
});

it("reads a ref moved, refused or cut off by the network on pushing it again as no verdict, transient only for the network (#4524)", async () => {
	const SuiteBase = "lander/iso-suite-base";
	const at = (repush: () => boolean) => {
		const r = queueReads([], {
			runsOn: () => [buildRun(7, "success")],
		});
		r.repush = repush;
		return queueOf(r).verdict(BASE, SHA, [], true);
	};
	expect(await at(() => false)).toEqual({
		kind: "unknown",
		reason: `${SuiteBase} moved off ${SHA.slice(0, 9)} before it was pushed again`,
	});
	expect(
		await at(() => {
			throw new Error("pre-receive hook declined");
		}),
	).toEqual({
		kind: "unknown",
		reason: `${SuiteBase} not pushed again at ${SHA.slice(0, 9)}: pre-receive hook declined`,
	});
	expect(
		await at(() => {
			throw Object.assign(new Error("push"), { code: "ETIMEDOUT" });
		}),
	).toMatchObject({ kind: "unknown", transient: true });
});

it("pushes the ref again where GitHub refuses to rerun a failed batch run, judging only the newer run that push starts (#4822)", async () => {
	for (const files of [[], ["scripts/lib/a.test.ts"]]) {
		const failed = buildRun(4, "failure");
		const r = queueReads([]);
		r.runsOn = () =>
			r.repushed.length === 0 ? [failed] : [buildRun(9, "success"), failed];
		r.rerun = () => {
			throw new Error(REFUSED);
		};
		expect(await queueOf(r).verdict(BATCH0, SHA, files, true)).toEqual({
			kind: "green",
			run: 9,
		});
		expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);
		expect(r.dispatched).toEqual([]);
	}
});

it("pushes the ref again where GitHub refuses to rerun a run whose runner failed to ready, counting it an attempt, and reads any other rerun fault as no verdict (#4822)", async () => {
	const r = queueReads([]);
	r.runsOn = () =>
		r.repushed.length === 0
			? [buildRun(5, "failure")]
			: [buildRun(9, "success"), buildRun(5, "failure")];
	r.jobsOf = (id: number) =>
		id === 5
			? unreadied("Install test tools", "failure")
			: [...shards("success", "success"), SUITE_PASSED];
	r.rerun = () => {
		throw new Error(REFUSED);
	};
	expect(await queueOf(r).verdict(BATCH0, SHA)).toEqual({
		kind: "green",
		run: 9,
	});
	expect(r.repushed).toEqual([`lander/batch-0@${SHA}`]);

	const stuck = queueReads([]);
	let newest = 5;
	stuck.runsOn = () => [buildRun(newest, "failure")];
	stuck.jobsOf = () => unreadied("Install test tools", "failure");
	stuck.repush = (branch: string, sha: string) => {
		stuck.repushed.push(`${branch}@${sha}`);
		newest++;
		return true;
	};
	stuck.rerun = () => {
		throw new Error(REFUSED);
	};
	expect(await queueOf(stuck).verdict(BATCH0, SHA)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/Install test tools.*on 3 attempts/),
	});
	expect(stuck.repushed).toHaveLength(2);

	const forbidden = queueReads([() => [buildRun(5, "failure")]]);
	forbidden.jobsOf = () => unreadied("Install test tools", "failure");
	forbidden.rerun = () => {
		throw new Error("failed to rerun: HTTP 500");
	};
	expect(await queueOf(forbidden).verdict(BATCH0, SHA)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/HTTP 500/),
	});
	expect(forbidden.repushed).toEqual([]);
});

it("waits on an unfinished batch run for named files at its sha, and reads one ended any other way as unknown, dispatching neither (#4458)", async () => {
	const files = ["scripts/lib/a.test.ts"];
	const r = queueReads([
		() => [buildRun(1, null)],
		() => [buildRun(1, "success")],
	]);
	expect(await queueOf(r).verdict(BATCH0, SHA, files)).toEqual({
		kind: "green",
		run: 1,
	});
	const cancelled = queueReads([() => [buildRun(2, "cancelled")]]);
	expect(await queueOf(cancelled).verdict(BATCH0, SHA, files)).toMatchObject({
		kind: "unknown",
	});
	expect([...r.dispatched, ...cancelled.dispatched]).toEqual([]);
	expect([...r.reran, ...cancelled.reran]).toEqual([]);
});

it("reads a named-run listing or a rerun it cannot make as unknown (#4458)", async () => {
	const files = ["scripts/lib/a.test.ts"];
	const r = queueReads([() => []]);
	r.namedRuns = () => {
		throw new Error("HTTP 502");
	};
	expect(await queueOf(r).verdict(ISO1, ISO, files)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(
			/^named-rerun\.yml runs unreadable: .*HTTP 502/,
		),
	});
	const failed = queueReads([() => [buildRun(1, "failure")]]);
	failed.rerun = () => {
		throw new Error("HTTP 403");
	};
	expect(await queueOf(failed).verdict(BATCH0, SHA, files)).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/HTTP 403/),
	});
	expect(failed.dispatched).toEqual([]);
});

it("fires the suite workflow on a push to lander/batch-* and lander/iso-suite-* (#4458, #4556)", () => {
	const workflow = fs.readFileSync(
		path.join(
			import.meta.dirname,
			"../../.github/workflows/scheduled-checks.yml",
		),
		"utf8",
	);
	expect(workflow).toContain(
		'  push:\n    branches: ["lander/batch*", "lander/iso-suite-*"]\n',
	);
});

const stagedClone = defineTemplate((root) => {
	const remote = path.join(root, "remote.git");
	const work = path.join(root, "work");
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	git(root, "init", "-q", "--bare", remote);
	git(root, "clone", "-q", remote, work);
	fs.mkdirSync(path.join(work, "scripts/lib"), { recursive: true });
	fs.writeFileSync(path.join(work, "scripts/lib/a.test.ts"), "");
	git(work, "add", ".");
});

it("pushes and reads lander/batch-<k> and lander/iso-suite-* runs through git and gh, pushes named files alone to lander/iso-<k>, drops a tree whose suite or any workflow it calls differs from main's, and cancels a run through gh (#4458, #4556, #4910, #6802)", async () => {
	tmp = stagedClone.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "queue-tester-")),
	);
	const work = path.join(tmp, "work");
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
	const commit = (m: string) =>
		git(
			work,
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			m,
		);
	commit("a");
	const iso = git(work, "rev-parse", "HEAD");
	commit("b");
	const batch = git(work, "rev-parse", "HEAD");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/lander/batch-1");
	commit("c");
	const unheld = git(work, "rev-parse", "HEAD");
	const cancelFile = path.join(tmp, "cancelled");
	const answers = {
		list: [
			{
				...buildRun(3, "success"),
				headSha: batch,
				...buildPushTo("lander/batch-1"),
			},
			{
				...buildRun(4, null),
				headSha: OTHER,
				...buildPushTo("lander/batch-1"),
			},
			{
				...buildRun(5, null),
				headSha: OTHER,
				...buildPushTo("lander/batch-2"),
			},
			{
				...buildRun(10, "failure"),
				headSha: iso,
				headBranch: "lander/iso-suite-0",
				event: "workflow_dispatch",
				startedAt: STARTED,
			},
		],
		suite: [
			{
				...buildRun(9, "success"),
				headSha: iso,
				...buildPushTo("lander/iso-suite-0"),
			},
		],
		jobs: { jobs: [...shards("success"), SUITE_PASSED, NAMED_OK] },
	};
	stubGh(tmp, { stub: "isoSuite", ...answers });
	const record = path.join(markersDir(work), ".lander-named-runs.jsonl");
	fs.writeFileSync(
		record,
		`${JSON.stringify({ at: new Date().toISOString() })}\n`.repeat(12),
	);
	const tester = queueTester({ root: work, ...wallClock() });
	const Batch1 = { kind: "batch", slot: 1 } as const;
	const Iso0 = { kind: "iso", k: 0 } as const;
	const heads = () => git(work, "ls-remote", "origin", "refs/heads/lander/*");
	const pushedBefore = heads();
	expect(await tester.verdict(Batch1, batch)).toEqual({
		kind: "green",
		run: 3,
	});
	expect(heads()).toBe(pushedBefore);
	expect(await tester.verdict(Iso0, iso)).toEqual({ kind: "green", run: 9 });
	expect(
		git(work, "ls-remote", "origin", "refs/heads/lander/iso-suite-0"),
	).toBe(`${iso}\trefs/heads/lander/iso-suite-0`);
	git(work, "checkout", "-q", "-b", "side", iso);
	commit("alone");
	const alone = git(work, "rev-parse", "HEAD");
	git(work, "checkout", "-q", "-");
	expect(await tester.verdict(ISO1, alone, ["scripts/lib/a.test.ts"])).toEqual({
		kind: "green",
		named: 8,
	});
	expect(git(work, "ls-remote", "origin", "refs/heads/lander/iso-1")).toBe(
		`${alone}\trefs/heads/lander/iso-1`,
	);
	expect(
		await tester.verdict(Batch1, batch, ["scripts/lib/a.test.ts"]),
	).toEqual({
		kind: "green",
		run: 3,
	});
	expect(
		await tester.verdict(Batch1, unheld, ["scripts/lib/a.test.ts"]),
	).toEqual({
		kind: "unknown",
		reason: "named-rerun.yml's 12-a-day cap is spent",
	});
	git(work, "push", "-q", "origin", "HEAD:refs/heads/main");
	git(work, "fetch", "-q", "origin");
	expect(await tester.verdict(ISO1, unheld)).toEqual({
		kind: "unknown",
		reason: `no run was listed at ${unheld.slice(0, 9)} within 3 min of either push, though its scheduled-checks.yml and the workflows it calls are main's: Actions is behind, not the tree`,
	});
	fs.mkdirSync(path.join(work, ".github/workflows"), { recursive: true });
	fs.writeFileSync(
		path.join(work, ".github/workflows/scheduled-checks.yml"),
		"on: push\n",
	);
	git(work, "add", ".");
	commit("workflow");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/main");
	git(work, "fetch", "-q", "origin");
	expect(await tester.verdict(ISO1, unheld)).toEqual({
		kind: "red",
		files: [],
		noRun: true,
	});
	const flows = path.join(work, ".github/workflows");
	const writeFlow = (file: string, text: string) =>
		fs.writeFileSync(path.join(flows, file), text);
	writeFlow(
		"scheduled-checks.yml",
		"jobs:\n  ci:\n    uses: ./.github/workflows/ci.yml\n  # uses: ./.github/workflows/off.yml\n",
	);
	writeFlow(
		"ci.yml",
		"jobs:\n  guards:\n    uses: './.github/workflows/guards.yml'\n",
	);
	writeFlow("guards.yml", "on: workflow_call\n");
	writeFlow("off.yml", "on: workflow_call\n");
	git(work, "add", ".");
	commit("calls");
	const calls = git(work, "rev-parse", "HEAD");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/main");
	git(work, "fetch", "-q", "origin");
	const changing = (edit: () => void) => {
		git(work, "checkout", "-q", "--detach", calls);
		edit();
		git(work, "add", "-A");
		commit("edit");
		return git(work, "rev-parse", "HEAD");
	};
	const appended = (file: string) => () =>
		fs.appendFileSync(path.join(flows, file), "# x\n");
	for (const tree of [
		changing(appended("ci.yml")),
		changing(appended("guards.yml")),
		changing(() => fs.rmSync(path.join(flows, "ci.yml"))),
	])
		expect(await tester.verdict(ISO1, tree)).toEqual({
			kind: "red",
			files: [],
			noRun: true,
		});
	const offEdited = changing(appended("off.yml"));
	expect(await tester.verdict(ISO1, offEdited)).toEqual({
		kind: "unknown",
		reason: `no run was listed at ${offEdited.slice(0, 9)} within 3 min of either push, though its scheduled-checks.yml and the workflows it calls are main's: Actions is behind, not the tree`,
	});
	expect(
		git(work, "ls-remote", "origin", "refs/heads/lander/iso-suite-0"),
	).toBe(`${iso}\trefs/heads/lander/iso-suite-0`);
	expect(tester.cancel?.(Batch1, batch)).toEqual([batch, OTHER]);
	expect(fs.readFileSync(cancelFile, "utf8")).toBe("4");
	tester.start?.({ kind: "batch", slot: 2 }, unheld);
	expect(git(work, "ls-remote", "origin", "refs/heads/lander/batch-2")).toBe(
		`${unheld}\trefs/heads/lander/batch-2`,
	);
});

const selfRemoteRepo = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
	git("init", "-q");
	git("remote", "add", "origin", dir);
	git(
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-q",
		"--allow-empty",
		"-m",
		"a",
	);
});

it("reads a lander ref push its hook refuses, quoting a network fault, as a non-transient no verdict, never retried (#4513, #4910)", async () => {
	tmp = selfRemoteRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "queue-tester-refused-")),
	);
	const sha = execFileSync("git", ["rev-parse", "HEAD"], {
		cwd: tmp,
		encoding: "utf8",
	}).trim();
	fs.writeFileSync(
		path.join(tmp, ".git", "hooks", "pre-push"),
		"#!/bin/sh\necho 'test said: Connection reset' >&2\nexit 1\n",
		{ mode: 0o755 },
	);
	const v = await queueTester({ root: tmp, ...clock() }).verdict(BATCH0, sha);
	expect(v).toMatchObject({
		kind: "unknown",
		reason: expect.stringMatching(/^lander\/batch-0 not pushed at /),
	});
	expect(v).not.toHaveProperty("transient");
});

it("cancels every unfinished run on a batch ref but those at the sha kept, naming every sha it lists a run at (#4556, #4576)", () => {
	const third = "c".repeat(40);
	const r = queueReads([
		() => [
			buildRun(1, "success", { headSha: OTHER }),
			buildRun(2, null),
			buildRun(3, null, { headSha: OTHER }),
			buildRun(4, null, { headSha: OTHER, attempt: 2 }),
			buildRun(5, null, { headSha: third }),
		],
	]);
	expect(queueOf(r).cancel?.(BATCH0, SHA)).toEqual([OTHER, SHA, third]);
	expect(r.cancelled).toEqual([3, 4, 5]);
	const all = queueReads([() => [buildRun(1, "failure"), buildRun(2, null)]]);
	expect(queueOf(all).cancel?.(BATCH0, null)).toEqual([SHA]);
	expect(all.cancelled).toEqual([2]);
});

it.each(["Install test tools", "Full history"])(
	"reads a failure at ci.yml's %s step as the runner's",
	async (step) => {
		const ci = fs.readFileSync(
			path.join(__dirname, "..", "..", ".github", "workflows", "ci.yml"),
			"utf8",
		);
		const vitest = ci.slice(
			ci.indexOf("\n  vitest:\n"),
			ci.indexOf("\n  python:\n"),
		);
		expect(vitest).toContain(`- name: ${step}\n`);
		const r = reads(
			[
				() => [buildRun(5, "failure")],
				() => [buildRun(5, "failure", { attempt: 2 })],
				() => [buildRun(5, "failure", { attempt: 3 })],
			],
			unreadied(step),
		);
		expect(await verdictOf(r)).toMatchObject({
			kind: "unknown",
			reason: expect.stringContaining(`'${step}' step, which judges no code`),
		});
	},
);

const adopterOf = (r: ReturnType<typeof queueReads>, root = namedRoot()) => {
	const asked: unknown[][] = [];
	const lines: string[] = [];
	const recorded: unknown[] = [];
	const tester = adopterTester({
		root,
		reads: r,
		fallback: {
			verdict: async (...a: unknown[]) => {
				asked.push(a);
				return { kind: "green" };
			},
		},
		say: (l) => lines.push(l),
		record: (line) => recorded.push(line),
		...wallClock(),
	});
	return { tester, asked, lines, recorded };
};

const BLOCKED: Job[] = [
	...shards("failure", "failure"),
	{ name: "Suite passed", conclusion: "failure", steps: [] },
];

it("carries the local tester's flags on an adopter, so either can answer any ask (#5511)", () => {
	const { tester } = adopterOf(queueReads([() => []]));
	expect({
		requiresRun: tester.requiresRun,
		parallel: tester.parallel,
		repeatsGates: tester.repeatsGates,
		repeatsSuite: tester.repeatsSuite,
	}).toEqual({
		requiresRun: false,
		parallel: false,
		repeatsGates: false,
		repeatsSuite: true,
	});
});

it("serves a run whose failed jobs started no step from the local tester, saying where, at which sha and why; workflow-core reads it as before (#5511)", async () => {
	const r = queueReads([() => [buildRun(1, "failure")]]);
	r.jobsOf = () => BLOCKED;
	const a = adopterOf(r);
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.asked).toEqual([[BATCH0, SHA, [], false]]);
	expect(a.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: run 1's failed jobs started no step, as a spent Actions budget leaves them",
	]);
	expect(a.recorded).toEqual([]);
	const core = queueReads([() => [buildRun(1, "failure")]]);
	core.jobsOf = () => BLOCKED;
	expect(await queueOf(core).verdict(BATCH0, SHA)).toMatchObject({
		kind: "red",
	});
});

it("keeps an adopter's red on the code a red, its failed jobs having started steps (#5511)", async () => {
	const r = queueReads([() => [buildRun(1, "failure")]]);
	r.jobsOf = () => [
		{
			name: "Vitest (1/1)",
			conclusion: "failure",
			steps: [{ name: "Whole-run group", conclusion: "failure" }],
		},
		{ name: "Suite passed", conclusion: "failure", steps: [] },
	];
	r.failedLogOf = () => ONE_SHARD_LOG;
	const a = adopterOf(r);
	expect(await a.tester.verdict(BATCH0, SHA)).toMatchObject({
		kind: "red",
		run: 1,
		files: ["scripts/lib/a.test.ts", "scripts/test_b.py"],
	});
	expect(a.asked).toEqual([]);
});

it("tests locally a whole run whose shards ran no suite, quoting the suite's own line and writing no record line, where workflow-core reads a red; paired with \"keeps an adopter's red on the code a red\" (#5700)", async () => {
	const unrun = () => {
		const r = queueReads([() => [buildRun(1, "failure")]]);
		r.jobsOf = () => [
			...shards("failure", "failure").map((j) => ({
				...j,
				steps: [{ name: "Whole-run group", conclusion: "failure" }],
			})),
			{ name: "Suite passed", conclusion: "failure", steps: [] },
		];
		r.failedLogOf = () =>
			[
				"Vitest (1/2)\tWhole-run group\t2026-11-24T04:00:00.0000000Z MISSING images — install: python3 -m pip install -r plugin/requirements.txt",
				"Vitest (1/2)\tWhole-run group\t2026-11-24T04:00:00.0000000Z test/all.sh: 4 missing — no suite was run.",
				"Vitest (1/2)\tWhole-run group\t2026-11-24T04:00:00.0000000Z ##[error]Process completed with exit code 1.",
			].join("\n");
		return r;
	};
	const a = adopterOf(unrun());
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.asked).toEqual([[BATCH0, SHA, [], false]]);
	expect(a.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: run 1's Full suite / Vitest (1/2) job failed naming no failing test file in the tree, its last line: test/all.sh: 4 missing — no suite was run.",
	]);
	expect(a.recorded).toEqual([]);
	expect(await queueOf(unrun()).verdict(BATCH0, SHA)).toMatchObject({
		kind: "red",
		files: [],
	});
});

it('tests locally a whole run where one shard ran no suite though another names its failing file, writing no record line; paired with "keeps an adopter\'s red on the code a red" (#5700)', async () => {
	const r = queueReads([() => [buildRun(1, "failure")]]);
	r.jobsOf = () => [
		...shards("failure", "failure").map((j) => ({
			...j,
			steps: [{ name: "Whole-run group", conclusion: "failure" }],
		})),
		{ name: "Suite passed", conclusion: "failure", steps: [] },
	];
	r.failedLogOf = () =>
		[
			"Vitest (1/2)\tWhole-run group\t2026-11-24T04:00:00.0000000Z FAIL test/a.test.js",
			"Vitest (2/2)\tWhole-run group\t2026-11-24T04:00:00.0000000Z test/all.sh: 1 missing — no suite was run.",
		].join("\n");
	const a = adopterOf(r);
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: run 1's Full suite / Vitest (2/2) job failed naming no failing test file in the tree, its last line: test/all.sh: 1 missing — no suite was run.",
	]);
	expect(a.recorded).toEqual([]);
});

it('tests locally a named run that names no failing file on an adopter; paired with "reads a failed named run as red on the tree\'s failing files" (#5700)', async () => {
	const r = queueReads([() => []], { named: "failure" });
	r.failedLogOf = () => "Named files\tNamed files\tMISSING chromium";
	r.jobsOf = () => [{ name: "Named files", conclusion: "failure", steps: [] }];
	const a = adopterOf(r);
	expect(await a.tester.verdict(ISO1, SHA, ["scripts/lib/a.test.ts"])).toEqual({
		kind: "green",
	});
	expect(a.lines).toEqual([
		"lander: run alone 1 at aaaaaaaaa tested locally: run 100 failed naming no failing test file in the tree, its last line: MISSING chromium",
	]);
});

it("tests locally a whole suite whose run is never listed on an adopter, where workflow-core reads a no-run red (#5511)", async () => {
	const a = adopterOf(queueReads([() => []]));
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: no run was listed at the sha within 3 min",
	]);
	expect(await queueOf(queueReads([() => []])).verdict(BATCH0, SHA)).toEqual({
		kind: "red",
		files: [],
		noRun: true,
	});
});

it("tests locally an ask whose push, read or dispatch is refused on anything but the network, which stays a transient no verdict (#5511)", async () => {
	const refused = () =>
		Object.assign(new Error("gh"), {
			stderr: "HTTP 403: Resource not accessible",
		});
	const pushRefused = queueReads([() => [buildRun(1, "success")]]);
	pushRefused.push = () => {
		throw refused();
	};
	const a = adopterOf(pushRefused);
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.lines[0]).toMatch(
		/^lander: batch 0 at aaaaaaaaa tested locally: lander\/batch-0 not pushed at aaaaaaaaa: .*HTTP 403/,
	);
	const readRefused = queueReads([
		() => {
			throw refused();
		},
	]);
	const b = adopterOf(readRefused);
	await b.tester.verdict(BATCH0, SHA);
	expect(b.lines[0]).toContain("workflow-core-lander.yml runs unreadable");
	const dispatchRefused = queueReads([() => []]);
	dispatchRefused.dispatch = () => {
		throw refused();
	};
	const c = adopterOf(dispatchRefused);
	expect(await c.tester.verdict(ISO1, SHA, ["scripts/lib/a.test.ts"])).toEqual({
		kind: "green",
	});
	expect(c.asked).toEqual([[ISO1, SHA, ["scripts/lib/a.test.ts"], false]]);
	expect(c.lines[0]).toContain(
		"run alone 1 at aaaaaaaaa tested locally: workflow-core-named-rerun.yml did not dispatch",
	);
	const offline = queueReads([() => [buildRun(1, "success")]]);
	offline.push = () => {
		throw Object.assign(new Error("push"), { code: "ETIMEDOUT" });
	};
	const d = adopterOf(offline);
	expect(await d.tester.verdict(BATCH0, SHA)).toMatchObject({
		kind: "unknown",
		transient: true,
	});
	expect(d.asked).toEqual([]);
});

it('polls again a run read gh could not send, starting no local run, paired with "tests locally an ask whose push, read or dispatch is refused on anything but the network, which stays a transient no verdict (#5511)" (#8758)', async () => {
	const r = queueReads([
		() => {
			throw Object.assign(new Error("gh"), {
				stderr:
					'Get "https://api.github.com/x": dial tcp 20.26.156.210:443: connect: no route to host',
			});
		},
		() => [buildRun(1, "success")],
	]);
	const a = adopterOf(r);
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({
		kind: "green",
		run: 1,
	});
	expect(a.asked).toEqual([]);
});

const noRoute = () =>
	Object.assign(new Error("gh"), {
		stderr:
			'Get "https://api.github.com/x": dial tcp 20.26.156.210:443: connect: no route to host',
	});

it("polls a second pass's run read the network dropped, rather than ending it unread, paired with \"reads a run read that fails on anything but the network as no verdict\" (#8758)", async () => {
	const r = queueReads([
		() => {
			throw noRoute();
		},
		() => [buildRun(1, "success")],
	]);
	const a = adopterOf(r);
	expect(
		await a.tester.verdict(BATCH0, SHA, ["scripts/lib/a.test.ts"]),
	).toMatchObject({ kind: "green" });
	expect(a.asked).toEqual([]);
});

it("reads a dispatch or rerun the network dropped as a transient no verdict, paired with \"tests locally an adopter's whole run whose rerun is refused on anything but the network (#5511)\" (#8758)", async () => {
	const dropped = queueReads([() => []]);
	dropped.dispatch = () => {
		throw noRoute();
	};
	const unrerun = queueReads([() => [buildRun(5, "failure")]]);
	unrerun.jobsOf = () => unreadied("Install test tools");
	unrerun.rerun = () => {
		throw noRoute();
	};
	for (const [r, place, files] of [
		[dropped, ISO1, ["scripts/lib/a.test.ts"]],
		[unrerun, BATCH0, []],
	] as const) {
		const a = adopterOf(r);
		expect(await a.tester.verdict(place, SHA, [...files])).toMatchObject({
			kind: "unknown",
			transient: true,
		});
		expect(a.asked).toEqual([]);
	}
});

it("waits for the run to appear from the first read GitHub answers, not across an outage, paired with \"polls again a run read gh could not send\" (#8758)", async () => {
	const down = () => {
		throw noRoute();
	};
	const r = queueReads([
		...Array.from({ length: 16 }, () => down),
		() => [],
		() => [buildRun(1, "success")],
	]);
	const a = adopterOf(r);
	expect(await a.tester.verdict(BATCH0, SHA)).toMatchObject({
		kind: "green",
		run: 1,
	});
	expect(a.asked).toEqual([]);
});

it("tests locally a named rerun on an adopter whose day's cap is spent, dispatching nothing, where workflow-core reads no verdict (#5511)", async () => {
	const root = namedRoot();
	fs.writeFileSync(
		path.join(markersDir(root), ".lander-named-runs.jsonl"),
		`${JSON.stringify({ at: new Date().toISOString() })}\n`.repeat(12),
	);
	const r = queueReads([() => []]);
	const a = adopterOf(r, root);
	expect(
		await a.tester.verdict(BATCH0, SHA, ["scripts/lib/a.test.ts"]),
	).toEqual({ kind: "green" });
	expect(a.asked).toEqual([[BATCH0, SHA, ["scripts/lib/a.test.ts"], false]]);
	expect(a.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: workflow-core-named-rerun.yml's 12-a-day cap is spent",
	]);
	expect(r.dispatched).toEqual([]);
});

it("tests locally an adopter's whole run that judges no code after the ref is pushed again, where workflow-core reads no verdict (#5511)", async () => {
	const twice = () => {
		const r = queueReads([
			() => [buildRun(5, "failure")],
			() => [buildRun(9, "failure"), buildRun(5, "failure")],
		]);
		r.jobsOf = () => shards("success", "success", "success");
		return r;
	};
	const a = adopterOf(twice());
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: run 9 failed listing no failed job, which judges no code, after lander/batch-0 was pushed again",
	]);
	expect(await queueOf(twice()).verdict(BATCH0, SHA)).toMatchObject({
		kind: "unknown",
	});
	const none = queueReads([() => [buildRun(5, "failure")]]);
	none.jobsOf = () => [
		...shards("success"),
		{ name: "Suite passed", conclusion: "failure", steps: [] },
	];
	const b = adopterOf(none);
	expect(await b.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(b.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: run 5 failed only at its Suite passed job, and no run followed lander/batch-0 pushed again",
	]);
});

it("tests locally an adopter's run red only at Suite passed after the ref is pushed again, its Suite passed judging no code (#6416)", async () => {
	const r = queueReads([
		() => [buildRun(5, "failure")],
		() => [buildRun(9, "failure"), buildRun(5, "failure")],
	]);
	r.jobsOf = () => [
		...shards("success"),
		{ name: "Suite passed", conclusion: "failure", steps: [] },
	];
	const a = adopterOf(r);
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.lines).toEqual([
		"lander: batch 0 at aaaaaaaaa tested locally: run 9 failed only at its Suite passed job, after lander/batch-0 was pushed again",
	]);
});

it("tests locally an adopter's whole run whose runner fails to ready on every attempt, where workflow-core reads no verdict (#5511)", async () => {
	const unready = () => {
		const r = queueReads([
			() => [buildRun(5, "failure")],
			() => [buildRun(5, "failure", { attempt: 2 })],
			() => [buildRun(5, "failure", { attempt: 3 })],
		]);
		r.jobsOf = () => unreadied("Install test tools");
		return r;
	};
	const a = adopterOf(unready());
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.lines[0]).toMatch(
		/^lander: batch 0 at aaaaaaaaa tested locally: .*'Install test tools' step, which judges no code, on 3 attempts$/,
	);
	expect(await queueOf(unready()).verdict(BATCH0, SHA)).toMatchObject({
		kind: "unknown",
	});
});

it("tests locally an adopter's whole run whose rerun is refused on anything but the network (#5511)", async () => {
	const r = queueReads([() => [buildRun(5, "failure")]]);
	r.jobsOf = () => unreadied("Install test tools");
	r.rerun = () => {
		throw Object.assign(new Error("gh"), {
			stderr: "HTTP 403: Resource not accessible",
		});
	};
	const a = adopterOf(r);
	expect(await a.tester.verdict(BATCH0, SHA)).toEqual({ kind: "green" });
	expect(a.asked).toEqual([[BATCH0, SHA, [], false]]);
	expect(a.lines[0]).toMatch(
		/^lander: batch 0 at aaaaaaaaa tested locally: workflow-core-lander\.yml runs unreadable: .*HTTP 403/,
	);
});

it("records each whole run it judges, green or red, its suite seconds summed across the shard jobs' suite step (#5511)", async () => {
	const buildTimed = (
		name: string,
		conclusion: string,
		from: string,
		to: string,
	) => ({
		name,
		conclusion,
		steps: [
			{
				name: "Run actions/checkout@v4",
				conclusion: "success",
				startedAt: "2026-11-22T00:00:00Z",
				completedAt: "2026-11-22T00:09:00Z",
			},
			{ name: "Whole-run group", conclusion, startedAt: from, completedAt: to },
		],
	});
	const green = queueReads([() => [buildRun(1, "success")]]);
	green.jobsOf = () => [
		buildTimed(
			"Vitest (1/2)",
			"success",
			"2026-11-22T00:00:00Z",
			"2026-11-22T00:03:00Z",
		),
		buildTimed(
			"Vitest (2/2)",
			"success",
			"2026-11-22T00:00:00Z",
			"2026-11-22T00:04:30Z",
		),
		SUITE_PASSED,
	];
	const a = adopterOf(green);
	await a.tester.verdict(BATCH0, SHA);
	await a.tester.verdict(BATCH0, SHA, ["scripts/lib/a.test.ts"]);
	expect(a.recorded).toEqual([
		{
			sha: SHA,
			kind: "whole",
			files: 0,
			shards: 2,
			verdict: "green",
			tester: "actions",
			suiteSeconds: 450,
			run: 1,
			attempt: 1,
		},
	]);
	const red = queueReads([() => [buildRun(2, "failure")]]);
	red.jobsOf = () => [
		buildTimed(
			"Vitest (1/1)",
			"failure",
			"2026-11-22T00:00:00Z",
			"2026-11-22T00:01:00Z",
		),
	];
	red.failedLogOf = () => ONE_SHARD_LOG;
	const b = adopterOf(red);
	await b.tester.verdict(BATCH0, SHA);
	expect(b.recorded).toMatchObject([
		{
			verdict: "red",
			tester: "actions",
			shards: 1,
			suiteSeconds: 60,
			run: 2,
			attempt: 1,
		},
	]);
});

it("records each attempt of a rerun run under its run id, so the rows read back as one run with two attempts (#6794)", async () => {
	const root = namedRoot();
	const r = queueReads([
		() =>
			r.reran.length === 0
				? [buildRun(4, "failure")]
				: [buildRun(4, "success", { attempt: 2 })],
	]);
	r.jobsOf = () =>
		r.reran.length === 0
			? shards("failure")
			: [...shards("success"), SUITE_PASSED];
	r.failedLogOf = () => ONE_SHARD_LOG;
	const tester = queueOf(r, root);
	expect(await tester.verdict(BATCH0, SHA)).toMatchObject({ kind: "red" });
	expect(await tester.verdict(BATCH0, SHA, [], true)).toEqual({
		kind: "green",
		run: 4,
	});
	const rows = readJsonl(path.join(markersDir(root), ".lander-runs.jsonl"))
		?.rows as { run: number; attempt: number; verdict: string }[];
	const attempts = Map.groupBy(rows, (row) => row.run);
	expect([...attempts.keys()]).toEqual([4]);
	expect(
		attempts.get(4)?.map(({ attempt, verdict }) => ({ attempt, verdict })),
	).toEqual([
		{ attempt: 1, verdict: "red" },
		{ attempt: 2, verdict: "green" },
	]);
});

const adopterRepo = defineTemplate((dir) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	git("init", "-q");
	git("remote", "add", "origin", dir);
	fs.writeFileSync(path.join(dir, "a.test.ts"), "");
	git("add", ".");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "a");
});

describe("the adopter tester's live adapters", () => {
	let repo: string;
	beforeEach(() => {
		repo = adopterRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "adopter-tester-")),
		);
		tmp = repo;
	});

	it("reads a batch green as unknown where a run at the sha on another branch and event started later and failed, as main's ruleset reads it (#6417)", async () => {
		const sha = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: repo,
			encoding: "utf8",
		}).trim();
		stubGh(repo, {
			stub: "adopter",
			list: [
				{
					...buildRun(5, "success"),
					headSha: sha,
					...buildPushTo("lander/batch-0"),
				},
				{
					...buildRun(3, "failure", { attempt: 2 }),
					headSha: sha,
					headBranch: "main",
					event: "schedule",
					startedAt: "2026-12-02T19:30:00Z",
				},
			],
		});
		const tester = adopterTester({
			root: repo,
			fallback: { verdict: async () => ({ kind: "green" }) },
			say: noop,
			record: noop,
			...clock(),
		});
		expect(await tester.verdict(BATCH0, sha)).toEqual({
			kind: "unknown",
			reason:
				"run 5 passed, but run 3 at the sha, started later, ended failure, and main's ruleset reads the newest",
		});
	});

	it("pushes, lists and dispatches the adopter's core-owned lander workflows through the live adapters (#5511)", async () => {
		const sha = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: repo,
			encoding: "utf8",
		}).trim();
		const argvLog = path.join(repo, "argv.log");
		stubGh(repo, {
			stub: "adopter",
			list: [
				{
					...buildRun(5, "success"),
					headSha: sha,
					...buildPushTo("lander/batch-0"),
				},
			],
		});
		const asked: unknown[][] = [];
		const tester = adopterTester({
			root: repo,
			fallback: {
				verdict: async (...a: unknown[]) => {
					asked.push(a);
					return { kind: "green" };
				},
			},
			say: noop,
			record: noop,
			...clock(),
		});
		expect(await tester.verdict(BATCH0, sha)).toEqual({
			kind: "green",
			run: 5,
		});
		expect(await tester.verdict(ISO1, sha, ["a.test.ts"])).toEqual({
			kind: "green",
		});
		const argv = fs.readFileSync(argvLog, "utf8");
		expect(argv).toContain(
			"run list --workflow workflow-core-lander.yml --limit 100 --json databaseId,headSha,attempt,conclusion,headBranch,event,startedAt",
		);
		expect(argv).toContain("workflow run workflow-core-named-rerun.yml");
		expect(argv).not.toMatch(/scheduled-checks\.yml| named-rerun\.yml/);
		expect(asked).toEqual([[ISO1, sha, ["a.test.ts"], false]]);
	});
});
