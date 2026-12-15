// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { installGhStubServer } from "./lib/gh-stub.ts";
import { hostRoot } from "./lib/host-root.js";
import { buildBody } from "./lib/slow-test-ticket.mts";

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
			'2 test file(s) over 10 s: a filing run would file or refresh "Test files over their speed budget".',
		);
		expect(ghCalls()).toEqual([]);
	});

	it("closes the open rolling ticket once no median is over the budget", async () => {
		for (const id of ["103", "102", "101"]) writeSweep(id, { [FAST]: 2 });
		fs.writeFileSync(
			path.join(dir, "open.json"),
			JSON.stringify([
				[{ number: 41, title: "Test files over their speed budget" }],
			]),
		);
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

describe("buildBody", () => {
	it("lists one line per file, marking a file over the 60 s limit", () => {
		const body = buildBody({
			over: [
				{
					file: OVER_LIMIT,
					medianSeconds: 70,
					readings: [{ run: "103", seconds: 70 }],
				},
				{
					file: SLOW,
					medianSeconds: 11,
					readings: [{ run: "103", seconds: 11 }],
				},
			],
			runs: ["103", "102", "101", "100"],
			sweepsJudged: 3,
		});
		expect(body).toContain("(latest 103, 102, 101)");
		expect(body).toContain(
			"2 file(s), slowest first; 1 over the 60 s per-file limit",
		);
		expect(body).toContain(
			`- 70 s **over 60 s** — \`${OVER_LIMIT}\` (70 s in run 103)`,
		);
		expect(body).toContain(`- 11 s — \`${SLOW}\` (11 s in run 103)`);
		expect(body).toMatch(/^Standalone: /m);
	});
});
