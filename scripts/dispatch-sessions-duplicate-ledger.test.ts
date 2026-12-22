// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dispatchFixture } from "./lib/dispatch-sessions-testkit.ts";

const fx = dispatchFixture();
const { stubClaude, runCore, ledger } = fx;

describe("the duplicate gate (mantahostels#1337)", () => {
	it("records nothing when claude refuses to start", async () => {
		stubClaude({ launchFails: true });
		const r = await runCore(["opus", "/implement 341"]);
		expect(fs.existsSync(ledger())).toBe(false);
		expect(r.stderr).toContain("not recorded as launched");
	});

	it("records the launch when claude starts", async () => {
		stubClaude({});
		await runCore(["opus", "/implement 341"]);
		expect(fs.readFileSync(ledger(), "utf8")).toContain("341");
	});

	it("records the job id claude --bg printed as the ledger's jobId", async () => {
		stubClaude({ jobId: "efbb4e5e" });
		await runCore(["opus", "/implement 341"]);
		const rec = JSON.parse(fs.readFileSync(ledger(), "utf8").trim());
		expect(rec.jobId).toBe("efbb4e5e");
	});

	it("records jobId: null where the launch printed nothing on its first line", async () => {
		stubClaude({ launch: "silent" });
		await runCore(["opus", "/implement 341"]);
		const rec = JSON.parse(fs.readFileSync(ledger(), "utf8").trim());
		expect(rec.jobId).toBeNull();
	});

	it("records each launch, so a later run can tell a plan from a launch", async () => {
		stubClaude({});
		await runCore(["haiku", "/implement 341", "opus", "/wayfinder 1114"]);
		const lines = fs
			.readFileSync(ledger(), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(lines.map((l) => l.issues)).toEqual([[341], [1114]]);
		expect(lines[0].model).toBe("claude-sonnet-5-6[1m]");
	});

	it("records why each launch went on its seat: its caller's own, else the loop's pick (#3732)", async () => {
		const reasons = () =>
			fs
				.readFileSync(ledger(), "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l).seatReason);
		stubClaude({});
		await runCore(["sonnet", "/implement 341"]);
		await runCore(["sonnet", "/implement 342"], {
			WFC_SEAT_REASON: "last typed on",
		});
		expect(reasons()).toEqual(["own seat", "last typed on"]);
	});

	it("leaves the loop's seat reason out of a launched session's environment (#3740)", async () => {
		const envLog = path.join(fx.dir, "launch-env");
		stubClaude({ envLog });
		await runCore(["sonnet", "/implement 342"], {
			WFC_SEAT_REASON: "last typed on",
		});
		const env = fs.readFileSync(envLog, "utf8");
		expect(env).toContain("WFC_CLAUDE_BIN=");
		expect(env).not.toContain("WFC_SEAT_REASON");
	});
});
