// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "retry-failed-files.js");

let dir: string | null = null;
afterEach(() => {
	if (dir) fs.rmSync(dir, { recursive: true, force: true });
	dir = null;
});

const STUB = `const fs = require("node:fs");
const path = require("node:path");
const files = process.argv.slice(2);
const failing = (process.env.STUB_FAIL ?? "").split(",").filter(Boolean);
fs.appendFileSync("ran.log", files.join(" ") + "\\n");
const out = process.env.WFC_VITEST_JSON;
if (out) fs.writeFileSync(out, JSON.stringify({ testResults: files.map((f) => ({
	name: path.resolve(f), status: failing.includes(f) ? "failed" : "passed" })) }));
if (process.env.STUB_SIGNAL) process.kill(process.pid, process.env.STUB_SIGNAL);
if (process.env.STUB_EXIT) process.exit(Number(process.env.STUB_EXIT));
process.exit(files.some((f) => failing.includes(f)) ? 1 : 0);
`;

function repo(failed: string[], under = ""): { root: string; report: string } {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "retry-failed-"));
	dir = root;
	fs.writeFileSync(
		path.join(root, "package.json"),
		JSON.stringify({ scripts: { test: "node stub.js" } }),
	);
	fs.writeFileSync(path.join(root, "stub.js"), STUB);
	const report = path.join(root, "vitest-1.json");
	fs.writeFileSync(
		report,
		JSON.stringify({
			testResults: [
				...failed.map((f) => ({
					name: path.join(root, under, f),
					status: "failed",
				})),
				{ name: path.join(root, "ok.test.ts"), status: "passed" },
			],
		}),
	);
	return { root, report };
}

const run = (
	root: string,
	report: string,
	stub: { fail?: string; exit?: string; signal?: string } = {},
) =>
	runInProcess(SCRIPT, [report], {
		cwd: root,
		env: {
			...process.env,
			STUB_FAIL: stub.fail ?? "",
			STUB_EXIT: stub.exit ?? "",
			STUB_SIGNAL: stub.signal ?? "",
			WFC_VITEST_JSON: "",
		},
	});

it("re-runs only the failed files once, exiting 0 and naming none still failing where they pass", () => {
	const { root, report } = repo(["a.test.ts", "b.test.ts"]);
	const r = run(root, report);
	expect(r.status).toBe(0);
	expect(fs.readFileSync(path.join(root, "ran.log"), "utf8")).toBe(
		"a.test.ts b.test.ts\n",
	);
	expect(r.stdout).toContain(
		"retry-failed-files: cleared by one retry: a.test.ts, b.test.ts\nretry-failed-files: still failing after one retry: none",
	);
});

it("names only the files the retry failed again, exiting with the re-run's code", () => {
	const { root, report } = repo(["a.test.ts", "b.test.ts"]);
	const r = run(root, report, { fail: "b.test.ts" });
	expect(r.status).toBe(1);
	expect(r.stdout).toContain(
		"retry-failed-files: cleared by one retry: a.test.ts\nretry-failed-files: still failing after one retry: b.test.ts",
	);
	expect(JSON.parse(fs.readFileSync(report, "utf8")).testResults).toHaveLength(
		3,
	);
});

it("re-runs a file an isolated worktree's report names by its path in this checkout (#4560)", () => {
	const { root, report } = repo(["a.test.ts"], ".claude/worktrees/isolated-7");
	fs.writeFileSync(path.join(root, "a.test.ts"), "");
	const r = run(root, report);
	expect(fs.readFileSync(path.join(root, "ran.log"), "utf8")).toBe(
		"a.test.ts\n",
	);
	expect(r.status).toBe(0);
});

it("names the first run's files still failing where the re-run fails naming no failure (#4560)", () => {
	const { root, report } = repo(["a.test.ts"]);
	const r = run(root, report, { exit: "1" });
	expect(r.status).toBe(1);
	expect(r.stdout).toContain(
		"retry-failed-files: still failing after one retry: a.test.ts",
	);
});

it('judges no file where the re-run is killed, exiting with its 128+n code, beside "exiting with the re-run\'s code" (#7383)', () => {
	const { root, report } = repo(["a.test.ts"]);
	const r = run(root, report, { signal: "SIGKILL" });
	expect(r.status).toBe(137);
	expect(r.stderr).toContain(
		"retry-failed-files: the retry ended on signal 9 (exit 137), so it judged no file.",
	);
	expect(r.stdout).not.toContain("still failing after one retry");
});

it("judges no file where the re-run was refused before the suite ran, exiting 75 (#7383)", () => {
	const { root, report } = repo(["a.test.ts"]);
	const r = run(root, report, { exit: "75" });
	expect(r.status).toBe(75);
	expect(r.stderr).toContain(
		"retry-failed-files: the retry exited 75, refused before the suite ran, so it judged no file.",
	);
	expect(r.stdout).not.toContain("still failing after one retry");
});

it("re-runs nothing where the report marks no file failed, saying so", () => {
	const { root, report } = repo([]);
	const r = run(root, report);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"the report marks no file failed: nothing to re-run",
	);
	expect(fs.existsSync(path.join(root, "ran.log"))).toBe(false);
});

it("re-runs nothing where no report exists, naming the path", () => {
	const { root } = repo([]);
	const r = run(root, path.join(root, "absent.json"));
	expect(r.status).toBe(1);
	expect(r.stderr).toContain(`no report at ${path.join(root, "absent.json")}`);
});

it("re-runs nothing where the report cannot be read, naming the error (#5233)", () => {
	const { root } = repo([]);
	const report = path.join(root, "unreadable.json");
	fs.mkdirSync(report);
	const r = run(root, report);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain(`the report at ${report} cannot be read: `);
	expect(r.stderr).toContain("EISDIR");
	expect(fs.existsSync(path.join(root, "ran.log"))).toBe(false);
});

it("re-runs nothing where the report does not parse, saying so", () => {
	const { root, report } = repo([]);
	fs.writeFileSync(report, "{ not json");
	const r = run(root, report);
	expect(r.status).toBe(1);
	expect(r.stderr).toContain(`the report at ${report} does not parse`);
	expect(fs.existsSync(path.join(root, "ran.log"))).toBe(false);
});

it("refuses a missing report argument, printing its usage", () => {
	const { root } = repo([]);
	const r = runInProcess(SCRIPT, [], { cwd: root });
	expect(r.status).toBe(2);
	expect(r.stderr).toContain(
		`usage: node ${coreFile("scripts/retry-failed-files.js")} <report.json>`,
	);
});
