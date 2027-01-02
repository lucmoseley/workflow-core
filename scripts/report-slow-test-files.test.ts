// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { SLOW_FILE_RULE } from "./lib/file-ci-time.js";
import {
	linkProgram,
	readGate,
	STORED_BODY_ROUTES,
	storeTicketBody,
} from "./lib/gated-ticket-testkit.ts";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { fakeIssueBody } from "./lib/issue-body-testkit.ts";
import { basisFaults, resolveGate } from "./lib/issue-gate.js";
import {
	buildBody,
	parseListed,
	parseReasons,
	splitByReason,
} from "./lib/slow-test-ticket.mts";
import {
	BATCH,
	buildSuiteRuns,
	FAST,
	git,
	OVER_LIMIT,
	SLOW,
} from "./lib/suite-runs-testkit.ts";

const SCRIPT = path.join(__dirname, "report-slow-test-files.mts");

const RUN_IDS = Array.from({ length: SLOW_FILE_RULE.readings }, (_, i) =>
	String(100 + SLOW_FILE_RULE.readings - i),
);
const [NEWEST, SECOND, ...OLDER] = RUN_IDS;

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const at = (f) => path.join(env.GH_STUB_DIR, f);
fs.appendFileSync(at("gh.log"), JSON.stringify(argv) + "\\n");
${STORED_BODY_ROUTES}
if (argv[0] === "api" && argv[1].endsWith("/issues")) {
	out(fs.readFileSync(at("open.json"), "utf8"));
	exit(0);
}
if (argv[0] === "api" && argv[1].endsWith("/comments")) {
	out(fs.readFileSync(at("comments-" + argv[1].split("/").at(-2) + ".json"), "utf8"));
	exit(0);
}
const artifacts = /\\/runs\\/(\\d+)\\/artifacts/.exec(argv[1]);
if (argv[0] === "api" && artifacts) {
	if (fs.existsSync(at("shapeless-artifacts"))) {
		out("{}");
		exit(0);
	}
	const held = fs.existsSync(at("reports/" + artifacts[1])) ? fs.readdirSync(at("reports/" + artifacts[1])) : [];
	out(JSON.stringify({ artifacts: held.map((name) => ({ name, expired: fs.existsSync(at("expired-" + artifacts[1])) })) }));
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

let dir: string;
let repo: string;
let ticketBody: string;
let writeRun: ReturnType<typeof buildSuiteRuns>["writeRun"];
beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "wfc-slow-test-files-")),
	);
	({ repo, writeRun } = buildSuiteRuns(dir));
	ticketBody = "";
	vi.stubEnv("WFC_GH", serveGh(dir).env.WFC_GH);
	fs.writeFileSync(path.join(dir, "open.json"), "[[]]");
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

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
		writeRun(NEWEST, { [SLOW]: 9, [OVER_LIMIT]: 9, [FAST]: 9 });
		writeRun(SECOND, { [SLOW]: 11, [OVER_LIMIT]: 70, [FAST]: 9 });
		for (const id of OLDER)
			writeRun(id, { [SLOW]: 11, [OVER_LIMIT]: 70, [FAST]: 30 });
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
			writeRun(id, { [SLOW]: 12, [OVER_LIMIT]: 70, [FAST]: 11 });
		writeTickets(41);
		writeComments(41, {
			created_at: "2026-12-22T10:00:00Z",
			body: `**Needs its time:** \`${SLOW}\` at 12 s — one long case\n**Needs its time:** \`${OVER_LIMIT}\` at 70 s — one long case`,
		});
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(`12 s  ${SLOW}, not to be cut: one long case`);
		expect(out).toContain(`70 s  ${OVER_LIMIT}\n  11 s  ${FAST}`);
		expect(out).toContain(
			"2 test file(s) to cut to 10 s, 1 more with a stated reason",
		);
	});

	it("closes the ticket once every file over the budget has a reason, one stated on an earlier ticket included (#8660)", async () => {
		for (const id of RUN_IDS) writeRun(id, { [SLOW]: 12, [FAST]: 11 });
		writeTickets(41, 40);
		writeComments(41, {
			created_at: "2026-12-22T10:00:00Z",
			body: `**Needs its time:** \`${SLOW}\` at 12 s — newer`,
		});
		writeComments(40, {
			created_at: "2026-12-01T10:00:00Z",
			body: `**Needs its time:** \`${SLOW}\` at 12 s — older\n**Needs its time:** \`${FAST}\` at 11 s — one real wait`,
		});
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain(`${SLOW}, not to be cut: newer`);
		expect(out).toContain(
			`each of the 2 test file(s) over 10 s has a stated reason (\`${SLOW}\`, \`${FAST}\`): closed #41.`,
		);
		expect(ghCalls().find((a) => a[1] === "close")).toContain(
			`**Cleared:** each of the 2 test file(s) over 10 s has a stated reason (\`${SLOW}\`, \`${FAST}\`).`,
		);
		expect(
			ghCalls()
				.find((a) => a[0] === "issue")
				?.slice(0, 3),
		).toEqual(["issue", "close", "41"]);
	});

	it("closes the open rolling ticket once no file is listed as over the budget", async () => {
		for (const id of RUN_IDS) writeRun(id, { [FAST]: 2 });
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
			writeRun(id, { [SLOW]: 40, [FAST]: 11 }, { at: "uncut" });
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
			writeRun(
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
			writeRun(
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

	it("lists a file over the 60 s limit, and waits for the rest, on fewer than eight runs", async () => {
		for (const id of RUN_IDS.slice(0, 3))
			writeRun(id, { [SLOW]: 11, [OVER_LIMIT]: 70, [FAST]: 1 });
		ticketBody = `- 11 s — \`${SLOW}\` (11 s in run 99)`;
		writeTickets(41);
		writeComments(41);
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(`70 s  ${OVER_LIMIT}`);
		expect(out).toContain(
			"1 test file(s) to cut to 10 s, 0 more with a stated reason, 1 the ticket lists waiting for readings",
		);
	});

	it("skips, judging nothing, on fewer than three runs", async () => {
		writeRun("103", { [OVER_LIMIT]: 70 });
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(
			"SKIP: judged nothing: 1 run(s) with vitest reports readable (103), 3 needed to judge a file.",
		);
	});

	it("does not wait for a file CI reports without timing it", async () => {
		for (const id of RUN_IDS) writeRun(id, { [SLOW]: null, [FAST]: 1 });
		ticketBody = `- 40 s — \`${SLOW}\` (40 s in run 99)`;
		writeTickets(41);
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain("0 test file(s) are waiting");
		expect(out).toContain("closed #41.");
	});

	it("skips, saying what it lacks, where a reports directory names no run's commit", async () => {
		writeRun("103", { [FAST]: 1 });
		fs.rmSync(path.join(dir, "reports", "runs.json"));
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toMatch(/SKIP: .*runs\.json is absent/);
	});

	it("skips, printing git's reason, where main cannot be fetched", async () => {
		writeRun("103", { [FAST]: 1 });
		git(repo, "remote", "set-url", "origin", path.join(dir, "gone"));
		const { exit, out } = await runRemote("--dry-run");
		expect(exit).toBe(0);
		expect(out).toMatch(/SKIP: main could not be fetched: .*gone/);
	});

	it("reads as broken, not skipped, where git cannot read the repository's main", async () => {
		writeRun("103", { [FAST]: 1 });
		git(repo, "update-ref", "-d", "refs/remotes/origin/main");
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(2);
		expect(out).toContain("git rev-list failed");
	});

	it("reads as broken, not skipped, where a run's artifact list has no shape it knows", async () => {
		vi.stubEnv("GITHUB_REPOSITORY", "o/r");
		writeRun("103", { [FAST]: 1 }, { at: "uncut" });
		fs.writeFileSync(path.join(dir, "shapeless-artifacts"), "");
		const { exit, out } = await runRemote("--wait-check", FAST);
		expect(exit).toBe(2);
		expect(out).not.toContain("SKIP");
	});

	it("keeps the ticket open, and lists the file as waiting, while one it listed has too few readings", async () => {
		for (const id of RUN_IDS)
			writeRun(id, { [SLOW]: 40, [FAST]: 1 }, { at: "uncut" });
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
			command: `\`node scripts/report-slow-test-files.mts --wait-check ${SLOW} 2>&1\``,
		});
		expect(basisFaults(posted)).toEqual([]);
	});

	it("counts, without downloading a report, the runs that timed each waiting file's current version (#8767)", async () => {
		vi.stubEnv("GITHUB_REPOSITORY", "o/r");
		const [expired, unreported, ...timed] = RUN_IDS;
		for (const id of timed) writeRun(id, { [SLOW]: 1, [FAST]: 1 });
		writeRun(expired, { [SLOW]: 1, [FAST]: 1 });
		fs.writeFileSync(path.join(dir, `expired-${expired}`), "");
		writeRun(unreported, {});
		fs.rmSync(path.join(dir, "reports", String(unreported)), {
			recursive: true,
		});
		for (const id of ["99", "98", "97"])
			writeRun(id, { [SLOW]: 40, [FAST]: 1 }, { at: "uncut" });
		const { exit, out } = await runRemote(
			"--wait-check",
			`${SLOW},${FAST},scripts/gone.test.ts`,
		);
		expect(exit).toBe(0);
		expect(out).toContain(
			`8 of 8 runs have timed the current version of ${FAST}\n6 run(s): ${SLOW}\n`,
		);
		expect(out).not.toContain("gone.test.ts");
		expect(ghCalls().some((a) => a[1] === "download")).toBe(false);
		expect(
			ghCalls()
				.find((a) => a[1] === "list")
				?.join(" "),
		).toContain("--status completed");
		expect(
			(await runRemote("--wait-check", "scripts/gone.test.ts")).out,
		).toMatch(/^unmet: `main` holds none of the files$/m);
	});

	it("refreshes the ticket through the real write checks, and check-gates.js then reads its count (#8767)", async () => {
		vi.stubEnv("GITHUB_REPOSITORY", "o/r");
		for (const id of RUN_IDS)
			writeRun(id, { [SLOW]: 40, [FAST]: 1 }, { at: "uncut" });
		ticketBody = `- 40 s — \`${SLOW}\` (40 s in run 99)`;
		writeTickets(41);
		writeComments(41);
		linkProgram(repo, SCRIPT);
		const body = storeTicketBody(dir);
		const { exit, out } = await runRemote();
		expect(exit).toBe(0);
		expect(out).toContain("Refreshed #41.");
		expect(body()).toContain(`--wait-check ${SLOW} 2>&1`);
		const read = readGate(repo, 41);
		expect(read).toContain("#41  [READING]");
		expect(read).toContain("0 of 8 runs have timed the current version");
	});

	it("counts the lander's batch runs that are on main as GitHub has it, and no other run", async () => {
		git(repo, "update-ref", "refs/remotes/origin/main", "uncut");
		const batch = { branch: BATCH };
		writeRun("202", { [FAST]: 90 }, { ...batch, at: "dropped" });
		writeRun("201", { [FAST]: 90 }, { branch: "lander/iso-suite-0" });
		writeRun(NEWEST, { [SLOW]: 13, [FAST]: 1 });
		for (const id of [SECOND, ...OLDER])
			writeRun(id, { [SLOW]: 13, [FAST]: 1 }, batch);
		writeRun("100", { [SLOW]: 90, [FAST]: 1 });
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
		for (const id of RUN_IDS) writeRun(id, { [FAST]: 2 });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain(
			"is over 10 s in 7 of its last 8 runs: nothing filed.",
		);
		expect(ghCalls().some((a) => a[0] === "issue")).toBe(false);
	});
});

