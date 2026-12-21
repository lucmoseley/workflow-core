// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildSpawnLine,
	logA,
	SAMPLE_MS,
	statm,
	watch,
} from "./lib/measure-spare-warm-testkit.ts";

describe("timing the plateau (mantahostels#2588)", () => {
	it("reports the wait from the spawn to the first steady sample", async () => {
		fs.writeFileSync(logA(), "");
		statm(900, 50);
		setTimeout(
			() =>
				fs.appendFileSync(
					logA(),
					buildSpawnLine(900, new Date(Date.now() - 1000).toISOString()),
				),
			200,
		);
		const r = await watch(10);
		expect(r.status).toBe(0);
		expect(r.reading.verdict).toBe("plateau");
		expect(r.reading.plateauMb).toBe(50);
		expect(r.reading.secondsToPlateau).toBeGreaterThanOrEqual(0.9);
		expect(r.reading.secondsToPlateau).toBeLessThan(2.5);
	});

	it("waits out a climbing RSS rather than calling it settled", async () => {
		fs.writeFileSync(logA(), "");
		statm(901, 10);
		let mb = 10;
		const climb = setInterval(() => {
			mb += 20;
			statm(901, mb);
			if (mb >= 90) clearInterval(climb);
		}, SAMPLE_MS);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(901)), 50);
		const r = await watch(14);
		clearInterval(climb);
		expect(r.reading.verdict).toBe("plateau");
		expect(r.reading.plateauMb).toBe(90);
	});

	it("says `gone` where the process exits before it settles", async () => {
		fs.writeFileSync(logA(), "");
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(902)), 100);
		const r = await watch(4);
		expect(r.status).toBe(1);
		expect(r.reading.verdict).toBe("gone");
		expect(r.reading.secondsToPlateau).toBeNull();
	});

	it("says `timeout` rather than reporting a figure it never reached", async () => {
		fs.writeFileSync(logA(), "");
		statm(903, 10);
		let mb = 10;
		const climb = setInterval(() => {
			mb += 50;
			statm(903, mb);
		}, SAMPLE_MS);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(903)), 50);
		const r = await watch(1.5);
		clearInterval(climb);
		expect(r.status).toBe(1);
		expect(r.reading.verdict).toBe("timeout");
		expect(r.reading.secondsToPlateau).toBeNull();
	});
});
