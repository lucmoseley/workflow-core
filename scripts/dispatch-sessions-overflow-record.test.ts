// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	readOverflowLookup,
	readRecentEntries,
} from "./lib/dispatch-ledger.js";
import {
	KEY_VAR,
	overflowFixture,
} from "./lib/dispatch-sessions-overflow-testkit.ts";
import { stubGhScript } from "./lib/gh-stub.ts";

const {
	fx,
	overflowEnv,
	stub,
	dispatch,
	storedRun,
	readHeadlessLaunches,
	readStoredJobIds,
	readBgLaunches,
} = overflowFixture();
const { buildBaseEnv } = fx;

describe("a plan seat on an overflow seat's dir (#3693)", () => {
	it("launches as a plan member where no key is named: no helper, no prefix", async () => {
		stub();
		const r = await fx.runCoreUnder(["/triage 341"], {
			cwd: fx.dir,
			env: buildBaseEnv({ ...overflowEnv(200), WFC_SEAT_KEY: "" }),
		});
		expect(r.code).toBe(0);
		expect(r.stdout).toContain("Allowance OK");
		expect(readBgLaunches()).toEqual(["--bg -- /triage 341"]);
	});

	it("launches a prompt opening with a dash as the prompt, never an option (#4820)", async () => {
		stub();
		const r = await fx.runCoreUnder(["--", "--resume /implement 341"], {
			cwd: fx.dir,
			env: buildBaseEnv({ ...overflowEnv(200), WFC_SEAT_KEY: "" }),
		});
		expect(r.code).toBe(0);
		expect(readBgLaunches()).toEqual(["--bg -- --resume /implement 341"]);
	});
});

describe("the launch record that marks a session overflow (#3694)", () => {
	const readLookup = () => readOverflowLookup([fx.dir]);

	it("records each member's key, its own allowance and its launch-time session id, and the reader answers by job id", async () => {
		stub({ headless: "hold" });
		await dispatch(2, { ...overflowEnv(25), WFC_PROC: "/proc" });
		const rows = readRecentEntries(fx.dir, 1).entries;
		const [first, second] = rows.map((e) => String(e.jobId));
		const buildRow = (jobId: string, allowanceUsd: number) => ({
			kind: "overflow",
			keyVar: KEY_VAR,
			jobId,
			sessionId: storedRun(jobId)?.sessionId,
			allowanceUsd,
		});
		expect(readStoredJobIds()).toEqual([first, second].sort());
		expect(rows).toMatchObject([buildRow(first, 25), buildRow(second, 15)]);
		expect((rows[0] as { sessionId?: string })?.sessionId).toMatch(
			/^[0-9a-f-]{36}$/,
		);
		expect(readLookup()({ jobId: first })).toMatchObject({ keyVar: KEY_VAR });
	});

	it("leaves a plan launch's row as it was, and reads it as no overflow session", async () => {
		stub();
		const r = await fx.runCoreUnder(["/implement 341"], {
			cwd: fx.dir,
			env: buildBaseEnv({ ...overflowEnv(200), WFC_SEAT_KEY: "" }),
		});
		expect(r.code).toBe(0);
		const [entry] = readRecentEntries(fx.dir, 1).entries;
		expect(Object.keys(entry ?? {}).sort()).toEqual(
			["ts", "issues", "prompt", "session", "jobId", "seatReason"].sort(),
		);
		expect(readLookup()({ jobId: entry?.jobId, sessionId: "any" })).toBeNull();
	});
});

describe("a copy-draft ticket's overflow launch (#8723)", () => {
	it("runs on the overflow model, not the build row's", async () => {
		stub();
		const { env } = stubGhScript(
			fx.dir,
			`#!/bin/sh\ncase "$3" in 341) echo '{"labels":[{"name":"copy-draft"}]}';; *) echo '{"labels":[]}';; esac\n`,
		);

		await dispatch(2, { ...overflowEnv(100), ...env });

		const calls = await readHeadlessLaunches(2);
		const { entries } = readRecentEntries(fx.dir, 1);
		const modelOf = (prompt: string) => {
			const jobId = String(entries.find((e) => e.prompt === prompt)?.jobId);
			const sessionId = storedRun(jobId)?.sessionId;
			return calls.find((c) => c.flags["--session-id"] === sessionId)?.flags[
				"--model"
			];
		};
		expect(modelOf("/implement 341")).toContain("opus");
		expect(modelOf("/implement 353")).toContain("sonnet");
	});
});
