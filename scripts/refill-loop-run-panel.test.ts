// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	at,
	readLines,
	readLoopState,
	refillSandbox,
	repo,
	runTicks,
	seat,
	settled,
	stub,
} from "./lib/refill-loop-run-testkit.ts";
import { OUTCOME_PREFIX } from "./lib/usage-probe.js";
import { buildUsageCache, buildUsageText } from "./lib/usage-probe-fake.ts";

refillSandbox();

describe("the panel's read on the real tick (#4060)", () => {
	const dayMs = 24 * 3_600_000;
	const behindCache = () => path.join(at("behind"), ".claude.json");
	const stubProbe = (outcome: string, status: number, text = "") =>
		stub(
			"usage-probe.js",
			`require("node:fs").appendFileSync(${JSON.stringify(at("probes"))}, process.argv[3] + "\\n");
process.stdout.write(${JSON.stringify(text)});
process.stderr.write("${OUTCOME_PREFIX}${outcome}\\n");
process.exitCode = ${status};\n`,
		);
	const writeSeats = () => {
		fs.mkdirSync(at("behind"), { recursive: true });
		const now = Date.now();
		fs.writeFileSync(
			behindCache(),
			JSON.stringify(
				buildUsageCache({ week: 100 }, now - 6 * dayMs, {
					resetsAt: { week: new Date(now - dayMs).toISOString() },
				}),
			),
		);
		fs.writeFileSync(
			at(".refill-loop-control.json"),
			JSON.stringify({
				runFrom: now,
				stopRequested: false,
				seats: [seat, at("behind")],
				scope: { mode: "normal", repos: [repo], goal: null },
			}),
		);
	};
	const nextTick = async () => {
		const r = await settled(runTicks(1, 0), "run");
		expect(r.status).toBe(0);
		return r;
	};

	it("keeps a failed probe's last figure and does not retry it on the next tick", async () => {
		stubProbe("failed (the seat is not logged in)", 1);
		writeSeats();
		const figure = fs.readFileSync(behindCache(), "utf8");
		const failed = await nextTick();
		expect(fs.readFileSync(behindCache(), "utf8")).toBe(figure);
		expect(failed.stdout).toContain(`/usage on ${at("behind")}:`);
		expect(readLines(at("probes"))).toEqual([at("behind")]);
		const state = readLoopState();
		expect(state.seatTriedAt[at("behind")]).toEqual(expect.any(Number));
		writeSeats();
		fs.writeFileSync(behindCache(), figure);
		fs.writeFileSync(at(".refill-loop-state.json"), JSON.stringify(state));
		await nextTick();
		expect(readLines(at("probes"))).toEqual([at("behind")]);
	});

	it("reads once more a probe that printed its week but left the cache's stamp unmoved, then keeps the daily limit (#4075)", async () => {
		stubProbe("finished", 0, buildUsageText({ week: 40 }));
		writeSeats();
		const started = Date.now();
		const first = await nextTick();
		expect(first.stdout).toContain(`${at("behind")}: finished (stamp unmoved)`);
		await nextTick();
		await nextTick();
		expect(readLines(at("probes"))).toEqual([at("behind"), at("behind")]);
		expect(readLoopState().seatTriedAt[at("behind")]).toBeGreaterThan(started);
	});
});
