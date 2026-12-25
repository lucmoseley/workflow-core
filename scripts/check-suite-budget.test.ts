// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GH_FAILING_SCRIPT, installGhStubServer } from "./lib/gh-stub.ts";
import { hostRoot } from "./lib/host-root.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-suite-budget.js");

const ROOT = hostRoot();
const A = "scripts/check-suite-budget.test.ts";
const B = "scripts/lib/suite-budget.test.ts";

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
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "wfc-suite-budget-"));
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

const run = (env: Record<string, string> = {}, argv = ["--reports", dir]) => {
	const r = runInProcess(SCRIPT, argv, { env: { ...process.env, ...env } });
	return { status: r.status ?? -1, out: `${r.stdout}${r.stderr}` };
};

describe("check-suite-budget.js", () => {
	it("prints OK for a sum inside the budget", () => {
		for (const r of ["3", "2", "1"]) writeSweep(r, { [A]: 300, [B]: 200 });
		const { status, out } = run();
		expect(status).toBe(0);
		expect(out).toContain(
			"OK: 2 test files' median CI times over their last 3 sweeps (latest 3, 2, 1) sum to 500 s, inside the 786 s budget",
		);
	});

	it("reports a sum over the budget, slowest first, while unarmed, and exits 0", () => {
		for (const r of ["3", "2", "1"]) writeSweep(r, { [A]: 700, [B]: 200 });
		const { status, out } = run();
		expect(status).toBe(0);
		expect(out).toContain("sum to 900 s, 114 s over the 786 s budget");
		expect(out).toContain(`700 s  ${A}\n  200 s  ${B}`);
		expect(out).toContain("Reported only: no cold lone whole suite");
		expect(out).toContain("WARN: 1 suite over its budget");
	});

	it("refuses a sum over the budget once armed, exiting 1", () => {
		for (const r of ["3", "2", "1"]) writeSweep(r, { [A]: 700, [B]: 200 });
		const { status, out } = run({ WFC_SUITE_BUDGET_ARMED_BY: "c".repeat(40) });
		expect(status).toBe(1);
		expect(out).toContain("114 s over the 786 s budget");
		expect(out).toContain(`Armed by ${"c".repeat(40)}`);
	});

	it("passes a sum under the budget once armed", () => {
		for (const r of ["3", "2", "1"]) writeSweep(r, { [A]: 300, [B]: 200 });
		const { status, out } = run({ WFC_SUITE_BUDGET_ARMED_BY: "c".repeat(40) });
		expect(status).toBe(0);
		expect(out).toContain("OK:");
	});

	it("is BROKEN on an unknown flag", () => {
		expect(run({}, ["--bogus"]).status).toBe(2);
	});

	it("skips, judging nothing, on fewer than three sweeps", () => {
		writeSweep("1", { [A]: 1 });
		const { status, out } = run();
		expect(status).toBe(0);
		expect(out).toContain("judged nothing: 1 run(s)");
		expect(out).not.toContain("OK:");
	});

	it("names a run with no reports it passed over", () => {
		for (const r of ["4", "2", "1"]) writeSweep(r, { [A]: 1 });
		fs.mkdirSync(path.join(dir, "3"));
		expect(run().out).toContain(
			"Passed over 1 run(s) with no vitest reports: 3.",
		);
	});

	it("skips, naming GitHub, where gh cannot list the runs", () => {
		const gh = path.join(dir, "gh");
		fs.writeFileSync(gh, GH_FAILING_SCRIPT, { mode: 0o755 });
		const { status, out } = run({ WFC_GH: gh }, []);
		expect(status).toBe(0);
		expect(out).toContain(
			"SKIP: GitHub unreachable listing scheduled-checks.yml runs",
		);
	});

	it("sums the last three sweeps on main while a full list of lander runs is newer, listing main by --branch (#4559)", () => {
		const ids = ["103", "102", "101"];
		for (const id of ids) writeSweep(id, { [A]: 300, [B]: 200 });
		fs.writeFileSync(
			path.join(dir, "main.json"),
			JSON.stringify(
				ids.map((id) => ({
					databaseId: Number(id),
					headBranch: "main",
					status: "completed",
				})),
			),
		);
		const { status, out } = run(serveGh(dir).env, []);
		expect(status).toBe(0);
		expect(out).toContain("(latest 103, 102, 101) sum to 500 s");
		const lists = fs
			.readFileSync(path.join(dir, "gh.log"), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as string[])
			.filter((a) => a[1] === "list");
		expect(lists.map((a) => a[a.indexOf("--branch") + 1])).toEqual(["main"]);
	});
});
