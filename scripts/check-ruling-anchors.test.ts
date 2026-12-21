// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readText } from "./lib/file-read.js";
import { initGitRepo, mkScratchDir } from "./lib/git-fixture.ts";
import {
	buildDelegatedRow,
	buildEntry,
	type Row,
	writeDelegated,
	writeRegister,
} from "./lib/rulings-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const CHECK = path.join(__dirname, "check-ruling-anchors.mts");
const anchor = (id: string) => ["ruling", id].join(":");

let dir: string;
let hooks: string;
let home: string;

beforeEach(() => {
	dir = mkScratchDir("ruling-anchors-");
	hooks = mkScratchDir("ruling-anchors-hooks-");
	home = mkScratchDir("ruling-anchors-home-");
	initGitRepo(dir, hooks);
	fs.writeFileSync(
		path.join(hooks, "commit-msg"),
		`#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CHECK)} "$1"\n`,
		{ mode: 0o755 },
	);
});
afterEach(() => {
	for (const d of [dir, hooks, home])
		fs.rmSync(d, { recursive: true, force: true });
});

const git = (args: string[], env: Record<string, string> = {}) => {
	const r = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: {
			...process.env,
			HOME: home,
			CLAUDE_PROJECT_DIR: dir,
			WFC_PLUGIN_ROOT: path.join(__dirname, ".."),
			WFC_RULING_EDIT: "",
			...env,
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const write = (rel: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), text);
};
const commit = (message: string, env: Record<string, string> = {}) => {
	git(["add", "-A"]);
	return git(["commit", "-q", "-m", message], env);
};
const logged = () => {
	const read = readText(path.join(home, ".claude", "ruling-checks.jsonl"));
	return read.state === "read"
		? read.data
				.trim()
				.split("\n")
				.map((l) => {
					const { check, ids, outcome } = JSON.parse(l);
					return { check, ids, outcome };
				})
		: [];
};

const LEDGER = ".claude/rulings/delegated.jsonl";
const ledger = (...rows: string[]) => writeDelegated(dir, rows);
const DOSE = (n: number, id = "R1") => `const DOSE = ${n}; // ${anchor(id)}\n`;

function seed(rows: Row[], files: Record<string, string>) {
	writeRegister(dir, rows, {});
	for (const [rel, text] of Object.entries(files)) write(rel, text);
	expect(commit("Seed").status).toBe(0);
}

