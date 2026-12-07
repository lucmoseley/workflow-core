// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asRecorded, buildGhAnswerScript, ghServe } from "./lib/gh-fake.ts";
import { stubGhScript } from "./lib/gh-stub.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { writeHostConfig } from "./lib/ruff-testkit.ts";
import { measureFamilyBrake } from "./measure-family-brake.mts";

const SCRIPT = path.join(__dirname, "measure-family-brake.mts");
const NOW = "2026-12-07T03:00:00Z";
const hoursAgo = (h: number) =>
	new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "measure-family-brake-"));
	writeHostConfig(dir, { contract: 1, tracker: "acme/widgets" });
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
		const rows = Array.from({ length: 9 }, (_, i) => ({
			number: i + 1,
			title: `shell-parse: corner ${i}`,
			labels: [{ name: "origin:found-in-passing" }],
			body: "",
			createdAt: hoursAgo(20 - i),
			closedAt: null,
		}));
		const r = measure(["--days", "2"], rows);
		expect([r.status, r.stderr]).toEqual([0, ""]);
		expect(r.stdout).toContain("9 issues read.");
		expect(r.stdout).toContain(
			"  shell-parse: tripped 2026-12-06T14:00:00.000Z by #8 (8 filed, 0 closed over 3d); 2 findings diverted",
		);
		const json = JSON.parse(measure(["--json"]).stdout);
		expect(json).toMatchObject({ read: 0, areas: [] });
	});

	it("refuses a --days that is no whole number of days with exit 2", () => {
		const r = measure(["--days", "x"]);
		expect([r.status, r.stdout, r.stderr]).toEqual([
			2,
			"",
			"measure-family-brake: --days takes a whole number of days, 1 or more.\n",
		]);
		expect(measure(["--bogus"]).status).toBe(2);
	});
});

describe("measureFamilyBrake", () => {
	const at = Date.parse(NOW);
	const Reached =
		"Repro.\n\n**Reached by:** `git -C ../x status` in session 0b1c2d3e-4f50-6172-8394-a5b6c7d8e9f0\n";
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
		state: "OPEN",
		createdAt: hoursAgo(createdH),
		closedAt: null,
	});
	const buildPorts = (rows: object[]) => ({
		gh: (args: string[]) =>
			ghServe({
				status: 0,
				stdout: asRecorded(
					"issueListRows",
					args.some((a) => a.includes("created:<")) ? [] : rows,
				),
				stderr: "",
			})(args),
		repo: "acme/widgets",
		now: at,
	});

	it("refuses a --days that is not a whole number of days, 1 or more", () => {
		for (const days of ["0.5", "0"])
			expect(measureFamilyBrake({ days, json: false }, buildPorts([]))).toEqual(
				{
					code: 2,
					stdout: "",
					stderr:
						"measure-family-brake: --days takes a whole number of days, 1 or more.\n",
				},
			);
	});

	it("reports each tripped area and what it would divert, or that none tripped", () => {
		const issues = [
			...Array.from({ length: 12 }, (_, i) =>
				buildFinding(i + 1, `shell-parse: corner ${i}`, 40 - i),
			),
			buildFinding(30, "shell-parse: live", 20, Reached),
			...Array.from({ length: 6 }, (_, i) =>
				buildFinding(40 + i, `cpu-load: corner ${i}`, 30 - i),
			),
		];
		const out = measureFamilyBrake(
			{ days: undefined, json: false },
			buildPorts(issues),
		);
		expect(out.code).toBe(0);
		expect(out.stdout).toContain(
			`shell-parse: tripped ${hoursAgo(33)} by #8 (8 filed, 0 closed over 3d); 5 findings diverted`,
		);
		expect(out.stdout).not.toContain("cpu-load");
		expect(
			measureFamilyBrake({ days: "1", json: false }, buildPorts([])).stdout,
		).toContain("No area would have tripped.");
		const json = measureFamilyBrake(
			{ days: undefined, json: true },
			buildPorts([]),
		);
		expect(JSON.parse(json.stdout).window.from).toBe(
			new Date(at - 7 * 86_400_000).toISOString(),
		);
	});
});
