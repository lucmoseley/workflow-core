// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	buildReadingPlan,
	ROUTE_BODIES,
} from "./lib/founder-act-reading-testkit.ts";
import { installJudgeFake, readJudgeCalls } from "./lib/gate-judge-fake.ts";
import { CLOSE, dir, run, stubGh } from "./lib/issue-labels-testkit.ts";

const judgeFake = installJudgeFake();
const FAULT_TAGS = new Set(
	ROUTE_BODIES.map((b) => b.verdict).filter((v) => v !== "pass"),
);
const ERRAND = `**Outside Claude Code:** pay the OTA invoice.${CLOSE}`;
const issuesOf = (...bodies: string[]) =>
	stubGh(
		bodies.map((body, i) => ({
			number: 246 + i,
			labels: ["takes:human"],
			body,
		})),
	);

describe("the sweep's verdict on a takes:human body", () => {
	it.each(ROUTE_BODIES)("$reason", async ({ body, verdict, reading }) => {
		const { env } = judgeFake.env(dir, buildReadingPlan(reading), dir);
		const r = await run([], issuesOf(body), env);
		expect(r.status).toBe(verdict === "pass" ? 0 : 1);
		for (const tag of FAULT_TAGS)
			if (tag === verdict) expect(r.out).toContain(`${tag}  #246`);
			else expect(r.out).not.toContain(tag);
		if (verdict !== "pass" && reading) expect(r.out).toContain(reading.why);
	});
});

describe("the sweep's reading of whose act a ticket names (#8431)", () => {
	const session = {
		reading: { whose: "session", surface: "none", why: "one command does it" },
	};

	it("reads a ticket once, and again only where its body changes", async () => {
		const { env, log } = judgeFake.env(dir, session, dir);
		await run([], issuesOf(ERRAND), env);
		const again = await run([], issuesOf(ERRAND), env);
		expect(again.out).toContain("SESSION-STEP");
		expect(readJudgeCalls(log)).toHaveLength(1);
		await run([], issuesOf(`${ERRAND} Soon.`), env);
		expect(readJudgeCalls(log)).toHaveLength(2);
	});

	it("names a ticket whose reading failed, and reads it on the next run", async () => {
		const failed = await run(
			[],
			issuesOf(ERRAND),
			judgeFake.env(dir, { exit: 1 }, dir).env,
		);
		expect(failed.status).toBe(0);
		expect(failed.out).toContain(
			"Unread: whose act #246 names (the judge exited 1)",
		);
		const next = await run(
			[],
			issuesOf(ERRAND),
			judgeFake.env(dir, session, dir).env,
		);
		expect(next.out).toContain("SESSION-STEP");
	});

	it("reads no other label's ticket", async () => {
		const { env, log } = judgeFake.env(dir, session, dir);
		await run([], stubGh([{ number: 246, body: ERRAND }]), env);
		expect(readJudgeCalls(log)).toEqual([]);
	});
});
