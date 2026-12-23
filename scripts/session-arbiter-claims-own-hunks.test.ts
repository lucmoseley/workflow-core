// @vitest-environment node

import fs from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { buildArbiterCli, freshSandbox } from "./lib/arbiter-testkit.ts";
import { attributeDirty } from "./lib/own-selection.js";
import {
	buildRunIo,
	PROGRAMS,
	releaseClaimsRow,
} from "./lib/post-commit-steps.js";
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

	it("gives the claim back at the commit, through .husky/post-commit's release step, with the neighbour's hunk still uncommitted", () => {
		aliceWrites(both);
		commitOnly(herHunkOnly);

		const r = releaseClaimsRow(
			buildRunIo({
				cwd: sb.repo,
				env: {
					...process.env,
					CLAUDE_CODE_SESSION_ID: "alice",
					GIT_INDEX_FILE: ".git/index",
				},
			}),
			PROGRAMS,
		);

		expect(r.exit).toBe(0);
		expect(r.stdout).toContain(`Released ${notes}`);
		expect(r.stdout).toContain(
			`Still carrying other sessions' uncommitted changes, none of this session's: ${notes}.`,
		);
		expect(held()).toBe(false);
		expect(fs.readFileSync(inRepo(notes), "utf8")).toBe(both);
		expect(git("diff", "--", notes)).toContain("+ONE");
	});

	it("keeps the claim while a hunk of the holder's own is uncommitted, saying so and offering no --not-mine (mantahostels#63)", () => {
		aliceWrites(both.replace("five", "FIVE"));
		commitOnly(herHunkOnly);

		const r = cli(["release-committed", notes], {
			CLAUDE_CODE_SESSION_ID: "alice",
		});

		expect(r.stdout).toBe(
			`Kept ${notes} — an uncommitted change of this session's own is still in it; the commit that lands it releases the claim.\n`,
		);
		expect(held()).toBe(true);
	});

	describe("the overlay's attribution after it", () => {
		const mine = () =>
			attributeDirty([notes], { sessionId: "alice", ownTree: false }).mine;
		const releaseCommitted = () =>
			cli(["release-committed", notes], { CLAUDE_CODE_SESSION_ID: "alice" });

		it("stops carrying the file once the commit landed all of the holder's hunks", () => {
			aliceWrites(both);
			expect(mine()).toEqual([notes]);
			commitOnly(herHunkOnly);

			expect(releaseCommitted().stdout).toContain(`Released ${notes}`);
			expect(mine()).toEqual([]);
		});

		it("still carries it while a hunk of the holder's own is uncommitted", () => {
			aliceWrites(both.replace("five", "FIVE"));
			commitOnly(herHunkOnly);

			expect(releaseCommitted().stdout).toContain(`Kept ${notes}`);
			expect(mine()).toEqual([notes]);
		});

		it("still leaves it out once the neighbour writes to it after the release", () => {
			aliceWrites(both);
			commitOnly(herHunkOnly);
			releaseCommitted();

			fs.writeFileSync(inRepo(notes), both.replace("five", "FIVE"));

			expect(mine()).toEqual([]);
		});

		it("leaves it out after a --not-mine release the proof could not make", () => {
			aliceWrites(theirs.replace("two", "TWO"));
			commitOnly(seed.replace("two", "TWO"));

			expect(release("--not-mine").status).toBe(0);
			expect(mine()).toEqual([]);
		});

		it("carries it again once the holder writes to it after the release", () => {
			aliceWrites(both);
			commitOnly(herHunkOnly);
			releaseCommitted();

			aliceWrites(both.replace("five", "FIVE"));

			expect(mine()).toEqual([notes]);
		});
	});
});
