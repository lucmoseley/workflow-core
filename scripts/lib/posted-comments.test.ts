// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gh } from "./gh.js";
import { keptSpawn } from "./kept-spawn.js";
import {
	postedCommentId,
	readPostedComments,
	recordPostedComment,
} from "./posted-comments.js";

const URL5 = (id: number) =>
	`https://github.com/o/r/issues/5#issuecomment-${id}`;

describe("which comment a gh call posted", () => {
	it.each([
		[
			"gh issue comment",
			["issue", "comment", "5", "--body", "x"],
			`${URL5(41)}\n`,
			41,
		],
		[
			"gh issue comment on an issue URL",
			["issue", "comment", "https://github.com/o/r/issues/5", "-F", "-"],
			`${URL5(42)}\n`,
			42,
		],
		[
			"gh api's POST to an issue's comments",
			["api", "repos/o/r/issues/5/comments", "-f", "body=x"],
			JSON.stringify({ id: 43, html_url: URL5(43) }),
			43,
		],
		[
			"gh api's GET of an issue's comments",
			["api", "repos/o/r/issues/5/comments"],
			JSON.stringify([{ html_url: URL5(44) }]),
			null,
		],
		[
			"gh issue comment --edit-last",
			["issue", "comment", "5", "--edit-last", "--body", "x"],
			`${URL5(45)}\n`,
			null,
		],
		[
			"output naming two comments on the issue",
			["issue", "comment", "5", "--body", "x"],
			`${URL5(46)}\n${URL5(47)}\n`,
			null,
		],
		[
			"output naming a comment on another issue",
			["issue", "comment", "5", "--body", "x"],
			"https://github.com/o/r/issues/6#issuecomment-48\n",
			null,
		],
	])("reads %s", (_, args, output, id) => {
		expect(postedCommentId(args, [], output)).toBe(id);
	});
});

describe("the posted-comments ledger", () => {
	let dir: string;
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "posted-comments-"));
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("records a comment a script posts through the gh wrapper", () => {
		const stub = path.join(dir, "gh");
		fs.writeFileSync(
			stub,
			`#!/bin/sh\necho "https://github.com/o/r/issues/$3#issuecomment-8339001"\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("WFC_GH", stub);
		gh(["issue", "comment", "5", "--repo", "o/r", "--body", "x"]);
		expect(readPostedComments().has(8_339_001)).toBe(true);
	});

	it("keeps an id past a week, readable from another worktree's cwd", () => {
		const file = path.join(dir, "ledger");
		recordPostedComment(8_339_002, file);
		const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
		fs.utimesSync(file, old, old);
		const elsewhere = fs.mkdtempSync(path.join(dir, "tree-"));
		const read = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(String(require(${JSON.stringify(require.resolve("./posted-comments.js"))}).readPostedComments().has(8339003)))`,
			],
			{ cwd: elsewhere, encoding: "utf8", env: process.env },
		);
		recordPostedComment(8_339_003);
		const again = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				"-e",
				`process.stdout.write(String(require(${JSON.stringify(require.resolve("./posted-comments.js"))}).readPostedComments().has(8339003)))`,
			],
			{ cwd: elsewhere, encoding: "utf8", env: process.env },
		);
		expect([read.stdout, again.stdout]).toEqual(["false", "true"]);
		expect(readPostedComments(file).has(8_339_002)).toBe(true);
	});
});
