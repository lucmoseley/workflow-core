// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import { runInProcess } from "./lib/run-in-process.js";
import {
	buildTicket,
	commit,
	dir,
	git,
	repo,
	run,
	SCRIPT,
	setUpSpecRepo,
	stub,
} from "./lib/spec-commits-testkit.ts";

describe("spec-commits CLI", () => {
	setUpSpecRepo();

	describe("--since <sha> (#897)", () => {
		const readShaOf = (subject: string) =>
			git(["log", "--format=%H", `--grep=${subject}`]).trim();

		it("lists only the citing commits after that sha", () => {
			const first = readShaOf("Build the first ticket");
			const r = run(
				[buildTicket(11), buildTicket(12)],
				["--since", first, "--json"],
			);
			expect(r.status).toBe(0);
			const out = JSON.parse(r.stdout);
			expect(out.since).toBe(first);
			expect(out.commits.map((c: { subject: string }) => c.subject)).toEqual([
				"Fix as review found (#12 review)",
			]);
		});

		it("says nothing new is to review, not that the spec is decision-only", () => {
			const last = readShaOf("Fix as review found");
			const r = run([buildTicket(11), buildTicket(12)], ["--since", last]);
			expect(r.status).toBe(0);
			expect(r.out).toContain("nothing new to review");
			expect(r.out).toContain(`**Reviewed through:** ${last}`);
			expect(r.out).not.toContain("decision-only");
		});

		it("refuses a sha that is not on HEAD, offering to drop --since as the way out", () => {
			const head = git(["rev-parse", "HEAD"]).trim();
			git(["checkout", "-q", "-b", "side"]);
			commit("s.js", "Off-HEAD work (#11)", "2026-09-05T00:00:00Z");
			const side = git(["rev-parse", "HEAD"]).trim();
			git(["checkout", "-q", head]);
			const r = run([buildTicket(11)], ["--since", side]);
			expect(r.status).toBe(2);
			expect(r.out).toContain("is not a commit on HEAD");
			expect(r.out).toContain("or drop --since to review the whole spec");
		});

		describe("a rebased copy merged back onto HEAD (#3240)", () => {
			const landTwins = () => {
				const base = git(["rev-parse", "HEAD"]).trim();
				git(["checkout", "-q", "-b", "pre"]);
				commit("p.js", "Land the parser (#11)", "2026-09-05T00:00:00Z");
				commit("q.js", "Wire the parser (#12)", "2026-09-06T00:00:00Z");
				const reviewed = git(["rev-parse", "HEAD"]).trim();
				git(["checkout", "-q", "-"]);
				expect(git(["rev-parse", "HEAD"]).trim()).toBe(base);
				commit(
					"n2.js",
					"A neighbour lands first (#99)",
					"2026-09-07T00:00:00Z",
				);
				commit("p.js", "Land the parser (#11)", "2026-09-08T00:00:00Z");
				fs.writeFileSync(path.join(repo, "q.js"), "Wire the parser (#12)");
				fs.writeFileSync(path.join(repo, "r.js"), "rebase fix-up");
				git(["add", "q.js", "r.js"]);
				git(
					[
						"commit",
						"-q",
						"--no-verify",
						"--date=2026-09-06T00:00:00Z",
						"-m",
						"Wire the parser (#12)",
					],
					"2026-09-08T00:00:00Z",
				);
				git(
					["merge", "-q", "--no-edit", "--no-verify", "pre"],
					"2026-09-09T00:00:00Z",
				);
				commit("f.js", "Fix a finding (#12)", "2026-09-10T00:00:00Z");
				return reviewed;
			};

			it("marks each landed twin, and leaves the patch-identical one out of the git show", () => {
				const reviewed = landTwins();
				const preCopy = (subject: string) =>
					git(["log", "--format=%H", `--grep=${subject}`, "pre"])
						.trim()
						.split("\n")[0];
				const r = run(
					[buildTicket(11), buildTicket(12)],
					["--since", reviewed, "--json"],
				);
				expect(r.status).toBe(0);
				const out = JSON.parse(r.stdout);
				expect(
					out.commits.map((c: { subject: string; twin: unknown }) => [
						c.subject,
						c.twin,
					]),
				).toEqual([
					[
						"Land the parser (#11)",
						{ sha: preCopy("Land the parser"), patchDiffers: false },
					],
					[
						"Wire the parser (#12)",
						{ sha: preCopy("Wire the parser"), patchDiffers: true },
					],
					["Fix a finding (#12)", null],
				]);
				const landed = out.commits.map((c: { sha: string }) =>
					c.sha.slice(0, 12),
				);
				expect(out.show).toBe(`git show ${landed[1]} ${landed[2]}`);
				expect(out.files.map((f: { path: string }) => f.path)).toEqual([
					"f.js",
					"q.js",
					"r.js",
				]);
				expect(out.reviewedThrough).toBe(out.commits.at(-1).sha);

				const text = run(
					[buildTicket(11), buildTicket(12)],
					["--since", reviewed],
				).out;
				expect(text).toContain(
					`Land the parser (#11)  [already reviewed (twin ${preCopy("Land the parser").slice(0, 12)})]`,
				);
				expect(text).toContain(
					`Wire the parser (#12)  [rebased, patch differs (twin ${preCopy("Wire the parser").slice(0, 12)}) — read this landed form]`,
				);
				expect(text).toContain("a sha main keeps");
			});

			it("says nothing new is to review where every listed commit is a reviewed twin", () => {
				const reviewed = landTwins();
				git(["reset", "-q", "--hard", "HEAD~1"]);
				const r = run([buildTicket(11)], ["--since", reviewed]);
				expect(r.status).toBe(0);
				expect(r.out).toContain("[already reviewed (twin");
				expect(r.out).toContain(
					"Each is a twin of a reviewed commit: nothing new to review",
				);
				expect(r.out).not.toContain("git show");
				expect(r.out).toContain("a sha main keeps");
				expect(r.out).not.toContain("is not on main");
			});

			it("does not call a later commit repeating a reviewed subject a twin", () => {
				const reviewed = landTwins();
				commit("g.js", "Wire the parser (#12)", "2026-09-11T00:00:00Z");
				const out = JSON.parse(
					run(
						[buildTicket(11), buildTicket(12)],
						["--since", reviewed, "--json"],
					).stdout,
				);
				expect(out.commits.at(-1).twin).toBeNull();
			});

			it("keeps a twin patch-identical where a neighbour edited the lines beside its hunk", () => {
				const lines = (edits: Record<number, string>) =>
					Array.from({ length: 9 }, (_, i) => edits[i] ?? `line ${i}`).join(
						"\n",
					);
				const save = (
					edits: Record<number, string>,
					msg: string,
					date: string,
				) => {
					fs.writeFileSync(path.join(repo, "m.js"), lines(edits));
					git(["add", "m.js"]);
					git(["commit", "-q", "--no-verify", "-m", msg], date);
				};
				save({}, "Seed the module", "2026-09-05T00:00:00Z");
				git(["checkout", "-q", "-b", "pre"]);
				save({ 5: "tuned" }, "Tune the parser (#11)", "2026-09-06T00:00:00Z");
				const reviewed = git(["rev-parse", "HEAD"]).trim();
				git(["checkout", "-q", "-"]);
				save(
					{ 4: "theirs" },
					"A neighbour's edit (#99)",
					"2026-09-07T00:00:00Z",
				);
				save(
					{ 4: "theirs", 5: "tuned" },
					"Tune the parser (#11)",
					"2026-09-08T00:00:00Z",
				);
				git(
					["merge", "-q", "-s", "ours", "--no-edit", "--no-verify", "pre"],
					"2026-09-09T00:00:00Z",
				);
				const out = JSON.parse(
					run([buildTicket(11)], ["--since", reviewed, "--json"]).stdout,
				);
				expect(
					out.commits.map(
						(c: { twin: { patchDiffers: boolean } | null }) =>
							c.twin?.patchDiffers,
					),
				).toEqual([false]);
			});

			it("says so, marking nothing, where git gives no patch-ids", () => {
				const reviewed = landTwins();
				const fake = path.join(dir, "git-no-patch-id");
				fs.writeFileSync(
					fake,
					`#!/bin/sh\n[ "$1" = patch-id ] && exit 1\nexec git "$@"\n`,
					{ mode: 0o755 },
				);
				const r = runInProcess(SCRIPT, ["10", "--since", reviewed, "--json"], {
					cwd: repo,
					env: {
						...process.env,
						...stub([buildTicket(11), buildTicket(12)]).env,
						WFC_GIT: fake,
					},
				});
				const out = JSON.parse(r.stdout);
				expect(out.twinsRead).toBe(false);
				expect(
					out.commits.every((c: { twin: unknown }) => c.twin === null),
				).toBe(true);
			});

			it("warns where the sha to record is not on main", () => {
				git(["checkout", "-q", "-b", "worktree"]);
				commit("w.js", "Unlanded work (#11)", "2026-09-05T00:00:00Z");
				const r = run([buildTicket(11)]);
				expect(r.out).toMatch(/WARNING: [0-9a-f]{12} is not on main/);
				expect(
					JSON.parse(run([buildTicket(11)], ["--json"]).stdout).throughOnMain,
				).toBe(false);
			});

			it("prints the fault, and no false warning, where git cannot tell whether the sha is on main (#3240)", () => {
				git(["checkout", "-q", "-b", "worktree"]);
				commit("w.js", "Unlanded work (#11)", "2026-09-05T00:00:00Z");
				const fake = writeFaultyGit(
					{ first: "merge-base" },
					{ script: 'echo "fatal: broken" >&2; exit 128' },
					{ under: dir },
				);
				const r = runInProcess(SCRIPT, ["10"], {
					cwd: repo,
					env: {
						...process.env,
						...stub([buildTicket(11)]).env,
						WFC_GIT: fake.git,
					},
				});
				expect(r.status).toBe(0);
				expect(r.stdout).not.toContain("is not on main");
				expect(r.stderr).toContain("could not tell whether");
				expect(r.stderr).toContain("fatal: broken");
			});
		});

		it("refuses --since with no sha, with usage", () => {
			const r = run([buildTicket(11)], ["--since"]);
			expect(r.status).toBe(2);
			expect(r.out).toContain(
				`usage: node ${coreFile("scripts/spec-commits.js")} <spec> [--since <sha>]`,
			);
		});
	});
});
