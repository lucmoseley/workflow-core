// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	CHECKER_ENV,
	ROOT,
	run,
	tempsPerCase,
} from "./lib/checker-new-faults-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

tempsPerCase();

describe("the profiles against the real checkers", () => {
	const envelope = (checker: string) => {
		const r = runInProcess(path.join(__dirname, checker), ["--json"], {
			cwd: ROOT,
			env: CHECKER_ENV,
		});
		expect(r.stdout, `${checker} printed no --json envelope`).toContain(
			'"outcome"',
		);
		return r.stdout;
	};

	it("read check-guard-test-isolation.js's envelope: a tree against itself is empty", () => {
		const live = envelope("check-guard-test-isolation.js");

		expect(run("guard-test-isolation", live, live).code).toBe(0);
	});

	it("read check-doc-map.js's envelope: a tree against itself is empty", () => {
		const live = envelope("check-doc-map.js");

		expect(run("doc-map", live, live).code).toBe(0);
	});

	it("read check-website-copy.js's envelope: a tree against itself is empty", () => {
		const live = envelope("check-website-copy.js");

		expect(run("website-copy", live, live).code).toBe(0);
	});
});
