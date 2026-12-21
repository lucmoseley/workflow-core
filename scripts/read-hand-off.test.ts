// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catFixture, GH_FAILING_SCRIPT, stubGhScript } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { buildHandOffComment } from "./lib/hand-off.js";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.join(__dirname, "read-hand-off.js");

let dir: string;
let gh: string;

const gitIn =
	(cwd: string) =>
	(...args: string[]) =>
		String(
			execFileSync(
				"git",
				["-c", "user.email=t@t", "-c", "user.name=t", ...args],
				{ cwd, encoding: "utf8", stdio: "pipe" },
			),
		).trim();
const git = (...args: string[]) => gitIn(dir)(...args);

const based = defineTemplate((at) => {
	const gitAt = gitIn(at);
	fs.mkdirSync(path.join(at, ".claude"));
	fs.writeFileSync(
		path.join(at, ".claude", "workflow-core.json"),
		JSON.stringify({ tracker: "o/here" }),
	);
	fs.writeFileSync(path.join(at, "a.txt"), "one\n");
	gitAt("init", "-q", "-b", "main");
	gitAt("add", "a.txt");
	gitAt("commit", "-qm", "base");
	gitAt("update-ref", "refs/remotes/origin/main", "HEAD");
});

beforeEach(() => {
	dir = based.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "read-hand-off-")),
	);
	gh = stubGhScript(dir, catFixture(path.join(dir, "comments.json"))).gh;
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const serve = (...bodies: string[]) =>
	fs.writeFileSync(
		path.join(dir, "comments.json"),
		JSON.stringify([bodies.map((body, i) => ({ body, html_url: `u${i}` }))]),
	);

const run = (args = ["31"], session = "abcdef123456") =>
	runInProcess(SCRIPT, args, {
		cwd: dir,
		env: {
			...process.env,
			WFC_GH: gh,
			CLAUDE_PROJECT_DIR: dir,
			WFC_REPO_ROOT: dir,
			CLAUDE_CODE_SESSION_ID: session,
		},
	});

const realDiff = () => {
	fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
	const diff = git("diff");
	git("checkout", "-q", "a.txt");
	return `\`\`\`diff\n${diff}\n\`\`\``;
};
const handOff = (base: string, done: string, diff = realDiff()) =>
	`❓ **Q1** Which?\n\n**Hand-off:**\n- Base: ${base}\n- Done: ${done}\n- Left: finish it\n- Blocked on: Q1\n- Uncommitted: a.txt\n<details>\n\n${diff}\n\n</details>`;

describe("read-hand-off.js", () => {
	it("says so where no comment carries a block", () => {
		serve("a plain comment");
		const r = run();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("No hand-off on #31: start from the ticket.");
	});

	it("passes over prose quoting the header, newer than the block or alone", () => {
		serve("A `**Hand-off:**` block carries Base and Done.");
		expect(run().stdout).toContain("No well-formed hand-off on #31");
	});

	it("exits 1 where the comments cannot be read, 2 on a usage error", () => {
		gh = stubGhScript(dir, GH_FAILING_SCRIPT).gh;
		expect(run().status).toBe(1);
		expect(run(["x"]).status).toBe(2);
	});

	it("passes the newest well-formed record whose Base, Done and diff all check, writing the diff", () => {
		const head = git("rev-parse", "HEAD");
		serve(
			handOff("0000000", "none"),
			handOff(head, `${head.slice(0, 7)} base`),
			"Picking this up from its `**Hand-off:**` block.",
		);
		const out = run().stdout;
		expect(out).toContain("Usable: every check passed.");
		expect(out).not.toContain("Base: 0000000");
		const file = path.join(dir, ".claude", "tmp", "hand-off-31-abcdef12.diff");
		expect(fs.readFileSync(file, "utf8")).toContain("+two");
		expect(out).toContain(`git apply --3way ${file}`);
	});

	it("names the diff for no session where the session id is empty (#7393)", () => {
		const head = git("rev-parse", "HEAD");
		serve(handOff(head, "none"));
		run(["31"], "");
		const tmp = path.join(dir, ".claude", "tmp");
		expect(fs.readdirSync(tmp).filter((f) => f.endsWith(".diff"))).toEqual([
			"hand-off-31-nosessio.diff",
		]);
	});

	it("passes a diff already in the working tree, as the refill loop's hand-off leaves it (#2659)", () => {
		const head = git("rev-parse", "HEAD");
		serve(handOff(head, "none"));
		fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
		const out = run().stdout;
		expect(out).toContain(
			"Usable: every check passed. Its diff is already in the working tree",
		);
	});

	it("reads a Base off HEAD's line, a Done off the pushed ref and a conflicting diff as reference only", () => {
		const diff = realDiff();
		git("checkout", "-qb", "side");
		fs.writeFileSync(path.join(dir, "a.txt"), "side\n");
		git("commit", "-qam", "side");
		const side = git("rev-parse", "HEAD");
		git("checkout", "-q", "main");
		fs.writeFileSync(path.join(dir, "a.txt"), "three\n");
		git("commit", "-qam", "moved");
		serve(handOff(side, `${side} side`, diff));
		const out = run().stdout;
		expect(out).toContain(`Base ${side} is not an ancestor of HEAD`);
		expect(out).toContain(`Done sha ${side} is not on origin/main`);
		expect(out).toContain("the diff does not apply cleanly");
		expect(out).toContain("Reference only:");
		expect(out).toContain("Say so on #31");
	});
});

