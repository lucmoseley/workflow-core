// @vitest-environment node
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import {
	hasLanderCode,
	isCarried,
	levelUntilCarried,
	readRunCode,
	readSupersededFiles,
} from "./lander-code.js";
import { present } from "./present-testkit.ts";
import { gitIn, gitTrimmedIn, writeIn } from "./repo-tree-testkit.ts";

const OWN = "scripts/queue-lander.js";
let repo = "";
const git = (...args: string[]) => gitTrimmedIn(repo, ...args);
const write = (file: string, text: string) => writeIn(repo, file, text);
const commitIn = (at: string, file: string, text: string) => {
	const g = (...args: string[]) => gitTrimmedIn(at, ...args);
	writeIn(at, file, text);
	g("add", "-A");
	g("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", file);
	return g("rev-parse", "HEAD");
};
const commit = (file: string, text: string) => commitIn(repo, file, text);

const seeded = defineTemplate((dir) => {
	gitIn(dir, "init", "-q");
	commitIn(dir, OWN, "module.exports = 1;\n");
	commitIn(dir, "docs/notes.md", "v1\n");
});

beforeEach(() => {
	repo = seeded.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "lander-code-"))),
	);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

describe("readRunCode", () => {
	it("reads HEAD and the loaded files inside the checkout where the run is its tracked code", () => {
		createRequire(__filename)(path.join(repo, OWN));

		const code = present(readRunCode(repo, path.join(repo, OWN)));

		expect(code.sha).toBe(git("rev-parse", "HEAD"));
		expect(code.loaded()).toEqual([OWN]);
	});

	it("counts an .mts reached only through another .mts's import, so a change to it supersedes the run (#6278)", () => {
		const entry = "scripts/lib/entry.mts";
		const leaf = "scripts/lib/leaf.mts";
		commit(leaf, "export const leaf = 1;\n");
		commit(
			entry,
			'import { leaf } from "./leaf.mts";\nexport const entry = leaf;\n',
		);
		createRequire(__filename)(path.join(repo, entry));
		const code = present(readRunCode(repo, path.join(repo, OWN)));
		const changed = commit(leaf, "export const leaf = 2;\n");

		expect(code.loaded()).toEqual(expect.arrayContaining([entry, leaf]));
		expect(readSupersededFiles(repo, code, changed)).toEqual([leaf]);
	});

	it("still counts an imported .mts once a landing deletes it from disk", () => {
		const entry = "scripts/lib/gone-entry.mts";
		const leaf = "scripts/lib/gone-leaf.mts";
		commit(leaf, "export const leaf = 1;\n");
		commit(
			entry,
			'import { leaf } from "./gone-leaf.mts";\nexport const entry = leaf;\n',
		);
		createRequire(__filename)(path.join(repo, entry));
		const code = present(readRunCode(repo, path.join(repo, OWN)));
		git("rm", "-q", leaf);
		git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "rm");

		expect(readSupersededFiles(repo, code, git("rev-parse", "HEAD"))).toEqual([
			leaf,
		]);
	});

	it("is null for a run on code outside the checkout", () => {
		expect(
			readRunCode(repo, path.join(os.tmpdir(), "elsewhere.js")),
		).toBeNull();
	});

	it("is null for a run on untracked code nested in the checkout, as a worktree's is", () => {
		const nested = ".claude/worktrees/w/scripts/queue-lander.js";
		write(nested, "v1\n");

		expect(readRunCode(repo, path.join(repo, nested))).toBeNull();
	});
});

