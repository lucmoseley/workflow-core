// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	commitPatch,
	git,
	halfPatch,
	hold,
	holdRepoPerCase,
	mark,
	PLAIN,
	PRICE,
	repo,
	SECRET,
	SID,
	scratch,
	treeOf,
	write,
	writeMarker,
} from "./lib/review-hold-gate-testkit.ts";
import { reviewTierStamp } from "./lib/review-tier-stamp.js";

holdRepoPerCase();

describe("review-hold-gate.js — passes", () => {
	it("passes a pathspec commit whose marker matches, with something else staged in the shared index", () => {
		write(PLAIN, "staged by someone else\n");
		git("add", "--", PLAIN);
		write(SECRET, "new\n");
		write(PRICE, "new\n");
		const tree = treeOf(["--", SECRET, PRICE]);
		mark({
			tier: "escalated",
			areas: "money, secrets",
			tree,
			paths: `${SECRET}, ${PRICE}`,
		});
		const r = commit([SECRET, PRICE]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(git("rev-parse", "HEAD^{tree}")).toBe(tree);
	});

	it("passes an index commit whose tree= is git write-tree's, at the mission-critical tier", () => {
		write(SECRET, "new\n");
		git("add", "--", SECRET);
		mark({
			tier: "mission-critical",
			areas: "secrets",
			tree: git("write-tree"),
			paths: SECRET,
		});
		const r = hold([]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("passes a commit-paths.js --patch commit whose tree= commit-paths.js --tree --patch printed", () => {
		const patch = halfPatch();
		mark({
			tier: "escalated",
			areas: "secrets",
			tree: treeOf(["--patch", patch]),
			paths: SECRET,
		});
		const r = commitPatch(patch, []);
		expect(r.stderr).not.toContain("review hold");
		expect(r.status).toBe(0);
		expect(git("show", `HEAD:${SECRET}`)).toBe(
			"line 1 mine\nline 2\nline 3\nline 4\nline 5",
		);
	});

	it("passes a --patch commit with a whole path beside it on the marker write-review-marker.js wrote, unedited (#2647)", () => {
		const patch = halfPatch();
		write(PRICE, "new\n");
		const w = writeMarker(patch);
		expect(w.stderr).toBe("");
		expect(w.status).toBe(0);
		const r = commitPatch(patch, [PRICE]);
		expect(r.stderr).not.toContain("review hold");
		expect(r.status).toBe(0);
		expect(git("show", `HEAD:${SECRET}`)).toBe(
			"line 1 mine\nline 2\nline 3\nline 4\nline 5",
		);
		expect(git("show", `HEAD:${PRICE}`)).toBe("new");
	});

	it("passes a commit with no session id", () => {
		write(SECRET, "new\n");
		const r = commit([SECRET], { sid: "" });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("says a commit is NOT checked where git names no git directory, and passes it", () => {
		write(SECRET, "new\n");
		git("add", "--", SECRET);
		expect(
			hold([], { env: { GIT_DIR: path.join(scratch, "no-git") } }),
		).toEqual({
			status: 0,
			stderr:
				"pre-commit: the review hold could not read the git directory — this commit is NOT checked. See: node scripts/check-guard-errors.js\n",
		});
	});

	it("passes a commit whose stamp it cannot write, saying what the commit lands without", () => {
		write(PLAIN, "new\n");
		git("add", "--", PLAIN);
		const stampAt = reviewTierStamp(path.join(repo, ".git"), SID) as string;
		fs.mkdirSync(path.join(stampAt, "held"), { recursive: true });
		expect(hold([])).toEqual({
			status: 0,
			stderr: `pre-commit: could not write ${stampAt}, so this commit lands with no check that its tree stayed put under the later gates.\n`,
		});
	});

	it("leaves a commit touching no glob alone, with no marker", () => {
		write(PLAIN, "new\n");
		const r = hold([PLAIN]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});
});
