// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GH_FAILING_SCRIPT, installGhStubServer } from "./lib/gh-stub.ts";
import { hostRoot } from "./lib/host-root.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-file-ci-time.js");

const ROOT = hostRoot();
const SLOW = "scripts/check-file-ci-time.test.ts";
const FAST = "scripts/lib/file-ci-time.test.ts";
const SPOTTY = "scripts/lib/suite-timings.js";

const serveGh = installGhStubServer(`const fs = require("node:fs");
const path = require("node:path");
const at = (f) => path.join(env.GH_STUB_DIR, f);
fs.appendFileSync(at("gh.log"), JSON.stringify(argv) + "\\n");
const flag = (name) => argv[argv.indexOf(name) + 1];
if (argv[0] === "run" && argv[1] === "list") {
	const limit = Number(flag("--limit"));
	const lander = Array.from({ length: limit }, (_, i) => ({ databaseId: 200 + i, headBranch: "lander/batch" }));
	const all = [...lander, ...JSON.parse(fs.readFileSync(at("main.json"), "utf8"))];
	const branch = argv.includes("--branch") ? flag("--branch") : null;
	out(JSON.stringify((branch ? all.filter((r) => r.headBranch === branch) : all).slice(0, limit)));
	exit(0);
}
if (argv[0] === "run" && argv[1] === "download") {
	fs.cpSync(at(argv[2]), path.resolve(cwd, flag("-D")), { recursive: true });
	exit(0);
}
err("unrouted: " + argv.join(" "));
exit(1);`);

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-file-ci-time-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function writeSweep(runId: string, files: Record<string, number>) {
	const shard = path.join(dir, runId, "vitest-report-1");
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

const run = () => {
	const r = runInProcess(SCRIPT, ["--reports", dir]);
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};

describe("check-file-ci-time.js", () => {
	it("fails on each file over the limit, naming its median and three times", () => {
		writeSweep("103", { [SLOW]: 340, [FAST]: 1 });
		writeSweep("102", { [SLOW]: 61, [FAST]: 90 });
		writeSweep("101", { [SLOW]: 89, [FAST]: 2 });
		const { status, out } = run();
		expect(status).toBe(1);
		expect(out).toContain(
			`89 s  ${SLOW} — 340 s (run 103), 61 s (run 102), 89 s (run 101)`,
		);
		expect(out).not.toContain(`${FAST} —`);
		expect(out).toContain("FAIL: 1 file(s) over 60 s");
		expect(out).toContain(
			'Cut each by measured cost (#4290), profiled first, under the one rolling ticket "Test files over their speed budget", never a ticket per file. The scheduled sweep stays red while any median is over.',
		);
	});

	it("fails on a 61 s median and passes a 59 s one", () => {
		for (const r of ["3", "2", "1"]) writeSweep(r, { [SLOW]: 61, [FAST]: 59 });
		const { status, out } = run();
		expect(status).toBe(1);
		expect(out).toContain(`61 s  ${SLOW}`);
		expect(out).not.toContain(`${FAST} —`);
		for (const r of ["3", "2", "1"]) writeSweep(r, { [SLOW]: 59 });
		const passed = run();
		expect(passed.status).toBe(0);
		expect(passed.out).toContain("OK: no test file's median CI time");
	});

	it("passes a median of exactly 60 s", () => {
		for (const r of ["3", "2", "1"]) writeSweep(r, { [SLOW]: 60 });
		const { status, out } = run();
		expect(status).toBe(0);
		expect(out).toContain("OK: no test file's median CI time");
	});

	it("counts only the failing files in its FAIL line, an unjudged slow one warned", () => {
		writeSweep("3", { [SLOW]: 90, [SPOTTY]: 200 });
		writeSweep("2", { [SLOW]: 90 });
		writeSweep("1", { [SLOW]: 90 });
		const { status, out } = run();
		expect(status).toBe(1);
		expect(out).toContain("FAIL: 1 file(s) over 60 s");
		expect(out).toContain(`  ${SPOTTY} — 200 s (run 3)`);
	});

	it("judges a file missing from a sweep on the latest three it ran in", () => {
		writeSweep("104", { [SLOW]: 1, [SPOTTY]: 70 });
		writeSweep("103", { [SLOW]: 1 });
		writeSweep("102", { [SLOW]: 1, [SPOTTY]: 80 });
		writeSweep("101", { [SLOW]: 1, [SPOTTY]: 5 });
		const { status, out } = run();
		expect(status).toBe(1);
		expect(out).toContain(
			`70 s  ${SPOTTY} — 70 s (run 104), 80 s (run 102), 5 s (run 101)`,
		);
	});

	it("prints OK with no file over, naming the sweeps judged", () => {
		for (const r of ["3", "2", "1"]) writeSweep(r, { [SLOW]: 60 });
		const { status, out } = run();
		expect(status).toBe(0);
		expect(out).toContain(
			"OK: no test file's median CI time over its last 3 sweeps (latest 3, 2, 1) is over 60 s.",
		);
	});

	it("only warns on an unjudged file that was over the limit in a sweep, never OK", () => {
		writeSweep("3", { [SLOW]: 1, [SPOTTY]: 200 });
		writeSweep("2", { [SLOW]: 1 });
		writeSweep("1", { [SLOW]: 1 });
		const { status, out } = run();
		expect(status).toBe(0);
		expect(out).toContain(
			`1 file(s) timed in fewer than 3 of the 3 sweeps read, unjudged; over 60 s in a sweep:\n  ${SPOTTY} — 200 s (run 3)`,
		);
		expect(out).toContain("WARN: 1 file(s) over 60 s");
		expect(out).not.toContain("OK:");
	});

	it("says in its OK line how many files went unjudged", () => {
		writeSweep("3", { [SLOW]: 1, [SPOTTY]: 2 });
		writeSweep("2", { [SLOW]: 1 });
		writeSweep("1", { [SLOW]: 1 });
		expect(run().out).toContain(
			"1 file(s) timed in fewer than 3 of the 3 sweeps read are unjudged, none over 60 s in any.",
		);
	});

	it("names a run with no reports it passed over", () => {
		for (const r of ["4", "2", "1"]) writeSweep(r, { [SLOW]: 1 });
		fs.mkdirSync(path.join(dir, "3"));
		expect(run().out).toContain(
			"Passed over 1 run(s) with no vitest reports: 3.",
		);
	});

	it("skips, naming GitHub, where gh cannot list the runs", () => {
		const gh = path.join(dir, "gh");
		fs.writeFileSync(gh, GH_FAILING_SCRIPT, { mode: 0o755 });
		const r = runInProcess(SCRIPT, [], { env: { ...process.env, WFC_GH: gh } });
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toContain(
			"SKIP: GitHub unreachable listing scheduled-checks.yml runs",
		);
	});

	it("judges the last three sweeps on main while a full list of lander runs is newer, listing main by --branch (#4559)", () => {
		const sweeps = { "103": 340, "102": 61, "101": 89 };
		for (const [id, seconds] of Object.entries(sweeps))
			writeSweep(id, { [SLOW]: seconds });
		const log = path.join(dir, "gh.log");
		const main = Object.keys(sweeps).map((id) => ({
			databaseId: Number(id),
			headBranch: "main",
		}));
		fs.writeFileSync(path.join(dir, "main.json"), JSON.stringify(main));
		const stub = serveGh(dir);
		const r = runInProcess(SCRIPT, [], {
			env: { ...process.env, ...stub.env },
		});
		expect(r.status).toBe(1);
		expect(`${r.stdout}${r.stderr}`).toContain(
			`89 s  ${SLOW} — 340 s (run 103), 61 s (run 102), 89 s (run 101)`,
		);
		const lists = fs
			.readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as string[])
			.filter((a) => a[1] === "list");
		expect(lists.map((a) => a[a.indexOf("--branch") + 1])).toEqual(["main"]);
	});

	it("is BROKEN on a bad invocation", () => {
		const r = runInProcess(SCRIPT, ["--bogus"]);
		expect(r.status).toBe(2);
	});

	it("says it judged nothing, and never OK, with fewer than three sweeps readable", () => {
		writeSweep("2", { [SLOW]: 500 });
		writeSweep("1", { [SLOW]: 500 });
		fs.mkdirSync(path.join(dir, "3"));
		const { status, out } = run();
		expect(status).toBe(0);
		expect(out).toContain(
			"SKIP: judged nothing: 2 run(s) with vitest reports readable (2, 1), 3 needed to judge a file.",
		);
		expect(out).not.toContain("OK");
	});
});
