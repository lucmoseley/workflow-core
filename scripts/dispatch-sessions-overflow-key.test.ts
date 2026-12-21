// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { holderAlive } from "./lib/arbiter-proc.js";
import { record } from "./lib/dispatch-ledger.js";
import {
	KEY_VAR,
	overflowFixture,
} from "./lib/dispatch-sessions-overflow-testkit.ts";
import { readStoredRuns } from "./lib/headless-runs.js";

const {
	fx,
	seat,
	label,
	secrets,
	overflowEnv,
	stub,
	dispatch,
	throughLoop,
	readFixtureStore,
	writeConsoleReading,
	readHeadlessLaunches,
	readAnyLaunches,
} = overflowFixture();

describe("an overflow seat (#2610)", () => {
	it("refuses a key Anthropic refused for credit, naming the cycle it is exhausted until", () => {
		stub();
		const env = overflowEnv(200);
		const sessionId = "0badc0de-0000-4000-8000-000000000000";
		record({
			issues: [],
			model: "opus",
			prompt: "/implement 1",
			root: fx.dir,
			jobId: "0badc0de",
			overflow: { keyVar: KEY_VAR, allowanceUsd: 200, sessionId },
		});
		const projects = path.join(seat(), "projects", "-fixture");
		fs.mkdirSync(projects, { recursive: true });
		fs.writeFileSync(
			path.join(projects, `${sessionId}.jsonl`),
			`${JSON.stringify({ type: "assistant", isApiErrorMessage: true, error: "billing_error", message: { model: "<synthetic>", content: [{ type: "text", text: "Credit balance is too low" }] } })}\n`,
		);
		const r = throughLoop(1, env);
		expect(r.failed).toBe("exit 3");
		expect(r.refused[0]?.reason).toMatch(
			new RegExp(
				`^REFUSED: overflow seat ${label()}: its key is exhausted until \\d{4}-\\d{2}-\\d{2}`,
			),
		);
		expect(r.out).toMatch(/the budget resets at \d{4}-\d{2}-\d{2}\./);
		expect(readAnyLaunches()).toEqual([]);
	});

	it("refuses a key Anthropic refused for credit, naming a newer Console reading where the key has one, not a cycle", () => {
		stub();
		const env = overflowEnv(200);
		const sessionId = "0badc0de-0000-4000-8000-000000000000";
		record({
			issues: [],
			model: "opus",
			prompt: "/implement 1",
			root: fx.dir,
			jobId: "0badc0de",
			overflow: { keyVar: KEY_VAR, allowanceUsd: 200, sessionId },
		});
		const projects = path.join(seat(), "projects", "-fixture");
		fs.mkdirSync(projects, { recursive: true });
		fs.writeFileSync(
			path.join(projects, `${sessionId}.jsonl`),
			`${JSON.stringify({ type: "assistant", isApiErrorMessage: true, error: "billing_error", message: { model: "<synthetic>", content: [{ type: "text", text: "Credit balance is too low" }] } })}\n`,
		);
		writeConsoleReading(150, Date.now() - 3_600_000);
		const r = throughLoop(1, env);
		expect(r.failed).toBe("exit 3");
		expect(r.refused[0]?.reason).toMatch(
			new RegExp(
				`^REFUSED: overflow seat ${label()}: its key is exhausted until a newer Console reading,`,
			),
		);
		expect(r.out).toContain("the budget resets at a newer Console reading.");
		expect(readAnyLaunches()).toEqual([]);
	});

	it("refuses the set where the key is missing from the secrets file, naming the variable", () => {
		stub();
		const r = throughLoop(1, overflowEnv(200, { key: false }));
		expect(r.failed).toBe("exit 1");
		expect(r.out).toContain(
			`REFUSED: overflow seat ${label()}: ${KEY_VAR} is not set in ${secrets()}`,
		);
		expect(r.launched).toEqual([]);
		expect(readAnyLaunches()).toEqual([]);
	});

	it("refuses a launch the guard finds would bill elsewhere", async () => {
		stub();
		const r = await dispatch(1, {
			...overflowEnv(200),
			ANTHROPIC_BASE_URL: "https://elsewhere.example",
		});
		expect(r.failed).toBe("exit 1");
		expect(r.out).toContain("ANTHROPIC_BASE_URL is set");
		expect(readAnyLaunches()).toEqual([]);
	});
});

describe("the teardown (#5014)", () => {
	let held: ReturnType<typeof readStoredRuns> = [];

	it("leaves a case's held runs running when it returns", async () => {
		stub({ headless: "hold" });
		await dispatch(2, { ...overflowEnv(25), WFC_PROC: "/proc" });
		expect(await readHeadlessLaunches(2)).toHaveLength(2);
		readFixtureStore();
		held = readStoredRuns();
		expect(held.filter(holderAlive)).toHaveLength(2);
	});

	it("has ended them by the next case, so none was left writing into the fixture it removed", () => {
		expect(held).toHaveLength(2);
		expect(held.filter(holderAlive)).toEqual([]);
	});
});