const buildTime = (
	file: string,
	medianSeconds: number,
	{ overLimit = false } = {},
) => ({
	file,
	medianSeconds,
	overLimit,
	readings: [{ run: "103", seconds: medianSeconds }],
});

describe("parseReasons", () => {
	it("reads whole lines in the documented form, bulleted or with a web comment's line ends, and no others", () => {
		const reasons = parseReasons([
			"Reasons:\r\n- **Needs its time:** `a.test.ts` at 12 s — one case\r\n  **Needs its time:** `b.test.ts` at 30 s — a real wait",
			"- `c.test.ts`: one case\nSay **Needs its time:** `d.test.ts` at 12 s — why\n**Needs its time:** `e.test.ts` at 12 s — \n**Needs its time:** `f.test.ts` — no time stated",
		]);
		expect([...reasons]).toEqual([
			["a.test.ts", { seconds: 12, reason: "one case" }],
			["b.test.ts", { seconds: 30, reason: "a real wait" }],
		]);
	});

	it("reads a stated time written with a decimal or no space (#8660)", () => {
		const reasons = parseReasons([
			"**Needs its time:** `a.test.ts` at 12s — one\n**Needs its time:** `b.test.ts` at 12.4 s — two",
		]);
		expect([...reasons]).toEqual([
			["a.test.ts", { seconds: 12, reason: "one" }],
			["b.test.ts", { seconds: 12.4, reason: "two" }],
		]);
	});

	it.each([
		"**Needs its time:** `a.test.ts` — withdrawn: it can be split",
		"**Needs its time:** `a.test.ts` at 12 s — Withdrawn: it can be split",
	])("drops an earlier reason on `%s` (#8660)", (withdrawal) => {
		const reasons = parseReasons([
			"**Needs its time:** `a.test.ts` at 12 s — one real wait",
			withdrawal,
		]);
		expect([...reasons]).toEqual([]);
	});
});

