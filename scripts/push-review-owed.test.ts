// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { code, PAST_FLOOR, reviewFixture } from "./lib/push-review-fixture.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const { f, git, freshCopy, commitBy, writeMarker, owed } = reviewFixture();

describe("what the adapter answers (#1163)", () => {
	it("names the files, the start point and the standard tier where this session's pushed code has no marker", () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		expect(owed()).toEqual({
			tier: "standard",
			files: "scripts/mine.ts",
			base: f.base,
			tierLine: "The `standard` review tier is owed.",
			markerMore: "",
			passFault: "",
			markerScript: coreFile("scripts/write-review-marker.js"),
		});
	});

	it.each(["ts", "mts", "cts"])(
		"holds a pushed .%s file to the one size floor (#8543)",
		(ext) => {
			commitBy(`scripts/small.${ext}`, code(PAST_FLOOR - 1));
			expect(owed()).toBeNull();
			commitBy(`scripts/one-more.${ext}`, code(1));
			expect(owed()?.files).toBe(
				`scripts/one-more.${ext} scripts/small.${ext}`,
			);
		},
	);

	it("is silent where a valid marker covers the session's start point", () => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		writeMarker(`base=${f.base}\nfindings=3\n`);
		expect(owed()).toBeNull();
	});

	it.each([
		["base=main\nfindings=3\n", "its base= is not a 40-hex sha, 'main'"],
		[
			"base=BASE\nfindings=several\n",
			"its findings= is not a number, 'several'",
		],
	])("quotes the validator's fault on marker %j", (body, fault) => {
		commitBy("scripts/mine.ts", code(PAST_FLOOR));
		writeMarker(body.replace("BASE", f.base));
		expect(owed()?.passFault).toContain(fault);
	});

	it("reads the same code signal as the Stop backstop, from the one shared helper", () => {
		for (const script of ["concision-backstop.sh", "push-review-owed.sh"]) {
			const text = fs.readFileSync(path.join(__dirname, script), "utf8");
			expect(text).toMatch(/^\s*source .*\/lib\/code-signal\.sh"/m);
			expect(text).not.toMatch(/^CODE=\(/m);
		}
	});
});

describe("how its answer is read back", () => {
	const fieldCount = 7;
	const fields = (n: number) => `${"x\0".repeat(n)}`;
	const answering = (out: string) => {
		const bin = path.join(f.dir, "bin");
		fs.mkdirSync(bin);
		fs.writeFileSync(path.join(f.dir, "out"), out);
		fs.writeFileSync(
			path.join(bin, "bash"),
			`#!/bin/sh\ncat ${shellQuote(path.join(f.dir, "out"))}\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
		return owed();
	};

	it("reads nothing as no review owed, logging nothing", () => {
		expect(answering("")).toBeNull();
		expect(f.logs).toEqual([]);
	});

	it("reads seven NUL-terminated fields with a known tier", () => {
		expect(answering(`standard\0${fields(fieldCount - 1)}`)).toMatchObject({
			tier: "standard",
			markerScript: "x",
		});
	});

	it.each([
		["a field short", `standard\0${fields(fieldCount - 2)}`],
		["a field over", `standard\0${fields(fieldCount)}`],
		["no closing NUL", `standard\0${fields(fieldCount - 2)}x`],
		["a tier it does not know", `urgent\0${fields(fieldCount - 1)}`],
	])("reads %s as no review owed, logged as unreadable", (_, out) => {
		expect(answering(out)).toBeNull();
		expect(f.logs).toEqual([
			"push-review-owed.sh answered unreadably — push not checked for review",
		]);
	});
});

describe("the copied fixture is isolated from its template (mantahostels#2168)", () => {
	it("a commit made in the copied worktree leaves the template untouched", () => {
		fs.writeFileSync(path.join(f.worktree, "c.md"), "c\n");
		git(f.worktree, "add", "c.md");
		git(f.worktree, "commit", "-qm", "worktree copy only", "--", "c.md");
		expect(git(f.worktree, "log", "--oneline")).toContain("worktree copy only");

		const fresh = freshCopy();
		try {
			expect(
				git(path.join(fresh, "shared"), "log", "--all", "--oneline"),
			).not.toContain("worktree copy only");
		} finally {
			fs.rmSync(fresh, { recursive: true, force: true });
		}
	});
});
