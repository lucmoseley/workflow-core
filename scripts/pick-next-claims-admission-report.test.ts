// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	FIXTURE_DRAW,
	installPickNextHarness,
	kit,
	run,
	sessionProcs,
	WORKING_PAIR_KB,
} from "./lib/pick-next-testkit.ts";
import { writeSmapsRollup } from "./lib/proc-fake.ts";
import { runInProcess } from "./lib/run-in-process.js";

installPickNextHarness();

describe("admission: the reclaimable pool and its report", () => {
	it("names the finished-but-resident pool, and the run that frees it now", async () => {
		kit.oracleSessions = ["self", "a", "b"];
		kit.oracleFinished = ["a", "b"];
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).toMatch(/reclaimable\s+2 finished sessions still resident/);
		expect(r.out).toMatch(/`node scripts\/reap-finished-sessions\.js` stops/);
		expect(r.out).not.toMatch(/--dry-run/);
		expect(r.out).toMatch(/reports the MB returned/);
	});

	it("says session, not sessions, for a pool of one", async () => {
		kit.oracleSessions = ["self", "a"];
		kit.oracleFinished = ["a"];
		expect((await run({ issues: [{ number: 1 }] })).out).toMatch(
			/reclaimable\s+1 finished session still resident/,
		);
	});

	it("prints no reclaimable row when nothing has finished", async () => {
		kit.oracleSessions = ["self", "a"];
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).not.toMatch(/reclaimable/);
	});

	it("prints the reclaimable row as unknown when this run has no session id", async () => {
		kit.oracleSessions = ["self", "a"];
		kit.oracleFinished = ["a"];
		kit.oracleSelfId = "";
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.out).toMatch(
			/reclaimable\s+unknown \(CLAUDE_CODE_SESSION_ID[^)]*\) — some of the memory counted spent above may already be free/,
		);
		const j = (await run({ issues: [{ number: 1 }] }, ["--json"])).json();
		expect(j.admission.reclaimable).toBeNull();
		expect(j.admission.reclaimableError).toMatch(/CLAUDE_CODE_SESSION_ID/);
	});

	it("carries the count into --json, and the refusal where the oracle will not answer", async () => {
		kit.oracleSessions = ["self", "a"];
		kit.oracleFinished = ["a"];
		expect(
			(await run({ issues: [{ number: 1 }] }, ["--json"])).json().admission
				.reclaimable,
		).toBe(1);

		kit.oracleFails = true;
		const j = (await run({ issues: [{ number: 1 }] }, ["--json"])).json();
		expect(j.admission.reclaimable).toBeNull();
		expect(typeof j.admission.reclaimableError).toBe("string");
	});

	it("carries the admission decision into --json", async () => {
		kit.oracleSessions = ["self", "a@601", "b@602"];
		kit.procPssKb = { "601": WORKING_PAIR_KB, "602": WORKING_PAIR_KB };
		kit.psOut = [...sessionProcs("a"), ...sessionProcs("b")].join("\n");
		kit.memAvailableKb = 3072 * 1024;
		const j = (await run({ issues: [{ number: 1 }] }, ["--json"])).json();
		expect(j.admission).toEqual({
			availableMb: 3072,
			availableUnknown: null,
			sessions: 2,
			claudeProcesses: 4,
			claudeProcessesUnknown: null,
			sessionsUnknown: null,
			...FIXTURE_DRAW,
			reclaimable: 0,
			reclaimableError: null,
			reservedMb: 106,
			reservedError: null,
			budgetMb: 1872,
			drawNeedMb: -63,
			freeSlots: 3,
			admit: true,
			reason: expect.stringContaining("3 free slot"),
		});
	});

	describe("the memory breakdown (#590)", () => {
		const fixture = JSON.parse(
			fs.readFileSync(
				path.join(__dirname, "fixtures", "admission-pre-589.json"),
				"utf8",
			),
		).admit as {
			meminfo: string;
			agents: Array<{ sessionId: string; pid: number; state: string }>;
			ps: string[];
			pss: Record<string, number>;
		};
		const selfSessionId = "self-session-id";

		const machine = (pss = fixture.pss) => {
			kit.meminfoText = fixture.meminfo;
			kit.procCwds = { "112": "/tmp/x/spare" };
			kit.psOut = fixture.ps.join("\n");
			kit.oracleSelfId = selfSessionId;
			kit.oracleSessions = fixture.agents.map((a) => `${a.sessionId}@${a.pid}`);
			kit.oracleFinished = fixture.agents
				.filter((a) => a.state === "done")
				.map((a) => a.sessionId);
			for (const [pid, kb] of Object.entries(pss))
				writeSmapsRollup(path.join(kit.dir, "proc"), pid, kb);
		};
		const breakdownOf = (out: string, indent = "") =>
			(out.match(/^ *memory {13}of [\s\S]*?slot arithmetic .*$/m)?.[0] ?? "")
				.split("\n")
				.map((l) => l.replace(indent, ""));
		const row = (rows: string[], label: string) =>
			rows.find((l) => l.startsWith(`  ${label} `));

		it("prints admission.js's rows, figure for figure", async () => {
			machine();
			const picked = await run({ issues: [{ number: 1 }] });

			const host = path.join(kit.dir, "host");
			fs.mkdirSync(path.join(host, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(host, ".claude", "workflow-core.json"),
				JSON.stringify(FIXTURE_DRAW),
			);
			const reap = path.join(kit.dir, "fake-reap.js");
			fs.writeFileSync(
				reap,
				`process.stdout.write(${JSON.stringify(JSON.stringify({ reaped: [{ pss: 0 }], kept: [] }))});\n`,
			);
			const admitted = runInProcess(
				path.resolve(__dirname, "admission.js"),
				["--skip-allowance"],
				{
					cwd: host,
					env: {
						PATH: process.env.PATH,
						HOME: kit.dir,
						WFC_MEMINFO: path.join(kit.dir, "meminfo"),
						WFC_PS: path.join(kit.dir, "ps"),
						WFC_PROC: path.join(kit.dir, "proc"),
						WFC_LOADAVG: path.join(kit.dir, "loadavg"),
						WFC_LOAD_CEILING: "48",
						WFC_SESSION_CEILING: kit.sessionCeiling,
						TMPDIR: kit.dir,
						WFC_CLAUDE_BIN: path.join(kit.dir, "claude"),
						WFC_REAP_SCRIPT: reap,
						CLAUDE_CODE_SESSION_ID: selfSessionId,
						CLAUDE_PROJECT_DIR: host,
						CLAUDE_CONFIG_DIR: path.join(kit.dir, "no-such-config"),
					},
				},
			);

			const ours = breakdownOf(picked.out, "  ");
			const theirs = breakdownOf(admitted.stdout);
			expect(row(ours, "finished")).toMatch(/, 1 taken by the next reap$/);
			expect(row(ours, "slot arithmetic")).toMatch(
				/ = \d+ MB; the live sessions' draw needs \d+ MB of it, and with \d+ more \d+ MB, so \d+ slot\(s\)$/,
			);
			expect(ours).toEqual(theirs);
		});

		it("carries the same rows in --json, as admission.js's memory object", async () => {
			machine();
			const m = (await run({ issues: [{ number: 1 }] }, ["--json"])).json()
				.memory;
			expect(m.totalMb).toBe(10_000);
			expect(m.live).toEqual({ count: 2, mb: 957, unknown: null });
			expect(m.finished).toMatchObject({ count: 1, mb: 410, reapable: 1 });
		});
	});

	it("reads the machine without touching the tracker", async () => {
		const r = await run({ issues: [{ number: 1 }] });
		for (const call of r.calls())
			expect(call).not.toMatch(/(^|\s)(-X|--method)(\s|$)/);
	});
});
