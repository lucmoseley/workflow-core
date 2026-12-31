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
	landOnOrigin,
	main,
	origin,
	run,
	tmp,
	worktree,
} from "./lib/session-checkout-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

checkoutPerCase();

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
