// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	askedRound,
	buildOld,
	dir,
	ROUND,
	ROUND_LINK,
	RULING,
	readCalls,
	readEntries,
	readLastCommit,
	run,
	seed,
	stubs,
	writeFile,
	writeThread,
	writeTranscript,
} from "./lib/record-ruling-testkit.ts";
import { addDebt, filingDebt, readOwed } from "./lib/rulings-owed.mts";
import {
	buildDelegatedRow,
	buildEntry,
	type Row,
} from "./lib/rulings-testkit.ts";

const buildAddArgs = (...ids: string[]) => [
	"--add-to",
	"R12-1",
	"--supersedes",
	ids.join(","),
];

const seedAnswered = (...rows: Row[]) => {
	writeFile(
		".claude/rulings/paid.jsonl",
		`${JSON.stringify({ source: "ask 0a1b", check: "round", why: "R12-1", session: "s0", issue: 12, at: "2026-12-13T10:00:00Z" })}\n`,
	);
	seed([...rows, buildSuccessor()]);
};

const buildSuccessor = (over: Row = {}) =>
	buildEntry("R12-1", {
		source: "acme/widgets#12",
		date: "2026-12-13",
		...over,
	});

describe("adding superseded entries to an answer already recorded (#8445)", () => {
	it("retires the entry under the ruling the answer made, in one commit", () => {
		seed([buildOld(), buildEntry("R2")]);
		askedRound();
		const first = run([...RULING, "--question", "1"]);
		expect(first.status, first.stderr).toBe(0);
		fs.writeFileSync(
			path.join(stubs, "citers.json"),
			JSON.stringify([{ number: 40, body: "Rulings: R1" }]),
		);
		const r = run(buildAddArgs("R1"));
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
			["R2", undefined],
			["R12-1", ["R1"]],
		]);
		expect(readLastCommit()).toContain(
			"Record R1 as superseded by R12-1 in the rulings register (#12)",
		);
		const said = readCalls();
		expect(said.find((c) => c.comment)?.body).toContain(
			"Its successor is R12-1",
		);
		expect(said.find((c) => c.create)?.body).toContain(
			"R1 governed into line with R12-1",
		);
	});

	it("takes an answer another session recorded, leaving what this one owes", () => {
		seedAnswered(buildOld());
		addDebt("s1", filingDebt("acme/widgets", 12), dir);
		const r = run([...buildAddArgs("R1"), "--build-ticket", "77"]);
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
			["R12-1", ["R1"]],
		]);
		expect(readOwed("s1", dir).map((d) => d.cause)).toEqual(["filing"]);
	});

	it("adds a delegated decision's id, retiring no entry", () => {
		seedAnswered(buildOld());
		writeFile(
			".claude/rulings/delegated.jsonl",
			`${buildDelegatedRow("R3-1")}\n`,
		);
		const r = run(buildAddArgs("R3-1"));
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
			["R1", undefined],
			["R12-1", ["R3-1"]],
		]);
		expect(readLastCommit()).toContain("Record R3-1 as superseded by R12-1");
	});

	it("reads the round the entry's own source links", () => {
		seed([
			buildOld(),
			buildSuccessor({ source: `acme/gadgets#7 Q3 (A), ${ROUND_LINK}` }),
		]);
		writeThread("opening", ROUND, "Stop asking.");
		const r = run([...buildAddArgs("R1"), "--build-ticket", "77"]);
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => e.id)).toEqual(["R12-1"]);
	});

	it("takes a message of his quoted with --said", () => {
		vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", "cli");
		seed([buildOld(), buildSuccessor()]);
		writeTranscript([
			{
				type: "user",
				origin: { kind: "human" },
				message: { role: "user", content: "Drop the tape measure." },
			},
		]);
		const r = run([
			...buildAddArgs("R1"),
			"--said",
			"Drop the tape",
			"--build-ticket",
			"77",
		]);
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => e.id)).toEqual(["R12-1"]);
	});

	describe("where --add-to may not stand", () => {
		const expectRefused = (args: string[], ...whys: string[]) => {
			const before = readEntries();
			const r = run(args);
			expect(r.status).toBe(2);
			for (const why of whys) expect(r.stderr).toContain(why);
			expect(readEntries()).toEqual(before);
		};

		it("refuses an entry with no answer of his behind it, in the words #8445's signature reads", () => {
			seed([buildOld(), buildSuccessor()]);
			expectRefused(
				buildAddArgs("R1"),
				"R1 is a binding ruling: only an answered round behind R12-1",
				"re-run with --said",
			);
		});

		it("refuses a new entry's flags, and a call naming no ids to add", () => {
			seedAnswered(buildOld());
			expectRefused(
				["--add-to", "R12-1", "--statement", "x", "--new-key", "a=b"],
				"does not take --statement, --new-key",
				"--add-to takes --supersedes",
			);
		});
	});
});
