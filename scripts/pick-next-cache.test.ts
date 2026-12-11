// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { present } from "./lib/present-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { bodyHash, cacheDir, readEntry } from "./lib/write-set-cache.js";

const SCRIPT = path.resolve(__dirname, "pick-next-cache.js");

const HASH_A = bodyHash("body a");
const HASH_B = bodyHash("body b");
let root: string;
const emptyRepo = defineTemplate(emptyRepoTemplate);

const stubRepo = (files: string[]) => {
	for (const f of files) {
		fs.mkdirSync(path.join(root, path.dirname(f)), { recursive: true });
		fs.writeFileSync(path.join(root, f), "");
	}
	spawnSync("git", ["add", "-A"], { cwd: root });
};

const run = (...args: string[]) => {
	const r = runInProcess(SCRIPT, args, {
		env: { ...process.env, CLAUDE_PROJECT_DIR: root, WFC_REPO_ROOT: root },
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

beforeEach(() => {
	root = emptyRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "pick-next-cache-")),
	);
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

describe("put", () => {
	it("stores the write-set under the key it was given", () => {
		const hash = bodyHash("a body");
		const r = run(
			"put",
			"7",
			"--body-hash",
			hash,
			"--write-set",
			"scripts/a.js,scripts/b.js",
			"--size",
			"M",
			"--gist",
			"does a thing",
		);
		expect(r.status).toBe(0);
		expect(readEntry(root, 7)).toMatchObject({
			issue: 7,
			bodyHash: hash,
			writeSet: ["scripts/a.js", "scripts/b.js"],
			sizeBand: "M",
			gist: "does a thing",
		});
	});

	it("derives the key from a body file, for a caller holding no hash", () => {
		const f = path.join(root, "body.md");
		fs.writeFileSync(f, "a body");
		expect(run("put", "7", "--body-file", f).status).toBe(0);
		expect(present(readEntry(root, 7)).bodyHash).toBe(bodyHash("a body"));
	});

	it("records only the write-set paths git tracks today", () => {
		stubRepo(["scripts/exists.js"]);
		run(
			"put",
			"7",
			"--body-hash",
			HASH_A,
			"--write-set",
			"scripts/exists.js,scripts/planned.js",
		);
		const entry = present(readEntry(root, 7));
		expect(entry.writeSet).toEqual(["scripts/exists.js", "scripts/planned.js"]);
		expect(entry.trackedAtDerive).toEqual(["scripts/exists.js"]);
	});

	it("records no tracked path where git cannot answer at all", () => {
		stubRepo(["scripts/a.js"]);
		const put = () =>
			run("put", "7", "--body-hash", HASH_A, "--write-set", "scripts/a.js");
		put();
		expect(present(readEntry(root, 7)).trackedAtDerive).toEqual([
			"scripts/a.js",
		]);

		fs.rmSync(path.join(root, ".git"), { recursive: true, force: true });
		put();
		expect(present(readEntry(root, 7)).trackedAtDerive).toEqual([]);
		expect(present(readEntry(root, 7)).writeSet).toEqual(["scripts/a.js"]);
	});

	it("stores an empty write-set for a comment-only issue", () => {
		expect(run("put", "7", "--body-hash", HASH_A).status).toBe(0);
		expect(present(readEntry(root, 7)).writeSet).toEqual([]);
	});

	it("refuses without a key, naming a key flag to pass, rather than storing one it invented", () => {
		const r = run("put", "7", "--write-set", "scripts/a.js");
		expect(r.status).toBe(2);
		expect(r.out).toContain("usage:");
		expect(r.out).toMatch(/--body-hash|--body-file/);
		expect(readEntry(root, 7)).toBeNull();
	});

	it("refuses both key flags at once rather than picking one, and stores nothing", () => {
		const f = path.join(root, "body.md");
		fs.writeFileSync(f, "a body");
		const r = run("put", "7", "--body-hash", HASH_A, "--body-file", f);
		expect(r.status).toBe(2);
		expect(r.out).toContain("usage:");
		expect(readEntry(root, 7)).toBeNull();
	});

	it("refuses an unreadable body file, and stores nothing", () => {
		const r = run("put", "7", "--body-file", path.join(root, "absent.md"));
		expect(r.status).toBe(1);
		expect(readEntry(root, 7)).toBeNull();
	});

	it("takes the key a dumped body carries, not a hash of the whole file", () => {
		const f = path.join(root, "7.md");
		fs.writeFileSync(
			f,
			`# #7 — a title\n\n<!-- body-hash: ${HASH_A} -->\n\nthe body\n`,
		);
		expect(run("put", "7", "--body-file", f).status).toBe(0);
		expect(present(readEntry(root, 7)).bodyHash).toBe(HASH_A);
	});

	it("refuses a key that is not the 64-hex one the script printed, and stores nothing", () => {
		const r = run("put", "7", "--body-hash", "abc");
		expect(r.status).toBe(2);
		expect(r.out).toContain("usage:");
		expect(readEntry(root, 7)).toBeNull();
	});

	it("fails with exit 1 where the entry cannot be written", () => {
		fs.mkdirSync(path.dirname(cacheDir(root)), { recursive: true });
		fs.writeFileSync(cacheDir(root), "");
		const r = run("put", "7", "--body-hash", HASH_A);
		expect(r.status).toBe(1);
		expect(r.out).toMatch(/could not write the entry/);
	});

	it("leaves no scratch file behind, the write going through a rename", () => {
		run("put", "7", "--body-hash", HASH_A);
		expect(
			fs.readdirSync(cacheDir(root)).filter((f: string) => f.endsWith(".tmp")),
		).toEqual([]);
	});

	it("overwrites an earlier entry for the same issue", () => {
		run("put", "7", "--body-hash", HASH_A, "--gist", "first");
		run("put", "7", "--body-hash", HASH_A, "--gist", "second");
		expect(present(readEntry(root, 7)).gist).toBe("second");
	});
});

describe("get and list", () => {
	it("prints a stored entry and says so when there is none", () => {
		expect(run("get", "7").out).toMatch(/no entry for #7/);
		run("put", "7", "--body-hash", HASH_A, "--gist", "a gist");
		expect(JSON.parse(run("get", "7").out)).toMatchObject({ gist: "a gist" });
	});

	it("lists what is cached, and says nothing is when the store is empty", () => {
		expect(run("list").out).toMatch(/no store yet/);
		run("put", "7", "--body-hash", HASH_A);
		run("put", "9", "--body-hash", HASH_B);
		const out = run("list").out;
		expect(out).toMatch(/2 cached write-set\(s\)/);
		expect(out).toMatch(/#7/);
		expect(out).toMatch(/#9/);
	});
});

describe("bad invocation", () => {
	it("refuses an unknown command, no command and a missing number with exit 2 and the usage", () => {
		for (const args of [
			["frobnicate", "7"],
			[],
			["put"],
			["get", "not-a-number"],
		]) {
			const r = run(...args);
			expect(r.status).toBe(2);
			expect(r.out).toContain("usage:");
		}
	});
});
