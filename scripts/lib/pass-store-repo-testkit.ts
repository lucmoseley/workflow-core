import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { markersDir } from "./marker-root.js";
import { heldAtSha, lookup, record } from "./pass-store.js";
import {
	type Audit,
	NO_READS,
	type Steadiness,
	watched,
} from "./pass-store-testkit.ts";
import type { Pace } from "./test-inflight.js";
import { EDGES_FILE } from "./test-pass-marker.js";

const dirs: string[] = [];
export const removeScratchDirsAfterEach = () =>
	afterEach(() => {
		while (dirs.length > 0)
			fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
	});

export const git = (dir: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

export const A = "scripts/a.test.ts";
export const B = "scripts/b.test.ts";
export const VALUES: Record<string, string> = {
	node: "v22.0.0",
	arch: "arm64",
};

export const shardOf = (dir: string, file: string) =>
	path.join(
		markersDir(dir),
		".test-file-results",
		`${createHash("sha256").update(file).digest("hex").slice(0, 16)}.jsonl`,
	);

const DEFAULT_EDGES = { "doc.md": [A] };

const seeded = defineTemplate((dir) => {
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.email", "t@example.com");
	git(dir, "config", "user.name", "T");
	fs.mkdirSync(path.join(dir, "scripts"));
	fs.mkdirSync(path.join(dir, "docs"));
	fs.writeFileSync(path.join(dir, ".gitignore"), ".claude/tmp/\n");
	for (const f of [
		A,
		B,
		"lib.js",
		"doc.md",
		"other.md",
		"vitest.config.ts",
		"vitest.setup.ts",
		"package.json",
		"package-lock.json",
	])
		write(dir, f, `${f} v0\n`);
	write(dir, EDGES_FILE, JSON.stringify({ edges: DEFAULT_EDGES }));
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "base");
});

export const scratchDir = () => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pst-")));
	dirs.push(dir);
	return dir;
};

export function repo(edges?: Record<string, string[]>) {
	const dir = seeded.instantiate(scratchDir());
	if (edges) {
		write(dir, EDGES_FILE, JSON.stringify({ edges }));
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "--amend", "-m", "base");
	}
	return dir;
}

export function write(dir: string, file: string, text: string) {
	fs.writeFileSync(path.join(dir, file), text);
}

export const rewrite = (dir: string, file: string) =>
	write(dir, file, fs.readFileSync(path.join(dir, file), "utf8"));

export const DAY = 24 * 60 * 60 * 1000;
let clock = Date.now() - DAY;
export const nextAt = () => {
	clock += 60_000;
	return new Date(clock).toISOString();
};

export function run(
	dir: string,
	files: string[],
	{
		failing = [] as string[],
		clean = true,
		during = undefined as (() => void) | undefined,
		steadiness = undefined as Steadiness | null | undefined,
		values = VALUES,
		storeRoot = dir,
		at = nextAt(),
		audits = {} as Record<string, Audit> | null,
		pace = undefined as Pace | undefined,
	} = {},
) {
	return record(
		{
			sha: git(dir, "rev-parse", "HEAD"),
			at,
			tree: null,
			root: dir,
			files: files.map((file) => ({
				file,
				outcome: failing.includes(file) ? "fail" : "pass",
				imports: ["lib.js"],
			})),
			shared: ["vitest.config.ts", "vitest.setup.ts"],
			clean,
			steadiness: steadiness === undefined ? watched(dir, during) : steadiness,
			audits:
				audits === null
					? null
					: new Map(
							files.map((file) => [file, audits[file] ?? { reads: NO_READS }]),
						),
		},
		{ storeRoot, values, rowless: false, ...(pace ? { pace } : {}) },
	);
}

export const heldAtHead = (dir: string) =>
	heldAtSha([A], {
		storeRoot: dir,
		sha: git(dir, "rev-parse", "HEAD"),
		before: "9999",
		git: (args: string[]) =>
			execFileSync("git", args, { cwd: dir, encoding: "utf8" }),
		values: VALUES,
	}).get(A);

export const cachedOf = (
	dir: string,
	files: string[],
	{ values = VALUES, storeRoot = dir } = {},
) =>
	lookup(files, { root: dir, storeRoot, values, rowless: false }).cached.map(
		(c: { file: string }) => c.file,
	);
