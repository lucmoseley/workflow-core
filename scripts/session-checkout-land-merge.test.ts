// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { buildDelegatedRow } from "./lib/rulings-testkit.ts";
import {
	checkoutPerCase,
	commitIn,
	DRIVER,
	git,
	gitAsSession,
	installHooks,
	installRealHooks,
	landOnOrigin,
	main,
	origin,
	queueTip,
	readStoreLock,
	run,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

// code-edges loads: keep-hook-shims.js
// code-edges loads: ../.husky/post-commit
checkoutPerCase();

it("re-points a worktree when a conflicted merge bringing in a lockfile is committed (#4702)", () => {
	installRealHooks(".husky/post-commit");
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "shared.txt": "mine\n" }, "mine");
	landOnOrigin({ "shared.txt": "theirs\n", "package-lock.json": "lock-2\n" });
	expect(run(main, "warm").status).toBe(0);
	git(dir, "fetch", "-q", "origin");
	expect(gitAsSession(dir, "merge", "--no-edit", "origin/main").status).toBe(1);
	fs.writeFileSync(path.join(dir, "shared.txt"), "both\n");
	git(dir, "add", "shared.txt");

	const committed = gitAsSession(dir, "commit", "-q", "--no-edit");

	expect(committed.status, committed.stderr).toBe(0);
	expect(readStoreLock("one")).toBe("lock-2\n");
	expect(committed.stderr).toContain("lockfile changed, so it now uses");
});

it("settles a registry-anchor conflict through the per-row merge driver, with no hand merge", () => {
	const anchors = ".claude/guard-registry-anchors.json";
	const write = (rows: Record<string, string>) =>
		`${JSON.stringify(rows, null, "\t")}\n`;
	landOnOrigin({
		".gitattributes": `${anchors} merge=registry-anchors\n`,
	});
	fs.mkdirSync(path.join(tmp, "other", ".claude"), { recursive: true });
	landOnOrigin({ [anchors]: write({ a: "a0", b: "b0" }) });
	git(
		main,
		"config",
		"merge.registry-anchors.driver",
		`node ${shellQuote(DRIVER)} %O %A %B`,
	);
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { [anchors]: write({ a: "a1", b: "b0" }) }, "mine");
	landOnOrigin({ [anchors]: write({ a: "a0", b: "b2" }) });

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(git(origin, "show", `queue/one:${anchors}`)).toBe(
		write({ a: "a1", b: "b2" }).trim(),
	);
});

it("lands one copy of a ledger row that a union merge of main doubled (#8663)", () => {
	const ledger = ".claude/rulings/delegated.jsonl";
	const buildLedger = (...ids: string[]) =>
		ids.map((id) => `${buildDelegatedRow(id)}\n`).join("");
	landOnOrigin({ ".gitattributes": `${ledger} merge=union\n` });
	fs.mkdirSync(path.join(tmp, "other", ".claude", "rulings"), {
		recursive: true,
	});
	landOnOrigin({ [ledger]: buildLedger("R1-1") });
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { [ledger]: buildLedger("R1-1", "R3-1", "R4-1") }, "mine");
	landOnOrigin({ [ledger]: buildLedger("R1-1", "R2-1", "R3-1") });

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	const landed = git(origin, "show", `queue/one:${ledger}`);
	expect(landed.trim().split("\n").sort()).toEqual(
		buildLedger("R1-1", "R2-1", "R3-1", "R4-1").trim().split("\n"),
	);
});

it.each([
	["merged by union", "merge=union", "R1-1", 1],
	["itself in conflict", "merge", "R1-9", 2],
])(
	"stops on another file's conflict with a doubled row's ledger %s (#8663)",
	(_name, attribute, mine, copies) => {
		const ledger = ".claude/rulings/delegated.jsonl";
		const buildLedger = (...ids: string[]) =>
			ids.map((id) => `${buildDelegatedRow(id)}\n`).join("");
		landOnOrigin({ ".gitattributes": `${ledger} ${attribute}\n` });
		fs.mkdirSync(path.join(tmp, "other", ".claude", "rulings"), {
			recursive: true,
		});
		landOnOrigin({ [ledger]: buildLedger("R1-1") });
		expect(run(main, "cut", "one").status).toBe(0);
		const dir = worktree("one");
		commitIn(
			dir,
			{
				"shared.txt": "mine\n",
				[ledger]: buildLedger(mine, "R3-1", "R4-1"),
			},
			"mine",
		);
		landOnOrigin({
			"shared.txt": "theirs\n",
			[ledger]: buildLedger("R1-1", "R2-1", "R3-1"),
		});

		const r = run(dir, "land");

		expect(r.status).toBe(1);
		expect(r.stderr).toContain("shared.txt");
		const held = fs.readFileSync(path.join(dir, ledger), "utf8").split("\n");
		expect(held.filter((l) => l.includes('"R3-1"'))).toHaveLength(copies);
		const unmerged = git(dir, "diff", "--name-only", "--diff-filter=U");
		expect(unmerged.includes(ledger)).toBe(copies === 2);
	},
);

it("leaves any other conflict for the session to resolve and commit, naming the files, then lands", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "shared.txt": "mine\n" }, "mine");
	landOnOrigin({ "shared.txt": "theirs\n" });

	const r = run(dir, "land");
	const again = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain(
		"merging origin/main conflicts in shared.txt — resolve them and `git commit`",
	);
	expect(again.status).toBe(1);
	expect(again.stderr).toContain("a merge is in progress in this worktree");

	fs.writeFileSync(path.join(dir, "shared.txt"), "both\n");
	git(dir, "add", "shared.txt");
	git(dir, "commit", "-q", "--no-edit");
	const landed = run(dir, "land");

	expect(landed.status, landed.stderr).toBe(0);
	expect(git(origin, "show", "queue/one:shared.txt")).toBe("both");
});

it("lands the index a merge's gate restaged, as `git commit` on that merge would, without refusing it, where a gate that refuses still leaves the merge in progress (#6422)", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	landOnOrigin({ "theirs.txt": "t" });
	installHooks({
		"pre-commit": "echo carried > carried.txt && git add carried.txt",
	});

	const r = run(dir, "land");

	expect(r.status, r.stderr).toBe(0);
	expect(git(origin, "show", "queue/one:carried.txt")).toBe("carried");
});

it("leaves a merge a gate refused in progress, saying to fix the finding and commit, and pushes nothing", () => {
	expect(run(main, "cut", "one").status).toBe(0);
	const dir = worktree("one");
	commitIn(dir, { "mine.txt": "m" }, "mine");
	const theirs = landOnOrigin({ "theirs.txt": "t" });
	installHooks({ "pre-commit": "echo gate says no >&2; exit 1" });

	const r = run(dir, "land");

	expect(r.status).toBe(1);
	expect(r.stderr).toContain("gate says no");
	expect(r.stderr).toContain(
		"the merge of origin/main was refused, its output above — fix the finding and `git commit`",
	);
	expect(git(dir, "rev-parse", "MERGE_HEAD")).toBe(theirs);
	expect(queueTip()).toBe("");
});
