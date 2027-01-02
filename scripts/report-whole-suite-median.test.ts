// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import {
	linkProgram,
	readGate,
	STORED_BODY_ROUTES,
	storeTicketBody,
} from "./lib/gated-ticket-testkit.ts";
import { installGhStubServer, readGhLog } from "./lib/gh-stub.ts";
import { defineTemplate, setIdentity } from "./lib/git-fixture.ts";
import { hostRoot } from "./lib/host-root.js";
import { basisFaults, gateOnOf } from "./lib/issue-gate.js";
import { runRecordFile } from "./lib/lander-run-record.js";
import {
	firstCrossing,
	parseLanded,
	TITLE,
} from "./lib/suite-median-ticket.mts";
import { git } from "./lib/suite-runs-testkit.ts";

const SCRIPT = path.join(__dirname, "report-whole-suite-median.mts");
const ROOT = hostRoot();
const SLOW = "scripts/report-whole-suite-median.test.ts";

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const at = (f) => path.join(env.GH_STUB_DIR, f);
fs.appendFileSync(at("gh.log"), JSON.stringify(argv) + "\\n");
${STORED_BODY_ROUTES}
if (argv[0] === "api" && argv[1].endsWith("/comments")) {
	out(fs.readFileSync(at("comments.json"), "utf8"));
	exit(0);
}
if (argv[0] === "api" && argv[1].endsWith("/issues")) {
	out(fs.readFileSync(at("open.json"), "utf8"));
	exit(0);
}
if (argv[0] === "api") {
	out(JSON.stringify({ open_issues_count: 0 }));
	exit(0);
}
if (argv[0] === "issue" && argv[1] === "create") {
	out("https://github.com/o/r/issues/77\\n");
	exit(0);
}
if (argv[0] === "issue" && argv[1] === "close") exit(0);
err("unrouted: " + argv.join(" "));
exit(1);`);

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-whole-suite-median-"));
	vi.stubEnv("WFC_GH", serveGh(dir).env.WFC_GH);
	fs.writeFileSync(path.join(dir, "open.json"), "[[]]");
	fs.mkdirSync(path.join(dir, "reports"));
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

const at = (i: number) =>
	new Date(Date.UTC(2026, 11, 1) + i * 3_600_000).toISOString();

function writeRuns(
	seconds: number[],
	{
		shards = 1,
		loads = [],
		shas = [],
		file = path.join(dir, "runs.jsonl"),
	}: {
		shards?: number;
		loads?: number[];
		shas?: string[];
		file?: string;
	} = {},
) {
	const rows = seconds.flatMap((s, i) => [
		{
			at: at(i),
			sha: shas[i] ?? `${i}`.padStart(40, "a"),
			kind: "whole",
			files: 0,
			shards,
			verdict: "green",
			tester: shards > 1 ? "actions" : "local",
			suiteSeconds: s * shards,
			...(loads[i] === undefined ? {} : { load: loads[i], cores: 8 }),
		},
		{
			at: at(i),
			sha: "b".repeat(40),
			kind: "whole",
			files: 0,
			shards: 1,
			verdict: "red",
			tester: "local",
			suiteSeconds: 9999,
		},
		{
			at: at(i),
			sha: "c".repeat(40),
			kind: "named",
			files: 1,
			shards: 1,
			verdict: "green",
			tester: "local",
			suiteSeconds: 9999,
		},
	]);
	fs.writeFileSync(file, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
}

function writeSweep(runId: string, files: Record<string, number>) {
	const shard = path.join(dir, "reports", runId, "vitest-report-1");
	fs.mkdirSync(shard, { recursive: true });
	const testResults = Object.entries(files).map(([file, s]) => ({
		name: path.join(ROOT, file),
		duration: s * 1000,
		status: "passed",
		assertionResults: [],
	}));
	fs.writeFileSync(
		path.join(shard, "vitest-1.json"),
		JSON.stringify({ testResults }),
	);
}

const run = async (...flags: string[]) => {
	const r = await inProcess(
		SCRIPT,
		[
			"--record",
			path.join(dir, "runs.jsonl"),
			"--reports",
			path.join(dir, "reports"),
			...flags,
		],
		ROOT,
	);
	expect(r.exit).toBe(0);
	return `${r.stdout}${r.stderr}`;
};

const ghCalls = () =>
	readGhLog(path.join(dir, "gh.log"))
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l) as string[]);

describe("report-whole-suite-median.mts", () => {
	it("files the issue when the median of the last 10 green whole runs is over 180 s, naming the median, the runs and the crossing date", async () => {
		writeRuns([
			100, 100, 100, 100, 100, 100, 100, 100, 100, 100, 300, 300, 300, 300, 300,
			300,
		]);
		const out = await run();
		expect(out).toContain(
			"is 300 s per shard, over the 180 s target. Filed https://github.com/o/r/issues/77",
		);
		const create =
			ghCalls().find((a) => a[0] === "issue" && a[1] === "create") ?? [];
		expect(create[create.indexOf("--title") + 1]).toBe(TITLE);
		const body = create[create.indexOf("--body") + 1] ?? "";
		expect(body).toContain("**300 s** per shard");
		expect(body).toContain(`crossed it on ${at(14).slice(0, 10)}`);
		expect(body.match(/\| local \| \d+ s \| not recorded \|/g)).toHaveLength(
			10,
		);
		expect(body).not.toContain("9999");
	});

	it("lists the slowest files from the CI sweeps where the repo runs them, and files nothing on a dry run", async () => {
		writeRuns(new Array(10).fill(200));
		for (const id of ["103", "102", "101"]) writeSweep(id, { [SLOW]: 40 });
		const out = await run("--dry-run");
		expect(out).toContain(`- 40 s — \`${SLOW}\``);
		expect(out).toContain(`a filing run would file or refresh "${TITLE}"`);
		expect(ghCalls().some((a) => a[0] === "issue")).toBe(false);
	});

	it("judges an Actions run by its summed shard time divided by its shards", async () => {
		writeRuns(new Array(10).fill(120), { shards: 4 });
		const out = await run();
		expect(out).toContain("is 120 s per shard, at or under the 180 s target");
	});

	const filedBody = () => {
		const create =
			ghCalls().find((a) => a[0] === "issue" && a[1] === "create") ?? [];
		return create[create.indexOf("--body") + 1] ?? "";
	};

	it("gates the issue on the suite's own time, sending no session to cut tests, when a busy machine explains the median (#8595)", async () => {
		writeRuns(new Array(10).fill(300), { loads: new Array(10).fill(24) });
		await run();
		const body = filedBody();
		expect(
			body.match(/\| local \| 300 s \| 24\.0 on 8 cores \|/g),
		).toHaveLength(10);
		expect(body).toContain("median is **100 s**");
		expect(body).toContain("up to a load of about 14.4 on 8 cores");
		expect(body).toContain("Cut no tests while a gate line stands below");
		expect(gateOnOf(body)).toMatchObject({
			command: expect.stringMatching(
				/report-whole-suite-median\.mts --gate-check 2>&1`$/,
			),
			abandonIf: expect.any(String),
		});
	});

	it.each([
		{ why: "ordinary load", seconds: 300, load: 6, own: "300 s" },
		{
			why: "a high load too low to explain it",
			seconds: 600,
			load: 16,
			own: "300 s",
		},
	])(
		"sends a session to cut tests, ungated, under $why",
		async ({ seconds, load, own }) => {
			writeRuns(new Array(10).fill(seconds), {
				loads: new Array(10).fill(load),
			});
			await run();
			const body = filedBody();
			expect(body).toContain("Cut the slowest test files");
			expect(body).toContain(`median is **${own}**`);
			expect(gateOnOf(body)).toBeNull();
		},
	);

	it.each([
		{ why: "no run", loads: [] },
		{ why: "too few runs", loads: new Array(4).fill(24) },
	])(
		"holds the issue as undecided where $why carries a load",
		async ({ loads }) => {
			writeRuns(new Array(10).fill(300), { loads });
			await run();
			const body = filedBody();
			expect(body).toContain(
				`${10 - loads.length} of the 10 runs carry no load`,
			);
			expect(body).toContain("too few runs carry a load to tell");
			expect(gateOnOf(body)).not.toBeNull();
			expect(await run("--gate-check")).toMatch(/^unmet: too few runs/m);
		},
	);

	it("sends a session to cut tests where the recorded loads settle it without the missing ones", async () => {
		writeRuns(new Array(10).fill(300), { loads: new Array(8).fill(6) });
		await run();
		expect(gateOnOf(filedBody())).toBeNull();
	});

	it("says nothing of load where every run had its own Actions runner", async () => {
		writeRuns(new Array(10).fill(300), { shards: 4 });
		await run();
		const body = filedBody();
		expect(
			body.match(/\| actions \| 300 s \| its own runner \|/g),
		).toHaveLength(10);
		expect(body).not.toContain("load taken out");
		expect(gateOnOf(body)).toBeNull();
	});

	it.each([
		{ load: 24, verdict: "unmet" },
		{ load: 6, verdict: "met" },
	])(
		"answers the issue's gate $verdict at a load of $load, filing nothing",
		async ({ load, verdict }) => {
			writeRuns(new Array(10).fill(300), { loads: new Array(10).fill(load) });
			const out = await run("--gate-check");
			expect(out).toMatch(new RegExp(`^${verdict}: `, "m"));
			expect(ghCalls()).toEqual([]);
		},
	);

	it("closes the open issue once the median is back at or under 180 s", async () => {
		writeRuns([300, 300, 300, 100, 100, 100, 100, 100, 100, 100, 100]);
		fs.writeFileSync(
			path.join(dir, "open.json"),
			JSON.stringify([[{ number: 41, title: TITLE }]]),
		);
		const out = await run();
		expect(out).toContain(
			"is 100 s per shard, at or under the 180 s target: closed #41.",
		);
		expect(
			ghCalls()
				.find((a) => a[0] === "issue")
				?.slice(0, 3),
		).toEqual(["issue", "close", "41"]);
	});

	it("files nothing when the median is under 180 s and no issue is open", async () => {
		writeRuns(new Array(12).fill(120));
		const out = await run();
		expect(out).toContain("at or under the 180 s target: nothing filed.");
		expect(ghCalls().some((a) => a[0] === "issue")).toBe(false);
	});

	it("skips with fewer than 10 green whole runs, naming the count it has and the 10 it needs", async () => {
		writeRuns(new Array(9).fill(400));
		const out = await run();
		expect(out).toContain("9 green whole-suite lander run(s)");
		expect(out).toContain("under the 10 a median needs");
		expect(ghCalls()).toEqual([]);
	});
});

const HISTORY = defineTemplate((root) => {
	git(root, "init", "-q", "-b", "main");
	setIdentity(root);
	for (let i = 0; i < 13; i++)
		git(root, "commit", "-q", "--allow-empty", "-m", `run ${i}`);
	git(root, "checkout", "-q", "-b", "side", "main~12");
	git(root, "commit", "-q", "--allow-empty", "-m", "side");
	git(root, "checkout", "-q", "main");
	git(root, "update-ref", "refs/remotes/origin/main", "main");
});

describe("a landed speed-up, stated in a comment (#8767)", () => {
	let repo: string;
	let shas: string[];
	beforeEach(() => {
		repo = fs.realpathSync(HISTORY.instantiate(path.join(dir, "repo")));
		shas = [
			...git(repo, "rev-list", "--reverse", "main").split("\n"),
			git(repo, "rev-parse", "side"),
			"f".repeat(40),
		];
		fs.writeFileSync(
			path.join(dir, "open.json"),
			JSON.stringify([
				[{ number: 41, title: TITLE, labels: [{ name: "takes:implement" }] }],
			]),
		);
	});

	const comment = (...bodies: string[]) =>
		fs.writeFileSync(
			path.join(dir, "comments.json"),
			JSON.stringify([
				bodies.map((body, i) => ({ body, created_at: at(i) })).toReversed(),
			]),
		);

	const report = async (...flags: string[]) => {
		const r = await inProcess(
			SCRIPT,
			["--reports", path.join(dir, "reports"), ...flags],
			repo,
		);
		expect(r.exit).toBe(0);
		return `${r.stdout}${r.stderr}`;
	};

	const writeRecord = ({ runs = shas.length, load = 6 } = {}) => {
		writeRuns(new Array(runs).fill(300), {
			loads: new Array(runs).fill(load),
			shas,
			file: runRecordFile(repo),
		});
	};

	const gateIn = (out: string) =>
		gateOnOf(out.slice(out.indexOf("Filed automatically")));

	it.each([
		{ contain: 9, from: 4, gated: true },
		{ contain: 10, from: 3, gated: false },
	])(
		"counts the green runs that contain it, and no run on another branch or whose commit is gone: $contain of 10, gated $gated",
		async ({ contain, from, gated }) => {
			writeRecord();
			const sha = shas[from] ?? "";
			comment(`Cut two files.\n\n**Speed-up landed:** ${sha.slice(0, 12)}`);
			const gate = gateIn(await report("--dry-run"));
			expect(gate?.command ?? null).toBe(
				gated
					? `\`node scripts/report-whole-suite-median.mts --landed-check ${sha} 2>&1\``
					: null,
			);
			expect(await report("--landed-check", sha)).toMatch(
				new RegExp(`^${contain} of 10 green whole-suite runs contain`, "m"),
			);
		},
	);

	it("writes no gate with no such comment, and tells the session how to state one", async () => {
		writeRecord();
		comment("Nothing landed yet.");
		const out = await report("--dry-run");
		expect(gateIn(out)).toBeNull();
		expect(out).toContain(
			"comment here with the line below, in exactly that form, then run `node scripts/report-whole-suite-median.mts` once",
		);
		expect(parseLanded([out])).toBe("<commit>");
	});

	it.each(["0123456789abcdef0123456789abcdef01234567", "main", "side"])(
		"names %s, no commit `main` holds, and gates on nothing older",
		async (given) => {
			const named = given === "side" ? (shas[13] ?? "") : given;
			writeRecord();
			comment(
				`**Speed-up landed:** ${shas[12]}`,
				`**Speed-up landed:** ${named}`,
			);
			const out = await report("--dry-run");
			expect(out).toContain(
				`names ${named}, a commit \`main\` does not hold, so no gate waits for it`,
			);
			expect(gateIn(out)).toBeNull();
			expect(await report("--landed-check", named)).toMatch(
				new RegExp(`^unmet: \`main\` does not hold ${named}$`, "m"),
			);
		},
	);

	it("keeps the machine-load gate where both apply", async () => {
		writeRecord({ load: 24 });
		comment(`**Speed-up landed:** ${shas[12]}`);
		const out = await report("--dry-run");
		expect(gateIn(out)?.command).toContain("--gate-check");
		expect(out).not.toContain("--landed-check");
	});

	it("passes the real write checks before any run contains it, and check-gates.js then reads its count", async () => {
		linkProgram(repo, SCRIPT);
		const body = storeTicketBody(dir);
		writeRecord({ runs: 12 });
		comment(`**Speed-up landed:** \`${shas[12]}\``);
		expect(await report()).toContain("Refreshed #41.");
		expect(gateOnOf(body())?.command).toContain(`--landed-check ${shas[12]}`);
		expect(basisFaults(body())).toEqual([]);
		const read = readGate(repo, 41);
		expect(read).toContain("#41  [READING]");
		expect(read).toContain("0 of 10 green whole-suite runs contain");
	});
});

