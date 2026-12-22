// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { SLOW_FILE_RULE } from "./lib/file-ci-time.js";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { defineTemplate, setIdentity } from "./lib/git-fixture.ts";
import { fakeIssueBody } from "./lib/issue-body-testkit.ts";
import { basisFaults, resolveGate } from "./lib/issue-gate.js";
import {
	buildBody,
	parseListed,
	parseReasons,
	splitByReason,
} from "./lib/slow-test-ticket.mts";

const SCRIPT = path.join(__dirname, "report-slow-test-files.mts");

const SLOW = "scripts/report-slow-test-files.test.ts";
const OVER_LIMIT = "scripts/check-file-ci-time.test.ts";
const FAST = "scripts/lib/file-ci-time.test.ts";

const RUN_IDS = Array.from({ length: SLOW_FILE_RULE.readings }, (_, i) =>
	String(100 + SLOW_FILE_RULE.readings - i),
);
const [NEWEST, SECOND, ...OLDER] = RUN_IDS;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commit = (at: string, tag: string, files: string[]) => {
	for (const file of files) {
		fs.mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
		fs.writeFileSync(path.join(at, file), tag);
	}
	git(at, "add", ".");
	git(at, "commit", "-qm", tag);
	git(at, "tag", tag);
};

const REPO = defineTemplate((at) => {
	git(at, "init", "-q", "-b", "main");
	setIdentity(at);
	git(at, "remote", "add", "origin", ".");
	commit(at, "uncut", [SLOW, OVER_LIMIT, FAST]);
	commit(at, "cut", [SLOW]);
	git(at, "update-ref", "refs/remotes/origin/main", "main");
	git(at, "checkout", "-q", "-b", "side");
	commit(at, "dropped", ["side.md"]);
	git(at, "checkout", "-q", "main");
});

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const at = (f) => path.join(env.GH_STUB_DIR, f);
fs.appendFileSync(at("gh.log"), JSON.stringify(argv) + "\\n");
if (argv[0] === "api" && argv[1].endsWith("/issues")) {
	out(fs.readFileSync(at("open.json"), "utf8"));
	exit(0);
}
if (argv[0] === "api" && argv[1].endsWith("/comments")) {
	out(fs.readFileSync(at("comments-" + argv[1].split("/").at(-2) + ".json"), "utf8"));
	exit(0);
}
if (argv[0] === "api") {
	out(JSON.stringify({ open_issues_count: 0 }));
	exit(0);
}
if (argv[0] === "issue" && argv[1] === "close") exit(0);
if (argv[0] === "issue" && argv[1] === "view") {
	out("an older body");
	exit(0);
}
if (argv[0] === "run" && argv[1] === "list") {
	out(fs.readFileSync(at("reports/runs.json"), "utf8"));
	exit(0);
}
if (argv[0] === "run" && argv[1] === "download") {
	fs.cpSync(at("reports/" + argv[2]), argv[argv.indexOf("-D") + 1], { recursive: true });
	exit(0);
}
err("unrouted: " + argv.join(" "));
exit(1);`);

const shas = new Map<string, string>();
const readSha = (tag: string) => {
	const sha = shas.get(tag) ?? git(repo, "rev-parse", tag);
	shas.set(tag, sha);
	return sha;
};

let dir: string;
let repo: string;
let ticketBody: string;
let runs: { databaseId: number; headBranch: string; headSha: string }[];
beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "wfc-slow-test-files-")),
	);
	repo = REPO.instantiate(path.join(dir, "repo"));
	ticketBody = "";
	runs = [];
	vi.stubEnv("WFC_GH", serveGh(dir).env.WFC_GH);
	fs.writeFileSync(path.join(dir, "open.json"), "[[]]");
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

function writeSweep(
	runId: string,
	files: Record<string, number | null>,
	{ at = "cut", branch = "main" } = {},
) {
	runs.push({
		databaseId: Number(runId),
		headBranch: branch,
		headSha: readSha(at),
	});
	const shard = path.join(dir, "reports", runId, "vitest-report-1");
	fs.mkdirSync(shard, { recursive: true });
	const testResults = Object.entries(files).map(([file, seconds]) => ({
		name: path.join(repo, file),
		...(seconds === null ? {} : { duration: seconds * 1000 }),
		status: "passed",
		assertionResults: [],
	}));
	fs.writeFileSync(
		path.join(shard, "vitest-1.json"),
		JSON.stringify({ testResults }),
	);
	fs.writeFileSync(
		path.join(dir, "reports", "runs.json"),
		JSON.stringify(runs),
	);
}

const runRemote = async (...flags: string[]) => {
	const r = await inProcess(SCRIPT, flags, repo);
	return { exit: r.exit, out: `${r.stdout}${r.stderr}` };
};

const run = (...flags: string[]) =>
	runRemote("--reports", path.join(dir, "reports"), ...flags);

const writeTickets = (...numbers: number[]) => {
	fs.writeFileSync(
		path.join(dir, "open.json"),
		JSON.stringify([
			numbers.map((number) => ({
				number,
				title: "Test files over their speed budget",
				labels: [{ name: "takes:implement" }],
				body: ticketBody,
			})),
		]),
	);
};

const writeComments = (
	ticket: number,
	...comments: { created_at: string; body: string }[]
) => {
	fs.writeFileSync(
		path.join(dir, `comments-${ticket}.json`),
		JSON.stringify([comments]),
	);
};

const ghCalls = () => {
	const log = path.join(dir, "gh.log");
	return fs.existsSync(log)
		? fs
				.readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l) as string[])
		: [];
};

describe("report-slow-test-files.mts", () => {
	it("names every file over the 10 s budget in 7 of its last 8 runs, slowest first, and files nothing on a dry run", async () => {
		writeSweep(NEWEST, { [SLOW]: 9, [OVER_LIMIT]: 9, [FAST]: 9 });
		writeSweep(SECOND, { [SLOW]: 11, [OVER_LIMIT]: 70, [FAST]: 9 });
		for (const id of OLDER)
			writeSweep(id, { [SLOW]: 11, [OVER_LIMIT]: 70, [FAST]: 30 });
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(`70 s  ${OVER_LIMIT}\n  11 s  ${SLOW}`);
		expect(out).not.toContain(FAST);
		expect(out).toContain(
			'2 test file(s) to cut to 10 s, 0 more with a stated reason, 0 the ticket lists waiting for readings: a filing run would file or refresh "Test files over their speed budget".',
		);
		expect(new Set(ghCalls().map((a) => a.slice(0, 4).join(" ")))).toEqual(
			new Set(["api repos/{owner}/{repo}/issues -X GET"]),
		);
	});

	it("shows a file with a stated reason apart, and still lists one over 60 s for cutting", async () => {
		for (const id of RUN_IDS)
			writeSweep(id, { [SLOW]: 12, [OVER_LIMIT]: 70, [FAST]: 11 });
		writeTickets(41);
		writeComments(41, {
			created_at: "2026-12-22T10:00:00Z",
			body: `**Needs its time:** \`${SLOW}\` — one long case\n**Needs its time:** \`${OVER_LIMIT}\` — one long case`,
		});
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(`12 s  ${SLOW}, not to be cut: one long case`);
		expect(out).toContain(`70 s  ${OVER_LIMIT}\n  11 s  ${FAST}`);
		expect(out).toContain(
			"2 test file(s) to cut to 10 s, 1 more with a stated reason",
		);
	});

	it("closes the ticket once every file over the budget has a reason, one stated on an earlier ticket included", async () => {
		for (const id of RUN_IDS) writeSweep(id, { [SLOW]: 12, [FAST]: 11 });
		writeTickets(41, 40);
		writeComments(41, {
			created_at: "2026-12-22T10:00:00Z",
			body: `**Needs its time:** \`${SLOW}\` — newer`,
		});
		writeComments(40, {
			created_at: "2026-12-01T10:00:00Z",
			body: `**Needs its time:** \`${SLOW}\` — older\n**Needs its time:** \`${FAST}\` — one real wait`,
		});
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain(`${SLOW}, not to be cut: newer`);
		expect(out).toContain(
			"each of the 2 test file(s) over 10 s has a stated reason: closed #41.",
		);
		expect(
			ghCalls()
				.find((a) => a[0] === "issue")
				?.slice(0, 3),
		).toEqual(["issue", "close", "41"]);
	});

	it("closes the open rolling ticket once no file is listed as over the budget", async () => {
		for (const id of RUN_IDS) writeSweep(id, { [FAST]: 2 });
		writeTickets(41);
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain("is over 10 s in 7 of its last 8 runs: closed #41.");
		expect(
			ghCalls()
				.find((a) => a[0] === "issue")
				?.slice(0, 3),
		).toEqual(["issue", "close", "41"]);
	});

	it("does not list a file cut after the last eight runs, and counts it as waiting (#8444)", async () => {
		for (const id of RUN_IDS)
			writeSweep(id, { [SLOW]: 40, [FAST]: 11 }, { at: "uncut" });
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).not.toContain(SLOW);
		expect(out).toContain(`11 s  ${FAST}`);
		expect(out).toContain(
			"1 test file(s) are waiting for 8 readings of their current version",
		);
	});

	it("does not list a file its current version has timed over the budget in only seven runs", async () => {
		for (const [i, id] of RUN_IDS.entries())
			writeSweep(
				id,
				{ [SLOW]: 40, [FAST]: 1 },
				{ at: i === RUN_IDS.length - 1 ? "uncut" : "cut" },
			);
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).not.toContain(SLOW);
		expect(out).toContain("1 test file(s) are waiting");
	});

	it("lists a file over the 60 s limit in 2 of its last 3 runs, though the ticket has it waiting for more", async () => {
		for (const [i, id] of RUN_IDS.entries())
			writeSweep(
				id,
				{ [SLOW]: i === 0 ? 5 : 70, [OVER_LIMIT]: i < 3 ? 70 : 5, [FAST]: 1 },
				{ at: i < 3 ? "cut" : "uncut" },
			);
		ticketBody = `- 70 s — \`${SLOW}\` (70 s in run 99)`;
		writeTickets(41);
		writeComments(41);
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(`70 s  ${OVER_LIMIT}\n  70 s  ${SLOW}`);
		expect(out).toContain(
			"2 test file(s) to cut to 10 s, 0 more with a stated reason, 0 the ticket lists waiting for readings",
		);
	});

	it("does not wait for a file CI reports without timing it", async () => {
		for (const id of RUN_IDS) writeSweep(id, { [SLOW]: null, [FAST]: 1 });
		ticketBody = `- 40 s — \`${SLOW}\` (40 s in run 99)`;
		writeTickets(41);
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain("0 test file(s) are waiting");
		expect(out).toContain("closed #41.");
	});

	it("skips, saying what it lacks, where a reports directory names no run's commit", async () => {
		writeSweep("103", { [FAST]: 1 });
		fs.rmSync(path.join(dir, "reports", "runs.json"));
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toMatch(/SKIP: .*runs\.json is absent/);
	});

	it("skips, printing git's reason, where main cannot be fetched", async () => {
		writeSweep("103", { [FAST]: 1 });
		git(repo, "remote", "set-url", "origin", path.join(dir, "gone"));
		const { exit, out } = await runRemote("--dry-run");
		expect(exit).toBe(0);
		expect(out).toMatch(/SKIP: main could not be fetched: .*gone/);
	});

	it("reads as broken, not skipped, where git cannot read the repository's main", async () => {
		writeSweep("103", { [FAST]: 1 });
		git(repo, "update-ref", "-d", "refs/remotes/origin/main");
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(2);
		expect(out).toContain("git rev-list failed");
	});

	it("keeps the ticket open, and lists the file as waiting, while one it listed has too few readings", async () => {
		for (const id of RUN_IDS)
			writeSweep(id, { [SLOW]: 40, [FAST]: 1 }, { at: "uncut" });
		ticketBody = `- 40 s — \`${SLOW}\` (40 s in run 99)\n- 12 s — \`${FAST}\` (12 s in run 99)`;
		writeTickets(41);
		writeComments(41);
		const issueBody = fakeIssueBody(dir);
		vi.stubEnv("WFC_ISSUE_BODY", issueBody.script);
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain("Refreshed #41.");
		expect(ghCalls().some((a) => a[1] === "close")).toBe(false);
		const posted = issueBody.body();
		expect(posted).toContain("0 file(s) to cut");
		expect(parseListed(posted)).toEqual([SLOW]);
		expect(resolveGate(posted).gateOn).toMatchObject({
			condition: expect.stringContaining("8 runs have timed"),
		});
		expect(basisFaults(posted)).toEqual([]);
	});

	it("counts the lander's batch runs that are on main as GitHub has it, and no other run", async () => {
		git(repo, "update-ref", "refs/remotes/origin/main", "uncut");
		const batch = { branch: "lander/batch-0" };
		writeSweep("202", { [FAST]: 90 }, { ...batch, at: "dropped" });
		writeSweep("201", { [FAST]: 90 }, { branch: "lander/iso-suite-0" });
		writeSweep(NEWEST, { [SLOW]: 13, [FAST]: 1 });
		for (const id of [SECOND, ...OLDER])
			writeSweep(id, { [SLOW]: 13, [FAST]: 1 }, batch);
		writeSweep("100", { [SLOW]: 90, [FAST]: 1 });
		const { exit, out } = await runRemote("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(`13 s  ${SLOW}`);
		expect(out).toContain("0 test file(s) are waiting");
		expect(out).toContain("1 test file(s) to cut");
		expect(
			ghCalls()
				.filter((a) => a[1] === "download")
				.map((a) => a[2]),
		).toEqual(RUN_IDS);
	});

	it("files nothing when no file is over the budget and no ticket is open", async () => {
		for (const id of RUN_IDS) writeSweep(id, { [FAST]: 2 });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain(
			"is over 10 s in 7 of its last 8 runs: nothing filed.",
		);
		expect(ghCalls().some((a) => a[0] === "issue")).toBe(false);
	});
});

