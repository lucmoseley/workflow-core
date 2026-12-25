// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeFaultyGit } from "./git-fault-fake.ts";
import { defineTemplate, initGitRepo, scratchPerCase } from "./git-fixture.ts";
import { SHIM_MARK } from "./hook-shim.js";
import { HUSKY_LOOKUP, pinHooks, readShim, shimPaths } from "./husky-shim.js";
import { gitIn, gitTrimmedIn } from "./repo-tree-testkit.ts";
import { restoreSharedGit } from "./shared-git-settings.mts";

const scratch = scratchPerCase("shared-git-settings-");
const plainRepo = defineTemplate((root) => initGitRepo(root, "/dev/null"));

let repo: string;
let common: string;
let logs: string[];

beforeEach(() => {
	repo = path.join(scratch(), "repo");
	plainRepo.instantiate(repo);
	common = path.join(repo, ".git");
	logs = [];
});

const check = (at = common) => restoreSharedGit(at, (l) => logs.push(l));
const texts = () => check().map((f) => f.text);
const configFile = () => path.join(common, "config");
const readConfig = () => fs.readFileSync(configFile(), "utf8");
const readHooks = () => gitTrimmedIn(repo, "config", "core.hooksPath");

const plantShim = (lookup: string) => {
	const { hooks, shim } = shimPaths(common);
	fs.mkdirSync(hooks, { recursive: true });
	fs.writeFileSync(shim, `#!/usr/bin/env sh\n${lookup}\n`);
	return { hooks, shim };
};

const markInstalled = () =>
	gitIn(repo, "config", "merge.registry-anchors.driver", "node d.js");

describe("core.bare", () => {
	it.each([
		["a section and key on one line", "[core] bare = yes\n"],
		["a valueless key", "[core]\n\tbare\n"],
		["an upper-case key with a comment", "[core]\n\tBARE = TRUE ; set\n"],
	])("is restored where %s says true", (_, text) => {
		fs.appendFileSync(configFile(), text);
		expect(texts()).toEqual([expect.stringContaining("core.bare read true")]);
		expect(gitTrimmedIn(repo, "rev-parse", "--is-bare-repository")).toBe(
			"false",
		);
		expect(check()).toEqual([]);
	});

	it("is not read off a remote named bare", () => {
		gitIn(repo, "remote", "add", "bare", "/nowhere");
		const before = readConfig();
		expect(check()).toEqual([]);
		expect(readConfig()).toBe(before);
	});

	it("is left true in a bare repository that worktrees hang off, and in one named otherwise", () => {
		for (const name of ["hub/.git", "hub.git"]) {
			const at = path.join(scratch(), name);
			gitIn(repo, "clone", "-q", "--bare", repo, at);
			expect(check(at)).toEqual([]);
			expect(gitTrimmedIn(at, "config", "core.bare")).toBe("true");
		}
	});

	it("is named with its repair where another writer holds the config lock", () => {
		gitIn(repo, "config", "core.bare", "true");
		fs.writeFileSync(`${configFile()}.lock`, "");
		expect(check()).toEqual([
			{
				isStanding: true,
				text: expect.stringMatching(
					/Putting it back failed: [\s\S]*lock[\s\S]*Run: git config --file \S+ --replace-all core\.bare false$/,
				),
			},
		]);
	});
});

describe("two sessions restoring one setting at once", () => {
	it("says nothing in the one whose write failed, once the setting reads right", () => {
		gitIn(repo, "config", "core.bare", "true");
		const lost = writeFaultyGit(
			{ words: ["--replace-all"] },
			{ script: '"$REAL_GIT" "$@"\nexit 255' },
			{ under: scratch() },
		);
		vi.stubEnv("WFC_GIT", lost.git);
		expect(check()).toEqual([]);
		expect(lost.hits()).toBe(1);
	});
});

describe("core.hooksPath", () => {
	it("is left alone in a repository without husky", () => {
		expect(check()).toEqual([]);
		expect(readHooks()).toBe("/dev/null");
	});

	it("is left alone where install-hooks.js never ran on a stock husky", () => {
		plantShim(HUSKY_LOOKUP);
		gitIn(repo, "config", "core.hooksPath", ".husky/_");
		expect(check()).toEqual([]);
		expect(readHooks()).toBe(".husky/_");
	});

	it("is pinned again, and the shim with it, where husky ran over an installed one in the main checkout", () => {
		const { hooks, shim } = plantShim(HUSKY_LOOKUP);
		markInstalled();
		gitIn(repo, "config", "core.hooksPath", ".husky/_");
		expect(texts()).toEqual([
			expect.stringContaining('core.hooksPath read ".husky/_"'),
		]);
		expect(readHooks()).toBe(hooks);
		expect(readShim(shim).state).toBe("own");
	});

	it("is pinned again where it was unset", () => {
		const { hooks } = plantShim(HUSKY_LOOKUP);
		pinHooks(common);
		gitIn(repo, "config", "--unset", "core.hooksPath");
		expect(texts()).toEqual([
			expect.stringContaining('core.hooksPath read ""'),
		]);
		expect(readHooks()).toBe(hooks);
	});

	it("is pinned again where a program appended a second value", () => {
		const { hooks } = plantShim(HUSKY_LOOKUP);
		pinHooks(common);
		fs.appendFileSync(configFile(), "[core]\n\thooksPath = /elsewhere\n");
		expect(texts()).toEqual([expect.stringContaining("Put back.")]);
		expect(gitTrimmedIn(repo, "config", "--get-all", "core.hooksPath")).toBe(
			hooks,
		);
	});

	it("is named, not written, where husky's shim is one install-hooks.js cannot patch", () => {
		plantShim('sh -e "$0.hook"');
		markInstalled();
		expect(check()).toEqual([
			{
				isStanding: true,
				text: expect.stringMatching(
					/no longer carries husky's hook lookup[\s\S]*install-hooks\.js$/,
				),
			},
		]);
		expect(readHooks()).toBe("/dev/null");
	});
});

