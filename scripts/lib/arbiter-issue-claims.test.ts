// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { assert, describe, expect, it } from "vitest";
import {
	finished,
	freshSandbox,
	issueClaims,
	live,
	store,
} from "./arbiter-testkit.ts";
import { AS_ROOT } from "./as-root-testkit.ts";

const sb = freshSandbox();

describe("issue claims — which session is working which issue (mantahostels#645)", () => {
	const buildSession = (id: string) => ({ sessionId: id });
	const claimFile = (issue: number, id: string) =>
		path.join(store.paths.issueClaimsDir(), `${issue}-${id}.json`);
	const old = "2026-08-01T00:00:00.000Z";

	it("records a claim keyed by issue and session", () => {
		expect(store.claimIssue(645, buildSession("alice")).status).toBe("claimed");
		expect(
			JSON.parse(fs.readFileSync(claimFile(645, "alice"), "utf8")),
		).toEqual({
			issue: 645,
			sessionId: "alice",
			claimedAt: expect.any(String),
		});
	});

	it("keeps both records when two sessions claim one issue", () => {
		store.claimIssue(645, buildSession("alice"));
		store.claimIssue(645, buildSession("bob"));
		expect(
			issueClaims.readIssueClaims(645).map((e) => e.record.sessionId),
		).toEqual(expect.arrayContaining(["alice", "bob"]));
	});

	it("re-claiming keeps one record, still stamped when the session first took it", () => {
		store.claimIssue(645, buildSession("alice"));
		const f = claimFile(645, "alice");
		const first = { ...JSON.parse(fs.readFileSync(f, "utf8")), claimedAt: old };
		fs.writeFileSync(f, JSON.stringify(first));

		store.claimIssue(645, buildSession("alice"));
		const after = issueClaims.readIssueClaims(645);
		expect(after).toHaveLength(1);
		expect(after[0].record.claimedAt).toBe(old);
	});

	it("does not confuse mantahostels#64 with mantahostels#645, which shares its digits", () => {
		store.claimIssue(645, buildSession("alice"));
		expect(issueClaims.readIssueClaims(64)).toEqual([]);
	});

	it("records nothing for a session with no id, leaving the issue selectable", () => {
		expect(store.claimIssue(645, { sessionId: null }).status).toBe(
			"unidentified",
		);
		expect(store.listIssueClaims()).toEqual({ claims: [], why: null });
	});

	it("says why a corrupt record was dropped, rather than a silently short list (mantahostels#1186)", () => {
		store.claimIssue(645, buildSession("alice"));
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		fs.writeFileSync(
			path.join(store.paths.issueClaimsDir(), "bogus.json"),
			"not json",
		);
		const listed = store.listIssueClaims();
		assert(listed);
		const { claims, why } = listed;
		expect(claims.map((c) => c.sessionId)).toEqual(["alice"]);
		expect(why).toMatch(/1 issue-claim record could not be read/);
	});

	const misshapen = [
		{ issue: "645", sessionId: "bob", claimedAt: old },
		{ issue: 645, sessionId: 7, claimedAt: old },
		{ issue: 645, claimedAt: old },
		{ issue: 645, sessionId: "bob" },
		[],
	];

	it("drops a record that parses but is no issue claim, as it drops one that does not parse (#5605)", () => {
		store.claimIssue(645, buildSession("alice"));
		for (const [i, body] of misshapen.entries())
			fs.writeFileSync(
				path.join(store.paths.issueClaimsDir(), `645-odd${i}.json`),
				JSON.stringify(body),
			);
		const listed = store.listIssueClaims();
		assert(listed);
		expect(listed.claims.map((c) => c.sessionId)).toEqual(["alice"]);
		expect(listed.why).toMatch(
			new RegExp(`${misshapen.length} issue-claim records could not be read`),
		);
		expect(
			issueClaims.readIssueClaims(645).map((e) => e.record.sessionId),
		).toEqual(["alice"]);
	});

	for (const [kind, body] of [
		["does not parse", "not json"],
		["parses but is no issue claim (#5605)", JSON.stringify(misshapen[0])],
	])
		it(`refuses an exclusive claim on doubt where a held record ${kind}`, () => {
			fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
			const f = claimFile(645, "bob");
			fs.writeFileSync(f, body);
			const r = issueClaims.claimIssueExclusive(
				645,
				buildSession("alice"),
				{ ids: new Set(["alice"]) },
				Date.now(),
			);
			expect(r).toEqual({
				status: "unreadable",
				why: `the issue-claim record ${f} could not be read`,
			});
		});

	it("re-stamps a re-claim whose own record parses but is no issue claim, where a well-formed one keeps its stamp (#5605)", () => {
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		const f = claimFile(645, "alice");
		fs.writeFileSync(
			f,
			JSON.stringify({ issue: 645, sessionId: "alice", claimedAt: 7 }),
		);
		store.claimIssue(645, buildSession("alice"));
		expect(JSON.parse(fs.readFileSync(f, "utf8")).claimedAt).toEqual(
			expect.any(String),
		);
	});

	it("refuses an argument that is not an issue number", () => {
		for (const bad of ["", "abc", "-3", "0", "1.5"])
			expect(store.claimIssue(bad, buildSession("alice")).status).toBe(
				"invalid",
			);
	});

	it("releases this session's own record and leaves another's standing", () => {
		store.claimIssue(645, buildSession("alice"));
		store.claimIssue(645, buildSession("bob"));
		expect(store.releaseIssue(645, buildSession("alice")).status).toBe(
			"released",
		);
		expect(
			issueClaims.readIssueClaims(645).map((e) => e.record.sessionId),
		).toEqual(["bob"]);
	});

	it("reports nothing to release rather than failing", () => {
		expect(store.releaseIssue(645, buildSession("alice")).status).toBe("none");
	});

	describe("heldIssues — the reading pick-next.js does", () => {
		it("holds a claim whose session the oracle lists as live", () => {
			store.claimIssue(645, buildSession("alice"));
			const { held, why } = store.heldIssues({ ids: new Set(["alice"]) });
			expect([...held.keys()]).toEqual([645]);
			expect(why).toBeNull();
		});

		it("names the session that recorded the claim, not just the issue", () => {
			store.claimIssue(645, buildSession("alice"));
			const { held } = store.heldIssues({ ids: new Set(["alice"]) });
			expect(held.get(645)).toBe("alice");
		});

		it("gives one answer where two sessions hold the same issue", () => {
			store.claimIssue(645, buildSession("alice"));
			store.claimIssue(645, buildSession("bob"));
			const ids = new Set(["alice", "bob"]);
			const first = store.heldIssues({ ids }).held.get(645);
			expect(["alice", "bob"]).toContain(first);
			expect(store.heldIssues({ ids }).held.get(645)).toBe(first);
		});

		it("drops a claim whose session is not listed", () => {
			store.claimIssue(645, buildSession("alice"));
			const { held } = store.heldIssues({ ids: new Set(["bob"]) });
			expect([...held.keys()]).toEqual([]);
		});

		it("drops a claim whose session is listed but terminal (#619)", () => {
			store.claimIssue(645, buildSession("alice"));
			const { held } = store.heldIssues({
				ids: new Set(["alice"]),
				terminal: new Set(["alice"]),
			});
			expect([...held.keys()]).toEqual([]);
		});

		it("keeps every claim where the oracle would not answer", () => {
			store.claimIssue(645, buildSession("alice"));
			const r = store.heldIssues({ why: "the daemon would not run" });
			expect([...r.held.keys()]).toEqual([645]);
			expect(r.kept).toBe(true);
			expect(r.why).toBe("the daemon would not run");
		});

		it("says why even where the caller passed no answer at all", () => {
			store.claimIssue(645, buildSession("alice"));
			const r = store.heldIssues(undefined);
			expect([...r.held.keys()]).toEqual([645]);
			expect(r.why).toMatch(/liveness/);
		});

		it("refuses on doubt, not keeps, where a claim record is corrupt (mantahostels#1186)", () => {
			store.claimIssue(645, buildSession("alice"));
			fs.writeFileSync(
				path.join(store.paths.issueClaimsDir(), "bogus.json"),
				"not json",
			);
			const r = store.heldIssues({ ids: new Set(["alice"]) });
			expect(r.kept).toBe(false);
			expect(r.why).toMatch(/1 issue-claim record could not be read/);
		});

		it("holds nothing, and says so, on a store it cannot read", () => {
			if (AS_ROOT) return;
			fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
			fs.chmodSync(store.paths.issueClaimsDir(), 0o000);
			try {
				const r = store.heldIssues({ ids: new Set(["alice"]) });
				expect([...r.held.keys()]).toEqual([]);
				expect(r.kept).toBe(false);
				expect(r.why).toMatch(/issue-claim store/);
			} finally {
				fs.chmodSync(store.paths.issueClaimsDir(), 0o755);
			}
		});
	});

	describe("pruneIssueClaims", () => {
		const age = (issue: number, id: string, ms: number) => {
			const f = claimFile(issue, id);
			const t = (Date.now() - ms) / 1000;
			fs.utimesSync(f, t, t);
		};

		const agents = (...ids: string[]) => {
			const fn = () => {
				fn.calls++;
				return { ids: new Set(ids) };
			};
			fn.calls = 0;
			return fn;
		};
		const blind = (why: string) => () => ({ why });

		it("sweeps a finished session's week-old claim", () => {
			finished(sb, "bob");
			store.claimIssue(645, buildSession("bob"));
			age(645, "bob", 8 * 24 * 60 * 60 * 1000);
			issueClaims.pruneIssueClaims(agents());
			expect(fs.existsSync(claimFile(645, "bob"))).toBe(false);
		});

		it("spares a live session's claim, whatever its age", () => {
			live(sb, "alice");
			store.claimIssue(645, buildSession("alice"));
			age(645, "alice", 30 * 24 * 60 * 60 * 1000);
			issueClaims.pruneIssueClaims(agents());
			expect(fs.existsSync(claimFile(645, "alice"))).toBe(true);
		});

		it("spares a claim the agents oracle calls live though the registry does not", () => {
			finished(sb, "bob");
			store.claimIssue(645, buildSession("bob"));
			age(645, "bob", 8 * 24 * 60 * 60 * 1000);
			issueClaims.pruneIssueClaims(agents("bob"));
			expect(fs.existsSync(claimFile(645, "bob"))).toBe(true);
		});

		it("sweeps nothing when the agents oracle will not answer", () => {
			finished(sb, "bob");
			store.claimIssue(645, buildSession("bob"));
			age(645, "bob", 8 * 24 * 60 * 60 * 1000);
			issueClaims.pruneIssueClaims(blind("the daemon would not run"));
			expect(fs.existsSync(claimFile(645, "bob"))).toBe(true);
			expect(fs.readFileSync(sb.errorLog(), "utf8")).toContain(
				"the daemon would not run",
			);
		});

		it("sweeps nothing when the oracle is undefined", () => {
			finished(sb, "bob");
			store.claimIssue(645, buildSession("bob"));
			age(645, "bob", 8 * 24 * 60 * 60 * 1000);
			issueClaims.pruneIssueClaims(undefined);
			expect(fs.existsSync(claimFile(645, "bob"))).toBe(true);
		});

		it("does not call the oracle when nothing is old enough to sweep", () => {
			finished(sb, "bob");
			store.claimIssue(645, buildSession("bob"));
			const oracle = agents();
			issueClaims.pruneIssueClaims(oracle);
			expect(oracle.calls).toBe(0);
			expect(fs.existsSync(claimFile(645, "bob"))).toBe(true);
		});

		it("does not call the oracle when the only aged claim is a live session's", () => {
			live(sb, "alice");
			store.claimIssue(645, buildSession("alice"));
			age(645, "alice", 30 * 24 * 60 * 60 * 1000);
			const oracle = agents();
			issueClaims.pruneIssueClaims(oracle);
			expect(oracle.calls).toBe(0);
			expect(fs.existsSync(claimFile(645, "alice"))).toBe(true);
		});
	});
});
