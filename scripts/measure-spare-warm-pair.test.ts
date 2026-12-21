// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildSpawnLine,
	logA,
	SAMPLE_MS,
	stat,
	statm,
	watch,
} from "./lib/measure-spare-warm-testkit.ts";

describe("the pair, not the logged process (mantahostels#2588)", () => {
	it("counts a child that appears after the first sample", async () => {
		fs.writeFileSync(logA(), "");
		statm(1100, 90);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(1100)), 50);
		setTimeout(
			() => {
				statm(1101, 300);
				stat(1101, 1100);
			},
			50 + SAMPLE_MS * 3,
		);
		const r = await watch(14);
		expect(r.reading.verdict).toBe("plateau");
		expect(r.reading.plateauMb).toBe(390);
	});

	it("ignores a process that is not this host's child", async () => {
		fs.writeFileSync(logA(), "");
		statm(1200, 90);
		statm(1201, 410);
		stat(1201, 999);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(1200)), 50);
		const r = await watch(10);
		expect(r.reading.verdict).toBe("plateau");
		expect(r.reading.plateauMb).toBe(90);
	});

	it("is gone once the host itself is, however many children linger", async () => {
		fs.writeFileSync(logA(), "");
		statm(1301, 410);
		stat(1301, 1300);
		setTimeout(() => fs.appendFileSync(logA(), buildSpawnLine(1300)), 50);
		const r = await watch(4);
		expect(r.reading.verdict).toBe("gone");
		expect(r.reading.plateauMb).toBeNull();
	});
});
