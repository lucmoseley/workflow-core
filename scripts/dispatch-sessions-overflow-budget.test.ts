// @vitest-environment node
import { describe, expect, it } from "vitest";
import { overflowFixture } from "./lib/dispatch-sessions-overflow-testkit.ts";

const {
	label,
	overflowEnv,
	stub,
	dispatch,
	throughLoop,
	readHeadlessLaunches,
	readAnyLaunches,
} = overflowFixture();

describe("an overflow seat (#2610)", () => {
	it("refuses a set the budget fits none of, exit 3, in the REFUSED shape", () => {
		stub();
		const r = throughLoop(2, overflowEnv(5));
		const refused = `REFUSED: overflow seat ${label()} fits no session: headroom $5.00 against $10.00 a session ($0.00 held by 0 running).`;
		expect(r.failed).toBe("exit 3");
		expect(r.refused.map((x) => x.reason)).toEqual([refused, refused]);
		expect(readAnyLaunches()).toEqual([]);
	});

	it("refuses at exit 3 past --force, saying the budget gate does not lift", async () => {
		stub();
		const r = await dispatch(1, overflowEnv(5), ["--force"]);
		expect(r.failed).toBe("exit 3");
		expect(r.out).toContain("--force does not lift the budget gate");
		expect(readAnyLaunches()).toEqual([]);
	});

	it("cuts a set past --force all the same", async () => {
		stub();
		const r = await dispatch(3, overflowEnv(25), ["--force"]);
		expect(r.out).toContain("CAPPED: launching 2 of 3 on the overflow budget");
		expect(await readHeadlessLaunches(2)).toHaveLength(2);
	});
});
