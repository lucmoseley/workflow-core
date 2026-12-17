// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	GATE,
	git,
	holdRepoPerCase,
	hookedGit,
	inProcess,
	mark,
	PLAIN,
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
	write,
} from "./lib/review-hold-gate-testkit.ts";
import { reviewTierStamp } from "./lib/review-tier-stamp.js";
import { runTrailer as trailerCore } from "./lib/review-tier-trailer.js";
import { buildTrailerPorts } from "./lib/review-tier-trailer-host.js";
import { runInProcess } from "./lib/run-in-process.js";

holdRepoPerCase();

describe("review-tier-trailer.js — the trailer a passing hold leaves (#3664)", () => {
	trailerHookPerCase();

	const trailerValues = (text: string) =>
		text
			.split("\n")
			.filter((l) => l.startsWith("Review-Tier: "))
			.map((l) => l.slice("Review-Tier: ".length))
			.join("\n");

	describe("a trailer no stamp vouches for (#3906)", () => {
		const Typed = "Review-Tier: mission-critical; areas=secrets; tree=x";
		const Stripped =
			"prepare-commit-msg: removed the message's Review-Tier: line, as no review of this commit is recorded; only the review hold writes one.\n";

		it.each([
			["as git spells it", Typed],
			["in another case and spacing", "review-tier : escalated; tree=x"],
			["folded", `${Typed}\n  ; paths=a,b`],
		])("strips one typed %s, and says so", (_, typed) => {
			write(PLAIN, "new\n");
			const r = trailOn([PLAIN], `land\n\nSigned-off-by: a <a@b>\n${typed}\n`);
			expect(r.status).toBe(0);
			expect(r.stderr).toBe(Stripped);
			expect(r.text()).toBe("land\n\nSigned-off-by: a <a@b>\n");
		});

		it("leaves a message carrying none as it was, saying nothing", () => {
			write(PLAIN, "new\n");
			const r = trailOn([PLAIN], "land\n\nNot-a-Review-Tier: kept\n");
			expect(r.stderr).toBe("");
			expect(r.text()).toBe("land\n\nNot-a-Review-Tier: kept\n");
		});

		it("replaces one typed on a commit the hold passed with its own, and says nothing of a strip", () => {
			write(SECRET, "new\n");
			git("add", "--", SECRET);
			const tree = git("write-tree");
			mark({ tier: "escalated", areas: "secrets", tree, paths: SECRET });
			const r = trailOn([], `land\n\n${Typed}\n`);
			expect(r.status).toBe(0);
			expect(r.stderr).toBe("");
			expect(trailerValues(r.text())).toContain("escalated; areas=secrets;");
			expect(r.text()).not.toContain("mission-critical");
		});

		it("strips one where the stamp cannot be read, as the fault says", () => {
			fs.writeFileSync(stamp(), `${git("write-tree")}\n`);
			const r = trailOn([], `land\n\n${Typed}\n`, { holding: false });
			expect(r.status).toBe(0);
			expect(r.stderr).toBe(
				`prepare-commit-msg: the review hold's stamp ${stamp()} could not be read, so this commit lands with no Review-Tier: trailer.\n${Stripped}`,
			);
			expect(r.text()).toBe("land\n");
		});

		it("strips one with no session, on the founder's own terminal", () => {
			write(PLAIN, "new\n");
			const r = trailOn([PLAIN], `land\n\n${Typed}\n`, { sid: "" });
			expect(r.status).toBe(0);
			expect(r.stderr).toBe(Stripped);
			expect(r.text()).toBe("land\n");
		});

		it("says a line stands unvouched where it cannot read the message, and goes on", () => {
			const absent = path.join(scratch, "absent");
			const r = inProcess(() =>
				trailerCore(
					absent,
					buildTrailerPorts({
						cwd: repo,
						env: { ...quietEnv(), CLAUDE_CODE_SESSION_ID: SID },
					}),
				),
			);
			expect(r.status).toBe(0);
			expect(r.stderr).toBe(
				`prepare-commit-msg: could not read the message file ${absent}, so a Review-Tier: line in the message stands unvouched.\n`,
			);
		});

		it("strips one typed by hand mid-rebase, whose replays never reach the script", () => {
			write(PLAIN, "new\n");
			fs.mkdirSync(path.join(repo, ".git", "rebase-merge"));
			const r = trailOn([PLAIN], `land\n\n${Typed}\n`);
			expect(r.status).toBe(0);
			expect(r.text()).toBe("land\n");
		});

		it("strips even HEAD's own one mid-rebase, where no review vouches for a replay's message", () => {
			git("commit", "--allow-empty", "-qm", `reviewed\n\n${Typed}`);
			fs.mkdirSync(path.join(repo, ".git", "rebase-merge"));
			const r = trailOn([], `reviewed\n\n${Typed}\n`);
			expect(r.status).toBe(0);
			expect(r.text()).toBe("reviewed\n");
		});

		it("strips one the picked commit does not carry, resolving a cherry-pick by hand", () => {
			const picked = git("rev-parse", "HEAD");
			write(PLAIN, "new\n");
			fs.writeFileSync(
				path.join(repo, ".git", "CHERRY_PICK_HEAD"),
				`${picked}\n`,
			);
			const r = trailOn([PLAIN], `land\n\n${Typed}\n`);
			expect(r.status).toBe(0);
			expect(r.text()).toBe("land\n");
		});

		it("keeps a reviewed commit's trailer through an amend that only rewords it", () => {
			write(SECRET, "new\n");
			git("add", "--", SECRET);
			const tree = git("write-tree");
			mark({ tier: "escalated", areas: "secrets", tree, paths: SECRET });
			expect(commit([]).status).toBe(0);
			const value = trailers();
			const body = git("log", "-1", "--format=%B");
			const r = hookedGit([
				"commit",
				"--amend",
				"-qm",
				`reworded${body.slice(4)}`,
			]);
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(git("log", "-1", "--format=%s")).toBe("reworded");
			expect(trailers()).toBe(value);
		});

		it("strips one a reword adds to a commit carrying none", () => {
			write(PLAIN, "new\n");
			expect(commit([PLAIN]).status).toBe(0);
			const r = hookedGit(["commit", "--amend", "-qm", `land\n\n${Typed}`]);
			expect(r.status).toBe(0);
			expect(trailers()).toBe("");
		});

		it("keeps the trailer a cherry-pick replays, the review being of that change", () => {
			write(SECRET, "new\n");
			git("add", "--", SECRET);
			const tree = git("write-tree");
			mark({ tier: "escalated", areas: "secrets", tree, paths: SECRET });
			expect(commit([]).status).toBe(0);
			const reviewed = git("rev-parse", "HEAD");
			const value = trailers();
			git("reset", "-q", "--hard", "HEAD~");
			const r = hookedGit(["cherry-pick", reviewed]);
			expect(r.status).toBe(0);
			expect(trailers()).toBe(value);
		});
	});

	describe("a stamp in the shared tree, with a neighbour committing (#3906)", () => {
		const Neighbour = "neighbour-session";
		const buildPrivateEnv = () => ({
			...quietEnv(),
			CLAUDE_CODE_SESSION_ID: SID,
			GIT_INDEX_FILE: path.join(scratch, "private-index"),
		});
		const inPrivate = (...args: string[]) =>
			spawnSync("git", args, {
				cwd: repo,
				encoding: "utf8",
				env: buildPrivateEnv(),
			}).stdout.trim();
		const holdAsSession = () => {
			inPrivate("read-tree", "HEAD");
			write(SECRET, "new\n");
			inPrivate("add", "--", SECRET);
			const tree = inPrivate("write-tree");
			mark({ tier: "escalated", areas: "secrets", tree, paths: SECRET });
			const held = runInProcess(GATE, [], {
				cwd: repo,
				env: buildPrivateEnv(),
			});
			expect(held.status).toBe(0);
			return tree;
		};

		it("neither clears nor consumes it, so this session's commit keeps its trailer", () => {
			const tree = holdAsSession();
			const before = fs.readFileSync(stamp(), "utf8");
			write(PLAIN, "new\n");
			const theirs = commit([PLAIN], { sid: Neighbour });
			expect(theirs.status).toBe(0);
			expect(trailers()).toBe("");
			expect(fs.readFileSync(stamp(), "utf8")).toBe(before);
			const msg = path.join(scratch, "msg");
			fs.writeFileSync(msg, "land\n");
			const r = runInProcess(TRAILER, [msg], {
				cwd: repo,
				env: buildPrivateEnv(),
			});
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(fs.readFileSync(msg, "utf8")).toContain(`tree=${tree}`);
			expect(fs.existsSync(stamp())).toBe(false);
		});

		it("gives the neighbour's commit no trailer of this session's", () => {
			holdAsSession();
			const msg = path.join(scratch, "msg");
			fs.writeFileSync(msg, "theirs\n");
			const r = runInProcess(TRAILER, [msg], {
				cwd: repo,
				env: { ...quietEnv(), CLAUDE_CODE_SESSION_ID: Neighbour },
			});
			expect(r.status).toBe(0);
			expect(r.stderr).toBe("");
			expect(fs.readFileSync(msg, "utf8")).toBe("theirs\n");
			expect(fs.existsSync(stamp())).toBe(true);
		});

		it("sweeps a stamp a dead session stranded a day ago, and no fresher one", () => {
			fs.writeFileSync(stamp("dead"), "x\nunheld\n");
			const dayAgo = new Date(Date.now() - 25 * 3_600_000);
			fs.utimesSync(stamp("dead"), dayAgo, dayAgo);
			fs.writeFileSync(stamp(Neighbour), "x\nunheld\n");
			write(PLAIN, "new\n");
			expect(commit([PLAIN]).status).toBe(0);
			expect(fs.existsSync(stamp("dead"))).toBe(false);
			expect(fs.existsSync(stamp(Neighbour))).toBe(true);
		});

		it("keeps a session id out of the stamp's path", () => {
			expect(reviewTierStamp("/g", "../a b")).toBe("/g/wfc-review-tier-___a_b");
		});
	});
});
