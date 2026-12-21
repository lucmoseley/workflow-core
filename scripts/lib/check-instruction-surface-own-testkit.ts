import { expect } from "vitest";
import {
	anchorPayloadsIn,
	buildPrinting,
	gitRepoFixture,
	LIB_CORE,
	run,
	TRIED_PAYLOADS,
} from "./check-instruction-surface-testkit.ts";
import { defineTemplate } from "./git-fixture.ts";
import { writeIn } from "./repo-tree-testkit.ts";

export const RULE = "docs/agents/rules/tried.txt";
export const buildCoreSaying = (deny: string) =>
	`const fs = require("node:fs");\nconst { TRIED_WAY } = require("./takes-label.js");\nconst { parseCommand } = require("./shell-parse.js");\nconst readRuleText = (id) => fs.readFileSync("docs/agents/rules/" + id + ".txt", "utf8").trim();\nmodule.exports = { decide: (c) => parseCommand(c) && { deny: ${deny} } };\n`;
export const SAID = 'TRIED_WAY + " " + readRuleText("tried")';
const OWN_PAYLOADS = [
	{
		name: "own",
		...buildPrinting(`require("./${LIB_CORE}").decide("x").deny`),
	},
];

const anchorOwnRowIn = (at: string) => {
	writeIn(at, RULE, "Rule one.\n");
	writeIn(at, LIB_CORE, buildCoreSaying(SAID));
	anchorPayloadsIn(at, OWN_PAYLOADS);
};

export const anchoredRepos = () => {
	const { libCoreRepo } = gitRepoFixture();
	const anchoredFrom = (anchor: (at: string) => void) =>
		defineTemplate((at) => {
			libCoreRepo.instantiate(at);
			anchor(at);
		});
	return {
		ownRepo: anchoredFrom(anchorOwnRowIn),
		triedRepo: anchoredFrom((at) => anchorPayloadsIn(at, TRIED_PAYLOADS)),
	};
};

export const expectOwed = () => {
	const r = run("--touched-by", "HEAD");
	expect(r.status).toBe(0);
	expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/);
	expect(r.out).toContain(`--rebaseline --only ${LIB_CORE}`);
	expect(r.out).not.toContain("moved only the wording");
	expect(r.out).not.toContain("No re-measure is owed");
	return r;
};

export const expectNothingOwed = () => {
	const r = run("--touched-by", "HEAD");
	expect(r.status).toBe(0);
	expect(r.out).toMatch(
		/each already owed a re-measure before it and it moved none further[^\n]*\n {2}scripts\/lib\/issue-create-label\.js \(through scripts\/lib\/takes-label\.js\) \(anchored/,
	);
	expect(r.out).toMatch(/^OK: HEAD owes no census row a re-measure/m);
	expect(r.out).not.toMatch(/GUARD-CHANGED|--rebaseline --only/);
};