const buildTime = (file: string, medianSeconds: number) => ({
	file,
	medianSeconds,
	readings: [{ run: "103", seconds: medianSeconds }],
});

describe("parseReasons", () => {
	it("reads whole lines in the documented form, bulleted or with a web comment's line ends, and no others", () => {
		const reasons = parseReasons([
			"Reasons:\r\n- **Needs its time:** `a.test.ts` — one case\r\n  **Needs its time:** `b.test.ts` — a real wait",
			"- `c.test.ts`: one case\nSay **Needs its time:** `d.test.ts` — why\n**Needs its time:** `e.test.ts` — ",
		]);
		expect([...reasons]).toEqual([
			["a.test.ts", "one case"],
			["b.test.ts", "a real wait"],
		]);
	});
});

describe("splitByReason", () => {
	it("ignores a reason naming a file not over the budget", () => {
		const { toCut, excused } = splitByReason(
			[buildTime("slow.test.ts", 12), buildTime("kept.test.ts", 11)],
			new Map([
				["kept.test.ts", "one case"],
				["fast.test.ts", "one case"],
			]),
		);
		expect(toCut.map((f) => f.file)).toEqual(["slow.test.ts"]);
		expect(excused).toEqual([
			{ ...buildTime("kept.test.ts", 11), reason: "one case" },
		]);
	});
});

