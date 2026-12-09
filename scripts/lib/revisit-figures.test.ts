// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gateRunLogPath } from "./gate-seat.js";
import { readFigure } from "./revisit-figures.js";

const NOW = Date.parse("2026-12-09T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

let root = "";
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "revisit-figures-"));
	execFileSync("git", ["init", "-q"], { cwd: root });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const writeRuns = (
	rows: { daysAgo: number; runS: number; outcome?: string }[],
) => {
	const file = gateRunLogPath(root);
	if (file === null) throw new Error("no gate log path");
	fs.writeFileSync(
		file,
		rows
			.map((r) =>
				JSON.stringify({
					at: new Date(NOW - r.daysAgo * DAY).toISOString(),
					runS: r.runS,
					outcome: r.outcome ?? "pass",
				}),
			)
			.join("\n"),
	);
};

describe("gate-run-median-s (#7428)", () => {
	it("reads the median run of the last 7 days' passed or red gate runs", () => {
		writeRuns([
			{ daysAgo: 1, runS: 30 },
			{ daysAgo: 2, runS: 90, outcome: "red" },
			{ daysAgo: 3, runS: 100 },
			{ daysAgo: 4, runS: 110 },
			{ daysAgo: 5, runS: 120 },
			{ daysAgo: 6, runS: 900, outcome: "killed" },
			{ daysAgo: 8, runS: 5 },
		]);
		expect(readFigure("gate-run-median-s", root, NOW)).toEqual({
			value: 100,
			basis: "5 gate runs in the last 7 days",
		});
	});

	it("reads nothing from fewer than 5 runs in the window", () => {
		writeRuns([1, 2, 3, 4].map((d) => ({ daysAgo: d, runS: 200 })));
		expect(readFigure("gate-run-median-s", root, NOW)).toBeNull();
	});

	it("reads nothing for a figure it does not know", () => {
		expect(readFigure("no-such-figure", root, NOW)).toBeNull();
	});
});
