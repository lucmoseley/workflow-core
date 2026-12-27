// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { markersDir } from "./lib/marker-root.js";
import {
	dir,
	PAST_TRIPWIRE,
	PAST_TURN_BAND,
	PAST_WIND_UP,
	run,
	sid,
	writeTurns,
} from "./lib/session-ceiling-testkit.ts";

const TURN_BAND = 100;

describe("the 100-turn band (mantahostels#2601's (B), mantahostels#2619)", () => {
	it("is silent one turn below the band", () => {
		writeTurns(TURN_BAND - 1);
		expect(run().blocked).toBe(false);
	});

	it("speaks at the threshold itself, and gives the count", () => {
		writeTurns(TURN_BAND);
		const reason = run().reason;
		expect(reason).toContain("100 model responses");
		expect(reason).toContain("100-TURN NOTICE");
	});

	it("says the ticket in hand is finished, not handed to a fresh session", () => {
		writeTurns(PAST_TURN_BAND);
		const reason = run().reason;
		expect(reason).toContain("not a limit and not a stop");
		expect(reason).toContain("Finish the ticket in hand");
		expect(reason).toContain(
			"Never leave the ticket in hand's remaining steps to a fresh session",
		);
		expect(reason).not.toContain("token bands have not spoken");
	});

	it("counts responses, not records — 40 responses of 3 records apiece is 40 turns", () => {
		writeTurns(40, 50_000, 3);
		expect(run().blocked).toBe(false);
	});

	it("blocks three times and then stops — mantahostels#2619's cap", () => {
		writeTurns(PAST_TURN_BAND);
		expect(run().blocked).toBe(true);
		expect(run().blocked).toBe(true);
		expect(run().blocked).toBe(true);
		expect(run().blocked).toBe(false);
	});

	it("tells the session it will fire again, so the first block does not read as the only one (mantahostels#2619)", () => {
		writeTurns(PAST_TURN_BAND);
		const reason = run().reason;
		expect(reason).toContain("This can fire again, up to three times");
		expect(reason).toContain("`waiting:` and `needs input:` pass");
	});

	it("says on the third that it was the last, so the silence after is not read as compliance (mantahostels#2619)", () => {
		writeTurns(PAST_TURN_BAND);
		run();
		run();
		expect(run().reason).toContain("last Stop block");
	});

	it("writes its own counter, so it spends neither token band's allowance", () => {
		writeTurns(PAST_TURN_BAND);
		run();
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.session-ceiling-nagged-turns-${sid}`),
			),
		).toBe(true);
	});

	it("passes `waiting:` and `needs input:`, refusing only a turn that would end the session (#919)", () => {
		writeTurns(PAST_TURN_BAND);
		expect(
			run({ message: "waiting: the suite in the background" }).blocked,
		).toBe(false);
		expect(
			run({ message: "❓ **Q1** which?\n\nneeds input: pick one" }).blocked,
		).toBe(false);
		expect(run({ message: "All finished." }).blocked).toBe(true);
	});

	it("spends no block on a passed turn, so three session-ending Stops still hear all three (#919)", () => {
		writeTurns(PAST_TURN_BAND);
		run({ message: "waiting: the suite" });
		run({ message: "waiting: the suite" });
		const seen = [
			run(),
			run({ payload: { stop_hook_active: true } }),
			run({ message: "All finished." }),
			run({ payload: { stop_hook_active: true } }),
			run(),
		];
		expect(seen.map((s) => s.blocked)).toEqual([
			true,
			false,
			true,
			false,
			true,
		]);
		expect(seen[4].reason).toContain("last Stop block");
	});

	it("passes a turn with no message to read, failing open (#919)", () => {
		writeTurns(PAST_TURN_BAND);
		expect(run({ message: "" }).blocked).toBe(false);
		expect(
			fs.existsSync(
				path.join(markersDir(dir), `.session-ceiling-nagged-turns-${sid}`),
			),
		).toBe(false);
	});

	it("yields to the token bands, so at most one demand reaches a turn", () => {
		writeTurns(PAST_TURN_BAND, PAST_WIND_UP);
		expect(run().reason).toContain("Standing context");
		writeTurns(PAST_TURN_BAND, PAST_TRIPWIRE);
		expect(run().reason).toContain("TRIPWIRE");
	});
});
