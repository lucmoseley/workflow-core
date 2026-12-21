// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	add,
	atomicityPerCase,
	commit,
	edit,
	faults,
	git,
	looseObject,
	readFaultReasons,
	repo,
	run,
} from "./registry-atomicity-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

atomicityPerCase();

describe("a needle keyed on wording that moved (mantahostels#2708)", () => {
	const keyOn = (text: string) =>
		edit(
			"scripts/guard-fire-needles.json",
			`${JSON.stringify({ guards: { "guard-existing.sh": { needles: [{ id: "n1", kind: "deny", text }] } } }, null, 2)}\n`,
		);

	const atHead = (text: string) => {
		keyOn(text);
		edit(
			"scripts/guard-existing.sh",
			`#!/usr/bin/env bash\ndeny ${shellQuote(text)}\n`,
		);
		git(repo, "add", "-A");
		git(repo, "commit", "-qm", "needle and its printer");
	};

	it("denies a commit that rewords the guard and leaves the needle behind, naming the needle and quoting the old wording", () => {
		atHead("the OLD wording");
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		const v = run(commit("scripts/guard-existing.sh"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(
			"keys a needle on, and the needle does not move",
		);
		expect(v.reason).toContain("guard-existing.sh / n1");
		expect(v.reason).toContain("the OLD wording");
	});

	it("denies it even where the needle is corrected on disk but left out of the pathspec", () => {
		atHead("the OLD wording");
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		keyOn("the NEW wording");
		expect(run(commit("scripts/guard-existing.sh")).denied).toBe(true);
	});

	it("allows the reword where the needle moves in the same commit", () => {
		atHead("the OLD wording");
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		keyOn("the NEW wording");
		expect(
			run(commit("scripts/guard-existing.sh scripts/guard-fire-needles.json"))
				.denied,
		).toBe(false);
	});

	const patchOf = (...rels: string[]) => {
		fs.writeFileSync(
			path.join(repo, "p.diff"),
			git(repo, "diff", "HEAD", "-U0", "--", ...rels),
		);
		git(repo, "checkout", "-q", "HEAD", "--", ...rels);
	};

	it("denies a --patch reword that leaves the needle behind, judged on the patch and not the disk copy (#2897)", () => {
		atHead("the OLD wording");
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		patchOf("scripts/guard-existing.sh");
		const v = run("node scripts/commit-paths.js -m x --patch p.diff");
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("guard-existing.sh / n1");
	});

	it("allows a --patch reword whose needle moves in the same patch (#2897)", () => {
		atHead("the OLD wording");
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		keyOn("the NEW wording");
		patchOf("scripts/guard-existing.sh", "scripts/guard-fire-needles.json");
		expect(run("node scripts/commit-paths.js -m x --patch p.diff").denied).toBe(
			false,
		);
		expect(faults).toEqual([]);
	});

	it("allows, saying so, when the staged copy of a printer cannot be read (#2897)", () => {
		atHead("the OLD wording");
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		git(repo, "add", "--", "scripts/guard-existing.sh");
		fs.writeFileSync(
			looseObject(":scripts/guard-existing.sh"),
			"not a git object",
		);
		expect(run('git commit -m "x"').denied).toBe(false);
		expect(faults.join(" ")).toContain(
			"could not read the copy of scripts/guard-existing.sh this commit lands",
		);
	});

	it("denies a needle ARRIVING keyed on wording nothing prints, and says which limb", () => {
		keyOn("wording no file in this tree carries");
		const v = run(commit("scripts/guard-fire-needles.json"));
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("Keyed by a needle this commit ADDS");
		expect(v.reason).not.toContain("put the old wording back");
	});

	it("allows a commit that lands nothing the corpus reads", () => {
		atHead("the OLD wording");
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		add("README.md", "unrelated\n");
		expect(run(commit("README.md")).denied).toBe(false);
		expect(readFaultReasons()).toEqual([]);
	});

	it("allows, saying so, when HEAD's needle registry cannot be read", () => {
		atHead("the OLD wording");
		fs.writeFileSync(
			looseObject("HEAD:scripts/guard-fire-needles.json"),
			"not a git object",
		);
		edit(
			"scripts/guard-existing.sh",
			"#!/usr/bin/env bash\ndeny 'the NEW wording'\n",
		);
		const v = run(commit("scripts/guard-existing.sh"));
		expect(v.denied).toBe(false);
		expect(readFaultReasons().join(" ")).toContain(
			"the needle-drift scan failed",
		);
	});
});

describe("a target reached through a variable (#313, #327)", () => {
	const unset =
		"`$UNSET_327` is unset in this call; shell variables do not carry over between Bash calls.";

	it("judges an unset variable's `cd` as the cwd, and says why", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run(`cd "$UNSET_327" && ${commit("scripts/check-new.js")}`);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(unset);
		expect(v.reason).toContain("scripts/check-new.js is a new checker");
	});

	it("judges an unset variable's `git -C` the same way", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run('git -C "$UNSET_327" commit -m "x" -- scripts/check-new.js');
		expect(v.denied).toBe(true);
		expect(v.reason).toContain(unset);
	});

	it("leaves the line out where the tree resolved on its own", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run(commit("scripts/check-new.js"));
		expect(v.denied).toBe(true);
		expect(v.reason).not.toContain("is unset in this call");
	});

	it("allows a `$(…)` target, and records that it did", () => {
		add("scripts/check-new.js", "// new\n");
		expect(run(`cd "$(pwd)" && ${commit("scripts/check-new.js")}`).denied).toBe(
			false,
		);
		expect(readFaultReasons()).toEqual([
			expect.stringMatching(
				/could not resolve the working tree for a git commit/,
			),
		]);
	});

	it("judges an unset variable's default-value `cd` as its default (#7042)", () => {
		add("scripts/check-new.js", "// new\n");
		const v = run(`cd "\${UNSET_327:-.}" && ${commit("scripts/check-new.js")}`);
		expect(v.denied).toBe(true);
		expect(v.reason).toContain("scripts/check-new.js is a new checker");
		expect(readFaultReasons()).toEqual([]);
	});
});
