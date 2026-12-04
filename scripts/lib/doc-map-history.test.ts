// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildFileAgeReader,
	PAIRING_GRACE_MS,
	pairingHalfAgeMs,
	primeHeadReads,
	readConflictedPaths,
	readHeadHighWaterMark,
	readMapTextAt,
	readTrackedFiles,
	sectionBEntryRate,
} from "./doc-map.js";
import { docRepoBuilds, PRIMED_MAP, PRIMED_MARK } from "./doc-map-testkit.ts";
import { execGit } from "./git.js";
import { writeFaultyGit } from "./git-fault-fake.ts";
import { defineTemplate } from "./git-fixture.ts";
import { shellQuote } from "./sh-quote.mts";

const {
	withGitReadMemo,
}: typeof import("./git-read-memo.js") = require("./git-read-memo.js");

const docRepo = defineTemplate({
	configured: docRepoBuilds.configured,
	conflicted: docRepoBuilds.conflicted,
	mapped: docRepoBuilds.mapped,
	marked: docRepoBuilds.marked,
});

describe("sectionBEntryRate", () => {
	let repo: string;
	let cwd: string;
	const mapPath = "docs/doc-map.md";

	const git = (args: string[], env?: Record<string, string>) =>
		execFileSync("git", args, {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, ...env },
		});

	const entryDoc = (n: number) => {
		const lines = ["## Section B", ""];
		for (let i = 1; i <= n; i++)
			lines.push(`### B${i} · E${i}`, "", "body", "");
		return lines.join("\n");
	};

	const commitMap = (n: number, daysAgo: number) => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, mapPath), entryDoc(n));
		const date = new Date(
			Date.now() - daysAgo * 24 * 60 * 60 * 1000,
		).toISOString();
		git(["add", "--", mapPath]);
		git(["commit", "-qm", `map at ${daysAgo}d, ${n} entries`, "--", mapPath], {
			GIT_AUTHOR_DATE: date,
			GIT_COMMITTER_DATE: date,
		});
	};

	beforeEach(() => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-rate-")),
			"configured",
		);
		cwd = process.cwd();
		process.chdir(repo);
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it("returns null outside a git repo", () => {
		process.chdir(cwd);
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-norate-"));
		process.chdir(outside);
		try {
			expect(sectionBEntryRate(mapPath, 5)).toBeNull();
		} finally {
			process.chdir(cwd);
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("divides the delta since 7 days ago by 7", () => {
		commitMap(3, 10);
		commitMap(5, 7);
		commitMap(12, 0);

		const result = sectionBEntryRate(mapPath, 12);
		expect(result).not.toBeNull();
		expect(result?.days).toBeCloseTo(7, 1);
		expect(result?.rate).toBeCloseTo((12 - 5) / 7, 1);
	});

	it("falls back to the oldest commit, and its actual span, when history is under 7 days", () => {
		commitMap(2, 3);
		commitMap(9, 0);

		const result = sectionBEntryRate(mapPath, 9);
		expect(result).not.toBeNull();
		expect(result?.days).toBeCloseTo(3, 1);
		expect(result?.rate).toBeCloseTo((9 - 2) / 3, 1);
	});

	it("returns null with under a day of history — too little span to divide by", () => {
		commitMap(4, 0);
		expect(sectionBEntryRate(mapPath, 4)).toBeNull();
	});

	it("divides by the actual elapsed span, not a capped 7, when the baseline is far older than 7 days", () => {
		commitMap(1, 20);
		commitMap(15, 0);

		const result = sectionBEntryRate(mapPath, 15);
		expect(result).not.toBeNull();
		expect(result?.days).toBeCloseTo(20, 1);
		expect(result?.rate).toBeCloseTo((15 - 1) / 20, 1);
	});

	it("returns null when the baseline commit predates the file's current name", () => {
		const oldPath = "docs/doc-map-old.md";
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, oldPath), entryDoc(1));
		const oldDate = new Date(
			Date.now() - 10 * 24 * 60 * 60 * 1000,
		).toISOString();
		git(["add", "--", oldPath]);
		git(["commit", "-qm", "map at 10d under its old name", "--", oldPath], {
			GIT_AUTHOR_DATE: oldDate,
			GIT_COMMITTER_DATE: oldDate,
		});
		git(["mv", oldPath, mapPath]);
		git(["commit", "-qm", "renamed to its current name"]);
		commitMap(9, 0);

		expect(sectionBEntryRate(mapPath, 9)).toBeNull();
	});
});

