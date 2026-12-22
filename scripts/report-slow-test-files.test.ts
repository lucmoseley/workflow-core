// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { hostRoot } from "./lib/host-root.js";
import {
	buildBody,
	parseReasons,
	splitByReason,
} from "./lib/slow-test-ticket.mts";

const SCRIPT = path.join(__dirname, "report-slow-test-files.mts");

const ROOT = hostRoot();
const SLOW = "scripts/report-slow-test-files.test.ts";
const OVER_LIMIT = "scripts/check-file-ci-time.test.ts";
const FAST = "scripts/lib/file-ci-time.test.ts";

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
err("unrouted: " + argv.join(" "));
exit(1);`);

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-slow-test-files-"));
	vi.stubEnv("WFC_GH", serveGh(dir).env.WFC_GH);
	fs.writeFileSync(path.join(dir, "open.json"), "[[]]");
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

function writeSweep(runId: string, files: Record<string, number>) {
	const shard = path.join(dir, "reports", runId, "vitest-report-1");
	fs.mkdirSync(shard, { recursive: true });
	const testResults = Object.entries(files).map(([file, seconds]) => ({
		name: path.join(ROOT, file),
		duration: seconds * 1000,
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
		["--reports", path.join(dir, "reports"), ...flags],
		ROOT,
	);
	return { exit: r.exit, out: `${r.stdout}${r.stderr}` };
};

const writeInTree = (...files: string[]) => {
	for (const file of files) {
		const at = path.join(ROOT, file);
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(at, "");
	}
};

const writeTickets = (...numbers: number[]) => {
	fs.writeFileSync(
		path.join(dir, "open.json"),
		JSON.stringify([
			numbers.map((number) => ({
				number,
				title: "Test files over their speed budget",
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
	it("names every file whose median is over the 10 s budget, slowest first, and files nothing on a dry run", async () => {
		writeSweep("103", { [SLOW]: 12, [OVER_LIMIT]: 70, [FAST]: 30 });
		writeSweep("102", { [SLOW]: 11, [OVER_LIMIT]: 65, [FAST]: 2 });
		writeSweep("101", { [SLOW]: 9, [OVER_LIMIT]: 80, [FAST]: 1 });
		const { exit, out } = await run("--dry-run");
		expect(exit).toBe(0);
		expect(out).toContain(`70 s  ${OVER_LIMIT}\n  11 s  ${SLOW}`);
		expect(out).not.toContain(FAST);
		expect(out).toContain(
			'2 test file(s) to cut to 10 s, 0 more with a stated reason: a filing run would file or refresh "Test files over their speed budget".',
		);
		expect(new Set(ghCalls().map((a) => a.slice(0, 4).join(" ")))).toEqual(
			new Set(["api repos/{owner}/{repo}/issues -X GET"]),
		);
	});

	it("shows a file with a stated reason apart, and still lists one over 60 s for cutting", async () => {
		for (const id of ["103", "102", "101"])
			writeSweep(id, { [SLOW]: 12, [OVER_LIMIT]: 70, [FAST]: 11 });
		writeInTree(SLOW, OVER_LIMIT);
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
		for (const id of ["103", "102", "101"])
			writeSweep(id, { [SLOW]: 12, [FAST]: 11 });
		writeInTree(SLOW, FAST);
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

	it("closes the open rolling ticket once no median is over the budget", async () => {
		for (const id of ["103", "102", "101"]) writeSweep(id, { [FAST]: 2 });
		writeTickets(41);
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain("is over 10 s: closed #41.");
		expect(
			ghCalls()
				.find((a) => a[0] === "issue")
				?.slice(0, 3),
		).toEqual(["issue", "close", "41"]);
	});

	it("files nothing when no median is over the budget and no ticket is open", async () => {
		for (const id of ["103", "102", "101"]) writeSweep(id, { [FAST]: 2 });
		const { exit, out } = await run();
		expect(exit).toBe(0);
		expect(out).toContain("is over 10 s: nothing filed.");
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
	it("ignores a reason naming a file not over the budget or not in the tree", () => {
		const { toCut, excused } = splitByReason(
			[buildTime("gone.test.ts", 12), buildTime("kept.test.ts", 11)],
			new Map([
				["gone.test.ts", "one case"],
				["kept.test.ts", "one case"],
				["fast.test.ts", "one case"],
			]),
			(f) => f !== "gone.test.ts",
		);
		expect(toCut.map((f) => f.file)).toEqual(["gone.test.ts"]);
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
			runs: ["103", "102", "101", "100"],
			sweepsJudged: 3,
		});
		expect(body).toContain("(latest 103, 102, 101)");
		expect(body).toContain(
			"2 file(s) to cut, slowest first; 1 over the 60 s per-file limit",
		);
		expect(body).toContain(
			`- 70 s **over 60 s** — \`${OVER_LIMIT}\` (70 s in run 103)`,
		);
		expect(body).toContain(`- 11 s — \`${SLOW}\` (11 s in run 103)`);
		expect(body).toContain(
			`## Files with a stated reason\n\nNot to be cut, and none of them keeps this issue open:\n\n- 12 s — \`${FAST}\`: one long case`,
		);
		expect(parseReasons([body]).size).toBe(1);
		expect(body).toMatch(/^Standalone: /m);
	});
});
