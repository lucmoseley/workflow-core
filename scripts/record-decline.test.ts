// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { readDeclines } from "./lib/declines.mts";
import {
	declineDirFixture,
	dir,
	FLAGS,
	readRows,
	register,
	run,
} from "./lib/record-decline-testkit.ts";

declineDirFixture();

describe("record-decline.mts", () => {
	it("appends a valid row and prints its id, counting per ticket", () => {
		const first = run(["8393", ...FLAGS]);
		expect(first.status).toBe(0);
		expect(first.stdout.trim()).toBe("D8393-1");
		expect(run(["8393", ...FLAGS, "--path", "rounds/"]).stdout.trim()).toBe(
			"D8393-2",
		);
		expect(run(["12", ...FLAGS]).stdout.trim()).toBe("D12-1");
		const [row, second] = readRows();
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
		expect(readRows()).toEqual([]);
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
		expect(readRows()).toEqual([]);
	});

	it("refuses a ticket that is not an issue number", () => {
		const out = run(["next", ...FLAGS]);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain("'next' is not an issue number");
		expect(out.stderr).toContain("usage: node");
		expect(readRows()).toEqual([]);
	});

	it("refuses a call naming neither a ticket nor --fixed", () => {
		const out = run(FLAGS);
		expect(out.status).toBe(2);
		expect(out.stderr).toContain("a ticket or --fixed is required");
		expect(readRows()).toEqual([]);
	});

	it("reads a row a union merge left beside its accepted twin as accepted", () => {
		run(["8393", ...FLAGS]);
		const [open] = readRows();
		const lines = [{ ...open, acceptedBy: "R1-1, 2026-12-22" }, open];
		fs.writeFileSync(
			register(),
			lines.map((r) => `${JSON.stringify(r)}\n`).join(""),
		);
		expect(readDeclines(dir)).toEqual([lines[0]]);
	});
});