describe("the ruling-anchor commit-msg row (#8175)", () => {
	const seedDose = (rows: Row[] = [buildEntry("R1")]) =>
		seed(rows, { "a.js": `const A = 1;\n${DOSE(20)}const B = 2;\n` });

	it("passes a JSON change in a repo with no register, before and after its first commit", () => {
		write("a.json", '{"a":1}\n');
		const first = commit("Seed");
		expect([first.status, first.out]).toEqual([
			0,
			expect.not.stringMatching(/BROKEN/),
		]);
		write("a.json", '{"a":2}\n');
		const next = commit("Change a");
		expect([next.status, next.out]).toEqual([
			0,
			expect.not.stringMatching(/BROKEN/),
		]);
	});

	it("passes a moved, a re-indented and a renamed anchored line", () => {
		seedDose();
		write("a.js", `${DOSE(20)}const A = 1;\nconst B = 2;\n`);
		expect(commit("Move the dose").status).toBe(0);
		write("a.js", `if (x) {\n\t\t${DOSE(20)}}\n`);
		expect(commit("Indent the dose").status).toBe(0);
		expect(git(["mv", "a.js", "b.js"]).status).toBe(0);
		expect(commit("Rename the file").status).toBe(0);
		expect(logged()).toEqual([]);
	});

	it("refuses a changed value with the anchor kept, and logs it", () => {
		seedDose();
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		const r = commit("Halve the dose");
		expect(r.status).toBe(1);
		expect(r.out).toContain("a.js: `const DOSE = 20;");
		expect(r.out).toContain("governed by R1");
		expect(r.out).toContain("Supersedes: <old> -> <new>");
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "refused" },
		]);
	});

	it("hands a ruling change over as a round the session lands, the escape only as the founder's override (#8349)", () => {
		seedDose();
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		const { status, out } = commit("Halve the dose");
		expect(status).toBe(1);
		const route = out.indexOf(
			"record-ruling <n> --question <q> --source <his answer's comment link> --supersedes <old>",
		);
		expect(route).toBeGreaterThan(-1);
		expect(route).toBeLessThan(out.indexOf("WFC_RULING_EDIT"));
		expect(out).toContain("options are rulings, never commands");
		expect(out).toContain(
			"WFC_RULING_EDIT=<id>[,<id>…] is the founder's own override",
		);
	});

	it("passes a second anchor added to an anchored line, and refuses only the id a line drops (#8250)", () => {
		seedDose([buildEntry("R1"), buildEntry("R2")]);
		const both = `const DOSE = 20; // ${anchor("R1")} ${anchor("R2")}\n`;
		write("a.js", `const A = 1;\n${both}const B = 2;\n`);
		expect(commit("Anchor R2 too").status).toBe(0);
		write("a.js", `const A = 1;\n${DOSE(20, "R2")}const B = 2;\n`);
		const r = commit("Drop R1");
		expect(r.status).toBe(1);
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "refused" },
		]);
	});

	it("passes a reorder of lines differing only in their anchors (#8250)", () => {
		const one = `echo x # ${anchor("R1")}\n`;
		const two = `echo x # ${anchor("R1")} ${anchor("R2")}\n`;
		seed([buildEntry("R1"), buildEntry("R2")], {
			"a.sh": `A\n${one}B\n${two}C\n`,
		});
		write("a.sh", `C\n${two}B\n${one}A\n`);
		expect(commit("Reorder").status).toBe(0);
		expect(logged()).toEqual([]);
	});

	describe("a split of a line stating several rulings (#8374)", () => {
		const tag = (...ids: string[]) =>
			` <!-- ${ids.map((id) => anchor(id)).join(" ")} -->`;
		const seedRule = () =>
			seed([buildEntry("R1"), buildEntry("R2"), buildEntry("R3")], {
				"rules.md": `# Rules\n\n3. **Protein** (#39). A palm of meat. All three run now.${tag("R1", "R2", "R3")}\n`,
			});
		const split = (one: string, two: string, three = "All three run now.") =>
			`# Rules\n\n3. **Protein** (#39).${one}\n   A palm of meat.${two}\n   ${three}\n`;

		it("passes a split keeping every id, logs it, then passes an edit to the unanchored line", () => {
			seedRule();
			write("rules.md", split(tag("R1"), tag("R2", "R3")));
			expect(commit("Split rule 3").status).toBe(0);
			expect(logged()).toEqual([
				{ check: "anchor", ids: ["R1", "R2", "R3"], outcome: "split" },
			]);
			write(
				"rules.md",
				split(tag("R1"), tag("R2", "R3"), "All three run today."),
			);
			expect(commit("Reword the unanchored sentence").status).toBe(0);
			expect(logged()).toHaveLength(1);
		});

		it("refuses a split dropping an id, naming it, and a split changing a word", () => {
			seedRule();
			write("rules.md", split(tag("R1"), tag("R2")));
			const dropped = commit("Split rule 3");
			expect(dropped.status).toBe(1);
			expect(dropped.out).toContain("governed by R3, it was split");
			expect(logged()).toEqual([
				{ check: "anchor", ids: ["R1", "R2"], outcome: "split" },
				{ check: "anchor", ids: ["R3"], outcome: "refused" },
			]);
			git(["reset", "-q", "--hard"]);
			write(
				"rules.md",
				split(tag("R1"), tag("R2", "R3"), "All three run today."),
			);
			const reworded = commit("Split and reword rule 3");
			expect(reworded.status).toBe(1);
			expect(reworded.out).toContain(
				"governed by R1, R2, R3, it has no unchanged twin",
			);
		});

		it("refuses a split whose parts an unchanged line separates", () => {
			seedRule();
			write(
				"rules.md",
				`3. **Protein** (#39). A palm of meat.${tag("R1", "R2")}\n# Rules\n\n   All three run now.${tag("R3")}\n`,
			);
			const apart = commit("Split rule 3 around the heading");
			expect(apart.status).toBe(1);
			expect(apart.out).toContain("governed by R1, R2, R3");
		});
	});

	it("refuses a dropped anchor and a deleted file", () => {
		seedDose();
		write("a.js", "const A = 1;\nconst DOSE = 20;\nconst B = 2;\n");
		const dropped = commit("Drop the anchor");
		expect(dropped.status).toBe(1);
		expect(dropped.out).toContain("a.js: `const DOSE = 20;");
		expect(dropped.out).toContain("Supersedes: <old> -> <new>");
		git(["reset", "-q", "--hard"]);
		fs.rmSync(path.join(dir, "a.js"));
		const deleted = commit("Delete the file");
		expect(deleted.status).toBe(1);
		expect(deleted.out).toContain("governed by R1");
	});

	it("refuses adding or deleting an anchor that resolves nowhere, naming its id, and holds one the tracked ledger names (#8369)", () => {
		seedDose();
		write("fixture.txt", `<!-- ${anchor("R7-1")} -->\n`);
		const added = commit("Add a fixture");
		expect(added.status).toBe(1);
		expect(added.out).toContain(
			`\`${anchor("R7-1")}\` is added, and the staged .claude/rulings/register.jsonl and .claude/rulings/delegated.jsonl hold no R7-1`,
		);
		expect(commit("Add a fixture", { WFC_RULING_EDIT: "R7-1" }).status).toBe(0);
		fs.rmSync(path.join(dir, "fixture.txt"));
		const stray = commit("Delete the fixture");
		expect(stray.status).toBe(1);
		expect(stray.out).toContain(
			"R7-1 resolves in neither .claude/rulings/register.jsonl nor .claude/rulings/delegated.jsonl",
		);
		expect(
			commit("Delete the fixture", { WFC_RULING_EDIT: "R7-1" }).status,
		).toBe(0);
		ledger(buildDelegatedRow("R7-2"));
		write("fixture.txt", `<!-- ${anchor("R7-2")} -->\n`);
		expect(commit("Add a decided fixture").status).toBe(0);
		expect(fs.existsSync(path.join(dir, ".claude", "tmp"))).toBe(false);
		fs.rmSync(path.join(dir, "fixture.txt"));
		const decided = commit("Delete the decided fixture");
		expect(decided.status).toBe(1);
		expect(decided.out).toContain("governed by R7-2");
	});

	it("passes re-indenting a line whose anchor resolves nowhere, but refuses a second copy added beside it, as adding one alone is refused (#8173)", () => {
		seedDose();
		write("fixture.txt", `<!-- ${anchor("R7-1")} -->\n`);
		expect(commit("Add a fixture", { WFC_RULING_EDIT: "R7-1" }).status).toBe(0);
		write("fixture.txt", `\t<!-- ${anchor("R7-1")} -->\n`);
		write("other.txt", `beta <!-- ${anchor("R7-1")} -->\n`);
		const copied = commit("Re-indent and copy the fixture");
		expect(copied.status).toBe(1);
		expect(copied.out).toContain(`\`${anchor("R7-1")}\` is added`);
		fs.rmSync(path.join(dir, "other.txt"));
		const moved = commit("Re-indent the fixture");
		expect(moved.out).toContain("OK: every anchored line staged keeps a twin");
		expect(moved.status).toBe(0);
	});

	it("passes an anchor in a copy the plugin renders, which governs the plugin's line (#8369)", () => {
		seedDose();
		write(
			".claude/workflow-core.doc-map.md",
			`Pooled bytes. <!-- ${anchor("R8222-1")} -->\n`,
		);
		expect(commit("Bump the plugin's copies").status).toBe(0);
	});

	it("refuses a malformed tracked ledger row, naming its line and field", () => {
		seedDose();
		write(LEDGER, `${JSON.stringify({ id: "R7-2", issue: 7 })}\n`);
		const r = commit("Track a decision");
		expect(r.status).toBe(1);
		expect(r.out).toContain(".claude/rulings/delegated.jsonl line 1: comment");
	});

	it("passes a supersession with its trailer and staged register, and logs it", () => {
		seedDose();
		writeRegister(dir, [buildEntry("R2", { supersedes: ["R1"] })], {});
		write("a.js", `const A = 1;\n${DOSE(10, "R2")}const B = 2;\n`);
		expect(commit("Halve the dose\n\nSupersedes: R1 -> R2\n").status).toBe(0);
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "superseded" },
		]);
	});

	it("refuses a supersession missing its trailer or its staged register change", () => {
		seedDose();
		writeRegister(dir, [buildEntry("R2", { supersedes: ["R1"] })], {});
		write("a.js", `const A = 1;\n${DOSE(10, "R2")}const B = 2;\n`);
		const bare = commit("Halve the dose");
		expect(bare.status).toBe(1);
		expect(bare.out).toContain("governed by R1");
		writeRegister(dir, [buildEntry("R1"), buildEntry("R2")], {});
		const r = commit("Halve the dose\n\nSupersedes: R1 -> R2\n");
		expect(r.status).toBe(1);
		expect(r.out).toContain("still holds R1");
	});

	it("passes the founder's reversal of a delegated decision, its register entry naming the decision's id", () => {
		ledger(buildDelegatedRow("R5-1"));
		seed([], { "a.js": DOSE(20, "R5-1") });
		write("a.js", DOSE(10, "R9-1"));
		writeRegister(dir, [buildEntry("R9-1", { supersedes: ["R5-1"] })], {});
		expect(commit("Halve the dose\n\nSupersedes: R5-1 -> R9-1\n").status).toBe(
			0,
		);
	});

	it("passes a delegated supersession only where the new id's row names the old id (#8369)", () => {
		ledger(buildDelegatedRow("R5-1"));
		seed([], { "a.js": DOSE(20, "R5-1") });
		write("a.js", DOSE(10, "R5-2"));
		const msg = "Halve the dose\n\nSupersedes: R5-1 -> R5-2\n";
		ledger(buildDelegatedRow("R5-1"), buildDelegatedRow("R5-2"));
		const r = commit(msg);
		expect(r.status).toBe(1);
		expect(r.out).toContain(
			"neither the staged .claude/rulings/delegated.jsonl nor the staged .claude/rulings/register.jsonl holds a R5-2 naming it in supersedes",
		);
		ledger(buildDelegatedRow("R5-1"), buildDelegatedRow("R5-2", ["R5-1"]));
		expect(commit(msg).status).toBe(0);
	});

	it("reads an anchor mentioned in prose up to its id, never its punctuation", () => {
		seed([buildEntry("R1"), buildEntry("R12-3")], {});
		write(
			"how.md",
			`Tag it \`${["ruling", "R12-3"].join(":")}\`, then commit.\n`,
		);
		expect(commit("Explain the tag").status).toBe(0);
	});

	it("passes the founder's override and logs it", () => {
		seedDose();
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		expect(commit("Halve the dose", { WFC_RULING_EDIT: "R1" }).status).toBe(0);
		expect(logged()).toEqual([
			{ check: "anchor", ids: ["R1"], outcome: "override" },
		]);
	});

	it("passes a means departure only from an entry binding on its goal", () => {
		const msg =
			"Halve the dose\n\nRulings: R1 departed from its means — modified: keeps the daily-dose goal\n";
		seedDose([buildEntry("R1")]);
		write("a.js", `const A = 1;\n${DOSE(10)}const B = 2;\n`);
		const binding = commit(msg);
		expect(binding.status).toBe(1);
		expect(binding.out).toContain("governed by R1");
		writeRegister(
			dir,
			[buildEntry("R1", { wordsKind: "accepted-option", pick: "recommended" })],
			{},
		);
		git(["commit", "-q", "-m", "Mark R1 recommended", "--", ".claude"]);
		expect(commit(msg).status).toBe(0);
		expect(logged().at(-1)).toEqual({
			check: "anchor",
			ids: ["R1"],
			outcome: "departed",
		});
	});

	it("refuses an added malformed anchor and passes a well-formed one", () => {
		seedDose();
		write("c.js", `const C = 3; // ${anchor("R0")}\n`);
		const r = commit("Add c");
		expect(r.status).toBe(1);
		expect(r.out).toContain("is not an anchor");
		ledger(buildDelegatedRow("R9-1"));
		write("c.js", `const C = 3; // ${anchor("R9-1")}\n`);
		expect(commit("Add c").status).toBe(0);
	});
});

