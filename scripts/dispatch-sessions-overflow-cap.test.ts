// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	overflowFixture,
	PROMPTS,
} from "./lib/dispatch-sessions-overflow-testkit.ts";
import { SCRIPT } from "./lib/dispatch-sessions-testkit.ts";
import { dispatchCall } from "./lib/refill-batch.js";

const {
	fx,
	label,
	overflowEnv,
	stub,
	batchOf,
	throughLoop,
	writeConsoleReading,
	readStoredJobIds,
	readHeadlessLaunches,
	budgetsOf,
	readAllowances,
} = overflowFixture();
const { buildBaseEnv } = fx;

describe("an overflow seat (#2610)", () => {
	it("cuts the set to the budget's fit in the CAPPED shape, each launch's allowance and budget the headroom left", async () => {
		stub({ headless: "hold" });
		const r = throughLoop(3, { ...overflowEnv(25), WFC_PROC: "/proc" });
		const capped = `CAPPED: launching 2 of 3 on the overflow budget of ${label()} (headroom $25.00, $10.00 a session).`;
		expect(r.out).toContain(capped);
		expect(r.launched.map((l) => l.prompt)).toEqual(PROMPTS.slice(0, 2));
		expect(r.refused).toEqual([{ launch: expect.anything(), reason: capped }]);
		expect(readAllowances()).toEqual([25, 15]);
		expect(budgetsOf(await readHeadlessLaunches(2))).toEqual(["25", "15"]);
	});

	it("refuses a member its own re-read fits none of, launching the one before it (#5167)", async () => {
		stub({ headless: "hold" });
		const env = { ...overflowEnv(200), WFC_PROC: "/proc" };
		const sleep = async () => writeConsoleReading(15, Date.now());
		const call = dispatchCall(batchOf(2), SCRIPT, buildBaseEnv(env));
		const r = await fx.runCoreUnder(call.args, call, { sleep });
		expect(r.code).toBe(0);
		expect(r.stderr).toContain(
			`REFUSED: /implement 353 — not launching this member.\n  overflow seat ${label()} fits no session: headroom $5.00 against $10.00 a session ($10.00 held by 1 running).\n`,
		);
		expect(readStoredJobIds()).toHaveLength(1);
		expect(
			(await readHeadlessLaunches()).map((c) => c.flags["--name"]),
		).toEqual(["Overflow · /implement 341"]);
	});
});