describe("the pairing faults' datings", () => {
	let repo: string;
	let cwd: string;
	const mapPath = "docs/doc-map.md";

	const git = (args: string[], env?: Record<string, string>) =>
		execFileSync("git", args, {
			cwd: repo,
			encoding: "utf8",
			env: { ...process.env, ...env },
		});

	const commitDated = (
		hoursAgo: number,
		msg: string,
		pathArgs: string[] = [],
	) => {
		const date = new Date(Date.now() - hoursAgo * 60 * 60 * 1000).toISOString();
		git(["commit", "-qm", msg, ...pathArgs], {
			GIT_AUTHOR_DATE: date,
			GIT_COMMITTER_DATE: date,
		});
	};

	const commitFile = (rel: string, hoursAgo: number, msg = `add ${rel}`) => {
		git(["add", "--", rel]);
		commitDated(hoursAgo, msg, ["--", rel]);
	};

	const hours = (ms: number | null) => (ms as number) / (60 * 60 * 1000);

	beforeEach(() => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-pairing-")),
			"configured",
		);
		cwd = process.cwd();
		process.chdir(repo);
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it("dates a tracked file (no mapPath) by the oldest commit touching it", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", 3);

		const now = Date.now();
		const ageMs = buildFileAgeReader(now)("docs/notes.md");
		expect(ageMs).not.toBeNull();
		expect((ageMs as number) / (60 * 60 * 1000)).toBeCloseTo(3, 1);
	});

	const sectionA = (...rows: string[]) =>
		[
			"v1.0 · x",
			"",
			"## Section A",
			"",
			"| Path | Role | Authority |",
			"| --- | --- | --- |",
			...rows,
			"",
			"## Section B",
			"",
		].join("\n");

	it("dates a Section A path string by the oldest commit whose map diff introduces it", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, mapPath), sectionA());
		commitFile(mapPath, 5, "base map");
		fs.writeFileSync(
			path.join(repo, mapPath),
			sectionA("| `docs/ghost.md` | a doc | `stable` |"),
		);
		commitFile(mapPath, 2, "add ghost row");

		const now = Date.now();
		const ageMs = pairingHalfAgeMs("docs/ghost.md", mapPath, now);
		expect(ageMs).not.toBeNull();
		expect((ageMs as number) / (60 * 60 * 1000)).toBeCloseTo(2, 1);
	});

	it("is not misdated by an older §B prose mention of the same path", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(
			path.join(repo, mapPath),
			`${sectionA()}\n§B1 — see \`docs/ghost.md\`.\n`,
		);
		commitFile(mapPath, 10, "mention it in §B prose");
		fs.writeFileSync(
			path.join(repo, mapPath),
			`${sectionA("| `docs/ghost.md` | a doc | `stable` |")}\n§B1 — see \`docs/ghost.md\`.\n`,
		);
		commitFile(mapPath, 1, "add the actual §A row");

		const now = Date.now();
		const ageMs = pairingHalfAgeMs("docs/ghost.md", mapPath, now) as number;
		expect(ageMs).not.toBeNull();
		expect(ageMs / (60 * 60 * 1000)).toBeCloseTo(1, 1);
	});

	it("returns null when no commit ever touches the path", () => {
		expect(buildFileAgeReader()("docs/never-committed.md")).toBeNull();
	});

	it("returns null outside a git repo", () => {
		process.chdir(cwd);
		const outside = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-nogit-"));
		process.chdir(outside);
		try {
			expect(buildFileAgeReader()("docs/whatever.md")).toBeNull();
		} finally {
			process.chdir(cwd);
			fs.rmSync(outside, { recursive: true, force: true });
		}
	});

	it("falls back to the tracked docs/doc-map.md when mapPath has no git identity", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(
			path.join(repo, mapPath),
			sectionA("| `docs/ghost.md` | a doc | `stable` |"),
		);
		commitFile(mapPath, 1, "add ghost row");

		const tempCopy = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-tmpcopy-")),
			"doc-map.md",
		);
		fs.writeFileSync(
			tempCopy,
			fs.readFileSync(path.join(repo, mapPath), "utf8"),
		);
		try {
			const now = Date.now();
			const ageMs = pairingHalfAgeMs("docs/ghost.md", tempCopy, now);
			expect(ageMs).not.toBeNull();
			expect((ageMs as number) / (60 * 60 * 1000)).toBeCloseTo(1, 1);
		} finally {
			fs.rmSync(path.dirname(tempCopy), { recursive: true, force: true });
		}
	});

	it("honours an injected `now` rather than the live clock", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", 3);

		const frozen = Date.now() + 4 * 60 * 60 * 1000;
		const ageMs = buildFileAgeReader(frozen)("docs/notes.md") as number;
		expect(ageMs / (60 * 60 * 1000)).toBeCloseTo(7, 0);
	});

	it("dates every file from one history walk, its oldest commit each (#3794)", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		for (const [name, hoursAgo] of [
			["a.md", 9],
			["b.md", 3],
		] as const) {
			fs.writeFileSync(path.join(repo, "docs", name), "x\n");
			commitFile(`docs/${name}`, hoursAgo);
		}
		fs.writeFileSync(path.join(repo, "docs", "a.md"), "y\n");
		commitFile("docs/a.md", 1);

		const now = Date.now();
		const ageOf = buildFileAgeReader(now);
		expect(hours(ageOf("docs/a.md"))).toBeCloseTo(9, 1);

		fs.rmSync(path.join(repo, ".git"), { recursive: true, force: true });
		expect(hours(ageOf("docs/b.md"))).toBeCloseTo(3, 1);
		expect(ageOf("docs/never-committed.md")).toBeNull();
	});

	it("dates a renamed file's new path by the rename, its old path by its first commit", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "old.md"), "x\n");
		commitFile("docs/old.md", 9);
		git(["mv", "docs/old.md", "docs/new.md"]);
		commitDated(2, "rename");

		const ageOf = buildFileAgeReader();
		expect(hours(ageOf("docs/new.md"))).toBeCloseTo(2, 1);
		expect(hours(ageOf("docs/old.md"))).toBeCloseTo(9, 1);
	});

	it("dates a file only a merge's resolution added, by that merge", () => {
		fs.writeFileSync(path.join(repo, "base.md"), "x\n");
		commitFile("base.md", 9);
		git(["checkout", "-qb", "side"]);
		fs.writeFileSync(path.join(repo, "side.md"), "x\n");
		commitFile("side.md", 8);
		git(["checkout", "-q", "main"]);
		fs.writeFileSync(path.join(repo, "main.md"), "x\n");
		commitFile("main.md", 7);
		git(["merge", "-q", "--no-commit", "--no-ff", "side"]);
		fs.writeFileSync(path.join(repo, "merged.md"), "x\n");
		git(["add", "merged.md"]);
		commitDated(5, "merge");

		expect(hours(buildFileAgeReader()("merged.md"))).toBeCloseTo(5, 1);
	});

	it("counts a commit on a merged side branch whose merge left the file as main had it", () => {
		fs.writeFileSync(path.join(repo, "base.md"), "x\n");
		commitFile("base.md", 20);
		git(["checkout", "-qb", "side"]);
		fs.writeFileSync(path.join(repo, "both.md"), "same\n");
		commitFile("both.md", 9);
		git(["checkout", "-q", "main"]);
		fs.writeFileSync(path.join(repo, "both.md"), "same\n");
		commitFile("both.md", 3);
		git(["merge", "-q", "--no-edit", "side"]);

		expect(hours(buildFileAgeReader()("both.md"))).toBeCloseTo(9, 1);
	});

	it("reads paths relative to the cwd, as ls-files lists them", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", 3);
		fs.writeFileSync(path.join(repo, "above.md"), "x\n");
		commitFile("above.md", 3);

		process.chdir(path.join(repo, "docs"));
		const ageOf = buildFileAgeReader();
		expect(hours(ageOf("notes.md"))).toBeCloseTo(3, 1);
		expect(ageOf("above.md")).toBeNull();
	});

	it("reads a path git would quote, byte for byte", () => {
		fs.writeFileSync(path.join(repo, "caf\u00e9 b.md"), "x\n");
		commitFile("caf\u00e9 b.md", 3);

		expect(hours(buildFileAgeReader()("caf\u00e9 b.md"))).toBeCloseTo(3, 1);
	});

	it("PAIRING_GRACE_MS is 6 hours", () => {
		expect(PAIRING_GRACE_MS).toBe(6 * 60 * 60 * 1000);
	});

	it("returns null, not a negative age, for a commit dated in the future", () => {
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "notes.md"), "x\n");
		commitFile("docs/notes.md", -3);

		expect(buildFileAgeReader()("docs/notes.md")).toBeNull();
	});
});

