// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { installRulingsTrailerHook } from "./lib/commit-msg-testkit.ts";
import { lastCommitMessage } from "./lib/git-fixture.ts";
import {
	dir,
	hooks,
	RULING,
	readLastCommit,
	run,
	seed,
} from "./lib/record-ruling-testkit.ts";
import {
	addDebt,
	askSource,
	paidAt,
	readOwed,
	roundDebt,
} from "./lib/rulings-owed.mts";
import { buildEntry } from "./lib/rulings-testkit.ts";

describe("paying with --none", () => {
	it("commits the payment of a round answered on GitHub, so another clone's claim owes it no more (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"Committed: Record that #12's round rules nothing (#12)",
		);
		expect(readLastCommit()).toContain(".claude/rulings/paid.jsonl");
		expect([...paidAt(dir).keys()]).toEqual([url]);
	});

	it("commits a payment through the rulings commit row where an entry governs the paid ledger (#7914)", () => {
		seed([buildEntry("R1-1", { governs: [".claude/rulings/paid.jsonl"] })]);
		installRulingsTrailerHook(hooks);
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(lastCommitMessage(dir)).toMatch(/^Rulings: R1-1$/m);
	});

	it("commits a paid question's ask row for a round asked in the session (#7855)", () => {
		const debt = roundDebt("❓ **Q1** — Clip?");
		if (!debt) throw new Error("no round");
		addDebt("s1", debt, dir);
		expect(run(["--question", "1", "--none", "asked back"]).status).toBe(0);
		expect(readLastCommit()).toContain(".claude/rulings/paid.jsonl");
		expect([...paidAt(dir).keys()]).toEqual([
			askSource(debt.asks?.["1"] ?? ""),
		]);
	});

	it("leaves a write's round owed where its commit fails (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", {
			mode: 0o755,
		});
		const r = run([...RULING, "--question", "1"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(".claude/rulings/paid.jsonl by hand");
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ source: url, questions: ["1"] }),
		]);
	});

	it("leaves the round owed where the payment's commit fails, so a rerun pays it (#7855)", () => {
		const url = "https://github.com/acme/widgets/issues/12#issuecomment-3";
		addDebt("s1", { cause: "github", source: url, questions: ["1"] }, dir);
		fs.writeFileSync(path.join(hooks, "pre-commit"), "#!/bin/sh\nexit 1\n", {
			mode: 0o755,
		});
		const r = run(["--question", "1", "--none", "he asked a question back"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"HALF DONE: the payment is written but not committed",
		);
		expect(r.stderr).toContain("Then run this command again");
		expect(readOwed("s1", dir)).toEqual([
			expect.objectContaining({ source: url, questions: ["1"] }),
		]);
	});
});
