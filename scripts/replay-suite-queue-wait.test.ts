// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "replay-suite-queue-wait.js");
const SINCE = "2026-10-27T00:00:00.000Z";
const UNTIL = "2026-10-27T01:00:00.000Z";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "replay-cli-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (...args: string[]) =>
	runInProcess(
		SCRIPT,
		[
			"--markers",
			dir,
			"--memwatch",
			path.join(dir, "memwatch.log"),
			"--minute-log",
			path.join(dir, "memwatch-minute.jsonl"),
			"--mem-total-mb",
			"10000",
			"--load-ceiling",
			"48",
			...args,
		],
		{ env: { ...process.env, HOME: dir } },
	);

it("prints the reading over the window, the limb table first", () => {
	fs.writeFileSync(
		path.join(dir, ".suite-queue-exits.jsonl"),
		`${JSON.stringify({
			at: "2026-10-27T00:10:00.000Z",
			waitS: 600,
			reason: "refused",
			kind: "named",
			session: "a",
			pid: 1,
			slotFree: true,
		})}\n`,
	);
	const r = run("--since", SINCE, "--until", UNTIL, "--era", `after=${UNTIL}`);
	expect(r.status).toBe(0);
	expect(r.stdout).toContain(`replay, ${SINCE} to ${UNTIL}`);
	expect(r.stdout).toContain("| open | 0.17 |");
	expect(r.stdout).toContain("| window start | 1.00 | 0.17 |");
});

it("charges a `tsc` wait to the type-check slot's limbs, never a suite's (#3316)", () => {
	fs.writeFileSync(
		path.join(dir, ".suite-queue-exits.jsonl"),
		`${JSON.stringify({
			at: "2026-10-27T00:10:00.000Z",
			waitS: 600,
			reason: "opened",
			kind: "tsc",
			session: "a",
			pid: 1,
		})}\n${JSON.stringify({
			at: "2026-10-27T00:10:00.000Z",
			waitS: 300,
			reason: "opened",
			kind: "tsc",
			session: "b",
			pid: 2,
		})}\n`,
	);
	const r = run("--since", SINCE, "--until", UNTIL);
	expect(r.status).toBe(0);
	expect(r.stdout).toContain("| tsc-fifo | 0.08 |");
	expect(r.stdout).toContain("- tsc-fifo / tsc: 0.08 h");
	expect(r.stdout).toContain("- open / tsc: 0.17 h");
	expect(r.stdout).not.toMatch(/part\?|whole\?/);
});

it("counts a joined `tsc` wait as a wait, out of the fifo, reported apart (#5639)", () => {
	fs.writeFileSync(
		path.join(dir, ".suite-queue-exits.jsonl"),
		`${JSON.stringify({
			at: "2026-10-27T00:10:00.000Z",
			waitS: 600,
			reason: "opened",
			kind: "tsc",
			session: "a",
			pid: 1,
		})}\n${JSON.stringify({
			at: "2026-10-27T00:10:00.000Z",
			waitS: 300,
			reason: "opened",
			kind: "tsc",
			session: "b",
			pid: 2,
			joined: { pid: 1, session: "a" },
		})}\n`,
	);
	const r = run("--since", SINCE, "--until", UNTIL);
	expect(r.status).toBe(0);
	expect(r.stdout).toContain(
		"2 queued waits (2 exits less 0 skipped), 0.25 h inside the window summed per wait; 0.25 h as each launching session's wall-clock wait,",
	);
	expect(r.stdout).toContain(
		"1 of the waits joined a queued same-key `tsc` run rather than queue their own, 0.08 h;",
	);
	expect(r.stdout).toContain("| `b` | 1 | 0.08 | 0.08 | 1 | 0.08 |  |");
	expect(r.stdout).toContain("| open | 0.17 |");
	expect(r.stdout).not.toContain("| tsc-fifo |");
});

it.each([
	["holds a wait on the windows limb off a fresh reading", 180, true],
	["holds none off a reading past the live reader's freshness", 181, false],
])(
	"%s in the minute log it is given (#4782, #4785)",
	(_name, winAgeS, held) => {
		fs.writeFileSync(
			path.join(dir, ".suite-queue-exits.jsonl"),
			`${JSON.stringify({
				at: "2026-11-10T00:10:00.000Z",
				waitS: 600,
				reason: "refused",
				kind: "named",
				session: "a",
				pid: 1,
				slotFree: true,
			})}\n`,
		);
		fs.writeFileSync(
			path.join(dir, "memwatch-minute.jsonl"),
			Array.from(
				{ length: 10 },
				(_, m) =>
					`${JSON.stringify({
						ts: `2026-11-10T00:${String(m).padStart(2, "0")}:00Z`,
						win_avail_mb: 100,
						win_age_s: winAgeS,
					})}\n`,
			).join(""),
		);
		const r = run(
			"--since",
			"2026-11-10T00:00:00.000Z",
			"--until",
			"2026-11-10T01:00:00.000Z",
		);
		expect(r.status).toBe(0);
		if (held) expect(r.stdout).toContain("| windows | 0.17 |");
		else expect(r.stdout).not.toMatch(/\| windows \|/);
	},
);