describe("core.hooksPath in an adopter pinned to .husky (#8561)", () => {
	const adopt = (hook = "pre-commit") => {
		fs.mkdirSync(path.join(repo, ".husky"), { recursive: true });
		fs.writeFileSync(
			path.join(repo, ".husky", hook),
			`#!/usr/bin/env sh\n${SHIM_MARK}\n`,
		);
	};
	const moveHooks = () => gitIn(repo, "config", "core.hooksPath", ".husky/_");

	it.each([
		["holds husky's stock shim", () => plantShim(HUSKY_LOOKUP)],
		["never ran husky itself", () => undefined],
	])("is put back to .husky where the main checkout %s", (_, plant) => {
		adopt();
		plant();
		moveHooks();
		expect(check()).toEqual([
			{
				isStanding: false,
				text: expect.stringMatching(
					/^core\.hooksPath read "\.husky\/_", not \.husky, .* Put back\.$/,
				),
			},
		]);
		expect(readHooks()).toBe(".husky");
		expect(check()).toEqual([]);
	});

	it("is put back where the adopter keeps a pre-commit of its own", () => {
		adopt("commit-msg");
		fs.writeFileSync(path.join(repo, ".husky", "pre-commit"), "npm test\n");
		moveHooks();
		expect(texts()).toEqual([expect.stringContaining("Put back.")]);
		expect(readHooks()).toBe(".husky");
	});

	it("is pinned to the main checkout's shim where install-hooks.js ran", () => {
		adopt();
		const { hooks } = plantShim(HUSKY_LOOKUP);
		pinHooks(common);
		moveHooks();
		expect(texts()).toEqual([expect.stringContaining("Put back.")]);
		expect(readHooks()).toBe(hooks);
	});

	it("is left at another path the adopter chose", () => {
		adopt();
		const chosen = path.join(repo, ".husky");
		gitIn(repo, "config", "core.hooksPath", chosen);
		expect(check()).toEqual([]);
		expect(readHooks()).toBe(chosen);
	});

	it("is named with its repair where another writer holds the config lock", () => {
		adopt();
		moveHooks();
		fs.writeFileSync(`${configFile()}.lock`, "");
		expect(check()).toEqual([
			{
				isStanding: true,
				text: expect.stringMatching(
					/Putting it back failed: [\s\S]*Run: git config --file \S+ --replace-all core\.hooksPath \.husky$/,
				),
			},
		]);
	});
});

describe("HEAD and main", () => {
	const head = () => path.join(common, "HEAD");
	const main = () => path.join(common, "refs", "heads", "main");

	it("names a detached HEAD where main is packed", () => {
		const sha = gitTrimmedIn(repo, "rev-parse", "HEAD");
		gitIn(repo, "pack-refs", "--all");
		expect(fs.existsSync(main())).toBe(false);
		expect(check()).toEqual([]);
		gitIn(repo, "checkout", "-q", "--detach");
		expect(texts()).toEqual([expect.stringContaining(`HEAD reads "${sha}"`)]);
	});

	it("names the line to write where HEAD names no ref, since git then runs nothing there", () => {
		fs.writeFileSync(head(), "");
		expect(texts()).toEqual([
			expect.stringContaining(
				`write the one line \`ref: refs/heads/main\` into ${head()}`,
			),
		]);
		expect(fs.readFileSync(head(), "utf8")).toBe("");
	});

	it("passes a repository that has no main", () => {
		gitIn(repo, "branch", "-m", "main", "trunk");
		expect(check()).toEqual([]);
	});

	it("names a main that is no commit id", () => {
		fs.writeFileSync(main(), "\0\0\0\0\n");
		expect(texts()).toEqual([expect.stringContaining("which is no commit id")]);
	});
});

describe("a setting that will not read", () => {
	it("is logged, and the others are still judged", () => {
		gitIn(repo, "checkout", "-q", "--detach");
		fs.appendFileSync(configFile(), "[core\n\tbare = true\n");
		expect(texts()).toEqual([expect.stringContaining("HEAD reads")]);
		expect(logs.join("\n")).toContain("restoreBare");
	});
});
