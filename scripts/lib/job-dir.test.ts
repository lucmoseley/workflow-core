// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import twin from "./job-dir.js";
import { dollarBrace } from "./sh-quote.mts";

interface Where {
	jobDir?: string;
	cwd?: string;
}

const buildPlace = ({ jobDir, cwd }: Where) => ({
	pwd: cwd ?? "/",
	jobDir: jobDir ?? "",
});

const isJobDir = (p: string, w: Where) => twin.isJobDir(p, buildPlace(w));

describe("isJobDir", () => {
	describe("the unexpanded spelling, which survives with no variable at all", () => {
		it.each([
			["$CLAUDE_JOB_DIR/tmp/x.out", "the bare variable"],
			[`${dollarBrace("CLAUDE_JOB_DIR")}/tmp/x.out`, "a braced expansion"],
		])("%s is under the job directory — %s", (p) => {
			expect(isJobDir(p, {})).toBe(true);
		});
	});

	describe("the $CLAUDE_JOB_DIR prefix, as this process sees it", () => {
		const jobDirPath = "/srv/jobdir";

		it("matches a path inside it", () => {
			expect(isJobDir("/srv/jobdir/tmp/x.out", { jobDir: jobDirPath })).toBe(
				true,
			);
		});

		it("matches the directory itself", () => {
			expect(isJobDir("/srv/jobdir", { jobDir: jobDirPath })).toBe(true);
		});

		it.each([
			[
				"/srv/jobdir-two/tmp/x.out",
				"a sibling whose name extends the job dir's",
			],
			["/srv/jobdirx", "a sibling with no separator at all"],
		])("%s is NOT under it — %s", (p) => {
			expect(isJobDir(p, { jobDir: jobDirPath })).toBe(false);
		});

		it("matches through a trailing slash on the variable", () => {
			expect(
				isJobDir("/srv/jobdir/tmp/x.out", { jobDir: "/srv/jobdir/" }),
			).toBe(true);
		});

		it.each([
			["tmp/x.out", "a bare relative path"],
			["./tmp/x.out", "a dot-prefixed one"],
		])("resolves %s against the working directory — %s", (rel) => {
			const at = fs.mkdtempSync(path.join(os.tmpdir(), "gjd-"));
			const job = path.join(at, "jobdir");
			fs.mkdirSync(job);
			try {
				expect(isJobDir(rel, { jobDir: job, cwd: job })).toBe(true);
				expect(isJobDir(rel, { jobDir: job, cwd: at })).toBe(false);
			} finally {
				fs.rmSync(at, { recursive: true, force: true });
			}
		});

		it.each([
			["5", "an issue number"],
			["view", "a subcommand"],
			["x.md", "a bare filename"],
		])("never resolves %s, a word with no slash — %s (#1731)", (word) => {
			const job = fs.mkdtempSync(path.join(os.tmpdir(), "gjd-"));
			try {
				expect(isJobDir(word, { jobDir: job, cwd: job })).toBe(false);
			} finally {
				fs.rmSync(job, { recursive: true, force: true });
			}
		});
	});

	describe("the shape, for a hook environment that never carried the variable", () => {
		it.each([
			[
				"/home/someone/.claude/jobs/abc123/tmp/x.out",
				"the ordinary config dir",
			],
			["/home/someone/.claude2/jobs/abc123/tmp/x.out", "a numbered one"],
		])("%s is under the job directory — %s", (p) => {
			expect(isJobDir(p, {})).toBe(true);
		});

		it.each([
			[
				"/home/someone/work/jobs/42/tmp/x.out",
				"an ordinary jobs/ directory in a repo, which the dot-prefix excludes",
			],
			[
				"/home/someone/.claude/jobs/abc123",
				"the job directory itself, which the limb's trailing `/*` does not reach",
			],
			[
				"/home/someone/.claude/tmp/x.out",
				"the sanctioned session scratch path",
			],
		])("%s is NOT — %s", (p) => {
			expect(isJobDir(p, {})).toBe(false);
		});

		it("answers on shape alone even where the variable points elsewhere", () => {
			expect(
				isJobDir("/home/someone/.claude/jobs/abc123/tmp/x.out", {
					jobDir: "/srv/jobdir",
				}),
			).toBe(true);
		});
	});
});

const jobRel = (p: string, jobDir: string | undefined, cwd?: string) =>
	twin.jobRel(p, buildPlace({ jobDir, cwd }));

// #1139
describe("jobRel — where under the job directory a path sits", () => {
	it.each([
		["$CLAUDE_JOB_DIR/tmp/a.md", undefined, "the unexpanded variable"],
		[
			`${dollarBrace("CLAUDE_JOB_DIR")}/tmp/a.md`,
			undefined,
			"a braced expansion",
		],
		["/srv/jobdir/tmp/a.md", "/srv/jobdir", "the live variable"],
		["/home/u/.claude2/jobs/abc/tmp/a.md", undefined, "the shape"],
	])("places %s at tmp/a.md — %s", (p, jobDir, _label) => {
		expect(jobRel(p, jobDir)).toBe("tmp/a.md");
	});

	it.each([
		["/srv/jobdir", "the job directory itself"],
		["/home/u/work/jobs/42/tmp/a.md", "an ordinary jobs/ directory"],
		[
			"/home/u/.claude2/x/jobs/a/tmp/f",
			"a shape the predicate's glob alone reaches",
		],
	])("does not place %s — %s", (p) => {
		expect(jobRel(p, "/srv/jobdir")).toBeNull();
	});

	it("does not place the job directory spelt with a trailing slash", () => {
		expect(jobRel("/srv/jobdir/", "/srv/jobdir")).toBeNull();
	});

	it("places a relative path against the working directory, its leading ./ dropped", () => {
		const job = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "job-rel-")),
		);
		try {
			expect(jobRel("./tmp/a.md", job, job)).toBe("tmp/a.md");
		} finally {
			fs.rmSync(job, { recursive: true, force: true });
		}
	});
});
