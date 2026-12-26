// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildAsk,
	buildSaid,
	buildTyped,
} from "./lib/approval-accepts-testkit.ts";
import { DECLINES_REL } from "./lib/declines.mts";
import { lastCommitMessage } from "./lib/git-fixture.ts";
import { parseJsonl } from "./lib/jsonl.js";
import { transcriptPath } from "./lib/project-slug.js";
import {
	buildOld,
	buildRuling,
	dir,
	RULING,
	readCalls,
	readEntries,
	readKeys,
	refuseCommits,
	refuseGh,
	run,
	runKilledAfter,
	seed,
	seedCiters,
	stubs,
	writeFile,
} from "./lib/record-ruling-testkit.ts";
import { addDebt, readOwed, roundDebt } from "./lib/rulings-owed.mts";
import { buildEntry } from "./lib/rulings-testkit.ts";

const git = (...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

const SUPERSEDING = [
	...RULING,
	"--question",
	"1",
	"--keys",
	"video",
	"--new-key",
	"video=clip",
	"--supersedes",
	"R1-1",
];

const oweRound = () => {
	const debt = roundDebt("❓ **Q1** — Clip?");
	if (!debt) throw new Error("no round");
	addDebt("s1", debt, dir);
};

const setUpSuperseding = () => {
	seed([buildOld({ id: "R1-1", supersedes: ["R5-1"] }), buildEntry("R2")]);
	seedCiters("R1-1", 40, 41);
	oweRound();
};

const readRows = (rel: string) => {
	const file = path.join(dir, rel);
	return fs.existsSync(file)
		? parseJsonl(fs.readFileSync(file, "utf8")).rows
		: [];
};

const countCommits = () =>
	Number(git("rev-list", "--count", "HEAD", "--grep=^Record"));

const expectWhole = (id = "R12-1") => {
	expect(readEntries().map((e) => [e.id, e.supersedes])).toEqual([
		["R2", undefined],
		[id, ["R1-1"]],
	]);
	expect(readKeys()).toEqual({ video: ["clip"] });
	const paid = readRows(".claude/rulings/paid.jsonl");
	expect(paid.map((p) => p.why)).toEqual([id]);
	expect(countCommits()).toBe(1);
	expect(git("status", "--porcelain", "--", ".claude/rulings")).toBe("");
	expect(
		readCalls()
			.flatMap((c) => (c.comment ? [c.comment] : []))
			.sort(),
	).toEqual(["40", "41"]);
	expect(readCalls().filter((c) => c.create)).toHaveLength(1);
	expect(readOwed("s1", dir)).toEqual([]);
};

describe("a second run of the same command (#8589)", () => {
	it("finishes a recording whose commit was refused", () => {
		setUpSuperseding();
		const allow = refuseCommits();
		const first = run(SUPERSEDING);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("HALF DONE: the register (R12-1)");
		expect(first.stderr).toContain("run the same command again");
		expect(first.stderr).not.toContain("by hand");
		allow();
		const second = run(SUPERSEDING);
		expect(second.status, second.stderr).toBe(0);
		expect(second.stdout).toContain("R12-1 is in the register already");
		expect(second.stdout).toContain("Committed: Record R12-1");
		expectWhole();
	});

	it.each([
		["the keys are written", ".claude/rulings/keys.json", "R12-2"],
		["the retired ids are written", ".claude/rulings/retired.json", "R12-2"],
		["the register is written", ".claude/rulings/register.jsonl", "R12-1"],
		["the question is paid", ".claude/rulings/paid.jsonl", "R12-1"],
		["the commit", "commit-paths.js", "R12-1"],
		["the first notice", "issue comment 40", "R12-1"],
		["the last notice", "issue comment 41", "R12-1"],
		["the build ticket is filed", "file-issue.js", "R12-1"],
		["the debt is cleared", "ruling-owed-s1", "R12-1"],
	])("finishes a run killed after %s", (_, call, id) => {
		setUpSuperseding();
		const killed = runKilledAfter(call, SUPERSEDING);
		expect(killed.signal, killed.stdout + killed.stderr).toBe("SIGKILL");
		const second = run(SUPERSEDING);
		expect(second.status, second.stderr).toBe(0);
		expectWhole(id);
	});

	it("writes nothing where every step is done, and says so", () => {
		setUpSuperseding();
		expect(run(SUPERSEDING).status).toBe(0);
		const head = git("rev-parse", "HEAD");
		const calls = readCalls().filter((c) => !c.read);
		const again = run(SUPERSEDING);
		expect(again.status, again.stderr).toBe(0);
		expect(again.stdout).toContain(
			"R12-1 is recorded in full: nothing was left to do",
		);
		for (const told of ["#40", "#41"])
			expect(again.stdout).toContain(
				`Done already: ${told} was told of R12-1.`,
			);
		expect(git("rev-parse", "HEAD")).toBe(head);
		expect(readCalls().filter((c) => !c.read)).toEqual(calls);
		expectWhole();
	});

	it("posts a notice GitHub refused, then files the ticket it refused", () => {
		setUpSuperseding();
		const allowComments = refuseGh("issue comment 41");
		const first = run(SUPERSEDING);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("#41 cites R1-1, but was not told");
		expect(first.stderr).toContain("run the same command again");
		allowComments();
		const second = run(SUPERSEDING);
		expect(second.status, second.stderr).toBe(0);
		expectWhole();
	});

	it("closes an accepted finding a killed run left open", () => {
		const row = {
			id: "D9-1",
			ticket: 9,
			paths: ["site/suspects.html"],
			route: "code-review",
			finding: "too dark",
			disposition: "declined",
			reason: "costs more than it saves",
			acceptedBy: "",
			date: "2026-12-21",
		};
		writeFile(DECLINES_REL, `${JSON.stringify(row)}\n`);
		git("add", ".");
		git("commit", "-qm", "declines");
		oweRound();
		const file = transcriptPath(path.join(stubs, "config"), dir, "s1");
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const chat = [buildSaid(buildAsk(1, "D9-1: a")), buildTyped("Q1 yes")];
		fs.writeFileSync(file, chat.map((r) => `${JSON.stringify(r)}\n`).join(""));
		const args = [...RULING, "--question", "1", "--accepts", "D9-1"];
		const killed = runKilledAfter(
			path.join(dir, ".claude/rulings/register.jsonl"),
			args,
		);
		expect(killed.signal, killed.stdout + killed.stderr).toBe("SIGKILL");
		expect(readRows(DECLINES_REL)[0]?.acceptedBy).toBe("");
		const second = run(args);
		expect(second.status, second.stderr).toBe(0);
		expect(readRows(DECLINES_REL)[0]?.acceptedBy).toMatch(/^R12-1, /);
		expect(git("status", "--porcelain", "--", ".claude/rulings")).toBe("");
		expect(countCommits()).toBe(1);
	});

	it("gives another statement on the same issue its own id", () => {
		setUpSuperseding();
		expect(run(SUPERSEDING).status).toBe(0);
		oweRound();
		const other = run([
			...buildRuling("Every clip carries captions."),
			"--question",
			"1",
		]);
		expect(other.status, other.stderr).toBe(0);
		expect(readEntries().map((e) => e.id)).toEqual(["R2", "R12-1", "R12-2"]);
	});

	it("refuses the same ruling with another field, naming the one held", () => {
		setUpSuperseding();
		expect(run(SUPERSEDING).status).toBe(0);
		const before = readEntries();
		const r = run([...SUPERSEDING, "--governs", "guides/move.html"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("with --governs nothing, not guides/move.html");
		expect(readEntries()).toEqual(before);
	});
});

const seedAdditions = (count: number) => {
	const ids = Array.from(
		{ length: count },
		(_, i) => `R1000${i % 10}-1${i % 10}`,
	);
	seed([
		...ids.map((id) => buildEntry(id, { governs: ["guides/move.html"] })),
		buildEntry("R10000-99", {
			source: "acme/widgets#10000",
			date: "2026-12-13",
		}),
	]);
	writeFile(
		".claude/rulings/paid.jsonl",
		`${JSON.stringify({ source: "ask 0a1b", check: "round", why: "R10000-99", session: "s0", issue: 10_000, at: "2026-12-13T10:00:00Z" })}\n`,
	);
	git("add", ".");
	git("commit", "-qm", "paid");
	return ids;
};

const buildAddArgs = (ids: string[]) => [
	"--add-to",
	"R10000-99",
	"--supersedes",
	ids.join(","),
];

describe("--add-to (#8589)", () => {
	it.each([
		[1, "supersedes an entry"],
		[2, "supersedes 2 entries"],
		[10, "supersedes 10 entries"],
	])("commits %i ids of 9 characters on a 5-digit issue", (count, says) => {
		const ids = seedAdditions(count);
		const r = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(r.status, r.stderr).toBe(0);
		const [subject = "", ...body] = lastCommitMessage(dir).split("\n");
		expect(subject).toBe(`Record that R10000-99 ${says} (#10000)`);
		expect(subject.length).toBeLessThanOrEqual(72);
		for (const id of ids) expect(body.join("\n")).toContain(id);
	});

	it("is finished by a second run, and refuses a third", () => {
		const ids = seedAdditions(2);
		const allow = refuseCommits();
		const first = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(first.status).toBe(1);
		expect(first.stderr).toContain("run the same command again");
		allow();
		const second = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(second.status, second.stderr).toBe(0);
		expect(git("status", "--porcelain", "--", ".claude/rulings")).toBe("");
		expect(readCalls().filter((c) => c.create)).toHaveLength(1);
		const third = run(buildAddArgs(ids), "s1", dir, 10_000);
		expect(third.status).toBe(2);
		expect(third.stderr).toContain("nothing is left to do");
		expect(readCalls().filter((c) => c.create)).toHaveLength(1);
	});
});

describe("--none beside a ruling already written (#8589)", () => {
	const None = ["--question", "1", "--none", "he asked a question back"];

	it.each([
		["the register is written", ".claude/rulings/register.jsonl"],
		["the question is paid", ".claude/rulings/paid.jsonl"],
		["the commit", "commit-paths.js"],
	])("is refused after a run killed once %s", (_, call) => {
		oweRound();
		const args = [...RULING, "--question", "1"];
		expect(runKilledAfter(call, args).signal).toBe("SIGKILL");
		const paid = readRows(".claude/rulings/paid.jsonl");
		const r = run(None);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("written already, as R12-1");
		expect(r.stderr).toContain("Run the command that wrote it again");
		expect(readRows(".claude/rulings/paid.jsonl")).toEqual(paid);
		expect(readOwed("s1", dir)).toHaveLength(1);
		expect(run(args).status).toBe(0);
		expect(readOwed("s1", dir)).toEqual([]);
	});
});
