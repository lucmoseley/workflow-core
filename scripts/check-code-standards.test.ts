// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-code-standards.js");
const DOC = "docs/code-standards.md";
const ANCHORS = "scripts/code-standards-anchors.json";

let repo: string;

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: repo, encoding: "utf8" });

const identityRepo = defineTemplate(identityRepoTemplate);

const track = (file: string, body: string) => {
	fs.mkdirSync(path.join(repo, path.dirname(file)), { recursive: true });
	fs.writeFileSync(path.join(repo, file), body);
	git("add", "--", file);
};

const doc = (body: string) => track(DOC, body);

const runAt = (dir: string, ...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: { ...process.env, CLAUDE_PROJECT_DIR: dir },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const run = (...args: string[]) => runAt(repo, ...args);

const readAnchors = (): Record<string, string> =>
	JSON.parse(fs.readFileSync(path.join(repo, ANCHORS), "utf8"));

const SUBJECT = [
	"/*",
	" * a header line",
	" * the quoted sentence lives here",
	" */",
	"const x = 1;",
	"const y = 2;",
	"",
].join("\n");

beforeEach(() => {
	repo = identityRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "code-standards-")),
	);
});

afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("quotation-paired pins", () => {
	it("passes a quotation that still sits inside its cited range", () => {
		track("lib/a.ts", SUBJECT);
		doc('Rule — `lib/a.ts:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("OK:");
		expect(r.out).toContain("1 quotation(s) found verbatim");
	});

	it("reports a quotation that has moved, naming the line it is on now", () => {
		track("lib/a.ts", SUBJECT);
		doc('Rule — `lib/a.ts:5-6` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("DRIFTED");
		expect(r.out).toContain("lib/a.ts:3");
		expect(r.out).toContain(`repin ${DOC}:1`);
	});

	it("reports a quotation absent from the whole file, distinctly from one that moved", () => {
		track("lib/a.ts", SUBJECT);
		doc('Rule — `lib/a.ts:2-4` *"a sentence nobody ever wrote anywhere"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("ABSENT");
		expect(r.out).not.toContain("DRIFTED");
		expect(r.out).toContain("fabricated");
	});

	it("reports a quotation that matches and then diverges as MISQUOTED, saying where", () => {
		track("lib/a.ts", SUBJECT);
		doc(
			'Rule — `lib/a.ts:2-4` *"the quoted sentence lives here on a line of its own"*\n',
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("MISQUOTED");
		expect(r.out).toContain("diverges");
		expect(r.out).toContain("lib/a.ts:3");
	});

	it("accepts a quotation running past the end of its cited range", () => {
		track("lib/a.ts", "/*\n * one two\n * three four\n */\n");
		doc('Rule — `lib/a.ts:2` *"one two three four"*\n');
		expect(run().out).toContain("OK:");
	});

	it("accepts an elided quotation, matching its fragments in order", () => {
		track("lib/a.ts", "/*\n * alpha beta gamma delta epsilon\n */\n");
		doc('Rule — `lib/a.ts:2` *"alpha beta … delta epsilon"*\n');
		expect(run().out).toContain("OK:");
	});

	it("still reports elided fragments that appear in the wrong order", () => {
		track("lib/a.ts", "/*\n * alpha beta gamma delta epsilon\n */\n");
		doc('Rule — `lib/a.ts:2` *"delta epsilon … alpha beta"*\n');
		const r = run();
		expect(r.out).toMatch(/MISQUOTED|ABSENT/);
		expect(r.out).not.toContain("OK:");
	});

	it("accepts a quotation cut short with a full stop the source does not carry", () => {
		track("lib/a.ts", "/*\n * it runs on to say more\n */\n");
		doc('Rule — `lib/a.ts:2` *"it runs on."*\n');
		expect(run().out).toContain("OK:");
	});

	it('folds quote characters, which the *"…"* notation forces the document to swap', () => {
		track("lib/a.ts", '/*\n * passing for "no names found"\n */\n');
		doc("Rule — `lib/a.ts:2` *\"passing for 'no names found'\"*\n");
		expect(run().out).toContain("OK:");
	});

	it("accepts a quotation sitting in a sibling pin's range on the same line", () => {
		track(
			"lib/a.ts",
			"/*\n * the shared sentence\n * filler\n * filler\n */\n",
		);
		doc('Rule — `lib/a.ts:2`, repeated at `:4`: *"the shared sentence"*\n');
		run("--review");
		expect(run().out).toContain("OK:");
	});

	it("reports a quotation in no pin's range on the line, against the nearest one", () => {
		track(
			"lib/a.ts",
			"/*\n * filler\n * the shared sentence\n * filler\n */\n",
		);
		doc('Rule — `lib/a.ts:2`, repeated at `:4`: *"the shared sentence"*\n');
		const r = run();
		expect(r.out).toContain("DRIFTED");
		expect(r.out).toContain("lib/a.ts:3");
	});
});

describe("pairing — what a quotation is answerable to", () => {
	it("leaves a quotation alone when the span before it is a path with no line number", () => {
		track("lib/a.ts", SUBJECT);
		track("lib/b.ts", "/*\n * a different sentence entirely\n */\n");
		doc(
			'Rule — `lib/a.ts:2-4`, and `lib/b.ts` says *"a different sentence entirely"*\n',
		);
		run("--review");
		const r = run();
		expect(r.out).toContain("OK:");
		expect(r.out).toContain("0 quotation(s)");
	});

	it("does check a quotation whose nearest preceding span is a pin", () => {
		track("lib/a.ts", SUBJECT);
		doc(
			'Rule — `lib/a.ts` at `lib/a.ts:5-6` *"the quoted sentence lives here"*\n',
		);
		expect(run().out).toContain("DRIFTED");
	});

	it("pairs a quotation that opens the sentence with the pin that follows it", () => {
		track("lib/a.ts", SUBJECT);
		doc('Rule — *"the quoted sentence lives here"* (`lib/a.ts:5-6`)\n');
		expect(run().out).toContain("DRIFTED");
	});

	it("reads no pin out of a backticked path inside a quotation", () => {
		track("lib/a.ts", "/*\n * see `lib/phantom.ts:9` for the rest\n */\n");
		doc('Rule — `lib/a.ts:2` *"see `lib/phantom.ts:9` for the rest"*\n');
		const r = run();
		expect(r.out).toContain("OK:");
		expect(r.out).toContain("1 citation(s)");
		expect(r.out).not.toContain("phantom");
	});

	it("resolves a bare pin against the unpinned path named earlier on its line", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts`, which owns the shape (`:5-6`)\n");
		const r = run();
		expect(r.out).toContain("UNANCHORED");
		expect(r.out).toContain("lib/a.ts:5-6");
		expect(r.out).not.toContain("UNRESOLVED");
	});

	it("reports a bare pin with no path anywhere on its line", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:2-4`\n\nAnother rule — (`:5-6`)\n");
		expect(run().out).toContain("UNRESOLVED");
	});

	it("resolves a citation given by basename alone", () => {
		track("lib/review/strip.ts", SUBJECT);
		doc('Rule — `strip.ts:2-4` *"the quoted sentence lives here"*\n');
		expect(run().out).toContain("OK:");
	});

	it("refuses to guess a basename two tracked files share", () => {
		track("lib/a/strip.ts", SUBJECT);
		track("lib/b/strip.ts", SUBJECT);
		doc('Rule — `strip.ts:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.out).toContain("AMBIGUOUS-PATH");
		expect(r.out).toContain("cite the full path");
	});
});

describe("the file behind the pin", () => {
	it("reports a cited path that no longer exists", () => {
		doc('Rule — `lib/gone.ts:2-4` *"anything"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("MISSING-PATH");
		expect(r.out).toContain("lib/gone.ts");
	});

	it("reports a pin pointing past the end of its file", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:400-410`\n");
		const r = run();
		expect(r.out).toContain("OUT-OF-RANGE");
		expect(r.out).toContain("points past its end");
	});

	it("reports a reversed range, whose start is the only end past the file", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:400-2`\n");
		expect(run().out).toContain("OUT-OF-RANGE");
	});

	it("reports a range whose END overruns the file, not just its start", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:2-400`\n");
		expect(run().out).toContain("OUT-OF-RANGE");
	});
});

describe("bare pins — the hunk digest", () => {
	it("reports a bare pin with no anchor, naming the command that clears it", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		const r = run();
		expect(r.out).toContain("UNANCHORED");
		expect(r.out).toContain("--review lib/a.ts:5-6");
	});

	it("passes once the pin is anchored", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		expect(run("--review").status).toBe(0);
		expect(readAnchors()["lib/a.ts:5-6"]).toMatch(/^[0-9a-f]{16}$/);
		const r = run();
		expect(r.out).toContain("OK:");
		expect(r.out).toContain("1 bare pin(s) unchanged");
	});

	it("reports a bare pin whose cited lines have changed since they were read", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		run("--review");
		track("lib/a.ts", SUBJECT.replace("const y = 2;", "const y = 99;"));
		const r = run();
		expect(r.out).toContain("MOVED");
		expect(r.out).toContain("re-read them against the rule");
	});

	it("stays silent when a change lands outside the cited lines", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		run("--review");
		track(
			"lib/a.ts",
			SUBJECT.replace("a header line", "a rewritten header line"),
		);
		expect(run().out).toContain("OK:");
	});

	it("reports an anchor no bare pin cites any more", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		run("--review");
		doc("Rule — the pin is gone\n");
		expect(run().out).toContain("ORPHAN-ANCHOR");
	});

	it("drops orphans on a bare --review and keeps them on a targeted one", () => {
		track("lib/a.ts", SUBJECT);
		track("lib/b.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6` and `lib/b.ts:5-6`\n");
		run("--review");
		doc("Rule — `lib/a.ts:5-6`\n");
		run("--review", "lib/a.ts:5-6");
		expect(Object.keys(readAnchors())).toContain("lib/b.ts:5-6");
		run("--review");
		expect(Object.keys(readAnchors())).toEqual(["lib/a.ts:5-6"]);
	});

	it("takes a bare path as every pin into that file", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6` and `lib/a.ts:2-4`\n");
		run("--review", "lib/a.ts");
		expect(Object.keys(readAnchors()).sort()).toEqual([
			"lib/a.ts:2-4",
			"lib/a.ts:5-6",
		]);
	});

	it("says so when a --review argument matches no bare pin, rather than anchoring nothing quietly", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		const r = run("--review", "lib/typo.ts:1-2");
		expect(r.out).toContain("no bare pin matches it");
	});

	it("refuses to anchor a pin whose cited lines are all blank, naming the repin #7452", () => {
		track("lib/a.ts", "const x = 1;\n\nconst y = 2;\n");
		doc("Rule — `lib/a.ts:2`\n");
		const r = run("--review");
		expect(r.out).toContain("refused lib/a.ts:2");
		expect(r.out).toContain(`repin the citation at ${DOC}:1`);
		expect(readAnchors()).toEqual({});
		expect(run().out).toContain("UNANCHORED");
	});

	it("keeps a pin's last anchor when its lines turn blank, so MOVED still fires #7452", () => {
		track("lib/a.ts", "const x = 1;\nconst y = 2;\n");
		doc("Rule — `lib/a.ts:2`\n");
		run("--review");
		const was = readAnchors()["lib/a.ts:2"];
		track("lib/a.ts", "const x = 1;\n\nconst y = 2;\n");
		run("--review", "lib/a.ts:2");
		run("--review");
		expect(readAnchors()["lib/a.ts:2"]).toBe(was);
		expect(run().out).toContain("MOVED");
	});

	it("drops an anchor already taken on the blank lines, so the pin reads UNANCHORED #7452", () => {
		track("lib/a.ts", "const x = 1;\n\nconst y = 2;\n");
		doc("Rule — `lib/a.ts:2`\n");
		track(ANCHORS, '{\n\t"lib/a.ts:2": "e3b0c44298fc1c14"\n}\n');
		expect(run().out).toContain("OK:");
		run("--review", "lib/a.ts:2");
		expect(readAnchors()).toEqual({});
		expect(run().out).toContain("UNANCHORED");
	});

	it("keeps a pin's anchor on a full --review when its file cannot be read", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		run("--review");
		const was = readAnchors()["lib/a.ts:5-6"];
		fs.rmSync(path.join(repo, "lib/a.ts"));
		expect(run("--review").out).toContain("skipped lib/a.ts:5-6");
		expect(readAnchors()["lib/a.ts:5-6"]).toBe(was);
	});

	it("never anchors a quotation-paired pin, which is verified verbatim instead", () => {
		track("lib/a.ts", SUBJECT);
		doc('Rule — `lib/a.ts:2-4` *"the quoted sentence lives here"*\n');
		run("--review");
		expect(Object.keys(readAnchors())).toEqual([]);
	});
});

describe("the alphabet — what gates and what does not", () => {
	it("never gates: every finding is WARN and the exit stays 0", () => {
		doc("Rule — `lib/gone.ts:1-2` and `lib/also-gone.ts:3`\n");
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("WARN:");
	});

	it("SKIPs a --review when the document itself is absent — the subject, not the apparatus", () => {
		track("lib/a.ts", SUBJECT);
		const r = run("--review");
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP:");
	});

	it("still judges the exports when no document exists, whose subject is the code (#1376)", () => {
		track(
			"scripts/thing.js",
			"function spare() {}\n\nmodule.exports = { spare };\n",
		);
		track("scripts/thing.test.ts", 'import { spare } from "./thing";\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(`${DOC} could not be read`);
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
		expect(r.out).toContain("only tests consume spare");
	});

	it("is BROKEN when git cannot enumerate the tracked set", () => {
		const bare = fs.mkdtempSync(
			path.join(os.tmpdir(), "code-standards-nogit-"),
		);
		fs.mkdirSync(path.join(bare, "docs"), { recursive: true });
		fs.writeFileSync(path.join(bare, DOC), "Rule — `lib/a.ts:1-2`\n");
		try {
			const r = runAt(bare);
			expect(r.status).toBe(2);
			expect(r.out).toContain("BROKEN:");
		} finally {
			fs.rmSync(bare, { recursive: true, force: true });
		}
	});

	it("refuses --review with --json, which would describe a run that never happened", () => {
		doc("Rule — `lib/a.ts:1-2`\n");
		const r = run("--review", "--json");
		expect(r.status).toBe(2);
		expect(r.out).toContain("no --json form");
	});

	it("carries the counts in its --json envelope", () => {
		track("lib/a.ts", SUBJECT);
		doc(
			'Rule — `lib/a.ts:2-4` *"the quoted sentence lives here"* and `lib/a.ts:5-6`\n',
		);
		const r = run("--json");
		const envelope = JSON.parse(r.out);
		expect(envelope.checker).toBe("code-standards");
		expect(envelope.citations).toBe(2);
		expect(envelope.quotations).toBe(1);
		expect(envelope.barePins).toBe(1);
	});
});

describe("--touching — a diff-scoped report (mantahostels#2631)", () => {
	const commit = (msg: string) => git("commit", "-m", msg);
	const readHead = () => git("rev-parse", "HEAD").trim();

	it("keeps a pre-existing stale pin whose cited file the diff never touches out of the report, even while the unscoped run still carries it", () => {
		track("lib/a.ts", SUBJECT);
		track("lib/b.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6` and `lib/b.ts:5-6`\n");
		run("--review");
		commit("anchor both");
		track("lib/b.ts", SUBJECT.replace("const y = 2;", "const y = 99;"));
		git("add", "--", "lib/b.ts");
		commit("lib/b.ts drifts, unrelated to the diff under test");
		const scopeRev = readHead();

		const full = run();
		expect(full.out).toContain("MOVED");
		expect(full.out).toContain("lib/b.ts:5-6");

		const scoped = run("--touching", scopeRev);
		expect(scoped.out).not.toContain("lib/b.ts:5-6");
		expect(scoped.out).toContain("OK:");
	});

	it("surfaces a citation once its cited file is what the diff touches", () => {
		track("lib/a.ts", SUBJECT);
		track("lib/b.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6` and `lib/b.ts:5-6`\n");
		run("--review");
		commit("anchor both");
		track("lib/b.ts", SUBJECT.replace("const y = 2;", "const y = 99;"));
		git("add", "--", "lib/b.ts");
		commit("lib/b.ts drifts, unrelated to the diff under test");
		const scopeRev = readHead();

		track("lib/a.ts", SUBJECT.replace("const y = 2;", "const y = 99;"));
		const r = run("--touching", scopeRev);
		expect(r.out).toContain("MOVED");
		expect(r.out).toContain("lib/a.ts:5-6");
		expect(r.out).not.toContain("lib/b.ts:5-6");
	});

	it("surfaces a pin sitting on a document line the diff touched, even with its cited file untouched", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		run("--review");
		commit("anchor");
		track("lib/a.ts", SUBJECT.replace("const y = 2;", "const y = 99;"));
		git("add", "--", "lib/a.ts");
		commit("lib/a.ts drifts, unrelated to the diff under test");
		const scopeRev = readHead();

		doc("Rule with reworded prose — `lib/a.ts:5-6`\n");
		const r = run("--touching", scopeRev);
		expect(r.out).toContain("MOVED");
		expect(r.out).toContain("lib/a.ts:5-6");
	});

	it("scopes a DEAD-EXPORT finding the same way, by the file it names", () => {
		doc("Rule — see below\n");
		track(
			"scripts/thing.js",
			"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		track(
			"scripts/other.js",
			"function stray() {}\nstray();\n\nmodule.exports = {\n\tstray,\n};\n",
		);
		commit("both files, both dead");
		const scopeRev = readHead();

		track(
			"scripts/thing.js",
			"function spare() {}\nfunction extra() {}\nspare();\nextra();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		const r = run("--touching", scopeRev);
		expect(r.out).toContain("scripts/thing.js");
		expect(r.out).not.toContain("scripts/other.js");
	});

	it("needs a rev", () => {
		doc("Rule — `lib/a.ts:1-2`\n");
		const r = run("--touching");
		expect(r.status).toBe(2);
		expect(r.out).toContain("needs a value");
	});

	it("refuses combining with --review, which re-anchors rather than reporting", () => {
		doc("Rule — `lib/a.ts:1-2`\n");
		const r = run("--review", "--touching", "HEAD");
		expect(r.status).toBe(2);
		expect(r.out).toContain("Not both at once");
	});
});

describe("§N7 export blocks", () => {
	const docline = "Rule — see below\n";

	it("reports an exported name no other tracked file spells, naming file and name", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nfunction spare() {}\nused();\nspare();\n\nmodule.exports = {\n\tused,\n\tspare,\n};\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("DEAD-EXPORT");
		expect(r.out).toContain("scripts/thing.js");
		expect(r.out).toContain("spare");
		expect(r.out).not.toContain("used\n");
	});

	it("reads the in-place exports.<name> run a file in a require cycle keeps, a comment line in it exempting nothing", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nfunction spare() {}\nfunction kept() {}\nused();\nspare();\nkept();\n\nexports.used = used;\nexports.spare = spare;\n// scripts/later.js wants it (#1)\nexports.kept = kept;\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
		expect(r.out).not.toContain("thing.js  used");
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  kept");
	});

	it("reads a re-export in the run, and a run code follows as no run at all", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			'const other = require("./other");\n\nexports.spare = other.spare;\n',
		);
		track(
			"scripts/later.js",
			"function stray() {}\nstray();\nexports.stray = stray;\nstray();\n",
		);
		const r = run();
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
		expect(r.out).not.toContain("scripts/later.js");
	});

	it.each([
		["mts", "./thing.js"],
		["ts", "./thing"],
	])(
		"reads a .%s program's ESM exports the way it reads a module.exports block, an import of %s consuming one",
		(ext, spelling) => {
			doc(docline);
			track(
				`scripts/thing.${ext}`,
				"export function used(): void {}\nexport const spare = 1;\n",
			);
			track(
				`scripts/caller.${ext}`,
				`import { used } from "${spelling}";\nused();\n`,
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain(`DEAD-EXPORT  scripts/thing.${ext}  spare`);
			expect(r.out).not.toContain(`thing.${ext}  used`);
		},
	);

	it("says nothing about a name another tracked file spells", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\n\nmodule.exports = {\n\tused,\n};\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	it("counts a name spelled only in a data file as a consumer, where the file also names the module", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function byName() {}\n\nmodule.exports = {\n\tbyName,\n};\n",
		);
		track(
			"scripts/needles.json",
			'{ "script": "scripts/thing.js", "call": "byName" }\n',
		);
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	describe("a speller counts only where it reaches the exporting module (#1616)", () => {
		const review =
			"function review() {}\nreview();\n\nmodule.exports = {\n\treview,\n};\n";

		it("reports a common-word export that only an unrelated file spells", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/thing.test.ts", 'import { review } from "./thing";\n');
			track(
				"scripts/other.js",
				'require("./elsewhere").review();\n// the thing to review\n',
			);
			const r = run();
			expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  review");
			expect(r.out).toContain("only tests consume review");
		});

		it("counts a dynamic require through path.join", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track(
				"scripts/caller.js",
				'require(path.join(__dirname, "thing.js")).review();\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("counts a spread of the module as consuming every export (#6021)", () => {
			doc(docline);
			track(
				"scripts/lib/thing.js",
				"function decide() {}\nfunction pick() {}\ndecide();\npick();\n\nmodule.exports = {\n\tdecide,\n\tpick,\n};\n",
			);
			track(
				"scripts/caller.js",
				'require(path.join(lib, "guard-entry.js")).run({\n\t...require("./lib/thing.js"),\n\tports,\n});\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it.each([
			["a member of the require", 'run({ ...require("./thing")?.extra });\n'],
			[
				"a member of a bound name",
				'const core = require("./thing");\nrun({ ...core .extra });\n',
			],
			["a package of the same name", 'run({ ...require("thing") });\n'],
			[
				"a same-named module elsewhere",
				'run({ ...require("./lib/thing") });\n',
			],
		])("credits no export to a spread of %s (#6021)", (_, caller) => {
			doc(docline);
			track(
				"scripts/thing.js",
				"function decide() {}\ndecide();\n\nmodule.exports = {\n\tdecide,\n};\n",
			);
			track("scripts/caller.js", caller);
			expect(run().out).toContain("DEAD-EXPORT  scripts/thing.js  decide");
		});

		it("counts a spread of a name bound to a bare require of the module (#6021)", () => {
			doc(docline);
			track(
				"scripts/thing.js",
				"function decide() {}\ndecide();\n\nmodule.exports = {\n\tdecide,\n};\n",
			);
			track(
				"scripts/caller.js",
				'const core = require("./thing");\nrun({ ...core, ports });\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("credits a spread only to the module spread, not to another the file names (#6021)", () => {
			doc(docline);
			track(
				"scripts/thing.js",
				"function decide() {}\ndecide();\n\nmodule.exports = {\n\tdecide,\n};\n",
			);
			track(
				"scripts/other.js",
				"function shout() {}\nshout();\n\nmodule.exports = {\n\tshout,\n};\n",
			);
			track(
				"scripts/caller.js",
				'const core = require("./other");\nrun({ ...core, ...require("./thing").extra });\n',
			);
			const r = run();
			expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  decide");
			expect(r.out).not.toContain("other.js  shout");
		});

		it("counts a file naming the module in a spawned command", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/caller.sh", 'node scripts/thing.js --mode "review"\n');
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("does not let a caller of one exporter vouch for another exporting the same name", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/lib/other.js", review);
			track("scripts/caller.js", 'require("./thing").review();\n');
			const r = run();
			expect(r.out).toContain("scripts/lib/other.js  review");
			expect(r.out).not.toContain("scripts/thing.js  review");
		});

		describe("a file building a manifest path reaches what the manifest loads (#4136)", () => {
			const host =
				"function buildHostPorts() {}\n\nmodule.exports = { buildHostPorts };\n";
			const seed = () => {
				doc(docline);
				track(
					"scripts/lib/guard-cores.json",
					JSON.stringify({
						PreToolUse: [
							{
								name: "x",
								core: "x-core.js",
								tools: "Bash",
								failure: "open",
								host: "x-host.js",
							},
						],
					}),
				);
				track("scripts/lib/x-host.js", host);
			};

			it("counts the kit that requires each row's host by a built path", () => {
				seed();
				track(
					"scripts/lib/kit.js",
					'const { corePath } = require("./guard-cores.js");\nrequire(corePath(row.host)).buildHostPorts();\n',
				);
				expect(run().out).not.toContain("DEAD-EXPORT");
			});

			it("counts no speller that only names the manifest", () => {
				seed();
				track(
					"scripts/lib/kit.js",
					"// rows from lib/guard-cores.json\nrequire(hostPath).buildHostPorts();\n",
				);
				expect(run().out).toContain(
					"DEAD-EXPORT  scripts/lib/x-host.js  buildHostPorts",
				);
			});
		});

		describe("a file loading the pre-commit gate table's scripts reaches each row's SPEC or PROGRAM (#5628)", () => {
			const seed = (checker: string) => {
				doc(docline);
				track(
					"scripts/lib/precommit-gates.js",
					'const GATES = [{ kind: "checker", script: "scripts/check-x.js" }];\n',
				);
				track("scripts/check-x.js", checker);
			};
			const spec = "const SPEC = {};\n\nmodule.exports = { SPEC };\n";

			it("counts the loader that requires each row's script by fromCoreRoot", () => {
				seed(spec);
				track(
					"scripts/lib/loader.js",
					'const { fromCoreRoot } = require("./precommit-gates.js");\nconst { SPEC } = require(fromCoreRoot(row.script));\n',
				);
				expect(run().out).not.toContain("DEAD-EXPORT");
			});

			it("vouches for no other export of the gate's script", () => {
				seed(
					"const SPEC = {};\nconst helper = () => {};\n\nmodule.exports = { SPEC, helper };\n",
				);
				track(
					"scripts/lib/loader.js",
					'const { fromCoreRoot } = require("./precommit-gates.js");\nconst { SPEC, helper } = require(fromCoreRoot(row.script));\n',
				);
				const out = run().out;
				expect(out).toContain("DEAD-EXPORT  scripts/check-x.js  helper");
				expect(out).not.toContain("scripts/check-x.js  SPEC");
			});

			it("counts no speller that only names the gate table", () => {
				seed(spec);
				track(
					"scripts/lib/loader.js",
					'require("./precommit-gates.js");\nconst { SPEC } = require(scriptPath);\n',
				);
				expect(run().out).toContain("DEAD-EXPORT  scripts/check-x.js  SPEC");
			});
		});

		it("does not take a directory of the module's name as reaching it", () => {
			doc(docline);
			track("scripts/thing.js", review);
			track("scripts/caller.js", 'require("./thing/inner").review();\n');
			expect(run().out).toContain("DEAD-EXPORT  scripts/thing.js  review");
		});
	});

	it("exempts nothing for a comment directly above an entry", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function spare() {}\nspare();\n\nmodule.exports = {\n\t// Kept for check-later.js, which lands with #999.\n\tspare,\n};\n",
		);
		expect(run().out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
	});

	it("scans every name in the one-line export form, not just the first", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nfunction spare() {}\nused();\nspare();\n\nmodule.exports = { used, spare };\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		const r = run();
		expect(r.out).toContain("DEAD-EXPORT");
		expect(r.out).toContain("spare");
	});

	it("leaves a .js outside §N7's scope alone", () => {
		doc(docline);
		track(
			"lib/thing.js",
			"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	it("counts the names it cleared in the OK line, and carries them in --json", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function used() {}\nused();\n\nmodule.exports = {\n\tused,\n};\n",
		);
		track("scripts/caller.js", 'require("./thing").used();\n');
		expect(run().out).toContain(
			"every one of 1 name(s) across 1 §N7 export block(s)",
		);
		const envelope = JSON.parse(run("--json").out);
		expect(envelope.exportBlocks).toBe(1);
		expect(envelope.exportedNames).toBe(1);
		expect(envelope.exports_dead).toEqual([]);
	});
	it("reports two files exporting one name and neither consuming it, rather than letting them vouch for each other", () => {
		doc(docline);
		const body =
			"function shared() {}\nshared();\n\nmodule.exports = {\n\tshared,\n};\n";
		track("scripts/one.js", body);
		track("scripts/two.js", body);
		const r = run();
		expect(r.out).toContain("scripts/one.js");
		expect(r.out).toContain("scripts/two.js");
		expect(JSON.parse(run("--json").out).exports_dead).toHaveLength(2);
	});

	it("treats a caller that rebinds the import under the same name as a consumer", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"const HINT = /x/;\nHINT.test('x');\n\nmodule.exports = {\n\tHINT,\n};\n",
		);
		track(
			"scripts/caller.js",
			'const HINT = require("./thing").HINT;\nHINT.test("y");\n',
		);
		expect(run().out).not.toContain("DEAD-EXPORT");
	});

	it("carries the file to go to in its --json finding, not only in the prose", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		const [finding] = JSON.parse(run("--json").out).exports_dead;
		expect(finding.where).toBe("scripts/thing.js");
		expect(finding.pin).toBe("spare");
	});

	it("exempts nothing for a comment above a one-line block", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"function spare() {}\nspare();\n\n// Kept for check-later.js, which lands with #999.\nmodule.exports = { spare };\n",
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
		expect(r.out).toContain(
			"keep it with a {module, name, caller} row in docs/export-callers.json",
		);
	});

	describe("the export-callers baseline (#5486)", () => {
		const Callers = "docs/export-callers.json";
		const thing =
			"function used() {}\nfunction spare() {}\nused();\nspare();\n\nmodule.exports = {\n\tused,\n\tspare,\n};\n";
		const missedCaller = "node scripts/load.js thing spare\n";
		const rows = (...r: { module: string; name: string; caller: string }[]) =>
			track(Callers, JSON.stringify(r));
		const row = {
			module: "scripts/thing.js",
			name: "spare",
			caller: "scripts/load.sh",
		};
		const stale =
			"STALE-CALLER  docs/export-callers.json  scripts/thing.js spare <- scripts/load.sh";
		const unread =
			"scripts/load.sh no longer reads spare off scripts/thing.js — make the name file-local, or name the caller that does";
		const expectStale = (detail: string) => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain(stale);
			expect(r.out).toContain(detail);
			expect(r.out).toContain(
				"Every STALE-CALLER is a row in docs/export-callers.json that keeps nothing",
			);
			expect(r.out).not.toContain("DEAD-EXPORT");
		};
		beforeEach(() => {
			doc(docline);
			track("scripts/thing.js", thing);
			track("scripts/caller.js", 'require("./thing").used();\n');
		});

		it("keeps a name for a caller the scan misses, while that caller reads it", () => {
			track("scripts/load.sh", missedCaller);
			rows(row);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).not.toContain("DEAD-EXPORT");
			expect(r.out).not.toContain("STALE-CALLER");
		});

		it("reports a row whose caller no longer spells the name or the module as a whole word", () => {
			for (const body of [
				"node scripts/load.js thing\n",
				"spare\n",
				"node scripts/load.js things spare\n",
			]) {
				track("scripts/load.sh", body);
				rows(row);
				expectStale(unread);
			}
		});

		it("reports a row whose caller defines the name for itself", () => {
			track("scripts/load.sh", "const spare = 1;\nthing\n");
			rows(row);
			expectStale(unread);
		});

		it("reports a row whose caller is gone, or is a test", () => {
			rows(row);
			expectStale(unread);
			track("scripts/load.test.ts", missedCaller);
			rows({ ...row, caller: "scripts/load.test.ts" });
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain("scripts/load.test.ts no longer reads spare");
		});

		it("reports a row for a name the module no longer exports", () => {
			track("scripts/load.sh", "node scripts/load.js thing gone\n");
			rows({ ...row, name: "gone" });
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain("scripts/thing.js exports no gone; drop the row");
		});

		it("reports a row the scan no longer needs, since it finds a consumer itself", () => {
			track("scripts/load.sh", missedCaller);
			track("scripts/real.js", 'require("./thing").spare();\n');
			rows(row);
			expectStale("the scan finds a consumer of spare itself; drop the row");
		});

		it("carries the stale rows in --json", () => {
			rows(row);
			const [finding] = JSON.parse(run("--json").out).callers_stale;
			expect(finding.kind).toBe("STALE-CALLER");
			expect(finding.pin).toBe("scripts/thing.js spare <- scripts/load.sh");
		});

		it("is BROKEN on a file that is not an array of string rows", () => {
			for (const body of ["{", '{"module": "x"}', '[{"module": "x"}]']) {
				track(Callers, body);
				const r = run();
				expect(r.status).toBe(2);
				expect(r.out).toContain(
					body === "{"
						? `${Callers} is not JSON`
						: `${Callers} must be an array of {module, name, caller} rows`,
				);
			}
		});

		it("is BROKEN on a baseline that will not read, rather than reading it as absent", () => {
			fs.mkdirSync(path.join(repo, Callers));
			const r = run();
			expect(r.status).toBe(2);
			expect(r.out).toContain(`${Callers} will not read`);
		});

		it("scopes a stale row under --touching by its module, its caller or the baseline", () => {
			track("scripts/load.sh", missedCaller);
			rows(row);
			git("commit", "-qm", "kept");
			const base = git("rev-parse", "HEAD").trim();
			expect(run("--touching", base).out).not.toContain("STALE-CALLER");
			track("scripts/load.sh", "node scripts/load.js thing\n");
			expect(run("--touching", base).out).toContain(stale);
		});
	});

	it("reads the last export block, so a header comment quoting the form cannot hijack the file", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"/*\n*/\nmodule.exports = {\n\tdecoy,\n};\nfunction spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n",
		);
		const r = run();
		expect(r.out).toContain("spare");
		expect(r.out).not.toContain("decoy");
	});

	describe("a name only tests consume (#1348's §G6, #1361)", () => {
		const spare =
			"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n";

		it("reports it like a name nothing consumes, naming the tests that do", () => {
			doc(docline);
			track("scripts/thing.js", spare);
			track("scripts/thing.test.ts", 'import { spare } from "./thing";\n');
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toContain("DEAD-EXPORT  scripts/thing.js  spare");
			expect(r.out).toContain(
				"only tests consume spare — scripts/thing.test.ts",
			);
			expect(r.out).toContain(
				"Test through the program or the exports its real callers use and drop the export",
			);
			expect(r.out).toContain("a comment is no fix");
			const envelope = JSON.parse(run("--json").out);
			expect(envelope.exports_dead).toHaveLength(1);
			expect(envelope.exportsTestOnly).toBe(1);
		});

		it("counts test support as a test: a testkit, harness, fixture, stub or fake, and a fixtures directory", () => {
			doc(docline);
			track("scripts/thing.js", spare);
			for (const support of [
				"scripts/lib/thing-testkit.ts",
				"scripts/lib/gate-harness.js",
				"scripts/lib/probe-fixture.ts",
				"scripts/lib/port-stub.ts",
				"scripts/lib/fake-port.ts",
				"scripts/lib/fixtures/probe.js",
			])
				track(support, 'require("../thing").spare;\n');
			expect(JSON.parse(run("--json").out).exportsTestOnly).toBe(1);
		});

		it("leaves it unreported once one non-test file consumes it too", () => {
			doc(docline);
			track("scripts/thing.js", spare);
			track("scripts/thing.test.ts", 'import { spare } from "./thing";\n');
			track("scripts/caller.js", 'require("./thing").spare();\n');
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("exempts the main a guarded program exports for run-in-process", () => {
			doc(docline);
			track(
				"scripts/prog.js",
				"async function main() {}\n\nmodule.exports = { main };\nif (require.main === module) main();\n",
			);
			track("scripts/prog.test.ts", "runInProcessAsync(SCRIPT, [], {});\n");
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("exempts the SPEC a guarded .mts check program exports for the in-process testkit", () => {
			doc(docline);
			track(
				"scripts/check-probe.mts",
				"export const SPEC = {};\n\nif (import.meta.main) runCheck(SPEC);\n",
			);
			track(
				"scripts/check-probe.test.ts",
				'const SCRIPT = path.join(__dirname, "check-probe.mts");\ninProcess(SCRIPT, [], repo);\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("exempts the SPEC a guarded CommonJS check program exports", () => {
			doc(docline);
			track(
				"scripts/check-probe.js",
				"const SPEC = {};\n\nmodule.exports = { SPEC };\nif (require.main === module) runCheck(SPEC);\n",
			);
			track(
				"scripts/check-probe.test.ts",
				'const SCRIPT = path.join(__dirname, "check-probe.js");\ninProcess(SCRIPT, [], repo);\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("still reports a SPEC exported from a file with no entry guard", () => {
			doc(docline);
			track("scripts/check-probe.mts", "export const SPEC = {};\n");
			track(
				"scripts/check-probe.test.ts",
				'import { SPEC } from "./check-probe.mts";\n',
			);
			expect(run().out).toContain("only tests consume SPEC");
		});

		it("still reports a main exported from a file with no require.main guard, which run-in-process cannot drive", () => {
			doc(docline);
			track(
				"scripts/prog.js",
				"function main() {}\n\nmodule.exports = { main };\n",
			);
			track("scripts/prog.test.ts", 'import { main } from "./prog";\n');
			track(
				"scripts/lib/run-in-process.js",
				"const main = entry.exports?.main;\nmain();\n",
			);
			track(
				"scripts/other.js",
				"if (require.main === module) process.exit(0);\n",
			);
			expect(run().out).toContain("only tests consume main");
		});

		it("exempts a module whose header names its unbuilt caller and that caller's ticket", () => {
			doc(docline);
			track(
				"scripts/lib/early.js",
				`/*\n * Built ahead of its caller.\n * Unbuilt caller: scripts/report.js (#575)\n */\n${spare}`,
			);
			track(
				"scripts/lib/brief.js",
				`/** Unbuilt caller: scripts/report.js (#575) */\n${spare}`,
			);
			track(
				"scripts/lib/early.test.ts",
				'import { spare } from "./early";\nimport { spare } from "./brief";\n',
			);
			expect(run().out).not.toContain("DEAD-EXPORT");
		});

		it("does not exempt an unbuilt caller named without its ticket, or outside the header", () => {
			doc(docline);
			track(
				"scripts/lib/early.js",
				`/*\n * Unbuilt caller: scripts/report.js\n */\n${spare}`,
			);
			track(
				"scripts/lib/late.js",
				`/* header */\nconst x = 1;\n// Unbuilt caller: scripts/report.js (#575)\n${spare}`,
			);
			track("scripts/lib/both.test.ts", 'import { spare } from "./early";\n');
			const r = run();
			expect(r.out).toContain("scripts/lib/early.js  spare");
			expect(r.out).toContain("scripts/lib/late.js  spare");
		});

		it("scans no test-kind file as an exporter", () => {
			doc(docline);
			track("scripts/lib/fixtures/probe.js", spare);
			track(
				"scripts/lib/probe.test.ts",
				'require("./fixtures/probe").spare;\n',
			);
			expect(JSON.parse(run("--json").out).exportBlocks).toBe(0);
		});
	});

	it("judges the re-export entry form by the name it exports, not the value behind it", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"const other = { inner: 1 };\nother.inner;\n\nmodule.exports = {\n\tspare: other.inner,\n};\n",
		);
		const r = run();
		expect(r.out).toContain("DEAD-EXPORT");
		expect(r.out).toContain("spare");
	});

	it("says how many entries it could not read, rather than counting them as cleared", () => {
		doc(docline);
		track(
			"scripts/thing.js",
			"const rest = {};\nrest.x;\n\nmodule.exports = {\n\t...rest,\n};\n",
		);
		expect(run().out).toContain("1 entr(ies) were of no shape §N7 describes");
		expect(JSON.parse(run("--json").out).exportEntriesUnread).toBe(1);
	});
});

describe("the standards base beside the local file (#963)", () => {
	const basePath = "docs/code-standards-base.md";
	const anchorsPath = "scripts/code-standards-base-anchors.json";
	const base = (body: string) => track(basePath, body);
	const readBytes = (file: string) => fs.readFileSync(path.join(repo, file));
	const dead =
		"function spare() {}\nspare();\n\nmodule.exports = {\n\tspare,\n};\n";

	it("reads both documents in one run, each finding once, under the document that carries it", () => {
		track("lib/a.ts", SUBJECT);
		track("scripts/b.js", SUBJECT);
		track("scripts/dead.js", dead);
		doc("Rule — `lib/a.ts:40`\n");
		base("Rule — `scripts/b.js:40`\n");
		const r = run("--json");
		expect(r.status).toBe(0);
		const envelope = JSON.parse(r.out);
		expect(envelope.documents).toEqual([DOC, basePath]);
		expect(
			envelope.citations_stale.map(
				(f: { doc: string; pin: string }) => `${f.doc} ${f.pin}`,
			),
		).toEqual([`${DOC} lib/a.ts:40`, `${basePath} scripts/b.js:40`]);
		expect(envelope.exports_dead).toHaveLength(1);
	});

	it("names both documents in the OK line when both are read", () => {
		track("scripts/b.js", SUBJECT);
		doc('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		base('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`2 citation(s) across 1 file(s) in ${DOC} and ${basePath} resolve`,
		);
	});

	it("reads the local file alone where the repo has no base, as an adopter's run does", () => {
		track("lib/a.ts", SUBJECT);
		doc("Rule — `lib/a.ts:40`\n");
		const envelope = JSON.parse(run("--json").out);
		expect(envelope.documents).toEqual([DOC]);
		expect(run().out).not.toContain(basePath);
	});

	it("reads the base alone where the repo keeps no local file, rather than skipping", () => {
		track("scripts/b.js", SUBJECT);
		base("Rule — `scripts/b.js:40`\n");
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).not.toContain("SKIP");
		expect(r.out).toContain(`OUT-OF-RANGE  ${basePath}:1  scripts/b.js:40`);
	});

	it("warns, exit 0, on a base line pin into a file the release leaves behind, naming the base line and the pin", () => {
		track("scripts/release-contains.js", SUBJECT);
		doc("Rule — see the base\n");
		base(
			'Rule — `scripts/release-contains.js:2-4` *"the quoted sentence lives here"*\n',
		);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`UNSHIPPED  ${basePath}:1  scripts/release-contains.js:2-4`,
		);
		expect(r.out).toContain(
			"the release leaves scripts/release-contains.js behind",
		);
	});

	it("warns on a base line pin into a test file, which no release ships, naming the base line and the pin and asking for a shipped file", () => {
		track("scripts/a.test.ts", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `scripts/a.test.ts:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(`UNSHIPPED  ${basePath}:1  scripts/a.test.ts:2-4`);
		expect(r.out).toContain("pin a shipped file");
	});

	it("warns on a base line pin cited by bare file name, which opens nothing at the plugin root", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain("UNSHIPPED");
		expect(r.out).toContain("cite scripts/b.js in full");
	});

	it("never calls a shipped base line pin UNSHIPPED", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.out).toContain("OK:");
		expect(r.out).not.toContain("UNSHIPPED");
	});

	it("never calls a shipped root-level file's line pin a bare name — it opens at the plugin root as cited", () => {
		track("ruff.toml", SUBJECT);
		doc("Rule — see the base\n");
		base('Rule — `ruff.toml:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.out).toContain("OK:");
		expect(r.out).not.toContain("UNSHIPPED");
	});

	it("warns UNSHIPPED on a base line pin naming no file, or a missing one, which the release refuses too (#1259)", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base("Absent — `scripts/gone.js:1`.\nNo path — `:4`.\n");
		const r = run();
		expect(r.out).toContain(`UNSHIPPED  ${basePath}:1  scripts/gone.js:1`);
		expect(r.out).toContain("no file opens at scripts/gone.js");
		expect(r.out).toContain(`UNSHIPPED  ${basePath}:2  :4`);
		expect(r.out).toContain("it names no file");
		expect(r.out).toContain("pin a shipped file");
	});

	it("warns UNSHIPPED on exactly the base line pins the release refuses (#1259)", async () => {
		const { buildTree } = await import("./lib/plugin-tree.js");
		track("scripts/b.js", SUBJECT);
		track("scripts/release-contains.js", SUBJECT);
		track("scripts/a.test.ts", SUBJECT);
		track("ruff.toml", SUBJECT);
		doc("Rule — see the base\n");
		base(
			[
				"Shipped — `scripts/b.js:2-4`.",
				"Left behind — `scripts/release-contains.js:2`.",
				"A test — `scripts/a.test.ts:2`.",
				"Bare name — `b.js:2`.",
				"Absent — `scripts/gone.js:1`.",
				"No path — `:4`.",
				"A directory — `scripts:1`.",
				"Shipped at the root — `ruff.toml:2`.",
				"",
			].join("\n"),
		);
		const warned = JSON.parse(run("--json").out)
			.citations_stale.filter((f: { kind: string }) => f.kind === "UNSHIPPED")
			.map((f: { docLine: number }) => f.docLine);
		track("self-plugin/hooks/hooks.json", JSON.stringify({ hooks: {} }));
		let message = "";
		try {
			buildTree(repo, path.join(repo, "out"));
		} catch (err) {
			message = (err as Error).message;
		}
		const pinFault =
			message
				.split("\n")
				.find((l) => l.startsWith(`${basePath} carries line pins`)) ?? "";
		const refused = [...pinFault.matchAll(/\(line (\d+)\)/g)].map((m) =>
			Number(m[1]),
		);
		expect(refused).toEqual([2, 3, 4, 5, 6, 7]);
		expect(warned).toEqual(refused);
	});

	it("says which document went unread when the other one was read", () => {
		track("scripts/b.js", SUBJECT);
		base('Rule — `scripts/b.js:2-4` *"the quoted sentence lives here"*\n');
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(`${DOC} could not be read`);
		expect(r.out).toContain("its citations go unchecked");
	});

	it("never judges the local file's line pins for shipping — they are read in the repo", () => {
		track("scripts/release-contains.js", SUBJECT);
		doc(
			'Rule — `scripts/release-contains.js:2-4` *"the quoted sentence lives here"*\n',
		);
		base("Rule — no pins\n");
		expect(run().out).not.toContain("UNSHIPPED");
	});

	it("names the base's own anchors file and --review command for an unanchored base line pin", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base("Rule — `scripts/b.js:5-6`\n");
		const r = run();
		expect(r.out).toContain(`no entry in ${anchorsPath}`);
		expect(r.out).toContain(`--review ${basePath} scripts/b.js:5-6`);
	});

	it("re-anchors the base alone on --review naming it, leaving the local anchors file byte-identical", () => {
		track("lib/a.ts", SUBJECT);
		track("scripts/b.js", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		base("Rule — `scripts/b.js:5-6`\n");
		expect(run("--review").status).toBe(0);
		const local = readBytes(ANCHORS);
		expect(run("--review", basePath).status).toBe(0);
		expect(readBytes(ANCHORS).equals(local)).toBe(true);
		expect(Object.keys(JSON.parse(readBytes(anchorsPath).toString()))).toEqual([
			"scripts/b.js:5-6",
		]);
		expect(run().out).toContain("OK:");
	});

	it("re-anchors the local file alone on a bare --review, leaving the base anchors file byte-identical", () => {
		track("lib/a.ts", SUBJECT);
		track("scripts/b.js", SUBJECT);
		doc("Rule — `lib/a.ts:5-6`\n");
		base("Rule — `scripts/b.js:5-6`\n");
		expect(run("--review", basePath).status).toBe(0);
		const kept = readBytes(anchorsPath);
		expect(run("--review").status).toBe(0);
		expect(readBytes(anchorsPath).equals(kept)).toBe(true);
		expect(Object.keys(readAnchors())).toEqual(["lib/a.ts:5-6"]);
	});

	it("scopes --touching by the base's own changed lines, not the local file's", () => {
		track("scripts/b.js", SUBJECT);
		doc("Rule — see the base\n");
		base("Rule — nothing yet\n");
		git("commit", "-q", "-m", "both documents");
		base("Rule — nothing yet\nRule — `scripts/b.js:40`\n");
		const r = run("--touching", "HEAD");
		expect(r.out).toContain(`OUT-OF-RANGE  ${basePath}:2  scripts/b.js:40`);
	});
});

