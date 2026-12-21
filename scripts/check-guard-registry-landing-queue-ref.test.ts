// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildGateEnv,
	pushLine,
	staleOnTip,
	ZERO_SHA,
} from "./lib/guard-registry-landing-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { closeCodeOf } from "./lib/process-fixture.ts";

describe("scripts/landing-registry-gate.js judges a push to a queue ref on main's tree (#4458)", () => {
	it("refuses a push creating a queue ref whose tree expires a row fresh on origin/main's tip, naming main", () => {
		const { root, tip, sha } = staleOnTip();
		const r = pushLine(root, `HEAD ${sha} refs/heads/queue/wt-a ${ZERO_SHA}`);
		expect(r.status, r.stderr).toBe(2);
		expect(r.stderr).toContain("STALE-PROSE  scripts/guard-amend.sh");
		expect(r.stderr).toContain(
			`pre-push: refused — ${sha} expires guard-registry row(s) on main's tree at ${tip}`,
		);
	});

	it("keeps its refusal exit when its stderr reader closed before the report, as 'refuses a push creating a queue ref whose tree expires a row fresh on origin/main's tip, naming main' does with it open (#6812)", async () => {
		const { root, sha } = staleOnTip();
		const child = keptSpawn("fd").spawn(
			"node",
			[path.join(root, "scripts", "landing-registry-gate.js")],
			{
				cwd: root,
				stdio: ["pipe", "ignore", "pipe"],
				env: buildGateEnv(root),
			},
		);
		const status = closeCodeOf(child);
		child.stderr.destroy();
		child.stdin.end(`HEAD ${sha} refs/heads/queue/wt-a ${ZERO_SHA}\n`);
		expect(await status).toBe(2);
	});
	it("passes, printed, a queue push in a clone holding no origin/main", () => {
		const { root, sha } = staleOnTip({ main: false });
		const r = pushLine(root, `HEAD ${sha} refs/heads/queue/wt-a ${ZERO_SHA}`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toContain("holds no origin/main to judge queue/wt-a");
	});

	it.each([
		"refs/heads/lander/batch-0",
		"refs/heads/dropped/wt-a",
		"refs/heads/queue",
	])("leaves a push to %s unjudged", (ref) => {
		const { root, sha } = staleOnTip();
		const r = pushLine(root, `HEAD ${sha} ${ref} ${ZERO_SHA}`);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toBe("");
	});

	it("leaves a queue ref's deletion unjudged", () => {
		const { root, sha } = staleOnTip();
		const r = pushLine(
			root,
			`(delete) ${ZERO_SHA} refs/heads/queue/wt-a ${sha}`,
		);
		expect(r.status, r.stderr).toBe(0);
		expect(r.stderr).toBe("");
	});
});