describe("read-hand-off.js from a linked worktree", () => {
	it("reads Done off the worktree's queue ref and applies the diff in the worktree", () => {
		const diff = realDiff();
		const head = git("rev-parse", "HEAD");
		git("update-ref", "refs/remotes/origin/queue/q", head);
		const wt = path.join(dir, ".claude", "worktrees", "q");
		git("worktree", "add", "-q", "--detach", wt, head);
		fs.writeFileSync(path.join(dir, "a.txt"), "three\n");
		git("commit", "-qam", "moved");
		const unlanded = git("rev-parse", "HEAD");
		serve(handOff(head, `${head} base, ${unlanded} moved`, diff));

		const out = runInProcess(SCRIPT, ["31"], {
			cwd: wt,
			env: {
				...process.env,
				WFC_GH: gh,
				CLAUDE_PROJECT_DIR: dir,
				WFC_REPO_ROOT: dir,
				CLAUDE_CODE_SESSION_ID: "abcdef123456",
				WFC_MODULES: "",
			},
		}).stdout;

		expect(out).not.toContain(`Done sha ${head}`);
		expect(out).toContain(`Done sha ${unlanded} is not on origin/queue/q`);
		expect(out).not.toContain("the diff does not apply cleanly");
		expect(out).not.toContain("not an ancestor of HEAD");
	});
});

describe("read-hand-off.js on a diff split across comments (#8336)", () => {
	const raw = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf8" });
	const changed = (
		files: Record<string, (i: number) => string>,
		lines: number,
	) => {
		const names = Object.keys(files);
		for (const f of names)
			fs.writeFileSync(
				path.join(dir, f),
				Array.from(
					{ length: lines },
					(_, i) => `line ${i} of ${f}, as committed\n`,
				).join(""),
			);
		git("add", ...names);
		git("commit", "-qm", "files");
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		for (const [f, line] of Object.entries(files))
			fs.writeFileSync(
				path.join(dir, f),
				Array.from({ length: lines }, (_, i) => line(i)).join(""),
			);
		const diff = raw("diff", "HEAD");
		git("checkout", "-q", "--", ...names);
		return { names, diff, head: git("rev-parse", "HEAD") };
	};
	const bodies = (names: string[], diff: string, head: string) =>
		buildHandOffComment({
			head: "Parked.",
			narration: "",
			base: head,
			done: "none",
			left: "finish it",
			blockedOn: "Q1",
			files: names,
			diff,
		});
	const diffFile = () =>
		path.join(dir, ".claude", "tmp", "hand-off-31-abcdef12.diff");

	it("rebuilds a 150,000-character diff over several files byte for byte from comments under the limit", () => {
		const files = Object.fromEntries(
			["b.txt", "c.txt", "d.txt", "e.txt", "f.txt"].map((f) => [
				f,
				(i: number) => `line ${i} of ${f}, as the session left it\n`,
			]),
		);
		const { names, diff, head } = changed(files, 600);
		expect(diff.length).toBeGreaterThan(150_000);
		const posted = bodies(names, diff, head);
		expect(posted.length).toBeGreaterThan(2);
		for (const b of posted) expect(b.length).toBeLessThanOrEqual(65_536);
		serve(...posted);
		const out = run().stdout;
		expect(out).toContain("Usable: every check passed.");
		expect(fs.readFileSync(diffFile(), "utf8")).toBe(diff);
	});

	it("splits one file's diff past the limit at its hunks, and the rebuilt diff applies", () => {
		const { names, diff, head } = changed(
			{
				"g.txt": (i) =>
					i % 10 === 0
						? `line ${i} of g.txt, as the session left it\n`
						: `line ${i} of g.txt, as committed\n`,
			},
			4000,
		);
		expect(diff.length).toBeGreaterThan(65_536);
		const posted = bodies(names, diff, head);
		expect(posted.length).toBeGreaterThan(1);
		for (const b of posted.slice(1)) expect(b).toMatch(/```diff\n@@ /);
		serve(...posted);
		expect(run().stdout).toContain("Usable: every check passed.");
		expect(raw("apply", "--3way", "--check", diffFile())).toBe("");
	});

	it("reads a hand-off missing a part as malformed, naming the part", () => {
		const files = Object.fromEntries(
			["b.txt", "c.txt", "d.txt"].map((f) => [
				f,
				(i: number) => `line ${i} of ${f}, as the session left it\n`,
			]),
		);
		const { names, diff, head } = changed(files, 600);
		const posted = bodies(names, diff, head);
		expect(posted.length).toBeGreaterThan(1);
		serve(posted[0] ?? "");
		const out = run().stdout;
		expect(out).not.toContain("Usable");
		expect(out).toContain("No well-formed hand-off on #31");
		expect(out).toMatch(/its diff part 2\/\d+ is missing/);
	});
});
