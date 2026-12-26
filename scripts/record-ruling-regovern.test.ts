// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { lastCommitMessage } from "./lib/git-fixture.ts";
import {
	dir,
	readCalls,
	readEntries,
	readLastCommit,
	refuseCommits,
	run,
	runKilledAfter,
	seed,
	writeFile,
} from "./lib/record-ruling-testkit.ts";
import {
	type Lists,
	readRegovern,
	resolveRegovern,
} from "./lib/regovern-mode.mts";
import { buildEntry } from "./lib/rulings-testkit.ts";
import { readTexts } from "./lib/rulings-write.mts";

const REGISTER = path.join(".claude", "rulings", "register.jsonl");
const readRegister = () => fs.readFileSync(path.join(dir, REGISTER), "utf8");

const ID = "R9-1";
const ANCHOR = `ruling:${ID}`;
const HELD = buildEntry(ID, {
	governs: ["src/old.ts", "docs/a.md#Old name", "src/kept.ts"],
	keys: ["video"],
	supersedes: ["R3"],
});

const seedHeld = () => {
	writeFile("docs/a.md", "# New name\n");
	writeFile("src/new.ts");
	seed([buildEntry("R2"), HELD], { video: ["clip"] });
};

const seedHeldWithout = (rel: string) => {
	seedHeld();
	fs.rmSync(path.join(dir, rel));
	execFileSync("git", ["commit", "-qam", "gone"], { cwd: dir });
};

const buildRegister = (...governs: string[]) =>
	[buildEntry("R2"), { ...HELD, governs }]
		.map((row) => `${JSON.stringify(row)}\n`)
		.join("");

const regovern = (...args: string[]) => run(["--regovern", "R9-1", ...args]);

const expectGoverns = (...governs: string[]) => {
	expect(readRegister()).toBe(buildRegister(...governs));
	expect(readLastCommit()).toContain("Change what R9-1 governs (#12)");
	expect(readLastCommit()).toContain(REGISTER);
	expect(
		execFileSync("git", ["status", "--porcelain", "--", ".claude/rulings"], {
			cwd: dir,
			encoding: "utf8",
		}),
	).toBe("");
};

const refuse = (ids: string, lists: Lists) => {
	const asked = readRegovern(dir, { "--regovern": ids }, lists);
	const got =
		"faults" in asked ? asked : resolveRegovern(dir, readTexts(dir), asked);
	return "faults" in got ? got.faults.join("\n") : "";
};

