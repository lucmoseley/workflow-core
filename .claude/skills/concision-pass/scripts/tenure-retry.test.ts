// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { orFallback } from "../../../../scripts/lib/caught.js";
import { keptSpawn } from "../../../../scripts/lib/kept-spawn.js";
import {
	commit,
	ghStub,
	git,
	repo,
	run,
	SENTENCE,
	setUpTenureRepo,
	TENURE,
	write,
} from "./tenure-testkit.ts";

setUpTenureRepo();

const stubGhHanging = () => {
	fs.writeFileSync(
		ghStub,
		`#!/bin/sh\necho $$ > "${ghStub}.pid"\nexec sleep 60\n`,
		{ mode: 0o755 },
	);
};

describe("the retry ladder", () => {
	it("finds the commit that settled a rule, not the commit that reflowed it (mantahostels#1147)", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Stop a reward code being redeemed twice");
		write(
			"doc.md",
			"A reward code is single use\nand expires ninety days after it is issued.\n",
		);
		commit("doc.md", "Reflow the whole document");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("longest fragment that cannot span a line break");
		expect(out).toContain("Stop a reward code being redeemed twice");
	});

	it("shows the commit that settled a rule when a later rename hides it from the pathspec (mantahostels#1147)", () => {
		write("old.md", `${SENTENCE}\n`);
		commit("old.md", "Stop a reward code being redeemed twice");
		git("mv", "old.md", "new.md");
		git("commit", "-m", "Rename old.md to new.md");

		const { code, out } = run(SENTENCE, "new.md");

		expect(code).toBe(0);
		expect(out).toContain("Rename old.md to new.md");
		expect(out).toContain("which new.md's own history cannot see");
		expect(out).toContain("Stop a reward code being redeemed twice");
	});

	it("says nothing about a second rung where the pathspec already saw every commit", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Stop a reward code being redeemed twice");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).not.toContain("cannot see");
	});

	it("resolves a quotation whose line breaks are not the file's", () => {
		write(
			"doc.md",
			"A reward code is single use\nand expires ninety days after it is issued.\n",
		);
		commit("doc.md", "add the rule");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("phrase at doc.md:1");
	});

	it("resolves a quotation spanning a block comment's ` * ` line wrap (mantahostels#3169)", () => {
		write(
			"doc.md",
			"/**\n * A reward code is single use and expires ninety\n * days after it is issued.\n */\n",
		);
		commit("doc.md", "add the rule");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("phrase at doc.md:2");
	});

	it("does not treat a run of `*` with no whitespace on either side as a gap (mantahostels#3169)", () => {
		write(
			"doc.md",
			"A reward code is single*use and expires ninety days after it is issued.\n",
		);
		commit("doc.md", "add the rule");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(3);
		expect(out).toContain("UNRESOLVED: that phrase is not in doc.md");
	});

	it("also crosses a Markdown list boundary, the same shape as a comment marker (mantahostels#3169)", () => {
		write("doc.md", "the rule\n* applies to partners\nand nobody else.\n");
		commit("doc.md", "add the rule");

		const { code, out } = run("the rule applies", "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("phrase at doc.md:1");
	});

	it("finds the commit that settled a rule, not the commit that wrapped it into a comment (mantahostels#3169)", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Stop a reward code being redeemed twice");
		write(
			"doc.md",
			"/**\n * A reward\n * code is single use and expires ninety days after it is issued.\n */\n",
		);
		commit("doc.md", "Reflow into a doc comment");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("Stop a reward code being redeemed twice");
		expect(out).not.toContain("none in doc.md itself");
	});

	it("names the commit that wrote a line a later commit reworded, which -S on the current wording cannot see (#763)", () => {
		write("doc.md", "A reward code may be redeemed once.\n");
		commit("doc.md", "Stop a reward code being redeemed twice");
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Tighten the wording across the document");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("git log -L");
		expect(out).toContain("Stop a reward code being redeemed twice");
	});

	it("follows the line to its writer when the working tree has shifted it (#763)", () => {
		write("doc.md", "A reward code may be redeemed once.\n");
		commit("doc.md", "Stop a reward code being redeemed twice");
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Tighten the wording across the document");
		write("doc.md", `new heading\n\nintro\n\n${SENTENCE}\n`);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("phrase at doc.md:5");
		expect(out).toContain("Stop a reward code being redeemed twice");
	});

	it("prints a commit both rungs found once, not its body twice (#763)", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Stop a reward code being redeemed twice\n\nBODY-MARKER");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out.split("BODY-MARKER")).toHaveLength(2);
		expect(out).toContain("(body above)");
	});

	it("reports a string no commit ever carried as a real absence, both rungs run", () => {
		write("doc.md", "placeholder\n");
		commit("doc.md", "add the file");
		write("doc.md", `${SENTENCE}\n`);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("none, with and without the pathspec");
		expect(out).toContain("no commit in this");
		expect(out).toContain(
			"git log -L SKIPPED: the phrase is not in HEAD's copy of doc.md",
		);
	});
});

describe("a lookup that never ends (#5311)", () => {
	const spawned = (env: Record<string, string>, ...args: string[]) => {
		const r = keptSpawn("concurrent").spawnSync("node", [TENURE, ...args], {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, WFC_GH: ghStub, ...env },
			timeout: 30_000,
		});
		return { code: r.status, out: r.stdout + r.stderr };
	};

	it("passes a run that ends in time straight through the supervisor, report and exit 0", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");

		const r = spawned({}, SENTENCE, "doc.md");

		expect(r.code).toBe(0);
		expect(r.out).toContain("3. asserted elsewhere");
		expect(r.out).not.toContain("UNRESOLVED");
	});

	it("prints the hung lookup UNRESOLVED at its timeout and still reports the rest", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");
		stubGhHanging();

		const r = spawned(
			{ WFC_TENURE_LOOKUP_TIMEOUT_MS: "500" },
			SENTENCE,
			"doc.md",
		);

		expect(r.code).toBe(3);
		expect(r.out).toMatch(
			/2\. earlier ruling[^\n]*\n {3}UNRESOLVED: gh issue list failed: timed out after 0.5 s/,
		);
		expect(r.out).toContain("COMMIT");
	});

	it("kills a run past the ceiling and exits 3, whatever its lookups' caps", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");
		stubGhHanging();

		const r = spawned(
			{ WFC_TENURE_LOOKUP_TIMEOUT_MS: "90000", WFC_TENURE_CEILING_MS: "1000" },
			SENTENCE,
			"doc.md",
		);

		expect(r.code).toBe(3);
		expect(r.out).toContain(
			"UNRESOLVED: tenure.js ran past its 1 s ceiling and was killed",
		);
		const pid = Number(fs.readFileSync(`${ghStub}.pid`, "utf8"));
		const state = orFallback(
			() => fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0],
			"gone",
		);
		expect(["gone", "Z"]).toContain(state);
	});
});