describe("splitByReason", () => {
	const stated = { seconds: 12, reason: "one real wait" };

	it("ignores a reason naming a file not over the budget", () => {
		const { toCut, excused } = splitByReason(
			[buildTime("slow.test.ts", 12), buildTime("kept.test.ts", 11)],
			new Map([
				["kept.test.ts", stated],
				["fast.test.ts", stated],
			]),
		);
		expect(toCut.map((f) => f.file)).toEqual(["slow.test.ts"]);
		expect(excused).toEqual([
			{ ...buildTime("kept.test.ts", 11), reason: "one real wait" },
		]);
	});

	it("drops a reason once the file runs more than 1.5 times the time it states (#8660)", () => {
		const { toCut, excused } = splitByReason(
			[buildTime("grown.test.ts", 55), buildTime("near.test.ts", 18)],
			new Map([
				["grown.test.ts", stated],
				["near.test.ts", stated],
			]),
		);
		expect(toCut.map((f) => f.file)).toEqual(["grown.test.ts"]);
		expect(excused.map((f) => f.file)).toEqual(["near.test.ts"]);
	});
});

describe("buildBody", () => {
	it("lists one line per file, marking only a file the 60 s limit's own verdict names", () => {
		const body = buildBody({
			toCut: [
				buildTime(OVER_LIMIT, 70, { overLimit: true }),
				buildTime(SLOW, 65),
			],
			excused: [{ ...buildTime(FAST, 12), reason: "one long case" }],
			waiting: ["scripts/cut.test.ts"],
		});
		expect(body).toContain(
			"2 file(s) to cut, slowest first; 1 over the 60 s per-file limit",
		);
		expect(body).toContain(
			`- 70 s **over 60 s** — \`${OVER_LIMIT}\` (70 s in run 103)`,
		);
		expect(body).toContain(`- 65 s — \`${SLOW}\` (65 s in run 103)`);
		expect(body).toContain(
			`## Files with a stated reason\n\nNot to be cut:\n\n- 12 s — \`${FAST}\`: one long case`,
		);
		expect(
			parseReasons([body.replace("<its time in the list>", "12")]).size,
		).toBe(1);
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
