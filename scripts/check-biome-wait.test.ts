// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type BiomeWait,
	biomeWaitLogPath,
	recordBiomeWait,
} from "./lib/biome-wait-log.mts";
import { inProcess } from "./lib/check-in-process-testkit.ts";
import { clopperPearsonFloor } from "./lib/clopper-pearson.mts";

const SCRIPT = path.join(import.meta.dirname, "check-biome-wait.mts");

let host: string;
beforeEach(() => {
	host = fs.mkdtempSync(path.join(os.tmpdir(), "biome-wait-check-"));
	execFileSync("git", ["init", "-q"], { cwd: host });
	vi.stubEnv("GITHUB_ACTIONS", "");
});
afterEach(() => fs.rmSync(host, { recursive: true, force: true }));

const buildRow = (
	waitedMs: number,
	outcome: "launched" | "refused" = "launched",
	boundMs = 60_000,
): BiomeWait => ({
	at: "2026-12-10T00:00:00.000Z",
	endAt: "2026-12-10T00:00:00.000Z",
	session: "s1",
	route: "staged",
	outcome,
	waitedMs,
	boundMs,
	rungMb: 2250,
	start: { mb: 2000, climbMb: 0 },
	end: { mb: 2300, climbMb: 0 },
});

function record(rows: BiomeWait[]) {
	const file = biomeWaitLogPath(host);
	for (const row of rows) expect(recordBiomeWait(file, row)).toBe(true);
}

function writeLog(rows: BiomeWait[]) {
	fs.writeFileSync(
		biomeWaitLogPath(host) as string,
		rows.map((r) => `${JSON.stringify(r)}\n`).join(""),
	);
}

const run = () => inProcess(SCRIPT, ["--json"], host);
const parseEnvelope = (r: { stdout: string }) => JSON.parse(r.stdout);
const waits = (n: number, refused = 0, ms = 0) =>
	Array.from({ length: n }, (_, i) =>
		i < refused ? buildRow(60_000, "refused") : buildRow(ms),
	);

describe("check-biome-wait (#7307)", () => {
	it("skips where no wait is recorded, naming who records one", async () => {
		const r = await run();
		expect(parseEnvelope(r).outcome).toBe("SKIP");
		expect(r.stdout).toContain(
			"the staged check and `npm run biome` record one each launch",
		);
	});

	it("is broken where the log holds no readable wait", async () => {
		const file = biomeWaitLogPath(host) as string;
		fs.writeFileSync(file, '{"at":"x"}\n');
		const r = await run();
		expect(r.exit).toBe(2);
		expect(r.stdout).toContain("none reads as a Biome wait");
	});

	it("names the p99.9 wait, the refusals and how far the sample is from bounding the tail", async () => {
		record([...waits(9, 0, 0), buildRow(4200)]);
		const r = await run();
		expect(parseEnvelope(r).outcome).toBe("OK");
		expect(r.stdout).toContain(
			"of 10 Biome wait(s), 10 staged, the p99.9 wait is 4.2 s and 0 ran into the 60.0 s bound",
		);
		expect(r.stdout).toContain(
			"10 of the 2995 waits needed before the highest bounds p99.9 at 95%",
		);
	});

	it("names the highest wait as the re-set value once enough waits are recorded", async () => {
		writeLog([...waits(2994, 0, 300), buildRow(7300)]);
		expect((await run()).stdout).toContain(
			"the highest wait, 7.3 s, bounds p99.9 at 95%: re-set the bound from it, padded",
		);
	});

	it("withholds the re-set value where the highest wait ran into the bound", async () => {
		writeLog(waits(2995, 1, 300));
		const r = await run();
		expect(parseEnvelope(r).outcome).toBe("OK");
		expect(r.stdout).toContain(
			"the highest wait ran into the bound, so the bound stays",
		);
	});

	it("warns once refusals exceed 0.1% at 95% confidence, the tail read as censored", async () => {
		record(waits(40, 1));
		const e = parseEnvelope(await run());
		expect(e.outcome).toBe("WARN");
		expect(JSON.stringify(e)).toContain(
			"1 ran into the 60.0 s bound (`BIOME_WAIT_MS` in `scripts/lib/biome-wait-log.mts`), a refusal rate above 0.1% at 95% confidence; the p99.9 wait is at least 60.0 s",
		);
	});

	it("holds where one refusal in many waits cannot show the rate above 0.1%", async () => {
		record(waits(60, 1));
		const r = await run();
		expect(parseEnvelope(r).outcome).toBe("OK");
		expect(r.stdout).toContain(
			"of 60 Biome wait(s), 60 staged, the p99.9 wait is at least 60.0 s and 1 ran into the 60.0 s bound",
		);
	});

	it("sets aside unread waits and waits under a lowered bound, naming each count", async () => {
		record([
			buildRow(1000),
			buildRow(5000, "refused", 5000),
			{ ...buildRow(0), outcome: "unread", start: null, end: null },
		]);
		const r = await run();
		expect(r.stdout).toContain(
			"of 1 Biome wait(s), 1 staged, the p99.9 wait is 1.0 s and 0 ran into the 60.0 s bound",
		);
		expect(r.stdout).toContain(
			"set aside: 1 whose MemAvailable would not read, 1 under a bound `WFC_BIOME_WAIT_MS` lowered",
		);
	});
});

describe("the refusal rate's lower bound", () => {
	it("is the one-sided Clopper-Pearson bound", async () => {
		expect(clopperPearsonFloor(0, 100, 0.95)).toBe(0);
		expect(clopperPearsonFloor(1, 1, 0.95)).toBeCloseTo(0.05, 6);
		expect(clopperPearsonFloor(1, 51, 0.95)).toBeCloseTo(
			1 - 0.95 ** (1 / 51),
			6,
		);
	});
});
