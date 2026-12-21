// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	FIXTURE_DRAW,
	installPickNextHarness,
	kit,
	run,
	sessionProcs,
	WORKING_PAIR_KB,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("admission: the ceilings", () => {
	it("reports the measured headroom and the live session count", async () => {
		kit.oracleSessions = ["self", "a@601", "b@602"];
		kit.procPssKb = { "601": WORKING_PAIR_KB, "602": WORKING_PAIR_KB };
		kit.psOut = [...sessionProcs("a"), ...sessionProcs("b")].join("\n");
		kit.memAvailableKb = 3072 * 1024;
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).toMatch(/available memory\s+3072 MB/);
		expect(r.out).toMatch(/live sessions\s+2 alongside this one \(4 claude/);
		expect(r.out).toMatch(
			new RegExp(
				`session draw\\s+mean ${FIXTURE_DRAW.sessionMeanMb} MB, σ ${FIXTURE_DRAW.sessionSigmaMb} MB`,
			),
		);
		expect(r.out).toMatch(
			/live draw\s+2 live session\(s\): mean 858 MB \+ 1\.645 × σ 218 MB \+ skew 0 MB − 1280 MB they already hold/,
		);
		expect(r.out).toMatch(/free slots\s+3/);
		expect(r.out).toMatch(/START ONE NOW/);
	});

	it("holds every slot at the load ceiling, naming the load (#834)", async () => {
		kit.oracleSessions = ["self", "a"];
		kit.psOut = sessionProcs("a").join("\n");
		kit.load1 = 60;
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).toMatch(/cpu load\s+load1 60 is at or above the 48 ceiling/);
		expect(r.out).toMatch(/free slots\s+0/);
		expect(r.out).toMatch(/HOLD — load1 60 is at or above the 48 ceiling/);
		expect(r.out).toMatch(/held to 0 on CPU load/);
	});

	it("holds every slot at the session ceiling, naming it (#2141)", async () => {
		kit.oracleSessions = ["self", "a"];
		kit.psOut = "900 1000 claude bg-pty-host --session a";
		kit.sessionCeiling = "1";
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).toMatch(
			/cpu sessions\s+1 session\(s\) running on the machine against the 1-session CPU ceiling \(#2141\), so 0 slot\(s\) — dispatch refuses/,
		);
		expect(r.out).toMatch(/free slots\s+0/);
		expect(r.out).toMatch(/HOLD — 1 session\(s\) running on the machine/);
	});

	it("leaves the count unknown when the oracle will not answer, never falling back to the scan", async () => {
		kit.oracleFails = true;
		kit.psOut = [...sessionProcs("a"), ...sessionProcs("b")].join("\n");
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/live sessions\s+unknown/);
		expect(r.out).toMatch(/4 claude processes/);
		expect(r.out).not.toMatch(/live sessions\s+2/);
		expect(r.out).toMatch(
			/live draw\s+unknown — the session listing was refused/,
		);
	});

	it("reflects a live failure on the second read rather than the first read's cached success (mantahostels#1946, mantahostels#1960, mantahostels#1983)", async () => {
		kit.oracleSessions = ["self"];
		const first = await run({ issues: [{ number: 1 }] }, [], {
			oracleCache: true,
		});
		expect(first.out).toMatch(/live sessions\s+0 alongside this one/);

		kit.oracleFails = true;
		const second = await run({ issues: [{ number: 1 }] }, [], {
			oracleCache: true,
		});
		expect(second.out).toMatch(/live sessions\s+unknown/);
		expect(second.out).not.toMatch(/live sessions\s+0 alongside this one/);
	});

	it("holds when the headroom is under one slot and sessions are live", async () => {
		kit.oracleSessions = ["self", "a@601"];
		kit.procPssKb = { "601": WORKING_PAIR_KB };
		kit.psOut = sessionProcs("a").join("\n");
		kit.memAvailableKb = 400 * 1024;
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).toMatch(/free slots\s+0/);
		expect(r.out).toMatch(
			/HOLD — -800 MB available after reserving 106 MB for the spare pool, holding 794 \+ 300 MB above earlyoom's kill line, under the 577 MB the live sessions' draw and one more need at p95/,
		);
		expect(r.out).not.toMatch(/START ONE NOW/);
		expect(r.status).toBe(0);
		expect(r.order()).toEqual([1]);
	});

	it("says so and still admits when the headroom cannot be read", async () => {
		kit.memAvailableKb = null;
		kit.oracleSessions = ["self", "a"];
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/available memory\s+unknown/);
		expect(r.out).toMatch(/START ONE NOW — headroom unmeasured/);
	});

	it("says why the process count is missing when `ps` fails, and still counts sessions", async () => {
		kit.psFails = true;
		kit.oracleSessions = ["self", "a"];
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/live sessions\s+1 alongside this one/);
		expect(r.out).toMatch(/process count unavailable: .+/);
		expect(r.out).not.toMatch(/claude processes/);
	});
});