describe("hasLanderCode", () => {
	const forkOf = (base: string, file: string) => {
		git("checkout", "-q", "--detach", base);
		return commit(file, "x\n");
	};

	it("names a ref changing lander code the lander loads, and not their tests, a shared lib or lander code it never loads (#7134, #7157)", () => {
		const base = git("rev-parse", "HEAD");
		const own = [
			"scripts/queue-lander.js",
			"scripts/lib/queue-lander.js",
			"scripts/lib/queue-lander-adapters.js",
			"scripts/lib/lander-git.js",
			"scripts/lib/lander-git.mts",
		];
		const loaded = [...own, "scripts/lib/git.js", "scripts/start-lander.js"];
		const other = [
			"scripts/lib/queue-lander.test.ts",
			"scripts/lib/lander-git.test.ts",
			"scripts/lib/git.js",
			"scripts/start-lander.js",
			"scripts/lib/lander-start.js",
			"x/scripts/queue-lander.js",
		];
		const has = (file: string) =>
			hasLanderCode(repo, forkOf(base, file), base, loaded);

		expect(own.filter(has)).toEqual(own);
		expect(other.filter(has)).toEqual([]);
	});

	it("agrees with the relaunch on the running lander's own closure: lander-start.js batches, queue-lander.js goes alone and supersedes (#7157)", () => {
		const core = path.resolve(__dirname, "../..");
		const closure: string[] = JSON.parse(
			keptSpawn("boundary").execFileSync(
				process.execPath,
				[
					"-e",
					`require(${JSON.stringify(path.join(core, OWN))});
process.stdout.write(JSON.stringify(require(${JSON.stringify(path.join(core, "scripts/lib/esm-closure.mts"))}).loadedUnder(${JSON.stringify(core)})));`,
				],
				{ encoding: "utf8" },
			),
		);
		const code = { sha: git("rev-parse", "HEAD"), loaded: () => closure };
		const start = forkOf(code.sha, "scripts/lib/lander-start.js");
		const ownFork = forkOf(code.sha, OWN);

		expect(closure).toContain(OWN);
		expect(hasLanderCode(repo, start, code.sha, closure)).toBe(false);
		expect(readSupersededFiles(repo, code, start)).toEqual([]);
		expect(hasLanderCode(repo, ownFork, code.sha, closure)).toBe(true);
		expect(readSupersededFiles(repo, code, ownFork)).toEqual([OWN]);
	});

	it("names a ref that renames lander code away (#7134)", () => {
		const base = git("rev-parse", "HEAD");
		git("mv", OWN, "scripts/elsewhere.js");
		git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "mv");

		expect(hasLanderCode(repo, git("rev-parse", "HEAD"), base, [OWN])).toBe(
			true,
		);
	});
});

describe("readSupersededFiles", () => {
	it("names each loaded file a landing changes, and none where it changes only others", () => {
		const code = {
			sha: git("rev-parse", "HEAD"),
			loaded: () => [OWN, "scripts/lib/git.js"],
		};
		const docs = commit("docs/notes.md", "v2\n");
		const own = commit(OWN, "v2\n");

		expect(readSupersededFiles(repo, code, docs)).toEqual([]);
		expect(readSupersededFiles(repo, code, own)).toEqual([OWN]);
	});
});

describe("isCarried", () => {
	it("reads the working tree against the landed sha, false until the file is on disk", () => {
		const old = git("rev-parse", "HEAD");
		const own = commit(OWN, "v2\n");
		git("checkout", "-q", old);

		expect(isCarried(repo, own, [OWN])).toBe(false);
		git("checkout", "-q", own);
		expect(isCarried(repo, own, [OWN])).toBe(true);
	});
});

describe("levelUntilCarried", () => {
	const clock = () => {
		let t = 0;
		return {
			now: () => t,
			wait: async (ms: number) => {
				t += ms;
			},
		};
	};

	it("asks again while another pass holds the lock, until the checkout carries the code", async () => {
		const passes = ["busy", "busy", null];
		let carried = false;

		const settled = await levelUntilCarried({
			...clock(),
			level: () => {
				const failed = passes.shift() ?? null;
				carried = failed === null;
				return failed;
			},
			carried: () => carried,
		});

		expect(settled).toEqual({ carried: true });
		expect(passes).toEqual([]);
	});

	it("gives up at the deadline with the last pass's failure", async () => {
		let tries = 0;

		const settled = await levelUntilCarried({
			...clock(),
			level: () => {
				tries += 1;
				return "npm ci failed";
			},
			carried: () => false,
		});

		expect(settled).toEqual({ carried: false, failed: "npm ci failed" });
		expect(tries).toBe(61);
	});
});