describe("the ruling-anchor sidecar's trigger (#8219)", () => {
	const line = "Dose is **20** a day.";
	const row = { path: "rules.md", text: line, ids: ["R1"] };
	const seedTie = () => {
		write(".claude/rulings/anchors.jsonl", `${JSON.stringify(row)}\n`);
		seed([buildEntry("R1")], { "rules.md": `# Rules\n\n${line}\n` });
	};

	it("judges only the rows a commit adds, so a register edit passes beside an untouched row (#8369)", () => {
		write(
			".claude/rulings/anchors.jsonl",
			`${JSON.stringify({ ...row, ids: ["R5-1"] })}\n`,
		);
		seed([buildEntry("R1"), buildEntry("R5-1")], {
			"rules.md": `# Rules\n\n${line}\n`,
		});
		writeRegister(dir, [buildEntry("R1")], {});
		const r = commit("Drop an entry");
		expect([r.status, r.out]).toEqual([0, expect.not.stringContaining("R5-1")]);
	});

	it("reads a commit staging only a tied path, and passes a rename whose row follows", () => {
		seedTie();
		write("rules.md", "# Rules\n\nDose is **10** a day.\n");
		const r = commit("Halve the dose");
		expect(r.status).toBe(1);
		expect(r.out).toContain("rules.md: `Dose is **20** a day.`");
		expect(r.out).toContain("Supersedes: <old> -> <new>");
		git(["reset", "-q", "--hard"]);
		expect(git(["mv", "rules.md", "law.md"]).status).toBe(0);
		write(
			".claude/rulings/anchors.jsonl",
			`${JSON.stringify({ ...row, path: "law.md" })}\n`,
		);
		expect(commit("Rename the rules").status).toBe(0);
	});

	it("refuses an override that leaves its row behind, and only reports a row already stale (#8334)", () => {
		seedTie();
		write("rules.md", "# Rules\n\nDose is **10** a day.\n");
		const left = commit("Halve the dose", { WFC_RULING_EDIT: "R1" });
		expect([left.status, left.out]).toEqual([
			1,
			expect.stringContaining("set the row's text"),
		]);
		git(["reset", "-q", "--hard"]);
		write("rules.md", "# Rules\n\nDose is **10** a day.\n");
		expect(
			git(["commit", "-qa", "--no-verify", "-m", "Stale the row"]).status,
		).toBe(0);
		write("rules.md", "# Rules\n\nDose is **10** a day.\n\nMore.\n");
		const later = commit("Add more");
		expect([later.status, later.out]).toEqual([
			0,
			expect.stringMatching(
				/Stale ruling anchor: rules\.md: .*set its text to the line it anchors/,
			),
		]);
	});

	it("leaves a commit touching no tied path unread", () => {
		seedTie();
		write("other.md", "Other.\n");
		const r = commit("Add other");
		expect([r.status, r.out]).toEqual([
			0,
			expect.not.stringMatching(/RULING-ANCHOR/),
		]);
	});
});
