// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gateRepoName, gateRunLogPath } from "./gate-seat.js";
import { readFigure } from "./revisit-figures.js";

let root = "";
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "revisit-figures-"));
	execFileSync("git", ["init", "-q"], { cwd: root });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

interface Row {
	runS: number;
	command?: string;
	outcome?: string;
	selection?: string;
}
const writeRuns = (rows: Row[]) => {
	const file = gateRunLogPath(root);
	if (file === null) throw new Error("no gate log path");
	fs.writeFileSync(
		file,
		rows
			.map((r) =>
				JSON.stringify({
					at: "2026-12-09T00:00:00Z",
					repo: gateRepoName(root),
					command: r.command ?? "sh test.sh",
					runS: r.runS,
					outcome: r.outcome ?? "pass",
					...(r.selection ? { selection: r.selection } : {}),
				}),
			)
			.join("\n"),
	);
};
const runs = (...secs: number[]) => secs.map((runS) => ({ runS }));

describe("gate-run-recent-max-s (#7428)", () => {
	it("reads the longest of the last 5 passed or red whole runs, as #5450's short rule does", () => {
		writeRuns([
			{ runS: 500 },
			...runs(30, 40),
			{ runS: 900, outcome: "killed" },
			{ runS: 900, selection: "a.test.ts" },
			...runs(61, 20, 25),
		]);
		expect(readFigure("gate-run-recent-max-s", root)).toMatchObject({
			state: "read",
			value: 61,
		});
	});

	it("takes the longest across gate commands", () => {
		writeRuns([
			...runs(10, 10, 10, 10, 10),
			...[70, 1, 1, 1, 1].map((runS) => ({ runS, command: "npm test" })),
		]);
		expect(readFigure("gate-run-recent-max-s", root)).toMatchObject({
			value: 70,
		});
	});

	it("is thin under 5 runs of any command", () => {
		writeRuns(runs(200, 200, 200, 200));
		expect(readFigure("gate-run-recent-max-s", root)).toEqual({
			state: "thin",
		});
	});

	it("is unread where the log cannot be read", () => {
		const file = gateRunLogPath(root);
		if (file === null) throw new Error("no gate log path");
		fs.mkdirSync(file);
		expect(readFigure("gate-run-recent-max-s", root)).toMatchObject({
			state: "unread",
		});
	});

	it("is unknown for a figure no reader serves", () => {
		expect(readFigure("no-such-figure", root)).toEqual({ state: "unknown" });
	});
});
