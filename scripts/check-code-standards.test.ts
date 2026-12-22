// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	ANCHORS,
	codeStandardsSandbox,
	DOC,
	doc,
	git,
	readAnchors,
	repo,
	run,
	runAt,
	SUBJECT,
	track,
} from "./lib/code-standards-testkit.ts";

codeStandardsSandbox();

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
