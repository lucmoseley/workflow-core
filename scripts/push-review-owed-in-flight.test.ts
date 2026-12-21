// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	code,
	ME,
	PAST_FLOOR,
	reviewFixture,
} from "./lib/push-review-fixture.ts";

const { f, commitBy, writeMarker, owed } = reviewFixture();

describe("a review in flight (#6220)", () => {
	const markersOf = () => path.join(f.shared, ".claude", "tmp", "markers");
	const FixedNow = "2026-12-01T12:00:00Z";
	const nowS = () => Math.floor(Date.parse(FixedNow) / 1000);
	beforeEach(() => {
		vi.stubEnv("WFC_NOW", FixedNow);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
	});
	const inFlight = (sid: string, at: number) => {
		const file = path.join(markersOf(), `.codereview-inflight-${sid}`);
		fs.writeFileSync(file, `${at}\n`);
		return file;
	};

	it("prints nothing for a push made while this session's review reads", () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		inFlight(ME, nowS() - 29 * 60);
		expect(owed()).toBeNull();
	});

	it.each([
		["past the 30-minute window", () => inFlight(ME, nowS() - 31 * 60)],
		["stamped after now", () => inFlight(ME, nowS() + 60)],
		[
			"with only another session's record",
			() => inFlight("parallel-session", nowS()),
		],
		[
			"once a pass marker is written after the record",
			() => {
				const file = inFlight(ME, nowS());
				const past = new Date(Date.now() - 60_000);
				fs.utimesSync(file, past, past);
				writeMarker("base=main\nfindings=1\n");
			},
		],
	])("warns as before %s", (_, make) => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		make();
		expect(owed()?.files).toBe("scripts/mine.ts");
	});
});
