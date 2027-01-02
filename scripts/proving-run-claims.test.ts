// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Arena, installIssueStub } from "./proving-run-harness.ts";
import { GUARDS, guardExists } from "./proving-session-harness.ts";

const whenBuilt = (
	guard: string,
	name: string,
	body: () => void | Promise<void>,
) => it.skipIf(!guardExists(guard))(name, body);

const issueServer = installIssueStub();

let a: Arena;

beforeEach(() => {
	a = new Arena();
	a.write("docs/doc-map.md", "doc-map, v1\n");
	a.commitAll("init");
});

afterEach(() => {
	a.destroy();
});

describe("mantahostels#128 — two sessions appending to one issue body", () => {
	const mapBody = "## Decisions so far\n\n- #123 — the shared parser\n";

	it("before: a second writer erases the first, leaving no sign it happened", () => {
		a.issueStub(issueServer(), mapBody);
		const alicesBase = a.readIssueBodyText();
		const bobsBase = a.readIssueBodyText();
		a.writeIssueBody(`${alicesBase}- #128 — alice's entry\n`);
		a.writeIssueBody(`${bobsBase}- #131 — bob's entry\n`);

		expect(a.readIssueBodyText()).toContain("bob's entry");
		expect(a.readIssueBodyText()).not.toContain("alice's entry");
	});

	const race = (n: number, extra: string[] = []) =>
		Promise.all(
			Array.from({ length: n }, (_, i) =>
				a
					.session(`writer-${i}`)
					.issueBody(
						"append-section",
						"96",
						"--heading",
						"Decisions so far",
						"--text",
						`- #${140 + i} — entry ${i}`,
						...extra,
					),
			),
		);

	const survived = (n: number) => {
		const final = a.readIssueBodyText();
		for (let i = 0; i < n; i++) {
			expect(final).toContain(`entry ${i}`);
			expect(final.match(new RegExp(`entry ${i}\\b`, "g"))).toHaveLength(1);
		}
	};

	it("after: eight concurrent appends all survive, serialised by the local lock", async () => {
		a.issueStub(issueServer(), mapBody);
		const results = await race(8);
		expect(results.filter((r) => r.status !== 0)).toEqual([]);
		survived(8);
	}, 60_000);

	const rivalBody = `${mapBody}- #999 — the rival's entry\n`;
	const lockFree = (intrudeAfterCall: number) => {
		a.issueStub(issueServer(), mapBody, 0, {
			afterCall: intrudeAfterCall,
			body: rivalBody,
		});
		return a
			.session("writer")
			.issueBody(
				"append-section",
				"96",
				"--heading",
				"Decisions so far",
				"--text",
				"- #140 — entry 0",
			);
	};

	it("after: a write clobbered before the verify is repaired, losing neither entry", async () => {
		const r = await lockFree(2);
		expect(r.status).toBe(0);
		expect(a.readIssueBodyText()).toContain("entry 0");
		expect(a.readIssueBodyText()).toContain("rival's entry");
		expect(a.readIssueBodyText().match(/entry 0\b/g)).toHaveLength(1);
		expect(r.stdout).toMatch(/\(([2-9]|\d\d) writes\)/);
	}, 60_000);

	it("after: a write clobbered after the verify is lost, and reports success", async () => {
		const r = await lockFree(3);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/\(1 write\)/);
		expect(a.readIssueBodyText()).not.toContain("entry 0");
		expect(a.readIssueBodyText()).toContain("rival's entry");
	}, 60_000);

	it("after: concurrent lock-free writers never error or duplicate", async () => {
		a.issueStub(issueServer(), mapBody, 150);
		a.extraEnv.WFC_ISSUE_LOCK_WAIT_MS = "0";
		const results = await race(4, ["--attempts", "12"]);
		expect(results.filter((r) => r.status !== 0)).toEqual([]);
		const final = a.readIssueBodyText();
		expect(final).toContain("#123 — the shared parser");
		for (let i = 0; i < 4; i++) {
			expect(
				(final.match(new RegExp(`entry ${i}\\b`, "g")) ?? []).length,
			).toBeLessThanOrEqual(1);
		}
	}, 60_000);
});

describe("the claim primitive under real concurrency", () => {
	whenBuilt(
		GUARDS.fileClaim,
		"exactly one of many simultaneous claimants wins",
		async () => {
			const claimants = Array.from({ length: 8 }, (_, i) =>
				a.session(`racer-${i}`).live(),
			);
			const results = await Promise.all(
				claimants.map((s) =>
					s.runGuardAsync(GUARDS.fileClaim, s.writePayload("docs/doc-map.md")),
				),
			);
			expect(
				results.filter((r) => !r.stdout.includes("also held by session")),
			).toHaveLength(1);
		},
	);
});
