// @vitest-environment node

import { rmSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	CHUNK,
	EXIT,
	grow,
	INTERVAL_S,
	paths,
	SCRIPT,
	watch,
	watchRootPerCase,
} from "./lib/watch-artefact-testkit.ts";

watchRootPerCase();

describe("verdicts", () => {
	it("reports an artefact never written as MISSING at the first-write deadline, not before", async () => {
		const r = await watch([paths.artefact, "0.1", "--first-write", "0.6"]);
		expect(r.status).toBe(EXIT.MISSING);
		expect(r.stdout).toMatch(
			new RegExp(
				`^MISSING ${paths.artefact} size=absent last-growth=none — .*never written by the first-write deadline`,
			),
		);
	});

	it("draws no MISSING from an agent whose first write lands late but inside the deadline (#4034)", async () => {
		const r = await watch(
			[
				paths.artefact,
				String(INTERVAL_S),
				"--first-write",
				String(5 * INTERVAL_S),
			],
			[[3.5, grow(paths.artefact)]],
		);
		expect(r.status).toBe(EXIT.STALLED);
		expect(r.stdout).toMatch(new RegExp(`^STALLED ${paths.artefact} size=10 `));
	}, 15_000);

	it("raises a first-write deadline under two intervals to two", async () => {
		const r = await watch([paths.artefact, "0.2", "--first-write", "0.05"]);
		expect(r.stderr).toContain("first write by 0.4s");
		expect(r.status).toBe(EXIT.MISSING);
	});

	it("sets a 600 s first-write deadline by default", async () => {
		const child = keptSpawn("signal").spawn(process.execPath, [
			SCRIPT,
			paths.artefact,
			"120",
		]);
		const line = await new Promise<string>((resolve) => {
			let err = "";
			child.stderr.on("data", (d) => {
				err += d;
				if (err.includes("\n")) resolve(err);
			});
		});
		child.kill();
		expect(line).toContain("first write by 600s");
	});

	it("reports an artefact deleted after growing as MISSING once absent at two checks", async () => {
		const r = await watch(
			[paths.artefact, String(INTERVAL_S)],
			[
				[0.5, grow(paths.artefact)],
				[1.5, () => rmSync(paths.artefact)],
			],
		);
		expect(r.status).toBe(EXIT.MISSING);
		expect(r.stdout).toMatch(
			new RegExp(`^MISSING ${paths.artefact} size=absent `),
		);
	}, 15_000);

	it("calls one idle check then one absent check a stall, not MISSING", async () => {
		writeFileSync(paths.artefact, CHUNK);
		const r = await watch(
			[paths.artefact, String(INTERVAL_S)],
			[[1.5, () => rmSync(paths.artefact)]],
		);
		expect(r.status).toBe(EXIT.STALLED);
		expect(r.stdout).toMatch(
			new RegExp(`^STALLED ${paths.artefact} size=absent `),
		);
	}, 15_000);
});
