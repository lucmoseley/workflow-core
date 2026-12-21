// @vitest-environment node

import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
	CHECKER_ENV,
	ROOT,
	run,
	tempsPerCase,
} from "./lib/checker-new-faults-testkit.ts";
import { OVER_POOL } from "./lib/context-budget-tags.js";
import { runInProcess } from "./lib/run-in-process.js";

tempsPerCase();

describe("the profiles against the real checkers", () => {
	let raw = "";

	beforeAll(() => {
		raw = runInProcess(
			path.join(__dirname, "check-context-budget.js"),
			["--json"],
			{
				cwd: ROOT,
				env: CHECKER_ENV,
			},
		).stdout;
	});

	const envelope = () => {
		expect(raw, "check-context-budget.js printed no --json envelope").toContain(
			'"outcome"',
		);
		return raw;
	};

	it("read check-context-budget.js's envelope: a tree against itself is empty", () => {
		const live = envelope();

		expect(run("context-budget", live, live).code).toBe(0);
	});

	it("reads a grown pool total off the real envelope as a new fault", () => {
		const live = JSON.parse(envelope());
		const buildAt = (total: number) => ({
			...live,
			findings: [
				{
					severity: "WARN",
					tag: OVER_POOL,
					message: `always-loaded pool is ${total} B, over the cap`,
					surface: "pool",
					total,
				},
			],
		});

		expect(run("context-budget", buildAt(60_000), buildAt(59_000)).code).toBe(
			1,
		);
		expect(run("context-budget", buildAt(59_000), buildAt(60_000)).code).toBe(
			0,
		);
	});
});