describe("buildBody", () => {
	it("lists one line per file, marking a file over the 60 s limit", () => {
		const body = buildBody({
			toCut: [buildTime(OVER_LIMIT, 70), buildTime(SLOW, 11)],
			excused: [{ ...buildTime(FAST, 12), reason: "one long case" }],
			waiting: ["scripts/cut.test.ts"],
		});
		expect(body).toContain(
			"2 file(s) to cut, slowest first; 1 over the 60 s per-file limit",
		);
		expect(body).toContain(
			`- 70 s **over 60 s** — \`${OVER_LIMIT}\` (70 s in run 103)`,
		);
		expect(body).toContain(`- 11 s — \`${SLOW}\` (11 s in run 103)`);
		expect(body).toContain(
			`## Files with a stated reason\n\nNot to be cut:\n\n- 12 s — \`${FAST}\`: one long case`,
		);
		expect(parseReasons([body]).size).toBe(1);
		expect(parseListed(body)).toEqual([
			OVER_LIMIT,
			SLOW,
			FAST,
			"scripts/cut.test.ts",
		]);
		expect(body).toMatch(/^Standalone: /m);
		expect(resolveGate(body).gateOn).toBeNull();
		expect(body).toMatch(/^\*\*Gate basis:\*\* 8 runs.* at most 48 hours/m);
		expect(basisFaults(body)).toEqual([]);
	});
});
