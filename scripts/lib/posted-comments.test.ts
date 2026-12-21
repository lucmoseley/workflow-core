// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { gh } from "./gh.js";
import { buildHostPorts } from "./gh-recorder-host.js";
import { keptSpawn } from "./kept-spawn.js";
import {
	postedCommentId,
	readPostedComments,
	recordPostedComment,
} from "./posted-comments.mts";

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
			"gh api's POST whose body cites another comment on the issue",
			["api", "repos/o/r/issues/5/comments", "-f", `body=see ${URL5(1)}`],
			JSON.stringify({ body: `see ${URL5(1)}`, html_url: URL5(49) }),
			49,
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
		vi.restoreAllMocks();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	const stubGh = () => {
		const stub = path.join(dir, "gh");
		fs.writeFileSync(
			stub,
			`#!/bin/sh\necho "https://github.com/o/r/issues/$3#issuecomment-8339001"\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("WFC_GH", stub);
	};

	it("records a comment a script posts through the gh wrapper", () => {
		stubGh();
		gh(["issue", "comment", "5", "--repo", "o/r", "--body", "x"]);
		expect(readPostedComments().has(8_339_001)).toBe(true);
	});

	it("still returns gh's output where the ledger cannot be written, saying so", () => {
		stubGh();
		const blocker = path.join(dir, "not-a-dir");
		fs.writeFileSync(blocker, "");
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(blocker, "config"));
		const said = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		expect(gh(["issue", "comment", "5", "--repo", "o/r", "--body", "x"])).toBe(
			`${URL5(8_339_001)}\n`,
		);
		expect(String(said.mock.calls[0]?.[0])).toContain("not ledgered");
	});

	it("logs, never throws, where the hook cannot write the ledger", () => {
		const blocker = path.join(dir, "not-a-dir");
		fs.writeFileSync(blocker, "");
		vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(blocker, "config"));
		expect(() => buildHostPorts().recordComment(8_339_004)).not.toThrow();
	});

	it("reads an id another worktree's cwd recorded", () => {
		const elsewhere = fs.mkdtempSync(path.join(dir, "tree-"));
		const readFrom = (cwd: string) =>
			keptSpawn("boundary").spawnSync(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					`import { readPostedComments } from ${JSON.stringify(path.resolve(__dirname, "posted-comments.mts"))}; process.stdout.write(String(readPostedComments().has(8339003)))`,
				],
				{ cwd, encoding: "utf8", env: process.env },
			).stdout;
		const before = readFrom(elsewhere);
		recordPostedComment(8_339_003);
		expect([before, readFrom(elsewhere)]).toEqual(["false", "true"]);
	});

	it("reads an empty ledger where none was written", () => {
		expect(readPostedComments(path.join(dir, "absent")).size).toBe(0);
	});
});