describe("--regovern changes what an entry governs, and nothing else (#8589)", () => {
	it("adds a path", () => {
		seedHeld();
		const r = regovern("--add-path", "src/new.ts");
		expect(r.status, r.stderr).toBe(0);
		expectGoverns(...(HELD.governs as string[]), "src/new.ts");
		expect(readCalls()).toEqual([]);
	});

	it("moves a path to a renamed file, in its place", () => {
		seedHeldWithout("src/old.ts");
		const r = regovern("--move-path", "src/old.ts -> src/new.ts");
		expect(r.status, r.stderr).toBe(0);
		expectGoverns("src/new.ts", "docs/a.md#Old name", "src/kept.ts");
	});

	it("moves a path to a renamed heading of a file that carries the anchor", () => {
		seedHeld();
		writeFile("docs/a.md", `# New name\n\nA rule. <!-- ${ANCHOR} -->\n`);
		const r = regovern(
			"--move-path",
			"docs/a.md#Old name -> docs/a.md#New name",
		);
		expect(r.status, r.stderr).toBe(0);
		expectGoverns("src/old.ts", "docs/a.md#New name", "src/kept.ts");
	});

	it("drops a path whose file is gone", () => {
		seedHeldWithout("src/old.ts");
		const r = regovern("--drop-path", "src/old.ts");
		expect(r.status, r.stderr).toBe(0);
		expectGoverns("docs/a.md#Old name", "src/kept.ts");
	});

	it("changes several entries in one commit naming each", () => {
		seed([buildEntry("R8-1"), buildEntry("R8-2")]);
		writeFile("src/new.ts");
		const r = run(["--regovern", "R8-1,R8-2", "--add-path", "src/new.ts"]);
		expect(r.status, r.stderr).toBe(0);
		const message = lastCommitMessage(dir);
		expect(message).toContain("Change what R8-1 and 1 more entry govern (#12)");
		expect(message).toContain("R8-2 governs ");
	});

	it.each([
		[
			"a heading into one it governs, in a file that carries the anchor",
			["docs/a.md#One -> docs/a.md#Two"],
			["src/a.ts", "src/b.ts", "docs/a.md#Two"],
		],
		[
			"two files into one",
			["src/a.ts -> src/c.ts", "src/b.ts -> src/c.ts"],
			["src/c.ts", "docs/a.md#One", "docs/a.md#Two"],
		],
	])("merges %s", (_, moves, governs) => {
		writeFile("docs/a.md", `# Two\n\nA rule. <!-- ${ANCHOR} -->\n`);
		writeFile("src/c.ts");
		const held = ["src/a.ts", "src/b.ts", "docs/a.md#One", "docs/a.md#Two"];
		seed([buildEntry("R9-1", { governs: held })]);
		const r = regovern(...moves.flatMap((m) => ["--move-path", m]));
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries()[0]?.governs).toEqual(governs);
	});

	it("exits 2 on a refusal, with nothing written", () => {
		seedHeld();
		const governs = HELD.governs as string[];
		for (const [args, why] of [
			[["--drop-path", "src/new.ts"], "R9-1 does not govern src/new.ts"],
			[["--add-path", "src/none.ts"], "src/none.ts is not a file"],
		] as const) {
			const r = regovern(...args);
			expect(r.status, r.stdout).toBe(2);
			expect(r.stderr).toContain(why);
		}
		expect(readRegister()).toBe(buildRegister(...governs));
		expect(readLastCommit()).not.toContain("Change what");
	});

	it("refuses its path flags in another mode", () => {
		seedHeld();
		const r = run(["--none", "why", "--add-path", "src/new.ts"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--add-path apply only to --regovern");
	});

	it("is finished by a second run after a refused commit, and refuses a third", () => {
		seedHeld();
		const args = ["--add-path", "src/new.ts"];
		const allow = refuseCommits();
		const first = regovern(...args);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("run the same command again");
		allow();
		const second = regovern(...args);
		expect(second.status, second.stderr).toBe(0);
		expectGoverns(...(HELD.governs as string[]), "src/new.ts");
		const third = regovern(...args);
		expect(third.status).toBe(2);
		expect(third.stderr).toContain("R9-1 governs src/new.ts already");
	});

	it("is finished by a second run after a kill once the register is written", () => {
		seedHeld();
		const args = ["--regovern", "R9-1", "--add-path", "src/new.ts"];
		expect(runKilledAfter(REGISTER, args).signal).toBe("SIGKILL");
		const second = run(args);
		expect(second.status, second.stderr).toBe(0);
		expectGoverns(...(HELD.governs as string[]), "src/new.ts");
	});
});

describe("what --regovern refuses (#8589)", () => {
	it.each([
		["inline", () => writeFile("src/old.ts", `a(); // ${ANCHOR}\n`)],
		[
			"in anchors.jsonl",
			() =>
				writeFile(
					".claude/rulings/anchors.jsonl",
					`${JSON.stringify({ path: "src/old.ts", text: "a();", ids: ["R9-1"] })}\n`,
				),
		],
	])(
		"a drop, or a move away, where the file carries the anchor %s",
		(_, anchor) => {
			seedHeld();
			anchor();
			const why = `src/old.ts still carries ${ANCHOR}`;
			expect(refuse("R9-1", { "--drop-path": ["src/old.ts"] })).toContain(why);
			expect(
				refuse("R9-1", { "--move-path": ["src/old.ts -> src/new.ts"] }),
			).toContain(why);
		},
	);

	it("a change that leaves no governed path", () => {
		seedHeld();
		expect(
			refuse("R9-1", { "--drop-path": HELD.governs as string[] }),
		).toContain("R9-1 would govern nothing");
	});

	it("a path or heading the work tree does not hold", () => {
		seedHeld();
		const faults = refuse("R9-1", {
			"--add-path": ["src/none.ts"],
			"--move-path": ["docs/a.md#Old name -> docs/a.md#No such"],
		});
		expect(faults).toContain("src/none.ts is not a file in the work tree");
		expect(faults).toContain('docs/a.md holds no heading "No such"');
	});

	it.each<[string, string, Lists, string]>([
		[
			"an entry not in force",
			"R7-7",
			{ "--add-path": ["src/new.ts"] },
			"R7-7 is not an entry in force",
		],
		[
			"a drop of a path not governed",
			"R9-1",
			{ "--drop-path": ["src/new.ts"] },
			"R9-1 does not govern src/new.ts; it governs src/old.ts",
		],
		[
			"a path added and dropped at once",
			"R9-1",
			{ "--add-path": ["src/new.ts"], "--drop-path": ["src/new.ts"] },
			"src/new.ts is named twice in one change",
		],
		[
			"a move with no arrow",
			"R9-1",
			{ "--move-path": ["src/old.ts"] },
			'--move-path "src/old.ts" must be',
		],
		["no change", "R9-1", {}, "--regovern takes at least one of --add-path"],
		[
			"another mode's flag",
			"R9-1",
			{ "--add-path": ["src/new.ts"], "--new-key": ["a=b"] },
			"--regovern does not take --new-key",
		],
	])("%s", (_, ids, lists, why) => {
		seedHeld();
		expect(refuse(ids, lists)).toContain(why);
	});
});
