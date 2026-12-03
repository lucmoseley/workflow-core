// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chargeMb } from "./lib/launch-charge.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "check-tsc-charge.js");
const CHARGE = chargeMb({ kind: "tsc", major: 7 });
const WARM_CAP = chargeMb({ kind: "tsc", major: 7, warm: true });

let host: string;
beforeEach(() => {
	host = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-charge-check-"));
	execFileSync("git", ["init", "-q"], { cwd: host });
});
afterEach(() => fs.rmSync(host, { recursive: true, force: true }));

const buildRow = (peakMb: number, cold: boolean) => ({
	at: "2026-11-30T00:00:00.000Z",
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

	it("holds while every peak is within the charge", () => {
		const r = run([buildRow(CHARGE, true), buildRow(CHARGE - 500, false)]);
		expect(envelope(r).outcome).toBe("OK");
		expect(r.stdout).toContain(
			`the highest of 2 run(s), 1 cold, peaked at ${CHARGE} MB`,
		);
	});

	it("warns once a cold peak outgrows the charge, naming the highest", () => {
		const r = run([buildRow(CHARGE + 1, true), buildRow(CHARGE + 40, false)]);
		expect(r.status).toBe(0);
		const e = envelope(r);
		expect(e.outcome).toBe("WARN");
		expect(JSON.stringify(e)).toContain(
			`2 of 2 \`tsc\` run(s) peaked above their charge, the highest ${CHARGE + 40} MB, warm,`,
		);
		expect(r.stdout).toContain(
			"re-measure a cold `commands.typecheck`, every `*.tsbuildinfo` deleted first, and raise the charge in workflow-core itself (#5997)",
		);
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
			expect(r.stdout).toContain(
				"the cap killed 1 of 10 warm run(s) under the cap in force (10.0%)",
			);
		});

		it("warns once the share passes 5% over at least 59 capped runs", () => {
			const r = run(runs(59, 3));
			const e = envelope(r);
			expect(e.outcome).toBe("WARN");
			expect(JSON.stringify(e)).toContain(
				"the cap killed 3 of 59 warm run(s) under the cap in force (5.1%), past 5% over at least 59",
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
