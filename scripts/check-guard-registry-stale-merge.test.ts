// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { defineTemplate } from "./lib/git-fixture.ts";
import {
	build,
	buildEnv,
	dirtyGuard,
	mint,
	SELF,
	twoGuards,
	writeFile,
} from "./lib/guard-registry-stale-testkit.ts";
import {
	ANCHORS,
	buildLock,
	commitInto,
	ownLocks,
	readAnchors,
	region,
	reviewIn,
	run,
	TWO_GUARDS,
} from "./lib/guard-registry-testkit.ts";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	describe("mid-merge, a closure file staged at a parent's blob (#4529)", () => {
		const base = "deny() { exit 2; }\n\n\n\nwarn() { exit 0; }\n";
		const git = (root: string, ...args: string[]) =>
			execFileSync("git", args, { cwd: root, encoding: "utf8" });
		const midMerge = defineTemplate(
			(root) => {
				commitInto(
					root,
					{
						...TWO_GUARDS,
						files: {
							...TWO_GUARDS.files,
							"scripts/guard-branch.sh":
								'#!/bin/sh\nsource "$(dirname "$0")/lib/deny.sh"\nsource "$(dirname "$0")/lib/extra.sh"\nexit 2\n',
							"scripts/lib/deny.sh": base,
							"scripts/lib/extra.sh": "extra() { :; }\n",
						},
					},
					(r) => reviewIn(r, [], { WFC_ANCHOR_LOCKS: "[]" }),
				);
				git(root, "checkout", "-qb", "theirs");
				writeFile(
					root,
					"scripts/lib/deny.sh",
					base.replace("exit 0", "exit 1"),
				);
				writeFile(root, "scripts/lib/extra.sh", "extra() { exit 1; }\n");
				git(root, "commit", "-qam", "theirs");
				git(root, "checkout", "-q", "-");
				writeFile(
					root,
					"scripts/lib/deny.sh",
					base.replace("exit 2", "exit 3"),
				);
				git(root, "commit", "-qam", "ours");
				git(root, "merge", "-q", "--no-commit", "--no-ff", "theirs");
			},
			{ outsideRepo: true },
		);
		const claimAllButIncoming = (root: string) =>
			buildEnv(ownLocks(root, SELF, ["scripts/lib/extra.sh"]));
		const review = (root: string) =>
			reviewIn(root, ["scripts/guard-branch.sh"], claimAllButIncoming(root));

		it("re-anchors the row to the merged index's digest, and the merge then commits", () => {
			const root = midMerge.instantiate(mint("repo-"));
			const before = readAnchors(root)["scripts/guard-branch.sh"];
			const out = review(root);
			expect(out).toContain("anchored scripts/guard-branch.sh @");
			expect(out).not.toContain("not claimed by this session");
			expect(readAnchors(root)["scripts/guard-branch.sh"]).not.toBe(before);
			git(root, "add", ANCHORS);
			git(root, "commit", "-q", "--no-edit");
			expect(run(root).kinds).not.toContain("STALE-PROSE");
		});

		it.each([
			["edited in the working tree", false],
			["edited and staged", true],
		])(
			"still refuses, by name, a closure file %s to match neither parent",
			(_, staged) => {
				const root = midMerge.instantiate(mint("repo-"));
				const before = readAnchors(root);
				writeFile(root, "scripts/lib/extra.sh", "extra() { exit 4; }\n");
				if (staged) git(root, "add", "scripts/lib/extra.sh");
				expect(review(root)).toContain(
					"scripts/lib/extra.sh is dirty and not claimed by this session",
				);
				expect(readAnchors(root)).toEqual(before);
			},
		);

		it("still refuses a closure file the merge left conflicted", () => {
			const root = midMerge.instantiate(mint("repo-"));
			git(root, "reset", "-q", "--hard");
			const before = readAnchors(root);
			writeFile(root, "scripts/lib/extra.sh", "extra() { exit 5; }\n");
			git(root, "commit", "-qam", "ours again");
			const r = spawnSync("git", ["merge", "-q", "--no-commit", "theirs"], {
				cwd: root,
			});
			expect(r.status).not.toBe(0);
			expect(
				git(root, "ls-files", "-u", "--", "scripts/lib/extra.sh"),
			).not.toBe("");
			expect(review(root)).toContain(
				"scripts/lib/extra.sh is dirty and not claimed by this session",
			);
			expect(readAnchors(root)).toEqual(before);
		});
	});

	it("reads a dead neighbour's claim aged past use as nobody's, not as a pass (#3339)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const aged = {
			...buildLock("scripts/guard-a.sh", { alive: false }),
			claimedAt: "2000-01-01T00:00:00.000Z",
		};
		const out = reviewIn(root, ["scripts/guard-a.sh"], buildEnv([aged]));
		expect(out).toContain("is dirty and not claimed by this session");
		expect(readAnchors(root)).toEqual(before);
	});

	it("keeps a stale anchor from masking a real enforcement failure", () => {
		const root = build({
			claude: region(
				"- Stay on `main`. **Enforced** (#110): `scripts/guard-branch.sh`.",
			),
			files: { "scripts/guard-branch.sh": "#!/bin/sh\nexit 0\n" },
		});
		const r = run(root);
		expect(r.code).toBe(1);
		expect(r.kinds).toEqual(["UNWIRED"]);
		expect(r.json.warnings.map((w) => w.kind)).toEqual(["UNANCHORED"]);
	});
});