describe("a conflicted index", () => {
	let repo: string;
	let cwd: string;
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: repo, encoding: "utf8" });

	beforeEach(() => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-conflict-")),
			"conflicted",
		);
		expect(git("ls-files", "--unmerged")).not.toBe("");

		cwd = process.cwd();
		process.chdir(repo);
	});

	afterEach(() => {
		process.chdir(cwd);
		fs.rmSync(repo, { recursive: true, force: true });
	});

	it("counts a conflicted file once, not once per stage", () => {
		const files: string[] = readTrackedFiles();
		expect(files.filter((f: string) => f === "contested.md")).toHaveLength(1);
		expect(files).toEqual(["clean.md", "contested.md"]);
	});

	it("names the conflicted paths, and only those", () => {
		expect(readConflictedPaths()).toEqual(["contested.md"]);
	});

	it("returns a path holding a tab unescaped", () => {
		const odd = "sp ace\ttab.md";
		fs.writeFileSync(path.join(repo, odd), "ours\n");
		git("add", "--", odd);
		expect(readConflictedPaths()).toEqual(["contested.md"]);
		expect(readTrackedFiles()).toContain(odd);
	});

	it("reports no conflict once the merge is committed", () => {
		fs.writeFileSync(path.join(repo, "contested.md"), "resolved\n");
		git("add", "--", "contested.md");
		git("commit", "-qm", "resolved");
		expect(readConflictedPaths()).toEqual([]);
		expect(readTrackedFiles()).toEqual(["clean.md", "contested.md"]);
	});
});

