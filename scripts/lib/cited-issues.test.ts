// @vitest-environment node
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	buildBareCitationGrep,
	citedIssues,
	namedRepo,
	parseCitations,
} from "./cited-issues.js";
import { issuesIn } from "./dispatch-ledger.js";
import { CITATION_REPO } from "./exempt-markers.js";
import {
	defineTemplate,
	identityRepoTemplate,
	scratchPerCase,
} from "./git-fixture.ts";
import { compileEre } from "./posix-ere.js";
import { qualifyProse } from "./qualify-citations.js";

const CASES: [string, number[]][] = [
	["see #12.", [12]],
	["(#12, #13)", [12, 13]],
	["&#12;", []],
	["{#12}", []],
	["$#12", []],
	["##12", []],
	["#12a", []],
	["(-#12)", [12]],
	["#10-#12", [10, 12]],
	["#10/#12", [10, 12]],
	["/#12", [12]],
	["foo-#12", [12]],
	["pre-#129 too", [129]],
	[".#12", [12]],
	["#10.#12", [10, 12]],
	["foo.#12", []],
	["owner/#12", []],
	["repo#12", []],
	["owner/repo#12", []],
	["my.repo#12", []],
	["é#12", [12]],
	["é.#12", [12]],
	["#12é", [12]],
];

describe("citedIssues", () => {
	it.each(CASES)("reads %s as citing %j", (text, want) => {
		expect([...citedIssues(text)]).toEqual(want);
	});
});

describe("a dash before #N (#7659)", () => {
	it("reads a word-dash citation bare, as shipped prose writes pre-#129, where repo#12 stays qualified", () => {
		expect([...citedIssues("pre-#129 and repo#12")]).toEqual([129]);
	});
});

describe("the extractors built on it agree with citedIssues", () => {
	it.each(CASES)(
		"the dispatch ledger and the qualifier read %s alike",
		(text, want) => {
			expect(issuesIn(`note ${text}`)).toEqual(want);
			const qualified = qualifyProse(text);
			expect(qualified.split(`${CITATION_REPO}#`).length - 1).toBe(want.length);
		},
	);

	it.each(CASES)("the git grep twin reads %s alike", (text, want) => {
		for (const n of want.length > 0 ? want : [12]) {
			const re = compileEre(buildBareCitationGrep(n));
			if (!re) throw new Error("the grep twin is no ERE compileEre reads");
			expect(re.test(text)).toBe(want.includes(n));
		}
	});
});

describe("git's own grep under a UTF-8 locale (#7668)", () => {
	const env = { ...process.env, LC_ALL: "C.UTF-8" };
	const git = (repo: string, ...args: string[]) =>
		execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", env });
	const casesRepo = defineTemplate((dir) => {
		identityRepoTemplate(dir);
		for (const [text] of CASES)
			git(
				dir,
				"commit",
				"-q",
				"--allow-empty",
				"--cleanup=verbatim",
				"-m",
				text,
			);
	});
	const scratch = scratchPerCase("cited-grep-");

	it("finds the same commits the parser cites, non-ASCII letters included", () => {
		const repo = casesRepo.instantiate(scratch());
		for (const n of new Set(CASES.flatMap(([, want]) => want))) {
			const found = git(
				repo,
				"log",
				"-E",
				"--format=%s",
				`--grep=${buildBareCitationGrep(n)}`,
			);
			const want = CASES.filter(([, w]) => w.includes(n)).map(([t]) => t);
			expect(found.split("\n").filter(Boolean).sort()).toEqual(want.sort());
		}
	});
});

describe("namedRepo", () => {
	it.each([
		["o/r", "o/r"],
		["Workflow-Core", "Workflow-Core"],
		["github.com/o/r", "o/r"],
		["-workflow-core", null],
		["repo", null],
		[null, null],
	])("reads %j as naming %j", (qualifier, want) => {
		expect(namedRepo(qualifier)).toBe(want);
	});
});

describe("parseCitations", () => {
	it("marks a repo-qualified citation not bare and keeps its span", () => {
		const [c] = parseCitations("see repo#7 Q1");
		expect(c).toEqual({
			n: 7,
			written: "#7",
			index: 8,
			end: 10,
			qualifier: "repo",
		});
	});

	it.each([
		["see #7", null],
		["(-#7)", null],
		["owner/repo#7", "owner/repo"],
		["(-my.repo#7)", "-my.repo"],
		["see .github#7", ".github"],
		["foo.#7", "foo."],
	])("reads %s's qualifier as %j", (text, qualifier) => {
		expect(parseCitations(text)[0]?.qualifier).toBe(qualifier);
	});

	it("drops what is no citation at all, qualified or not", () => {
		expect(parseCitations("&#12; {#13} $#14 ##15")).toEqual([]);
	});
});
