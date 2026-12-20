// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	backstopFixture,
	changedCode,
	ME,
	markersDir,
	OTHER,
	PARAGRAPH,
	record,
	run,
	write,
} from "./lib/concision-backstop-testkit.ts";

backstopFixture();

describe("a review in flight (#6220)", () => {
	const FixedNow = "2026-12-01T12:00:00Z";
	const nowS = () => Math.floor(Date.parse(FixedNow) / 1000);
	const stop = () => run("stop", ME, { WFC_NOW: FixedNow });
	const inFlight = (sid: string, at: number) => {
		fs.mkdirSync(markersDir(), { recursive: true });
		const file = path.join(markersDir(), `.codereview-inflight-${sid}`);
		fs.writeFileSync(file, `${at}\n`);
		return file;
	};
	const latch = () => path.join(markersDir(), `.codereview-nagged-${ME}`);

	it("holds off the review nag and leaves its latch unset inside the window", () => {
		changedCode();
		inFlight(ME, nowS() - 29 * 60);
		expect(stop()).toBeNull();
		expect(fs.existsSync(latch())).toBe(false);
	});

	it("leaves the concision nag as it is", () => {
		changedCode();
		write("docs/notes.md", `${PARAGRAPH}\n`);
		record("docs/notes.md", ME);
		inFlight(ME, nowS());
		const reason = stop() ?? "";
		expect(reason).toContain("concision pass");
		expect(reason).not.toContain("without a review");
	});

	it.each([
		["past the 30-minute window", () => inFlight(ME, nowS() - 31 * 60)],
		["stamped after now", () => inFlight(ME, nowS() + 60)],
		["with only another session's record", () => inFlight(OTHER, nowS())],
		[
			"once a pass marker is written after the record",
			() => {
				const file = inFlight(ME, nowS());
				const past = new Date(Date.now() - 60_000);
				fs.utimesSync(file, past, past);
				fs.writeFileSync(
					path.join(markersDir(), `.codereview-pass-${ME}`),
					"base=main\nfindings=1\n",
				);
			},
		],
	])("nags as before %s", (_, make) => {
		changedCode();
		make();
		expect(stop()).toContain("without a review");
		expect(fs.existsSync(latch())).toBe(true);
	});

	it("nags as before on a clock naming no timezone, which two parsers read apart", () => {
		changedCode();
		inFlight(ME, nowS());
		expect(run("stop", ME, { WFC_NOW: "2026-12-01T12:00:00" })).toContain(
			"without a review",
		);
	});
});
