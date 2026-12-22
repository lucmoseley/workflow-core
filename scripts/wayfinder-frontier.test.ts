// @vitest-environment node
// full-sweep-only: #5528

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readListedClaims, store } from "./lib/arbiter-testkit.ts";
import { AS_ROOT } from "./lib/as-root-testkit.ts";
import {
	asAlice,
	claimBy,
	emptyRepo,
	fakeClaude,
	linkedWorktree,
	sb,
} from "./lib/wayfinder-frontier-testkit.ts";

describe("wayfinder-frontier — the issues the frontier query may drop (mantahostels#702)", () => {
	it("names an issue a live session holds a claim on", async () => {
		claimBy("alice", "702");
		fakeClaude(["alice"]);
		const r = await asAlice();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^#702\talice\tsince /m);
	});

	it("omits the claim of a session the oracle does not list, so that issue reaches the frontier", async () => {
		claimBy("bob", "633");
		fakeClaude(["alice"]);
		const r = await asAlice();
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("No issues are claimed by a live session.\n");
	});

	it("omits the claim of a session the oracle lists as stopped (#619)", async () => {
		claimBy("bob", "633");
		fakeClaude([
			"alice",
			{ sessionId: "bob", kind: "background", state: "stopped" },
		]);
		const r = await asAlice();
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("No issues are claimed by a live session.\n");
	});

	it("drops only the dead session's claim, keeping the live one beside it", async () => {
		claimBy("alice", "702");
		claimBy("bob", "633");
		fakeClaude(["alice"]);
		const r = await asAlice();
		expect(r.stdout).toMatch(/#702\talice/);
		expect(r.stdout).not.toMatch(/#633\tbob/);
	});

	it("keeps every claim when the oracle cannot be read, and says so", async () => {
		claimBy("bob", "633");
		fakeClaude([], 1);
		const r = await asAlice();
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^#633\tbob\tsince /m);
		expect(r.stderr).toMatch(/agents --json/);
		expect(r.stderr).toMatch(/may in fact be free/);
	});

	it("keeps every claim when the oracle omits the calling session (mantahostels#437)", async () => {
		claimBy("bob", "633");
		fakeClaude(["carol"]);
		const r = await asAlice();
		expect(r.stdout).toMatch(/^#633\tbob\tsince /m);
		expect(r.stderr).toMatch(/every claim below stands/);
	});

	it("never reports an empty exclusion set for a store it could not read (mantahostels#174)", async () => {
		if (AS_ROOT) return;
		fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
		fs.chmodSync(store.paths.issueClaimsDir(), 0o000);
		try {
			const r = await asAlice();
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(/unknown — not nothing/);
			expect(r.stdout).not.toMatch(/No issues are claimed/);
		} finally {
			fs.chmodSync(store.paths.issueClaimsDir(), 0o755);
		}
	});

	it("says plainly that nothing is claimed when nothing is", async () => {
		fakeClaude(["alice"]);
		const r = await asAlice();
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("No issues are claimed by a live session.\n");
	});

	it("refuses rather than offering a short frontier on a corrupt claim record (mantahostels#1186)", async () => {
		claimBy("bob", "633");
		fs.writeFileSync(
			path.join(store.paths.issueClaimsDir(), "bogus.json"),
			"not json",
		);
		fakeClaude(["alice", "bob"]);
		const r = await asAlice();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/could not be read and .* dropped/);
		expect(r.stdout).toBe("");
	});

	it("orders the live claims by issue number", async () => {
		claimBy("alice", "702");
		claimBy("carol", "97");
		claimBy("dave", "645");
		fakeClaude(["alice", "carol", "dave"]);
		const numbers = (await asAlice()).stdout
			.trim()
			.split("\n")
			.map((l) => Number(l.split("\t")[0].slice(1)));
		expect(numbers).toEqual([97, 645, 702]);
	});

	it("keeps every claim when the oracle lists nobody at all", async () => {
		claimBy("bob", "633");
		fakeClaude([]);
		const r = await asAlice();
		expect(r.stdout).toMatch(/^#633\tbob\tsince /m);
		expect(r.stderr).toMatch(/every claim below stands/);
	});

	describe("--numbers, the form the frontier query's shell step consumes", () => {
		it("prints bare issue numbers, one per line, and nothing else", async () => {
			claimBy("alice", "702");
			claimBy("carol", "97");
			fakeClaude(["alice", "carol"]);
			const r = await asAlice(["--numbers"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("97\n702\n");
		});

		it("prints nothing at all when nothing is claimed", async () => {
			fakeClaude(["alice"]);
			const r = await asAlice(["--numbers"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toBe("");
		});

		it("still exits non-zero on an unreadable store, printing no numbers", async () => {
			if (AS_ROOT) return;
			fs.mkdirSync(store.paths.issueClaimsDir(), { recursive: true });
			fs.chmodSync(store.paths.issueClaimsDir(), 0o000);
			try {
				const r = await asAlice(["--numbers"]);
				expect(r.status).toBe(1);
				expect(r.stdout).toBe("");
			} finally {
				fs.chmodSync(store.paths.issueClaimsDir(), 0o755);
			}
		});
	});

	it("raises no wrong-store warning from a linked worktree of the store's repository — the pair of the different-repository announcement below (#6100)", async () => {
		claimBy("bob", "702");
		fakeClaude(["alice", "bob"]);
		const r = await asAlice([], linkedWorktree());
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/^#702\tbob\tsince /m);
		expect(r.stderr).not.toMatch(/belongs to/);
	});

	it("announces a claim store belonging to a different repository (mantahostels#703's shape)", async () => {
		const other = emptyRepo.instantiate(path.join(sb.dir, "elsewhere"));
		fakeClaude(["alice"]);
		const r = await asAlice([], other);
		expect(r.stderr).toMatch(/not your repository's main checkout/);
		expect(r.stderr).toMatch(/not that nothing is claimed/);
	});

	it("writes no claim of its own, and disturbs none that exist", async () => {
		claimBy("bob", "610");
		const before = JSON.stringify(store.listIssueClaims());
		fakeClaude(["alice"]);
		await asAlice();
		expect(JSON.stringify(store.listIssueClaims())).toBe(before);
		expect(readListedClaims().map((c) => c.sessionId)).not.toContain("alice");
	});

	it("refuses an unrecognised argument rather than printing the human format", async () => {
		fakeClaude(["alice"]);
		claimBy("bob", "610");
		const r = await asAlice(["--number"]);
		expect(r.status).toBe(2);
		expect(r.stdout).toBe("");
		expect(r.stderr).toMatch(/unknown flag: --number/);
		expect(r.stderr).toMatch(/usage:/);
	});

	it("prints each claimed issue once, however many sessions claimed it", async () => {
		claimBy("bob", "610");
		claimBy("carol", "610");
		fakeClaude(["alice", "bob", "carol"]);
		expect((await asAlice(["--numbers"])).stdout).toBe("610\n");
	});

	it("--numbers keeps every claim when the oracle cannot be read, and says so", async () => {
		claimBy("bob", "610");
		fakeClaude([], 1);
		const r = await asAlice(["--numbers"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("610\n");
		expect(r.stderr).toMatch(/every claim below stands/);
	});
});