describe("pythonRoutes against the local route table (#1863)", () => {
	const Config = ".claude/workflow-core.json";
	const Table = [
		"## Route rows",
		"",
		"| Path | Code kind |",
		"|---|---|",
		"| `scripts/**/test_*.py`, `scripts/evidence_test_support.py` | test |",
		"| `scripts/**/*.py` | program |",
		"",
	].join("\n");
	const routes = (pythonRoutes: Record<string, string>) =>
		track(Config, JSON.stringify({ pythonRoutes }));
	const commit = (msg: string) => git("commit", "-m", msg);

	it("names a local row pythonRoutes lacks, at its table line, and never gates", () => {
		doc(Table);
		routes({ "scripts/**/test_*.py": "test", "scripts/**/*.py": "program" });
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			`ROUTE-DRIFT  ${DOC}:5  scripts/evidence_test_support.py`,
		);
		expect(r.out).toContain("The table wins");
		expect(r.out).not.toContain("Fix the\n  DOCUMENT");
	});

	it("names a pythonRoutes row no table row holds against the config", () => {
		doc(Table);
		routes({
			"scripts/**/test_*.py": "test",
			"scripts/evidence_test_support.py": "test",
			"scripts/gone.py": "test",
			"scripts/**/*.py": "program",
		});
		expect(run().out).toContain(`ROUTE-DRIFT  ${Config}  scripts/gone.py`);
	});

	it("says the copies agree, and carries no route finding in --json", () => {
		doc(Table);
		routes({
			"scripts/**/test_*.py": "test",
			"scripts/evidence_test_support.py": "test",
			"scripts/**/*.py": "program",
		});
		expect(run().out).toContain(
			"pythonRoutes agrees with the 3 route row(s) reaching Python",
		);
		const envelope = JSON.parse(run("--json").out);
		expect(envelope.routes_drift).toEqual([]);
	});

	it("scopes a dropped table row into --touching by the document, though no changed line holds it", () => {
		doc(Table);
		routes({
			"scripts/**/test_*.py": "test",
			"scripts/evidence_test_support.py": "test",
			"scripts/**/*.py": "program",
		});
		commit("copies agree");
		const scopeRev = git("rev-parse", "HEAD").trim();

		doc(Table.replace(", `scripts/evidence_test_support.py`", ""));
		const r = run("--touching", scopeRev);
		expect(r.out).toContain(
			`ROUTE-DRIFT  ${Config}  scripts/evidence_test_support.py`,
		);
	});

	it("leaves pre-existing drift out of a --touching diff that reaches neither copy", () => {
		doc(Table);
		routes({ "scripts/**/*.py": "program" });
		commit("drift already there");
		const scopeRev = git("rev-parse", "HEAD").trim();

		track("lib/a.ts", SUBJECT);
		const r = run("--touching", scopeRev);
		expect(r.out).not.toContain("ROUTE-DRIFT");
		expect(r.out).not.toContain("pythonRoutes agrees");
	});
});
