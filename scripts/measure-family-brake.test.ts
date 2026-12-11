// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { trackFiles } from "./lib/family-brake-testkit.ts";
import { asRecorded, buildGhAnswerScript } from "./lib/gh-fake.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { writeHostConfig } from "./lib/ruff-testkit.ts";

const SCRIPT = path.join(__dirname, "measure-family-brake.mts");
const NOW = "2026-12-07T03:00:00Z";
const hoursAgo = (h: number) =>
	new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

const buildFinding = (
	number: number,
	title: string,
	createdH: number,
	body = "",
) => ({
	number,
	title,
	labels: [{ name: "origin:found-in-passing" }],
	body,
	createdAt: hoursAgo(createdH),
	closedAt: null,
});

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "measure-family-brake-"));
	writeHostConfig(dir, { contract: 1, tracker: "acme/widgets" });
	trackFiles(dir);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const measure = (args: string[], rows: object[] = []) => {
	const { env } = stubGhScript(
		dir,
		buildGhAnswerScript({
			status: 0,
			stdout: asRecorded("issueListRows", rows),
			stderr: "",
		}),
	);
	return keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		encoding: "utf8",
		env: { ...process.env, ...env, WFC_NOW: NOW, CLAUDE_PROJECT_DIR: dir },
	});
};

describe("measure-family-brake (#7118)", () => {
	it("replays the tracker's filings read through gh and prints each tripped area", () => {
		const rows = Array.from({ length: 9 }, (_, i) =>
			buildFinding(i + 1, `shell-parse: corner ${i}`, 20 - i),
		);
		const r = measure(["--days", "2"], rows);
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(r.stdout).toContain("9 issues read.");
		expect(r.stdout).toContain(
			"  shell-parse: tripped 2026-12-06T14:00:00.000Z by #8 (8 filed, 0 closed over 3d); 2 findings diverted",
		);
		const json = JSON.parse(measure(["--json"]).stdout);
		expect(json).toMatchObject({ read: 0, areas: [] });
		expect(json.window.from).toBe(
			new Date(Date.parse(NOW) - 7 * 86_400_000).toISOString(),
		);
		expect(measure(["--days", "1"]).stdout).toContain(
			"No area would have tripped.",
		);
	});

	it("diverts only the tripped area's findings that carry no Reached-by line", () => {
		const Reached =
			"Repro.\n\n**Reached by:** `git -C ../x status` in session 0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0\n";
		const r = measure(
			[],
			[
				...Array.from({ length: 12 }, (_, i) =>
					buildFinding(i + 1, `shell-parse: corner ${i}`, 40 - i),
				),
				buildFinding(30, "shell-parse: live", 20, Reached),
				...Array.from({ length: 6 }, (_, i) =>
					buildFinding(40 + i, `cpu-load: corner ${i}`, 30 - i),
				),
			],
		);
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(r.stdout).toContain(
			`shell-parse: tripped ${hoursAgo(33)} by #8 (8 filed, 0 closed over 3d); 5 findings diverted`,
		);
		expect(r.stdout).not.toContain("cpu-load");
	});

	it("keys each finding on its title's first camelCase symbol or tracked file name (#7716)", () => {
		const family = (start: number, title: (i: number) => string) =>
			Array.from({ length: 8 }, (_, i) =>
				buildFinding(start + i, title(i), 30 - i),
			);
		const r = measure(
			["--json"],
			[
				...family(1, (i) => `walkGit drops cwd ${i}`),
				...family(
					11,
					(i) => `Keep scripts/lib/shell-parse.js from corner ${i}`,
				),
				...family(21, (i) => `Re-measure corner ${i}`),
				...family(31, (i) => `Reject a multi-line heredoc ${i}`),
			],
		);
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(
			JSON.parse(r.stdout).areas.map((a: { area: string }) => a.area),
		).toEqual(["walk-git", "shell-parse"]);
	});

	it("refuses a --days that is no whole number of days, 1 or more, with exit 2", () => {
		for (const days of ["x", "0.5", "0"]) {
			const r = measure(["--days", days]);
			expect([r.status, r.stdout, r.stderr]).toEqual([
				2,
				"",
				"measure-family-brake: --days takes a whole number of days, 1 or more.\n",
			]);
		}
		expect(measure(["--bogus"]).status).toBe(2);
	});
});
