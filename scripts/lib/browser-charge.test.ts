// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import { browserChargeMb, browserPeakLogPath } from "./browser-charge.mts";
import { recordBrowserPeak } from "./browser-peak.mts";
import {
	defineTemplate,
	emptyRepoTemplate,
	scratchPerCase,
} from "./git-fixture.ts";
import { chargeMb } from "./launch-charge.js";

type BrowserPeak = Parameters<typeof recordBrowserPeak>[1];

const SEED_MB = chargeMb({ kind: "browser" });
const HOUR_MS = 60 * 60 * 1000;
const repo = defineTemplate(emptyRepoTemplate);

const scratch = scratchPerCase("browser-charge-");

const buildRow = (
	peakMb: number,
	{ check = "check-layout.py", hoursAgo = 1, code = 0 } = {},
): BrowserPeak => ({
	at: new Date(Date.now() - hoursAgo * HOUR_MS).toISOString(),
	session: null,
	check,
	peakMb,
	chargeMb: SEED_MB,
	code,
	waitS: 0,
	wallS: 60,
	command: `python3 scripts/${check}`,
});

const buildCheckout = (rows: BrowserPeak[]) => {
	const root = repo.instantiate(path.join(scratch(), "repo"));
	const file = path.join(root, ".claude/tmp/markers/.browser-peaks.jsonl");
	expect(browserPeakLogPath(root)).toBe(file);
	for (const row of rows) expect(recordBrowserPeak(file, row)).toBe(true);
	return root;
};

describe("a browser check's charge (#8575)", () => {
	it("is the seed until the check's own recorded peaks pass it", () => {
		const root = buildCheckout([
			buildRow(SEED_MB - 500),
			buildRow(SEED_MB + 900, { check: "check-style.py" }),
			buildRow(SEED_MB + 900, { hoursAgo: 8 * 24 }),
		]);
		expect(browserChargeMb("check-layout.py", root)).toBe(SEED_MB);
		expect(browserChargeMb("check-style.py", root)).toBe(SEED_MB + 950);
		expect(browserChargeMb("check-layout.py")).toBe(SEED_MB);
	});

	it("never falls below the seed on runs that ended without a verdict", () => {
		const root = buildCheckout([
			...Array.from({ length: 30 }, () => buildRow(500, { code: 143 })),
			buildRow(SEED_MB + 100, { code: 1 }),
		]);
		expect(browserChargeMb("check-layout.py", root)).toBe(SEED_MB + 150);
	});

	it.each([
		["under 30 runs", 1],
		["at 30 runs", 30],
	])(
		"rises to a run killed at a higher peak, %s with a verdict",
		(_when, runs) => {
			const root = buildCheckout([
				...Array.from({ length: runs }, () => buildRow(500)),
				buildRow(SEED_MB + 700, { code: 137 }),
			]);
			expect(browserChargeMb("check-layout.py", root)).toBe(SEED_MB + 750);
		},
	);

	it("is the check's own 7-day p99 plus 50 MB once 30 runs are recorded, below the seed if they are", () => {
		const root = buildCheckout(
			Array.from({ length: 30 }, (_, i) => buildRow(400 + i)),
		);
		expect(browserChargeMb("check-layout.py", root)).toBe(479);
	});
});
