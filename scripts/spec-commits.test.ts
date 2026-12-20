// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { buildPage, stubGhRoutes } from "./lib/gh-stub.ts";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "spec-commits.js");
const REPO_URL = "https://api.github.com/repos/o/here";

describe("spec-commits CLI", () => {
	let dir: string;
	let repo: string;

	const gitIn = (cwd: string, args: string[], date?: string) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			env: {
				...process.env,
				GIT_AUTHOR_NAME: "t",
				GIT_AUTHOR_EMAIL: "t@t",
				GIT_COMMITTER_NAME: "t",
				GIT_COMMITTER_EMAIL: "t@t",
				...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}),
			},
		});

	const git = (args: string[], date?: string) => gitIn(repo, args, date);

	const commitIn =
		(cwd: string) =>
		(file: string, msg: string, date: string, body?: string) => {
			fs.writeFileSync(path.join(cwd, file), `${msg}${body ?? ""}`);
			gitIn(cwd, ["add", file]);
			gitIn(
				cwd,
				[
					"commit",
					"-q",
					"--no-verify",
					"-m",
					msg,
					...(body ? ["-m", body] : []),
				],
				date,
			);
		};

	const commit = (file: string, msg: string, date: string, body?: string) =>
		commitIn(repo)(file, msg, date, body);

	const template = defineTemplate((at) => {
		gitIn(at, ["init", "-q", "-b", "main"]);
		const seed = commitIn(at);
		seed(
			"old.js",
			"Inherited tracker's bare cite (#10)",
			"2026-08-01T00:00:00Z",
		);
		seed("a.js", "Build the first ticket (#11)", "2026-09-02T00:00:00Z");
		seed("n.js", "A neighbour's work (#99)", "2026-09-03T00:00:00Z");
		seed("b.js", "Fix as review found (#12 review)", "2026-09-04T00:00:00Z");
	});

	let comments: Record<number, { body: string }[]>;
	let held: Record<number, unknown[]>;

	const routes = (
		rowsByIssue: Record<number, unknown[]>,
		route: string,
		kind: string,
	) =>
		Object.fromEntries(
			Object.entries(rowsByIssue).map(([n, rows]) => [
				`repos/{owner}/{repo}/issues/${n}/${route}`,
				buildPage(kind, rows),
			]),
		);

	const stub = (kids: unknown[]) =>
		stubGhRoutes(dir, {
			"repos/{owner}/{repo}/issues/10/sub_issues": buildPage(
				"subIssuesPage",
				kids,
			),
			...routes(held, "sub_issues", "subIssuesPage"),
			...routes(comments, "comments", "commentsPage"),
			"*/comments": buildPage("commentsPage", []),
			"repos/{owner}/{repo}/issues/10": {
				kind: "issue",
				value: {
					number: 10,
					created_at: "2026-09-01T00:00:00Z",
					repository_url: REPO_URL,
				},
			},
		});

	const run = (kids: unknown[], args: string[] = []) => {
		const r = runInProcess(SCRIPT, ["10", ...args], {
			cwd: repo,
			env: { ...process.env, ...stub(kids).env },
		});
		return { ...r, out: `${r.stdout}${r.stderr}` };
	};

	beforeEach(() => {
		comments = {};
		held = {};
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "spec-commits-"));
		repo = template.instantiate(path.join(dir, "repo"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	const buildTicket = (
		number: number,
		state = "closed",
		repositoryUrl = REPO_URL,
	) => ({
		number,
		state,
		repository_url: repositoryUrl,
	});

	it("lists the spec's commits since it was filed, and one git show over them", () => {
		const r = run([buildTicket(11), buildTicket(12)]);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			"2 commit(s) cite #10 or its 2 ticket(s) (#11 #12)",
		);
		expect(r.out).toContain("Build the first ticket");
		expect(r.out).not.toContain("neighbour");
		expect(r.out).not.toContain("Inherited");
		expect(r.out).toMatch(/git show [0-9a-f]{12} [0-9a-f]{12}\n/);
	});

	it("lists the commits citing a ticket that has no sub-issues", () => {
		commit("t.js", "Build the unit's next slice (#10)", "2026-09-05T00:00:00Z");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("1 commit(s) cite #10 (no ticket)");
		expect(r.out).toContain("Build the unit's next slice");
		expect(r.out).not.toContain("first ticket");
		expect(r.out).toMatch(/git show [0-9a-f]{12}\n/);
	});

	it("says a spec no commit cites is decision-only and skips the review", () => {
		const r = run([buildTicket(50)]);
		expect(r.status).toBe(0);
		expect(r.out).toContain("a decision-only spec. Skip the review");
		expect(r.out).not.toContain("git show");
	});

	it("warns while a ticket is still open, naming it", () => {
		expect(run([buildTicket(11), buildTicket(12, "open")]).out).toContain(
			"#12 still open",
		);
	});

	it("names the newest listed commit for the triage comment's Reviewed through line (#897)", () => {
		const r = run([buildTicket(11), buildTicket(12)], ["--json"]);
		const out = JSON.parse(r.stdout);
		expect(out.reviewedThrough).toBe(out.commits.at(-1).sha);
		expect(run([buildTicket(11), buildTicket(12)]).out).toContain(
			`**Reviewed through:** ${out.reviewedThrough}`,
		);
	});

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

	it("skips another tracker's citation, and does not read #11 out of #110", () => {
		commit(
			"x.js",
			"Not ours: mantahostels#11, design-vault#12, a/#11 or ##12",
			"2026-09-05T00:00:00Z",
		);
		commit("y.js", "Other work (#110)", "2026-09-06T00:00:00Z");
		const out = JSON.parse(
			run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
		);
		expect(out.commits.map((c: { subject: string }) => c.subject)).toEqual([
			"Build the first ticket (#11)",
			"Fix as review found (#12 review)",
		]);
	});

	it("reads a citation in the body, and lists a file two commits touch once", () => {
		commit("a.js", "Second pass", "2026-09-05T00:00:00Z", "Body cites #11.");
		const out = JSON.parse(
			run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
		);
		expect(out.commits.map((c: { subject: string }) => c.subject)).toEqual([
			"Build the first ticket (#11)",
			"Fix as review found (#12 review)",
			"Second pass",
		]);
		expect(out.files.map((f: { path: string }) => f.path)).toEqual([
			"a.js",
			"b.js",
		]);
	});

	describe("a commit a closed ticket's resolution names by sha (#3612)", () => {
		const closeNaming = (n: number, text: string) => {
			comments[n] = [
				{ body: "A note naming nothing." },
				{ body: `${text}\n\n**Door:** two-way — revert it.` },
				{ body: "A later comment with no Door line." },
			];
		};
		const shaOf = (rev: string) => git(["rev-parse", rev]).trim();

		it("lists one whose message cites no issue, saying the close named it", () => {
			commit("u.js", "Uncited work", "2026-09-05T00:00:00Z");
			const sha = shaOf("HEAD");
			closeNaming(12, `Done in ${sha.slice(0, 9)}.`);
			const out = JSON.parse(
				run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
			);
			expect(out.commits.map((c: { sha: string }) => c.sha)).toContain(sha);
			expect(out.commits.at(-1).route).toEqual({ by: "named", ticket: 12 });
			expect(run([buildTicket(11), buildTicket(12)]).out).toContain(
				"Uncited work  [named in #12's close]",
			);
		});

		it("lists the landed twin of a named commit HEAD lacks", () => {
			const base = shaOf("HEAD");
			git(["checkout", "-q", "-b", "side"]);
			commit("u.js", "Uncited work", "2026-09-05T00:00:00Z");
			const named = shaOf("HEAD");
			git(["checkout", "-q", base]);
			git(["cherry-pick", named]);
			const landed = shaOf("HEAD");
			expect(landed).not.toBe(named);
			closeNaming(12, `Done in ${named.slice(0, 9)} (cherry-picked).`);
			const out = JSON.parse(
				run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
			);
			expect(out.commits.at(-1)).toMatchObject({
				sha: landed,
				route: { by: "twin", ticket: 12, of: named },
			});
			expect(out.missing).toEqual([]);
		});

		it("notes nothing missing where the named commit's twin is listed by its citation", () => {
			const base = shaOf("HEAD");
			git(["checkout", "-q", "-b", "side"]);
			commit("u.js", "Cited work (#12)", "2026-09-05T00:00:00Z");
			const named = shaOf("HEAD");
			git(["checkout", "-q", base]);
			git(["cherry-pick", named]);
			closeNaming(12, `Done in ${named.slice(0, 9)}.`);
			const out = JSON.parse(
				run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
			);
			expect(out.commits.at(-1).route).toEqual({ by: "cites" });
			expect(out.missing).toEqual([]);
		});

		it("notes a named commit HEAD holds under neither hash nor subject", () => {
			const base = shaOf("HEAD");
			git(["checkout", "-q", "-b", "side"]);
			commit("u.js", "Unlanded work", "2026-09-05T00:00:00Z");
			const named = shaOf("HEAD");
			git(["checkout", "-q", base]);
			closeNaming(12, `Done in ${named.slice(0, 9)}.`);
			const r = run([buildTicket(11), buildTicket(12)]);
			expect(r.out).toContain(
				`NOTE: #12's close names ${named.slice(0, 12)} Unlanded work, which HEAD holds under neither`,
			);
		});

		it("exits 1 naming git's fault, not dropping the commit, where git cannot place a named sha", () => {
			commit("u.js", "Uncited work", "2026-09-05T00:00:00Z");
			closeNaming(12, `Done in ${shaOf("HEAD").slice(0, 9)}.`);
			const fake = writeFaultyGit(
				{ first: "merge-base" },
				{ script: 'echo "fatal: broken" >&2; exit 128' },
				{ under: dir },
			);
			const r = runInProcess(SCRIPT, ["10"], {
				cwd: repo,
				env: {
					...process.env,
					...stub([buildTicket(11), buildTicket(12)]).env,
					WFC_GIT: fake.git,
				},
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"git could not resolve the shas the closes name",
			);
			expect(r.stderr).toContain("fatal: broken");
		});

		it("reads every Door comment of a closed ticket, and none of an open one", () => {
			commit("u.js", "First close's work", "2026-09-05T00:00:00Z");
			const first = shaOf("HEAD");
			commit("v.js", "Second close's work", "2026-09-06T00:00:00Z");
			const second = shaOf("HEAD");
			comments[12] = [
				{ body: `Done in ${first}.\n**Door:** two-way — revert.` },
				{ body: "Reopened." },
				{ body: `Done in ${second}.\n**Door:** two-way — revert.` },
			];
			comments[13] = comments[12];
			const out = JSON.parse(
				run(
					[buildTicket(11), buildTicket(12), buildTicket(13, "open")],
					["--json"],
				).stdout,
			);
			expect(
				out.commits
					.filter((c: { route: { by: string } }) => c.route.by === "named")
					.map((c: { sha: string; route: { ticket: number } }) => [
						c.sha,
						c.route.ticket,
					]),
			).toEqual([
				[first, 12],
				[second, 12],
			]);
		});

		it("reads a hand close's last sha-naming comment where none carries a Door line", () => {
			commit("u.js", "Uncited work", "2026-09-05T00:00:00Z");
			const sha = shaOf("HEAD");
			comments[12] = [
				{ body: `Done in ${sha.slice(0, 9)}.` },
				{ body: "Closing." },
			];
			const out = JSON.parse(
				run([buildTicket(11), buildTicket(12)], ["--json"]).stdout,
			);
			expect(out.commits.at(-1)).toMatchObject({
				sha,
				route: { by: "named", ticket: 12 },
			});
		});

		it("does not report a census digest as a missing commit (#4087)", () => {
			closeNaming(12, "HEAD holds `234707395d23d782` for the guard.");
			const r = run([buildTicket(11), buildTicket(12)], ["--json"]);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).missing).toEqual([]);
		});

		it("notes a sha-shaped word naming no commit in this clone, and passes over a hex word that is no sha", () => {
			closeNaming(12, "Done in 0badc0de9 on landing; defaced.");
			const r = run([buildTicket(11), buildTicket(12)], ["--json"]);
			expect(JSON.parse(r.stdout).missing).toEqual([
				{ ticket: 12, sha: "0badc0de9", subject: null },
			]);
			expect(run([buildTicket(11), buildTicket(12)]).out).toContain(
				"NOTE: #12's close names 0badc0de9, which names no commit in this clone",
			);
		});
	});

	describe("an archive container under the spec (#4087)", () => {
		const buildContainer = (state = "closed") => ({
			...buildTicket(50, state),
			title: "Archive: closed children of #10",
		});

		it("lists the commits its tickets cite and the shas their closes name, not the container", () => {
			commit("u.js", "Uncited work", "2026-09-05T00:00:00Z");
			const sha = git(["rev-parse", "HEAD"]).trim();
			held[50] = [buildTicket(12), buildTicket(13)];
			comments[13] = [
				{ body: `Done in ${sha.slice(0, 9)}.\n\n**Door:** two-way.` },
			];
			const r = run([buildTicket(11), buildContainer()], ["--json"]);
			expect(r.status).toBe(0);
			const out = JSON.parse(r.stdout);
			expect(out.tickets).toEqual([11, 12, 13]);
			expect(out.commits.map((c: { subject: string }) => c.subject)).toEqual([
				"Build the first ticket (#11)",
				"Fix as review found (#12 review)",
				"Uncited work",
			]);
			expect(out.commits.at(-1).route).toEqual({ by: "named", ticket: 13 });
		});

		it("lists the tickets of every numbered container (#8327)", () => {
			held[50] = [buildTicket(12)];
			held[51] = [buildTicket(13)];
			const r = run(
				[
					buildTicket(11),
					buildContainer(),
					{ ...buildTicket(51), title: "Archive 2: closed children of #10" },
				],
				["--json"],
			);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).tickets).toEqual([11, 12, 13]);
		});

		it("does not call an open container unfinished work", () => {
			held[50] = [buildTicket(12)];
			const r = run([buildTicket(11), buildContainer("open")], ["--json"]);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).open).toEqual([]);
		});

		it("leaves a child alone titled as another map's container", () => {
			const r = run(
				[
					buildTicket(11),
					{ ...buildTicket(12), title: "Archive: closed children of #99" },
				],
				["--json"],
			);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).tickets).toEqual([11, 12]);
		});
	});

	describe("a child holding sub-issues under no archive title", () => {
		const buildParent = (number: number, total: number, title: string) => ({
			...buildTicket(number),
			title,
			sub_issues_summary: { total },
		});

		it("names a hand-made container and how to list what it holds, not expanding it", () => {
			held[50] = [buildTicket(12)];
			const r = run([
				buildTicket(11),
				buildParent(50, 1, "Archival container for map #10's closed history"),
			]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				'NOTE: #50 "Archival container for map #10\'s closed history" holds 1 sub-issue(s)',
			);
			expect(r.stdout).toContain(
				"gh api repos/{owner}/{repo}/issues/50/sub_issues",
			);
			expect(r.stdout).not.toContain("#12 review");
		});

		it("does not read a real sub-spec's tickets as the spec's own", () => {
			held[12] = [buildTicket(13)];
			const r = run(
				[buildParent(12, 1, "Spec: a part of the work")],
				["--json"],
			);
			expect(r.status).toBe(0);
			const out = JSON.parse(r.stdout);
			expect(out.tickets).toEqual([12]);
			expect(out.unexpanded).toEqual([
				{ number: 12, title: "Spec: a part of the work", total: 1 },
			]);
		});

		it("names one inside the archive container, but not the container", () => {
			held[50] = [buildParent(12, 2, "A ticket with follow-ups")];
			const r = run(
				[buildParent(50, 1, "Archive: closed children of #10")],
				["--json"],
			);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).unexpanded).toEqual([
				{ number: 12, title: "A ticket with follow-ups", total: 2 },
			]);
		});

		it("does not call the spec decision-only while a child's sub-issues are unread", () => {
			const r = run([buildParent(77, 3, "Hand-made")]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain('NOTE: #77 "Hand-made" holds 3 sub-issue(s)');
			expect(r.stdout).toContain("Read the sub-issues noted above");
			expect(r.stdout).not.toContain("Skip the review");
		});

		it("notes nothing for a child GitHub counts as holding none", () => {
			const r = run([buildParent(11, 0, "A plain ticket")], ["--json"]);
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).unexpanded).toEqual([]);
		});
	});

	it("ignores a sub-issue filed in another repo", () => {
		const r = run(
			[
				buildTicket(11),
				buildTicket(12, "closed", "https://api.github.com/repos/o/there"),
			],
			["--json"],
		);
		const out = JSON.parse(r.stdout);
		expect(out.tickets).toEqual([11]);
		expect(out.commits).toHaveLength(1);
	});
});
