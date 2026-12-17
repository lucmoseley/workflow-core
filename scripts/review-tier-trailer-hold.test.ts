// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runHold } from "./lib/review-hold.js";
import {
	commit,
	expectRefused,
	GATE,
	git,
	HOOK_ROOT,
	holdRepoPerCase,
	hookedGit,
	hooks,
	inProcess,
	leaveArtefacts,
	mark,
	marker,
	PLAIN,
	PRICE,
	quietEnv,
	repo,
	SECRET,
	SID,
	scratch,
	stamp,
	TRAILER,
	trailerHookPerCase,
	trailers,
	trailOn,
	treeOf,
	WRITE_MARKER,
	write,
} from "./lib/review-hold-gate-testkit.ts";
import { buildHoldPorts } from "./lib/review-hold-host.js";
import { reviewTierStamp } from "./lib/review-tier-stamp.js";
import { runTrailer as trailerCore } from "./lib/review-tier-trailer.js";
import { buildTrailerPorts } from "./lib/review-tier-trailer-host.js";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

holdRepoPerCase();

describe("review-tier-trailer.js — the trailer a passing hold leaves (#3664)", () => {
	trailerHookPerCase();

	describe("a tree that moves under the later gates (#3905)", () => {
		const neighbourStages = (rel: string, text: string) => {
			const abs = path.join(repo, rel);
			fs.writeFileSync(
				path.join(hooks, "pre-commit"),
				`#!/bin/sh\nnode ${shellQuote(GATE)} || exit "$?"\nmkdir -p ${shellQuote(path.dirname(abs))}\nprintf ${shellQuote(`${text}\\n`)} >${shellQuote(abs)}\ngit add -- ${shellQuote(rel)}\n`,
				{ mode: 0o755 },
			);
		};
		const markStaged = () => {
			write(SECRET, "reviewed\n");
			git("add", "--", SECRET);
			mark({
				tier: "escalated",
				areas: "secrets",
				tree: git("write-tree"),
				paths: SECRET,
			});
		};

		it("refuses a bare commit whose reviewed sensitive change gained a neighbour's file", () => {
			markStaged();
			neighbourStages(PLAIN, "neighbour");
			expectRefused(
				commit([]),
				"its tree= is not the tree this commit carries",
			);
		});

		it("refuses a bare commit whose reviewed sensitive file a neighbour re-staged", () => {
			markStaged();
			neighbourStages(SECRET, "SNEAK");
			expectRefused(
				commit([]),
				"its tree= is not the tree this commit carries",
			);
		});

		it("refuses a bare commit the hold passed off the globs, once a neighbour stages one", () => {
			write(PLAIN, "new\n");
			git("add", "--", PLAIN);
			neighbourStages(SECRET, "SNEAK");
			const r = commit([]);
			expectRefused(r, "there is no marker");
			expect(r.stderr).toContain("Areas touched: secrets.");
			expect(r.stderr).toContain("the staged tree moved");
			expect(r.stderr).toContain("commit-paths.js");
		});

		it("lets a commit off the globs go on where a neighbour's file is off them too", () => {
			write(PLAIN, "new\n");
			git("add", "--", PLAIN);
			neighbourStages("app/other.tsx", "neighbour");
			const r = commit([]);
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(trailers()).toBe("");
			expect(fs.existsSync(stamp())).toBe(false);
		});
	});

	describe("in a linked worktree", () => {
		let wt: string;
		const readWtTrailer = () =>
			git(
				"-C",
				wt,
				"log",
				"-1",
				"--format=%(trailers:key=Review-Tier,valueonly)",
			);
		const wtStamp = () =>
			reviewTierStamp(
				git("-C", wt, "rev-parse", "--absolute-git-dir"),
				SID,
			) as string;

		const writeWtMarker = (env: NodeJS.ProcessEnv = {}) =>
			runInProcess(
				WRITE_MARKER,
				[
					"--base",
					"HEAD",
					"--findings",
					"0",
					"--tier",
					"escalated",
					"--areas",
					"secrets",
					"--paths",
					SECRET,
				],
				{
					cwd: wt,
					env: { ...quietEnv(), CLAUDE_CODE_SESSION_ID: SID, ...env },
				},
			);

		beforeEach(() => {
			wt = path.join(scratch, "wt");
			git("worktree", "add", "-q", "--detach", wt);
		});

		it("refuses an amend adding an unreviewed edit to a glob, the reviewed commit keeping its trailer (#4383)", () => {
			write(SECRET, "new\n", wt);
			git("-C", wt, "add", "--", SECRET);
			mark({
				tier: "escalated",
				areas: "secrets",
				tree: git("-C", wt, "write-tree"),
				paths: SECRET,
			});
			expect(commit([], { cwd: wt, projectDir: repo }).status).toBe(0);
			expect(readWtTrailer()).toContain("escalated");
			write(SECRET, "newer\n", wt);
			git("-C", wt, "add", "--", SECRET);
			const r = hookedGit(["commit", "--amend", "--no-edit"], {
				cwd: wt,
				projectDir: repo,
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("rule:review-hold");
			expect(readWtTrailer()).toContain("escalated");
		});

		it("trails a commit whose marker write-review-marker.js wrote from the worktree, the host's tree unchanged", () => {
			const base = git("-C", wt, "rev-parse", "HEAD");
			write(SECRET, "new\n", wt);
			const artefacts = path.join(wt, ".claude", "tmp");
			leaveArtefacts(artefacts);
			const written = writeWtMarker({ CLAUDE_PROJECT_DIR: repo });
			expect(written.stderr).toBe("");
			expect(written.status).toBe(0);
			const tree = treeOf(["--", SECRET], wt);
			const r = commit([SECRET], { cwd: wt, projectDir: repo });
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(readWtTrailer()).toBe(
				`escalated; areas=secrets; base=${base}; tree=${tree}; paths=${SECRET}`,
			);
			expect(fs.existsSync(wtStamp())).toBe(false);
			expect(fs.existsSync(stamp())).toBe(false);
		});

		it("trails a commit with CLAUDE_PROJECT_DIR unset, the artefacts and the marker in the shared tree (#3830)", () => {
			fs.writeFileSync(
				path.join(hooks, "pre-commit"),
				`#!/bin/sh\n. ${shellQuote(HOOK_ROOT)}\nexec node ${shellQuote(GATE)}\n`,
				{ mode: 0o755 },
			);
			const base = git("-C", wt, "rev-parse", "HEAD");
			write(SECRET, "new\n", wt);
			leaveArtefacts();
			const written = writeWtMarker();
			expect(written.stderr).toBe("");
			expect(written.status).toBe(0);
			expect(fs.existsSync(marker())).toBe(true);
			const tree = treeOf(["--", SECRET], wt);
			const r = commit([SECRET], { cwd: wt });
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(readWtTrailer()).toBe(
				`escalated; areas=secrets; base=${base}; tree=${tree}; paths=${SECRET}`,
			);
		});

		it("refuses a stale tree=, naming the marker's fault and leaving no stamp (#4383)", () => {
			write(SECRET, "reviewed\n", wt);
			mark({
				tier: "escalated",
				areas: "secrets",
				tree: treeOf(["--", SECRET], wt),
				paths: SECRET,
			});
			write(SECRET, "edited after the review\n", wt);
			const r = commit([SECRET], { cwd: wt, projectDir: repo });
			expect(r.stderr).toContain(
				`The marker ${marker()} does not clear it: its tree= is not the tree this commit carries`,
			);
			expect(r.stderr).toContain("Areas touched: secrets.");
			expect(r.status).toBe(1);
			expect(git("-C", wt, "rev-list", "--count", "HEAD")).toBe("1");
			expect(fs.existsSync(wtStamp())).toBe(false);
		});
	});

	it("writes the marker's tier, areas, base, tree and paths on a held commit, and consumes the stamp", () => {
		const base = git("rev-parse", "HEAD");
		write(SECRET, "new\n");
		write(PRICE, "new\n");
		git("add", "--", SECRET, PRICE);
		const tree = git("write-tree");
		mark({
			tier: "mission-critical",
			areas: "money, secrets",
			tree,
			paths: `${SECRET}, ${PRICE}`,
		});
		const r = trailOn([], "land\n");
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.text()).toBe(
			`land\n\nReview-Tier: mission-critical; areas=money,secrets; base=${base}; tree=${tree}; paths=${SECRET},${PRICE}\n`,
		);
		expect(fs.existsSync(stamp())).toBe(false);
	});

	it("says so where the stamp lost its value, writing none", () => {
		write(SECRET, "new\n");
		git("add", "--", SECRET);
		fs.writeFileSync(stamp(), `${git("write-tree")}\n`);
		const r = trailOn([], "land\n", { holding: false });
		expect(r.stderr).toBe(
			`prepare-commit-msg: the review hold's stamp ${stamp()} could not be read, so this commit lands with no Review-Tier: trailer.\n`,
		);
		expect(r.status).toBe(0);
		expect(r.text()).toBe("land\n");
	});

	it("says so where git will not write the trailer, the commit landing with none", () => {
		write(SECRET, "new\n");
		git("add", "--", SECRET);
		const tree = git("write-tree");
		mark({ tier: "escalated", areas: "secrets", tree, paths: SECRET });
		const dir = path.join(scratch, "sealed");
		fs.mkdirSync(dir);
		const msg = path.join(dir, "msg");
		fs.writeFileSync(msg, "land\n");
		fs.chmodSync(dir, 0o555);
		const runEnv = { ...quietEnv(), CLAUDE_CODE_SESSION_ID: SID };
		let r: { status: number; stderr: string };
		try {
			r = inProcess(() => {
				expect(runHold(buildHoldPorts({ cwd: repo, env: runEnv })).status).toBe(
					0,
				);
				return trailerCore(msg, buildTrailerPorts({ cwd: repo, env: runEnv }));
			});
		} finally {
			fs.chmodSync(dir, 0o755);
		}
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(
			/^prepare-commit-msg: git could not write the trailer, so this commit lands with no Review-Tier: trailer( \(.+\))?\.\n$/s,
		);
		expect(fs.readFileSync(msg, "utf8")).toBe("land\n");
	});

	it("leaves nothing behind on a commit off the globs", () => {
		write(PLAIN, "new\n");
		const r = trailOn([PLAIN], "land\n");
		expect(r.status).toBe(0);
		expect(r.text()).toBe("land\n");
		expect(fs.existsSync(stamp())).toBe(false);
	});

	it("writes none on a commit the hold does not reach, and none from a stamp of another tree", () => {
		write(PLAIN, "new\n");
		fs.writeFileSync(
			stamp(),
			`${"a".repeat(40)}\nescalated; areas=secrets; tree=${"a".repeat(40)}; paths=${SECRET}\n`,
		);
		const r = trailOn([PLAIN], "land\n");
		expect(r.status).toBe(0);
		expect(r.text()).toBe("land\n");
		expect(fs.existsSync(stamp())).toBe(false);
	});

	it("writes none from a stamp of this very tree that a later refusal stranded, on a commit the hold skips", () => {
		write(SECRET, "new\n");
		git("add", "--", SECRET);
		const tree = git("write-tree");
		fs.writeFileSync(
			stamp(),
			`${tree}\nescalated; areas=secrets; base=${"b".repeat(40)}; tree=${tree}; paths=${SECRET}\n`,
		);
		const r = trailOn([], "land\n", { sid: "" });
		expect(r.status).toBe(0);
		expect(r.text()).toBe("land\n");
	});

	const runTrailer = (msg: string, env: Record<string, string>) =>
		runInProcess(TRAILER, [msg], {
			cwd: repo,
			env: { ...quietEnv(), ...env },
		});

	it("says on stderr that the commit lands with no trailer where git names no git directory (#3716)", () => {
		const msg = path.join(scratch, "MSG");
		fs.writeFileSync(msg, "land\n");
		const r = runTrailer(msg, { GIT_DIR: path.join(scratch, "no-such-git") });
		expect(r.status).toBe(0);
		expect(r.stderr).toBe(
			"prepare-commit-msg: git named no git directory to read the review hold's stamp from, so this commit lands with no Review-Tier: trailer.\n",
		);
		expect(fs.readFileSync(msg, "utf8")).toBe("land\n");
	});

	it("exits 2 with its usage on no message file", () => {
		const r = runInProcess(TRAILER, [], { cwd: repo, env: quietEnv() });
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("usage: review-tier-trailer.js <message file>");
	});

	it("consumes no stamp and logs nothing on an empty message path, as a direct run of the hook hands (#3716)", () => {
		fs.writeFileSync(
			stamp(),
			"t\nescalated; areas=a; base=b; tree=t; paths=p\n",
		);
		const r = runTrailer("", { CLAUDE_CODE_SESSION_ID: SID });
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(fs.existsSync(stamp())).toBe(true);
	});
});
