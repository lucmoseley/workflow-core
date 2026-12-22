// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDeclines } from "./lib/declines.mts";
import { readText } from "./lib/file-read.js";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.resolve(__dirname, "record-decline.mts");

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "record-decline-"));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const FLAGS = [
	"--path",
	"site/suspects.html",
	"--route",
	"code-review",
	"--finding",
	"Overview columns overflow at 1536 px",
	"--disposition",
	"declined",
	"--reason",
	"the widths meet the ruled minimum",
];

const run = (args: string[]) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: dir,
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
		encoding: "utf8",
	});

const register = () => path.join(dir, ".claude", "declines", "register.jsonl");
const rows = () => {
	const read = readText(register());
	return read.state === "read"
		? read.data
				.split("\n")
				.filter(Boolean)
				.map((l: string) => JSON.parse(l))
		: [];
};

describe("record-decline.mts", () => {
	it("appends a valid row and prints its id, counting per ticket", () => {
		const first = run(["8393", ...FLAGS]);
		expect(first.status).toBe(0);
		expect(first.stdout.trim()).toBe("D8393-1");
		expect(run(["8393", ...FLAGS, "--path", "rounds/"]).stdout.trim()).toBe(
			"D8393-2",
		);
		expect(run(["12", ...FLAGS]).stdout.trim()).toBe("D12-1");
		const [row, second] = rows();
		expect(row).toMatchObject({
			id: "D8393-1",
			ticket: 8393,
			paths: ["site/suspects.html"],
			route: "code-review",
			disposition: "declined",
			acceptedBy: "",
		});
		expect(second.paths).toEqual(["site/suspects.html", "rounds"]);
	});

	it.each([
		["--reason", "reason: required"],
		["--finding", "finding: required"],
		["--path", "paths: at least one"],
	])("refuses a row missing %s and writes nothing", (flag, fault) => {
		const at = FLAGS.indexOf(flag);
		const args = [...FLAGS.slice(0, at), ...FLAGS.slice(at + 2)];
		const out = run(["8393", ...args]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain(fault);
		expect(out.stderr).toContain("usage: node");
		expect(rows()).toEqual([]);
	});

	it("refuses a path outside the repo and an unknown disposition", () => {
		const out = run([
			"8393",
			...FLAGS.map((f) => (f === "declined" ? "ignored" : f)),
			"--path",
			"../escape",
		]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain(
			"disposition: one of declined, left, ticketed",
		);
		expect(out.stderr).toContain("'../escape'");
		expect(rows()).toEqual([]);
	});

	it("refuses a ticket that is not an issue number", () => {
		const out = run(["next", ...FLAGS]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain("'next' is not an issue number");
		expect(out.stderr).toContain("usage: node");
		expect(rows()).toEqual([]);
	});

	it("reads a row a union merge left beside its accepted twin as accepted", () => {
		run(["8393", ...FLAGS]);
		const [open] = rows();
		const lines = [{ ...open, acceptedBy: "R1-1, 2026-12-22" }, open];
		fs.writeFileSync(
			register(),
			lines.map((r) => `${JSON.stringify(r)}\n`).join(""),
		);
		expect(readDeclines(dir)).toEqual([lines[0]]);
	});
});