describe("primeHeadReads", () => {
	let repo: string;
	let cwd: string;
	let calls: string;
	const spawned = (sub: string) =>
		fs.existsSync(calls)
			? fs
					.readFileSync(calls, "utf8")
					.split("\n")
					.filter((c) => c.startsWith(sub))
			: [];

	const logGit = (fail = "") => {
		const { git } = writeFaultyGit(
			{ all: true },
			{
				script: `echo "$*" >>${shellQuote(calls)}\n${fail}exec "$REAL_GIT" "$@"`,
			},
			{ under: repo },
		);
		vi.stubEnv("WFC_GIT", git);
	};

	const enter = (variant: "mapped" | "marked") => {
		repo = docRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-prime-")),
			variant,
		);
		calls = path.join(repo, ".git", "calls");
		logGit();
		cwd = process.cwd();
		process.chdir(repo);
	};

	afterEach(() => {
		process.chdir(cwd);
		vi.unstubAllEnvs();
		fs.rmSync(repo, { recursive: true, force: true });
	});

	describe("with HEAD holding the map alone", () => {
		beforeEach(() => enter("mapped"));

		it("serves HEAD's map, and an absent mark as absent, from one cat-file", () => {
			const [map, mark] = withGitReadMemo(() => {
				primeHeadReads(PRIMED_MAP, PRIMED_MARK);
				return [
					readMapTextAt("HEAD", PRIMED_MAP),
					readHeadHighWaterMark(PRIMED_MARK),
				];
			});
			expect(map).toBe("# Doc map\n");
			expect(mark).toBeNull();
			expect(spawned("cat-file")).toHaveLength(1);
			expect(spawned("show")).toEqual([]);
		});
	});

	describe("with HEAD holding the map and its mark", () => {
		beforeEach(() => enter("marked"));

		it("reads HEAD afresh once a git write drops what it primed", () => {
			const marks = withGitReadMemo(() => {
				primeHeadReads(PRIMED_MAP, PRIMED_MARK);
				const before = readHeadHighWaterMark(PRIMED_MARK);
				fs.writeFileSync(
					path.join(repo, PRIMED_MARK),
					'{ "highWaterMark": 4 }\n',
				);
				execGit(["commit", "-qam", "raise"]);
				return [before, readHeadHighWaterMark(PRIMED_MARK)];
			});
			expect(marks).toEqual([3, 4]);
			expect(spawned("show")).toHaveLength(1);
		});

		it("reads by show where the batch fails, as before it was primed", () => {
			logGit('[ "$1" = cat-file ] && exit 128\n');
			const read = withGitReadMemo(() => {
				primeHeadReads(PRIMED_MAP, PRIMED_MARK);
				return [
					readMapTextAt("HEAD", PRIMED_MAP),
					readHeadHighWaterMark(PRIMED_MARK),
				];
			});
			expect(read).toEqual(["# Doc map\n", 3]);
			expect(spawned("cat-file")).toHaveLength(1);
			expect(spawned("show")).toHaveLength(2);
		});
	});
});
