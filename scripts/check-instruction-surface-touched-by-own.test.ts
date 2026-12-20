// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchorPayloads,
	BASELINE,
	buildPrinting,
	commit,
	dir,
	editAnchors,
	git,
	gitRepoFixture,
	LIB_CORE,
	labelTakes,
	NEW_TRIED_OUTPUT,
	readLibCoreRow,
	run,
	SILENT_TRIED_OUTPUT,
	startFrom,
	TRIED_PAYLOADS,
	write,
} from "./lib/check-instruction-surface-testkit.ts";

const headSha = () => git("rev-parse", "HEAD").trim();
const anchorsText = () => fs.readFileSync(path.join(dir, BASELINE), "utf8");

const RULE = "docs/agents/rules/tried.txt";
const coreSaying = (deny: string) =>
	`const fs = require("node:fs");\nconst { TRIED_WAY } = require("./takes-label.js");\nconst { parseCommand } = require("./shell-parse.js");\nconst readRuleText = (id) => fs.readFileSync("docs/agents/rules/" + id + ".txt", "utf8").trim();\nmodule.exports = { decide: (c) => parseCommand(c) && { deny: ${deny} } };\n`;
const SAID = 'TRIED_WAY + " " + readRuleText("tried")';
const OWN_PAYLOADS = [
	{
		name: "own",
		...buildPrinting(`require("./${LIB_CORE}").decide("x").deny`),
	},
];

const anchorOwnRow = () => {
	write(RULE, "Rule one.\n");
	write(LIB_CORE, coreSaying(SAID));
	anchorPayloads(OWN_PAYLOADS);
};

const OWN_MOVED =
	/Its census payload own prints differently at HEAD than at its anchor [0-9a-f]{9}, with its own code or a rule file it prints: own still exit 0, stdout, its wording moved, so the lander will not re-anchor it\./;

const expectOwed = () => {
	const r = run("--touched-by", "HEAD");
	expect(r.status).toBe(0);
	expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/);
	expect(r.out).toContain(`--rebaseline --only ${LIB_CORE}`);
	expect(r.out).not.toContain("moved only the wording");
	expect(r.out).not.toContain("No re-measure is owed");
	return r;
};

const expectLeftByLander = () => {
	const before = anchorsText();
	const r = run("--reanchor-replayed");
	expect(r.status).toBe(0);
	expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/);
	expect(r.out).toContain(
		", its own code or a rule file it prints moved with them",
	);
	expect(anchorsText()).toBe(before);
};

describe("--touched-by on a row whose own code or rule file moved (#8179)", () => {
	const { libCoreRepo } = gitRepoFixture();

	it("reads an edit to the guard's own code that rewords its output as own-moved, owed", () => {
		startFrom(libCoreRepo);
		anchorOwnRow();
		write(LIB_CORE, coreSaying(`"Now: " + ${SAID}`));
		commit("reword the guard's own code");
		expect(expectOwed().out).toMatch(OWN_MOVED);
		expectLeftByLander();
	});

	it("reads an edit to a rule file the guard prints that rewords its output as own-moved, owed", () => {
		startFrom(libCoreRepo);
		anchorOwnRow();
		write(RULE, "Rule one, reworded.\n");
		commit("reword the rule");
		const r = expectOwed();
		expect(r.out).toMatch(OWN_MOVED);
		expectLeftByLander();
	});

	it("reads an edit to the guard's own code that prints the same as unchanged, which the lander re-anchors and nobody owes", () => {
		startFrom(libCoreRepo);
		anchorOwnRow();
		const was = readLibCoreRow();
		write(LIB_CORE, coreSaying(`[${SAID}].join("")`));
		commit("restructure the guard's own code, same output");
		const r = run("--touched-by", "HEAD");
		expect(r.status).toBe(0);
		expect(r.out).toContain(`${LIB_CORE} (anchored ${was.digest}, now `);
		expect(r.out).toMatch(
			/its payloads print the same at HEAD as at its anchor [0-9a-f]{9}\. No re-measure is owed\./,
		);
		expect(r.out).toContain(
			"HEAD left no census row owing a re-measure: 1 replay unchanged and 0 reworded, for the lander to re-anchor.",
		);
		expect(r.out).not.toMatch(/GUARD-CHANGED/);
		expect(r.out).not.toContain("re-measure it:");

		const landed = run("--reanchor-replayed");
		expect(landed.status).toBe(0);
		expect(landed.out).toContain(`Re-anchored at ${headSha().slice(0, 9)}`);
		const now = readLibCoreRow();
		expect(now.anchoredAt).toBe(headSha());
		expect(now.source).toBe(`replay @${headSha().slice(0, 9)}`);
		expect(now.ownDigest).not.toBe(was.ownDigest);
		expect(now.verdict).toBe(was.verdict);
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	});

	it("reads a row with no own digest whose payload a library only reworded as own-moved, owed", () => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		editAnchors((live) => {
			delete live.guards[LIB_CORE].ownDigest;
		});
		commit("drop the own digest");
		labelTakes(NEW_TRIED_OUTPUT);
		commit("reword the lib");
		const r = expectOwed();
		expect(r.out).toMatch(
			/Its census payload tried prints differently at HEAD than at its anchor [0-9a-f]{9}, with its own code or a rule file it prints: tried still exit 0, stdout, its wording moved, so the lander will not re-anchor it\./,
		);
		expectLeftByLander();
		expect(readLibCoreRow().ownDigest).toBeUndefined();
	});
});

