// @vitest-environment node
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { GH_NOT_FOUND } from "./lib/gh-fake.ts";
import {
	CALL_LOG,
	installPickNextHarness,
	run,
} from "./lib/pick-next-testkit.ts";

installPickNextHarness();

describe("when the tracker misbehaves", () => {
	it("reads every issue's blockers in one batched call, no per-issue call (#2685)", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }, { number: 3 }],
			deps: { 3: [{ number: 1, state: "open" }] },
		});
		expect(r.order()).toEqual([1, 2]);
		const calls = fs.readFileSync(CALL_LOG(), "utf8");
		expect(calls).not.toMatch(/dependencies\/blocked_by/);
		expect(calls.match(/^api graphql /gm)).toHaveLength(1);
	});

	it("holds an issue out of the shortlist when its readiness stays unknown", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			failDeps: [2],
		});
		expect(r.status).toBe(0);
		expect(r.order()).toEqual([1]);
		expect(r.out).toMatch(/DEGRADED \(1\) — readiness unknown/);
		expect(r.out).toMatch(/#2\s/);
		expect(r.out).toContain(GH_NOT_FOUND.stderr.trim());
	});

	it("qualifies the headline on the same line when any issue is degraded (#93)", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }],
			failDeps: [2],
		});
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/TAKEABLE NOW: 1\s+\(1 unread, see DEGRADED\)/);
	});

	it("leaves the headline unqualified with nothing degraded (#93)", async () => {
		const r = await run({ issues: [{ number: 1 }] });
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/TAKEABLE NOW: 1\n/);
		expect(r.out).not.toContain("see DEGRADED");
	});

	it("collapses more than 3 degraded issues failing the same way into one line (#93)", async () => {
		const numbers = [11, 12, 13, 14];
		const r = await run({
			issues: [{ number: 1 }, ...numbers.map((number) => ({ number }))],
			failDeps: numbers,
		});
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/DEGRADED \(4\)/);
		expect(r.out).toContain(
			`4 failing the same way — ${GH_NOT_FOUND.stderr.trim()}`,
		);
		for (const n of numbers) expect(r.out).toContain(`#${n}`);
	});

	it("keeps individual blocks for 3 or fewer degraded issues sharing an error (#93)", async () => {
		const numbers = [21, 22, 23];
		const r = await run({
			issues: [{ number: 1 }, ...numbers.map((number) => ({ number }))],
			failDeps: numbers,
		});
		expect(r.status).toBe(0);
		expect(r.out).not.toMatch(/failing the same way/);
		for (const n of numbers) {
			expect(r.out).toMatch(new RegExp(`#${n}\\s+issue ${n}`));
		}
	});

	it("says reach is a lower bound when an issue is degraded", async () => {
		const r = await run({
			issues: [{ number: 1 }, { number: 2 }, { number: 3 }],
			deps: { 3: [{ number: 1, state: "open" }] },
			failDeps: [3],
		});
		expect(r.out).toMatch(/#1\s+0\s/);
		expect(r.out).toMatch(/every REACH above is a lower\s+bound/);
	});

	it("flags the lower bound in JSON too", async () => {
		const clean = await run({ issues: [{ number: 1 }] }, ["--json"]);
		expect(clean.json().reachIsLowerBound).toBe(false);
	});

	it("fails loudly when the issue list itself is unreachable, warning it is no empty frontier and printing no shortlist", async () => {
		const r = await run({ issues: [{ number: 1 }], failList: true });
		expect(r.status).toBe(1);
		expect(r.out).toMatch(/FAILED: could not list open issues/);
		expect(r.out).toMatch(/do not\s+read this as an empty frontier/);
		expect(r.out).not.toMatch(/TAKEABLE NOW/);
	});
});

describe("an issue list holding a row that is no issue", () => {
	it("fails loudly as broken, never as a shorter frontier", async () => {
		const r = await run({ issues: [{ number: 1 }], brokenListRow: true });
		expect(r.status).toBe(1);
		expect(r.out).toMatch(
			/FAILED: could not list open issues: GitHub listed an open issue that is not an issue/,
		);
		expect(r.out).toMatch(/do not\s+read this as an empty frontier/);
	});
});

describe("an empty issue list (#2565)", () => {
	it("re-reads it, then fails loudly where the repo counts open issues, printing the refusal whole", async () => {
		const r = await run({ issues: [], openCount: 5 });
		expect(r.status).toBe(1);
		expect(r.calls().filter((c) => /issues\?state=open/.test(c))).toHaveLength(
			2,
		);
		expect(r.out).toMatch(/GitHub counts 5 open on the repo/);
		expect(r.out).not.toMatch(/fault in the query/);
		expect(r.out).toMatch(/do not\s+read this as an empty frontier/);
	});
});
