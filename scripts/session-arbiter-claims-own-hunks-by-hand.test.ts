// @vitest-environment node
// #7725

import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildArbiterCli,
	core,
	freshSandbox,
	store,
} from "./lib/arbiter-testkit.ts";
import { buildOwnHunks } from "./lib/session-arbiter-claims-testkit.ts";

const sb = freshSandbox();
const { cli, inRepo } = buildArbiterCli(sb);

describe("releasing once the holder's own hunks have landed (#2148)", () => {
	const {
		notes,
		seed,
		theirs,
		both,
		herHunkOnly,
		git,
		held,
		aliceWrites,
		commitOnly,
		release,
		reset,
	} = buildOwnHunks(sb);

	beforeEach(reset);

	it("releases by hand on the same proof, saying the dirt left behind is not its own", () => {
		aliceWrites(both);
		commitOnly(herHunkOnly);

		const r = release();

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`Released ${notes}.`);
		expect(r.stdout).toContain("other sessions'");
		expect(held()).toBe(false);
	});

	it("refuses a hand release while a hunk of its own is uncommitted, even under --not-mine", () => {
		aliceWrites(both);

		for (const r of [release(), release("--not-mine")]) {
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"still holds an uncommitted change of this session's own",
			);
			expect(r.stderr).not.toContain("--not-mine");
		}
		expect(held()).toBe(true);
	});

	it("counts a hunk staged but never committed as the holder's own, though the disk no longer shows it", () => {
		aliceWrites(both.replace("five", "FIVE"));
		git("add", "--", notes);
		aliceWrites(both);
		commitOnly(herHunkOnly);
		fs.writeFileSync(inRepo(notes), herHunkOnly.replace("five", "FIVE"));
		git("add", "--", notes);
		fs.writeFileSync(inRepo(notes), both);

		expect(release().status).toBe(1);
		expect(held()).toBe(true);
	});

	it("counts a write no hook re-pinned as the holder's own, and keeps the claim without offering --not-mine", () => {
		aliceWrites(both);
		commitOnly(herHunkOnly);
		fs.writeFileSync(inRepo(notes), both.replace("five", "FIVE"));

		const r = release("--not-mine");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("an uncommitted change of this session's own");
		expect(held()).toBe(true);
	});

	it("names `release --not-mine` where it cannot prove whose the dirt is — a hunk abutting a neighbour's, the known gap — and that releases", () => {
		aliceWrites(theirs.replace("two", "TWO"));
		commitOnly(seed.replace("two", "TWO"));

		const kept = cli(["release-committed", notes], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		const refused = release();

		expect(kept.stdout).toContain(`Kept ${notes}`);
		expect(kept.stdout).toContain(`release --not-mine ${notes}`);
		expect(refused.status).toBe(1);
		expect(refused.stderr).toContain(`release --not-mine ${notes}`);
		expect(held()).toBe(true);

		const r = release("--not-mine");

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("on this session's word (--not-mine)");
		expect(held()).toBe(false);
	});

	it("logs each keep with its verdict, own, session and commit, and nothing for a release (#3746)", () => {
		aliceWrites(theirs.replace("two", "TWO"));
		commitOnly(seed.replace("two", "TWO"));
		const sha = git("rev-parse", "HEAD").trim();

		const kept = cli(["release-committed", "--commit", sha, notes], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});
		expect(kept.stdout).toContain(`Kept ${notes}`);

		const log = store.paths.keptClaimsLog();
		const rows = () =>
			fs
				.readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l));
		expect(rows()).toEqual([
			{
				at: expect.any(String),
				path: notes,
				verdict: "dirty",
				own: "unproven",
				session: "alice",
				commit: sha,
			},
		]);

		cli(["release-committed", notes], { CLAUDE_CODE_SESSION_ID: "alice" });
		expect(rows()[1]).toMatchObject({ path: notes, commit: null });
		release("--not-mine");
		cli(["release-committed", notes], { CLAUDE_CODE_SESSION_ID: "alice" });
		expect(rows()).toHaveLength(2);
	});

	it("still finds a clean pending hunk where another hunk conflicts", () => {
		aliceWrites(theirs.replace("two", "TWO").replace("nine", "NINE"));
		commitOnly(seed.replace("two", "TWO"));

		const r = release();

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("an uncommitted change of this session's own");
		expect(held()).toBe(true);
	});

	it("takes no preBlob where the file holds an earlier edit of the session's own — a resumed retake (mantahostels#63)", () => {
		aliceWrites(both.replace("five", "FIVE"));
		fs.rmSync(core.paths.lock(notes));
		aliceWrites(both.replace("five", "FIVE"));
		commitOnly(herHunkOnly);

		const lock = JSON.parse(fs.readFileSync(core.paths.lock(notes), "utf8"));
		expect(lock.preBlob).toBeNull();
		expect(release().status).toBe(1);
		expect(held()).toBe(true);
	});
});