describe("--touched-by on a plain commit to a row already stale (#8297)", () => {
	const { libCoreRepo } = gitRepoFixture();
	const afterNeighbour = (expr: string) => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		labelTakes(expr);
		commit("neighbour");
	};

	const expectNothingOwed = () => {
		const r = run("--touched-by", "HEAD");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(
			/each already owed a re-measure before it and it moved none further[^\n]*\n {2}scripts\/lib\/issue-create-label\.js \(through scripts\/lib\/takes-label\.js\) \(anchored/,
		);
		expect(r.out).toMatch(/^OK: HEAD owes no census row a re-measure/m);
		expect(r.out).not.toMatch(/GUARD-CHANGED|--rebaseline --only/);
	};

	it("owes nothing where the outcome had moved before the commit and it moved none further", () => {
		afterNeighbour(SILENT_TRIED_OUTPUT);
		labelTakes('"".trim()');
		commit("tidy the lib");
		expectNothingOwed();
	});

	it("owes nothing where the guard's own code had moved before the commit and it only reworded a library", () => {
		startFrom(libCoreRepo);
		anchorOwnRow();
		write(LIB_CORE, coreSaying(`"Now: " + ${SAID}`));
		commit("neighbour rewords the guard's own code");
		labelTakes(NEW_TRIED_OUTPUT);
		commit("reword the lib");
		expectNothingOwed();
	});

	it("owes the outcome move where the row was only reworded before the commit (pair: owes nothing where the outcome had moved)", () => {
		afterNeighbour(NEW_TRIED_OUTPUT);
		labelTakes(SILENT_TRIED_OUTPUT);
		commit("silence the lib");
		expectOwed();
	});

	it("owes a row the commit moved to a further outcome (pair: owes nothing where the outcome had moved)", () => {
		afterNeighbour(SILENT_TRIED_OUTPUT);
		labelTakes("process.exit(3)");
		commit("break the lib");
		expectOwed();
	});

	it("owes a row whose payload did not finish before the commit (pair: owes nothing where the outcome had moved)", () => {
		afterNeighbour('process.kill(process.pid, "SIGKILL")');
		labelTakes(SILENT_TRIED_OUTPUT);
		commit("silence the lib");
		expectOwed();
	});

	it("owes a row whose own code the commit moved again (pair: owes nothing where the guard's own code had moved)", () => {
		startFrom(libCoreRepo);
		anchorOwnRow();
		write(LIB_CORE, coreSaying(`"Now: " + ${SAID}`));
		commit("neighbour rewords the guard's own code");
		write(LIB_CORE, coreSaying(`"Then: " + ${SAID}`));
		commit("reword it again");
		expectOwed();
	});
});

describe("the plain status run's label on a row stale at HEAD (#8179)", () => {
	const { libCoreRepo } = gitRepoFixture();
	const stale = (expr: string) => {
		startFrom(libCoreRepo);
		anchorPayloads(TRIED_PAYLOADS);
		labelTakes(expr);
		commit("change the lib");
	};
	const changedLine = (out: string) =>
		out
			.split("\n")
			.find((l) => /GUARD-CHANGED\s+scripts\/lib\/issue-create-label/.test(l));

	it.each([[[]], [["--warn"]]])(
		"labels a row only reworded on main reworded, with nothing owed (%j)",
		(args: string[]) => {
			stale(NEW_TRIED_OUTPUT);
			const line = changedLine(run(...args).out);
			expect(line).toContain(
				" — reworded: the lander re-anchors it at the next landing, and nothing is owed.",
			);
			expect(line).not.toContain("owed: ");
		},
	);

	it.each([[[]], [["--warn"]]])(
		"labels a row whose outcome moved on main owed, naming the move and the re-anchor (%j)",
		(args: string[]) => {
			stale(SILENT_TRIED_OUTPUT);
			const line = changedLine(run(...args).out);
			expect(line).toContain(
				` — owed: the ticket whose commits moved it re-measures it, then runs  node scripts/check-instruction-surface.js --rebaseline --only ${LIB_CORE}; on main, no later session owes it, and it is a findings-log sighting under scripts/instruction-surface-anchors.json check-instruction-surface bookkeeping (outcome-moved: tried from exit 0, stdout to exit 0, no stdout).`,
			);
			expect(line).not.toContain("nothing is owed");
		},
	);

	it("labels a row whose own code moved its output on main owed as own-moved", () => {
		startFrom(libCoreRepo);
		write(RULE, "Rule one.\n");
		write(LIB_CORE, coreSaying(SAID));
		anchorPayloads(OWN_PAYLOADS);
		write(RULE, "Rule one, reworded.\n");
		commit("reword the rule");
		const line = changedLine(run().out);
		expect(line).toMatch(
			/ — owed: the ticket whose commits moved it re-measures it, then runs {2}node scripts\/check-instruction-surface\.js --rebaseline --only scripts\/lib\/issue-create-label\.js; on main, no later session owes it, and it is a findings-log sighting under scripts\/instruction-surface-anchors\.json check-instruction-surface bookkeeping \(own-moved: own still exit 0, stdout, its wording moved\)\./,
		);
	});
});
