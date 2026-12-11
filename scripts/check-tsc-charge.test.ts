// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "check-tsc-charge.js");
const CHARGE = 2050;
const WARM_CAP = CHARGE - 300;
const HOUR_MS = 60 * 60 * 1000;

let host: string;
beforeEach(() => {
	host = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-charge-check-"));
	execFileSync("git", ["init", "-q"], { cwd: host });
});
afterEach(() => fs.rmSync(host, { recursive: true, force: true }));

const buildRow = (peakMb: number, cold: boolean, hoursAgo = 1) => ({
	at: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
	session: "s1",
	peakMb,
	cold,
	major: 7,
	chargeMb: CHARGE,
	code: 0,
	wallS: 12,
	command: "sh -c tsc",
});

function run(rows?: object[]) {
	if (rows !== undefined) {
		const file = path.join(
			host,
			".claude",
			"tmp",
			"markers",
			".tsc-peaks.jsonl",
		);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
	}
	return runInProcess(SCRIPT, ["--json"], {
		cwd: host,
		env: { ...process.env, GITHUB_ACTIONS: "", CLAUDE_PROJECT_DIR: host },
	});
}
const envelope = (r: { stdout: string }) => JSON.parse(r.stdout);

describe("check-tsc-charge", () => {
	it("skips where no peak is recorded", () => {
		const r = run();
		expect(r.status).toBe(0);
		expect(envelope(r).outcome).toBe("SKIP");
		expect(r.stdout).toContain("only where a user systemd manager answers");
	});

	it("is broken where the log holds no readable peak", () => {
		const r = run([{ at: "x" }]);
		expect(r.status).toBe(2);
		expect(r.stdout).toContain("none reads as a `tsc` peak");
	});

	const drifting = (runs: number, overs: number) =>
		Array.from({ length: runs }, (_, i) =>
			buildRow(
				i >= runs - overs ? CHARGE + 50 : CHARGE - 50,
				true,
				(runs - i) / 2,
			),
		);

	it("holds while the runs stay within the charge derived from those before them", () => {
		const r = run([buildRow(CHARGE, true), buildRow(CHARGE - 500, false)]);
		expect(envelope(r).outcome).toBe("OK");
		expect(r.stdout).toContain(
			"the `tsc` charge holds over the last 7 days: 0 of 1 cold run(s) peaked above",
		);
	});

	it("warns once over 1% of at least 100 cold runs outgrow their derived charge, naming the margin", () => {
		const r = run(drifting(304, 4));
		expect(r.status).toBe(0);
		const e = envelope(r);
		expect(e.outcome).toBe("WARN");
		expect(JSON.stringify(e)).toContain(
			`4 of 304 cold run(s) peaked above what the derivation charged from the runs before them (1.3%) over the last 7 days, past 1.0% over at least 100, the highest ${CHARGE + 50} MB`,
		);
		expect(r.stdout).toContain(
			"widen `TSC_MARGIN_MB` in `scripts/lib/tsc-charge.mts`",
		);
	});

	it("holds under 100 cold runs whatever their share", () => {
		expect(envelope(run(drifting(99, 2))).outcome).toBe("OK");
	});

	it("leaves out runs older than 7 days", () => {
		const r = run([buildRow(CHARGE + 900, true, 8 * 24)]);
		expect(r.stdout).toContain("0 of 0 cold run(s)");
	});

	describe("the share of capped warm runs the cap killed (#6090)", () => {
		const buildCapped = (killed: boolean) => ({
			...buildRow(killed ? WARM_CAP : 900, false),
			chargeMb: WARM_CAP,
			capMb: WARM_CAP,
			capKilled: killed,
		});
		const runs = (n: number, killed: number) =>
			Array.from({ length: n }, (_, i) => buildCapped(i < killed));

		it("reports the share alongside a holding charge", () => {
			const r = run(runs(10, 1));
			expect(envelope(r).outcome).toBe("OK");
			expect(r.stdout).toContain("the cap killed 1 of 10 warm run(s) (10.0%)");
		});

		it("warns once the share passes 5% over at least 59 capped runs", () => {
			const r = run(runs(59, 3));
			const e = envelope(r);
			expect(e.outcome).toBe("WARN");
			expect(JSON.stringify(e)).toContain(
				"the cap killed 3 of 59 warm run(s) (5.1%) over the last 7 days, past 5.0% over at least 59",
			);
		});

		it.each([
			["fewer than 59 capped runs", runs(58, 10)],
			["a share of exactly 5%", runs(60, 3)],
		])("holds at %s", (_name, rows) => {
			expect(envelope(run(rows)).outcome).toBe("OK");
		});
	});
});