it("models the per-session cap from --cap-from, a window before it landed read against it (#5595)", () => {
	fs.writeFileSync(
		path.join(dir, ".suite-queue-exits.jsonl"),
		[1, 2, 3]
			.map((pid) =>
				JSON.stringify({
					at: "2026-10-27T00:10:00.000Z",
					waitS: 600 - pid,
					reason: "refused",
					kind: "named",
					session: "a",
					pid,
					slotFree: true,
				}),
			)
			.join("\n"),
	);
	expect(run("--since", SINCE, "--until", UNTIL).stdout).not.toContain(
		"session-cap |",
	);
	const r = run("--since", SINCE, "--until", UNTIL, "--cap-from", SINCE);
	expect(r.stdout).toContain("| session-cap | 0.16 |");
});

it("sets the waits beside the lander's runs of every workflow-core checkout in the home directory (#8486)", () => {
	fs.writeFileSync(
		path.join(dir, ".suite-queue-exits.jsonl"),
		`${JSON.stringify({
			at: "2026-10-27T00:10:00.000Z",
			waitS: 600,
			reason: "refused",
			kind: "named",
			session: "a",
			pid: 1,
			slotFree: true,
		})}\n`,
	);
	const checkout = (name: string) => {
		const root = path.join(dir, name);
		fs.mkdirSync(path.join(root, ".git"), { recursive: true });
		fs.mkdirSync(path.join(root, ".claude", "tmp", "markers"), {
			recursive: true,
		});
		fs.writeFileSync(
			path.join(root, ".claude", "workflow-core.json"),
			JSON.stringify({ contract: 1 }),
		);
		return path.join(root, ".claude", "tmp", "markers", ".lander-runs.jsonl");
	};
	fs.writeFileSync(
		checkout("adopter"),
		`${JSON.stringify({
			at: "2026-10-27T00:20:00.000Z",
			tester: "local",
			suiteSeconds: 900,
		})}\n`,
	);
	const missing = checkout("unlanded");
	const r = run("--since", SINCE, "--until", UNTIL);
	expect(r.status).toBe(0);
	expect(r.stdout).toContain("| adopter | 0.08 | 0.25 | — | 600.0 (1) |");
	expect(r.stdout).toContain(
		`- unlanded: not known, not zero: no \`${missing}\`.`,
	);
});

describe("refuses with exit 2 and the usage", () => {
	const Forms =
		"an RFC 3339 time with its offset (2026-11-10T16:13:04Z), a date read as 00:00 UTC (2026-11-10), or <N>d for N days before now (30d)";
	it.each([
		["no window", [], "--since is required"],
		[
			"an unreadable time",
			["--since", "yesterday", "--until", UNTIL],
			`--since takes ${Forms}: yesterday`,
		],
		[
			"a zoneless time",
			["--since", "2026-10-27T00:00", "--until", UNTIL],
			`--since takes ${Forms}: 2026-10-27T00:00`,
		],
		[
			"a window ending before it starts",
			["--since", UNTIL, "--until", SINCE],
			"--since must fall before --until",
		],
		[
			"an era with no label",
			["--since", SINCE, "--until", UNTIL, "--era", `=${SINCE}`],
			`--era takes <label>=<time>, the time an RFC 3339 time with its offset or a date read as 00:00 UTC: =${SINCE}`,
		],
		[
			"an era whose time is unreadable",
			["--since", SINCE, "--until", UNTIL, "--era", "gate=2026-12-01T00:00"],
			"--era takes <label>=<time>, the time an RFC 3339 time with its offset or a date read as 00:00 UTC: gate=2026-12-01T00:00",
		],
		[
			"an unreadable --cap-from",
			["--since", SINCE, "--until", UNTIL, "--cap-from", "soon"],
			"--cap-from takes an RFC 3339 time with its offset or a date read as 00:00 UTC: soon",
		],
	])("on %s", (_, args, message) => {
		const r = run(...args);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			`${message}\n\nusage: node scripts/replay-suite-queue-wait.js`,
		);
		expect(r.stdout).toBe("");
	});
});
