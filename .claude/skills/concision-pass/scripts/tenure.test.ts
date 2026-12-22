// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	commit,
	ghStub,
	git,
	repo,
	run,
	runIn,
	SENTENCE,
	setUpTenureRepo,
	stubGh,
	TENURE,
	write,
} from "./tenure-testkit.ts";

setUpTenureRepo();

describe("the lookups step 4 prescribes", () => {
	it("names the introducing commit and prints the body tenure turns on", () => {
		write("doc.md", `${SENTENCE}\n`);
		git("add", "--", "doc.md");
		git(
			"commit",
			"-m",
			"Stop a reward code being redeemed twice\n\nRuled at #999: single use, ninety days.",
		);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("Stop a reward code being redeemed twice");
		expect(out).toContain("Ruled at #999: single use, ninety days.");
	});

	it("lists an earlier ruling the tracker already carries", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");
		stubGh(
			'[{"number":603,"state":"CLOSED","title":"Do whole-file audits suspend tenure?"}]',
		);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("#603 CLOSED Do whole-file audits suspend tenure?");
	});

	it("names a test asserting the string, which makes the sentence load-bearing", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");
		write("scripts/rule.test.ts", `expect(out).toContain("${SENTENCE}");\n`);
		commit("scripts/rule.test.ts", "assert the rule");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("scripts/rule.test.ts:1:");
	});

	it("renders no verdict on whether tenure holds — that stays in the skill", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).not.toMatch(/tenure/i);
		expect(out).not.toMatch(/\b(cut|keep|refuse|holds)\b/i);
	});
});

describe("fails closed — a lookup that could not run is never an absence (mantahostels#1147)", () => {
	it("exits 3 on a phrase it cannot locate, and prints no lookup results at all", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");

		const { code, out } = run("a sentence this file has never held", "doc.md");

		expect(code).toBe(3);
		expect(out).toContain("UNRESOLVED: that phrase is not in doc.md");
		expect(out).toContain("Nothing about");
		expect(out).not.toContain("introducing commit");
		expect(out).not.toContain("later ruling on this identifier");
		expect(out).not.toContain("earlier ruling");
		expect(out).not.toContain("asserted elsewhere");
	});

	it("exits 3 when the tracker cannot be reached, rather than reporting no earlier ruling", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");
		stubGh("gh: could not connect", 1);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(3);
		expect(out).toContain("UNRESOLVED: gh issue list failed");
		expect(out).toContain("1 of 5 lookups unresolved");
		expect(out).toContain("not evidence of absence");
	});

	it("reports an untracked file as having no history yet, not as having no commit", () => {
		write("fresh.md", `${SENTENCE}\n`);

		const { code, out } = run(SENTENCE, "fresh.md");

		expect(code).toBe(3);
		expect(out).toContain("fresh.md is untracked");
		expect(out).toContain("no tenure to clear yet");
	});

	it("exits 0 with all four sections reported when every lookup ran", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("1. introducing commit");
		expect(out).toContain("1b. later ruling on this identifier");
		expect(out).toContain("2. earlier ruling");
		expect(out).toContain("3. asserted elsewhere");
		expect(out).not.toContain("UNRESOLVED");
	});

	it("exits 3 outside a git repository rather than reporting no introducing commit", () => {
		const bare = fs.mkdtempSync(path.join(os.tmpdir(), "tenure-nogit-"));
		fs.writeFileSync(path.join(bare, "doc.md"), `${SENTENCE}\n`);
		try {
			const { code, out } = runIn(bare, SENTENCE, "doc.md");
			expect(code).toBe(3);
			expect(out).toContain("UNRESOLVED: not inside a git repository");
		} finally {
			fs.rmSync(bare, { recursive: true, force: true });
		}
	});

	it("exits 3 when neither grep target exists, naming the way out", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");
		git("rm", "-r", "-q", "scripts", "docs");
		git("commit", "-m", "drop the grep targets");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(3);
		expect(out).toContain("none of scripts, docs/doc-map.md exists here");
		expect(out).toContain("run this from the repository root");
	});

	it("refuses an invocation missing the path, printing its usage line", () => {
		const { code, out } = run(SENTENCE);

		expect(code).toBe(1);
		expect(out).toContain("usage: tenure.js '<phrase>' <path>");
	});

	it("refuses a path it cannot read, naming it", () => {
		const { code, out } = run(SENTENCE, "gone.md");

		expect(code).toBe(1);
		expect(out).toContain("cannot read gone.md");
	});
});