describe("parseLanded", () => {
	it("reads the newest line, bulleted, in backticks or with words after it", () => {
		expect(
			parseLanded([
				"**Speed-up landed:** 1111111",
				"Done.\r\n- **Speed-up landed:** `2222222` — split two files\r\nMore.",
			]),
		).toBe("2222222");
		expect(parseLanded(["**Speed-up landed:** 3333333, cut two files."])).toBe(
			"3333333",
		);
		expect(parseLanded(["**Speed-up landed:** 4444444."])).toBe("4444444");
		expect(
			parseLanded(["Say **Speed-up landed:** 1111111", "**Speed-up landed:**"]),
		).toBeNull();
	});
});

describe("firstCrossing", () => {
	const runs = (s: number[]) =>
		s.map((perShardSeconds, i) => ({
			at: at(i),
			sha: "",
			tester: "local" as const,
			perShardSeconds,
			load: null,
		}));

	it("names the run that took the median over in the streak still running", () => {
		expect(
			firstCrossing(
				runs([
					300,
					300,
					300,
					...new Array(8).fill(100),
					...new Array(6).fill(300),
				]),
			),
		).toEqual({ at: at(15), since: false });
	});

	it("names the first judgeable run when the median was over from the start", () => {
		expect(firstCrossing(runs(new Array(12).fill(300)))).toEqual({
			at: at(9),
			since: true,
		});
	});
});
