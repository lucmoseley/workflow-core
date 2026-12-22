// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { projectSlug } from "./lib/project-slug.js";
import {
	askedRound,
	buildOld,
	dir,
	RULING,
	readCalls,
	readEntries,
	readLastCommit,
	run,
	seed,
	stubs,
	writeFile,
} from "./lib/record-ruling-testkit.ts";
import { addDebt, filingDebt, readOwed } from "./lib/rulings-owed.mts";
import {
	buildDelegatedRow,
	buildEntry,
	type Row,
} from "./lib/rulings-testkit.ts";

const add = (...ids: string[]) => [
	"--add-to",
	"R12-1",
	"--supersedes",
	ids.join(","),
];

const seedAnswered = (...rows: Row[]) => {
	writeFile(
		".claude/rulings/paid.jsonl",
		`${JSON.stringify({ source: "ask 0a1b", why: "R12-1", session: "s0", issue: 12, check: "round", at: "2026-12-13T10:00:00Z" })}\n`,
	);
	seed([...rows, successor()]);
};

const successor = (over: Row = {}) =>
	buildEntry("R12-1", { source: "acme/widgets#12", ...over });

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
		const r = run(add("R1"));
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
		const r = run([...add("R1"), "--build-ticket", "77"]);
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
		const r = run(add("R3-1"));
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
			["R1", undefined],
			["R12-1", ["R3-1"]],
		]);
		expect(readLastCommit()).toContain("Record R3-1 as superseded by R12-1");
	});

	it("reads the round the entry's own source links", () => {
		const link = "https://github.com/acme/gadgets/issues/7#issuecomment-55";
		seed([buildOld(), successor({ source: `acme/gadgets#7 Q3 (A), ${link}` })]);
		const buildComment = (id: number, body: string) => ({
			body,
			html_url: link.replace("55", String(id)),
			created_at: "2026-12-13T10:00:00Z",
		});
		fs.writeFileSync(
			path.join(stubs, "comments.json"),
			JSON.stringify([
				buildComment(
					55,
					"❓ **Q3** Keep asking?\n(A) Yes\nConfidence: 50% (40% - 60%). x",
				),
				buildComment(56, "Stop asking."),
			]),
		);
		const r = run([...add("R1"), "--build-ticket", "77"]);
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => e.id)).toEqual(["R12-1"]);
	});

	it("takes a message of his quoted with --said", () => {
		vi.stubEnv("CLAUDE_CODE_ENTRYPOINT", "cli");
		seed([buildOld(), successor()]);
		const file = path.join(
			stubs,
			"config/projects",
			projectSlug(dir),
			"s1.jsonl",
		);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			JSON.stringify({
				type: "user",
				origin: { kind: "human" },
				message: { role: "user", content: "Drop the tape measure." },
			}),
		);
		const r = run([
			...add("R1"),
			"--said",
			"Drop the tape",
			"--build-ticket",
			"77",
		]);
		expect(r.status, r.stderr).toBe(0);
		expect(readEntries().map((e) => e.id)).toEqual(["R12-1"]);
	});

	describe("refuses, writing nothing", () => {
		const refused = (args: string[], why: string) => {
			const before = readEntries();
			const r = run(args);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(why);
			expect(readEntries()).toEqual(before);
		};

		it("an entry with no answer of his behind it", () => {
			seed([buildOld(), successor()]);
			refused(add("R1"), "no answer of the founder's is found behind R12-1");
		});

		it("an entry only a filed ticket's payment names (#8140)", () => {
			seed([buildOld(), successor()]);
			writeFile(
				".claude/rulings/paid.jsonl",
				`${JSON.stringify({ source: "filed acme/widgets#12", why: "R12-1", session: "s0", issue: 12, at: "2026-12-13T10:00:00Z" })}\n`,
			);
			refused(add("R1"), "no answer of the founder's is found behind R12-1");
		});

		it("the flags that describe a new entry", () => {
			seedAnswered(buildOld());
			refused(
				[...add("R1"), "--statement", "x", "--new-key", "a=b"],
				"--statement, --new-key",
			);
		});

		it("no ids to add", () => {
			seedAnswered(buildOld());
			refused(["--add-to", "R12-1"], "--add-to takes --supersedes");
		});
	});

	it("is named where a new entry may not retire a ruling", () => {
		seed([buildOld()]);
		const r = run([...RULING, "--supersedes", "R1"]);
		expect(r.stderr).toContain("--add-to <its entry's id>");
	});
});