describe("output stays bounded, whatever the history holds (mantahostels#1114)", () => {
	it("shows the oldest three commits and says how many newer ones it withheld", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "commit one");
		for (const n of ["two", "three", "four", "five"]) {
			write("doc.md", "placeholder\n");
			commit("doc.md", `remove ${n}`);
			write("doc.md", `${SENTENCE}\n`);
			commit("doc.md", `restore ${n}`);
		}

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("9 in doc.md:");
		expect(out).toContain("(+6 newer, not shown)");
		expect(out).toContain("commit one");
		expect(out).not.toContain("restore five");
	});

	it("caps the line history at the oldest three rewordings too (#763)", () => {
		write("doc.md", "A reward code may be redeemed once.\n");
		commit("doc.md", "commit one");
		for (const n of ["two", "three", "four", "five"]) {
			write("doc.md", `A reward code may be redeemed once, rev ${n}.\n`);
			commit("doc.md", `reword ${n}`);
		}
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "reword six");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("commit one");
		expect(out).toContain("(+3 newer, not shown)");
		expect(out).not.toContain("reword five");
	});

	it("leaves the withheld-count line off a history that fits under the cap", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "commit one");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).not.toContain("not shown");
	});

	it("prints a body in full past the cap when the needle sits beyond it, rather than cutting it off (mantahostels#2510)", () => {
		write("doc.md", `${SENTENCE}\n`);
		const padding = "x".repeat(650);
		const tailMarker = "ZZZ-BEYOND-THE-OLD-CUTOFF";
		commit(
			"doc.md",
			`Stop a reward code being redeemed twice\n\n${padding}\n\n${SENTENCE}\n\n${tailMarker}`,
		);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain(tailMarker);
		expect(out).toContain("holds the needle — printed in full");
	});

	it("clips a body past the cap and says so when the needle never occurs in it", () => {
		write("doc.md", `${SENTENCE}\n`);
		const padding = "x".repeat(650);
		commit("doc.md", `Stop a reward code being redeemed twice\n\n${padding}`);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("does not occur past the cut");
	});

	it("prints a body in full past the cap when the needle is only present re-wrapped", () => {
		write("doc.md", `${SENTENCE}\n`);
		const padding = "x".repeat(650);
		const rewrapped =
			"A reward code is single use\nand expires ninety days after it is issued.";
		const tailMarker = "ZZZ-BEYOND-THE-OLD-CUTOFF";
		commit(
			"doc.md",
			`Stop a reward code being redeemed twice\n\n${padding}\n\n${rewrapped}\n\n${tailMarker}`,
		);

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain(tailMarker);
		expect(out).toContain("holds the needle — printed in full");
	});
});

describe("a reader that closes the pipe early (#1238)", () => {
	const piped = (reader: string, ...args: string[]) => {
		const r = spawnSync(
			"bash",
			[
				"-c",
				`timeout 10 node "$0" "$@" | ${reader}; echo "tenure-exit=\${PIPESTATUS[0]}"`,
				TENURE,
				...args,
			],
			{
				cwd: repo,
				encoding: "utf8",
				env: { ...process.env, WFC_GH: ghStub },
				timeout: 30_000,
			},
		);
		return { signal: r.signal, stdout: r.stdout, stderr: r.stderr };
	};

	it("exits promptly into `head -1`, with no EPIPE crash", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");

		const r = piped("head -1", SENTENCE, "doc.md");

		expect(r.signal).toBeNull();
		expect(r.stdout).toBe("phrase at doc.md:1\ntenure-exit=0\n");
		expect(r.stderr).not.toContain("EPIPE");
	});

	it("keeps exit 0 when the reader is gone before the first write", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");

		const r = piped("true", SENTENCE, "doc.md");

		expect(r.stdout).toBe("tenure-exit=0\n");
		expect(r.stderr).not.toContain("EPIPE");
	});

	it("keeps exit 3 for an unresolved lookup when the reader is gone, with no EPIPE on stderr", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "add the rule");
		stubGh("gh: could not connect", 1);

		const r = piped("true", SENTENCE, "doc.md");

		expect(r.stdout).toBe("tenure-exit=3\n");
		expect(r.stderr).not.toContain("EPIPE");
	});
});

describe("the log parser (#1341)", () => {
	it("reads a commit with no body as one, never printing an undefined body", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Stop a reward code being redeemed twice");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(0);
		expect(out).toContain("Stop a reward code being redeemed twice");
		expect(out).not.toContain("undefined");
	});

	it("fails loud on a record short of a subject, naming it, rather than building a commit of undefined fields", () => {
		write("doc.md", `${SENTENCE}\n`);
		commit("doc.md", "Add the rule\n\nfirst half\x1esecond half");

		const { code, out } = run(SENTENCE, "doc.md");

		expect(code).toBe(1);
		expect(out).toMatch(
			/record short of a sha, date or subject: "second half"/,
		);
	});
});
