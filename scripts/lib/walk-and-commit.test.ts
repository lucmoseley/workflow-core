// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bringCoreFiles } from "./core-owned-files.js";
import { defineTemplate } from "./git-fixture.ts";
import { noop } from "./noop.js";
import { runInProcess } from "./run-in-process.js";
import { walkAndCommit } from "./walk-and-commit.js";

let root: string;
let pluginRoot: string;
let remote: string;
let made: string[] = [];

const write = (base: string, rel: string, body: string) => {
	const at = path.join(base, rel);
	fs.mkdirSync(path.dirname(at), { recursive: true });
	fs.writeFileSync(at, body);
};
const writeJson = (base: string, rel: string, body: unknown) =>
	write(base, rel, JSON.stringify(body));
const readJson = (base: string, rel: string) =>
	JSON.parse(fs.readFileSync(path.join(base, rel), "utf8"));

const note = (
	tag: string,
	residue: object,
	verify: string,
	steps = "- [notice] nothing",
) => `# ${tag}

## What changed

Test fixture.

## Ruling

#1.

## Residue

\`\`\`json
${JSON.stringify(residue)}
\`\`\`

## Manual steps

${steps}

## Verify

\`\`\`sh
${verify}
\`\`\`
`;

function git(args: string[], cwd: string) {
	return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function commitAll(cwd: string, message: string) {
	git(["add", "-A"], cwd);
	git(["commit", "-q", "-m", message], cwd);
}

function readLog(cwd: string) {
	return git(["log", "--format=%s%n%b%x00", "-z"], cwd)
		.split("\0")
		.filter(Boolean);
}

function pinAt(ref: string, at = root, plugin = pluginRoot) {
	const source = {
		source: "url",
		url: "https://example.invalid/wc.git",
		ref,
	};
	writeJson(at, ".claude/settings.json", {
		enabledPlugins: { "workflow-core@wc": true },
		extraKnownMarketplaces: { wc: { source } },
	});
	bringCoreFiles({
		root: at,
		pluginRoot: plugin,
		dryRun: false,
		out: noop,
		record: null,
		pin: { marketplace: "wc", source, plugin: "workflow-core" },
	});
}

const pinnedAdopter = defineTemplate((tmp) => {
	const adopter = path.join(tmp, "adopter");
	const plugin = path.join(tmp, "plugin");
	const bare = path.join(tmp, "remote.git");
	fs.mkdirSync(adopter, { recursive: true });
	fs.mkdirSync(plugin, { recursive: true });
	writeJson(plugin, ".claude-plugin/plugin.json", {
		name: "workflow-core",
		version: "1.0.0",
	});
	pinAt("v1.0.0", adopter, plugin);
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd: adopter });
	git(["config", "user.email", "t@t"], adopter);
	git(["config", "user.name", "t"], adopter);
	execFileSync("git", ["init", "-q", "--bare", bare]);
	git(["remote", "add", "origin", bare], adopter);
	commitAll(adopter, "initial");
	git(["push", "-q", "-u", "origin", "main"], adopter);
});

beforeEach(() => {
	const tmp = pinnedAdopter.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "walk-and-commit-test-")),
	);
	made.push(tmp);
	root = path.join(tmp, "adopter");
	pluginRoot = path.join(tmp, "plugin");
	remote = path.join(tmp, "remote.git");
});

afterEach(() => {
	for (const dir of made) fs.rmSync(dir, { recursive: true, force: true });
	made = [];
});

describe("walkAndCommit", () => {
	it("defers on a dirty tree and commits nothing", () => {
		fs.writeFileSync(path.join(root, "dirty.txt"), "x");

		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("dirty");
		expect(lines.join("\n")).toMatch(/not clean/);
		expect(readLog(root)).toHaveLength(1);
	});

	it("a clean tree with notes to walk produces exactly one commit of the walk's output", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2, ignoreBlock: ["*.wfc-local"] }, "true"),
		);

		const before = readLog(root).length;
		const r = walkAndCommit({ root, pluginRoot });
		expect(r.action).toBe("committed");
		expect(readLog(root)).toHaveLength(before + 1);

		const config = readJson(root, ".claude/workflow-core.json");
		expect(config.walkedTo).toBe("v2.0.0");
		expect(config.contract).toBe(2);

		expect(git(["status", "--porcelain"], root).trim()).toBe("");
	});

	const readRemoteHead = () =>
		execFileSync("git", ["rev-parse", "refs/heads/main"], {
			cwd: remote,
			encoding: "utf8",
		}).trim();

	it("never pushes, on the clean-commit path", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, "true"),
		);

		const before = readRemoteHead();
		walkAndCommit({ root, pluginRoot });

		const localHead = git(["rev-parse", "main"], root).trim();
		expect(readRemoteHead()).toBe(before);
		expect(readRemoteHead()).not.toBe(localHead);
	});

	it("never pushes, on the half-way path", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "3.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, "true"),
		);
		write(
			pluginRoot,
			"migrations/v3.0.0.md",
			note("v3.0.0", { contract: 3 }, "exit 1"),
		);

		const before = readRemoteHead();
		walkAndCommit({ root, pluginRoot });
		expect(readRemoteHead()).toBe(before);
	});

	it("halts and reports on a refusing commit, leaving no commit and never pushing", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, "true"),
		);
		const hooksDir = path.join(root, ".git", "hooks");
		fs.mkdirSync(hooksDir, { recursive: true });
		fs.writeFileSync(path.join(hooksDir, "pre-commit"), "#!/bin/sh\nexit 1\n", {
			mode: 0o755,
		});

		const before = readLog(root).length;
		const beforeRemote = readRemoteHead();
		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(/commit was refused/);
		expect(readLog(root)).toHaveLength(before);
		expect(readRemoteHead()).toBe(beforeRemote);
	});

	it("a failing note's Verify leaves none of its own writes committed, and notes before it stay committed", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "3.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, "true"),
		);
		write(
			pluginRoot,
			"migrations/v3.0.0.md",
			note("v3.0.0", { contract: 3 }, "exit 1"),
		);

		const before = readLog(root).length;
		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("committed");
		expect(readLog(root)).toHaveLength(before + 1);
		expect(lines.join("\n")).toMatch(/v3\.0\.0 Verify failed/);

		const config = readJson(root, ".claude/workflow-core.json");
		expect(config.contract).toBe(2);
		expect(config.walkedTo).toBe("v2.0.0");
		expect(git(["status", "--porcelain"], root).trim()).toBe("");
	});

	const throwingNote = (verify: string) => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, verify),
		);
	};

	it("a walk that throws after writing resets the tree, so the next exit walks again rather than deferring — the throwing pair of 'a clean tree with notes to walk produces exactly one commit' (#6297)", () => {
		throwingNote("printf '{' > .claude/workflow-core.json; touch stray.txt");

		const before = readLog(root).length;
		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(
			/the walk threw — .*does not parse.*output was reset/,
		);
		expect(readLog(root)).toHaveLength(before);
		expect(git(["status", "--porcelain"], root)).toBe("");
		expect(walkAndCommit({ root, pluginRoot }).action).toBe("broken");
	});

	it("a walk that throws and cannot reset says the tree is left for clearing by hand (#6297)", () => {
		throwingNote(
			"printf '{' > .claude/workflow-core.json; touch .git/index.lock",
		);

		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(
			/the walk threw — .*Resetting its output failed — .*index\.lock/s,
		);
	});

	const replayFailingAs = (onReplay: string) => {
		const failedOnce = path.join(path.dirname(root), "failed-once");
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "3.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note(
				"v2.0.0",
				{ contract: 2 },
				`if [ -f '${failedOnce}' ]; then ${onReplay}; fi`,
			),
		);
		write(
			pluginRoot,
			"migrations/v3.0.0.md",
			note("v3.0.0", { contract: 3 }, `touch '${failedOnce}'; exit 1`),
		);
	};

	it("a half-way replay that throws resets the tree — the throwing pair of 'a failing note's Verify leaves none of its own writes committed' (#6297)", () => {
		replayFailingAs("printf '{' > .claude/workflow-core.json");

		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(
			/the half-way replay through v2\.0\.0 threw — .*does not parse.*output was reset/,
		);
		expect(git(["status", "--porcelain"], root)).toBe("");
	});

	it("a half-way replay that fails its Verify resets the tree, so the next exit walks again rather than deferring — the failing pair of 'a half-way replay that throws resets the tree' (#6338)", () => {
		replayFailingAs("touch stray.txt; exit 1");

		const before = readLog(root).length;
		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(
			/the half-way replay through v2\.0\.0 did not reproduce cleanly .*Its output was reset/s,
		);
		expect(readLog(root)).toHaveLength(before);
		expect(git(["status", "--porcelain"], root)).toBe("");
		expect(walkAndCommit({ root, pluginRoot }).action).toBe("up-to-date");
		expect(readLog(root)).toHaveLength(before);
	});

	it("a half-way replay that fails and cannot reset says the tree is left for clearing by hand — the unresettable pair of 'a half-way replay that fails its Verify resets the tree' (#6338)", () => {
		replayFailingAs("touch .git/index.lock; exit 1");

		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(
			/did not reproduce cleanly .*Resetting its output failed — .*index\.lock.*cleared by hand/s,
		);
	});

	it("a reset before the half-way replay that fails reports a broken walk rather than throwing — the unresettable pair of 'a failing note's Verify leaves none of its own writes committed' (#6338)", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "3.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, "true"),
		);
		write(
			pluginRoot,
			"migrations/v3.0.0.md",
			note("v3.0.0", { contract: 3 }, "touch .git/index.lock; exit 1"),
		);

		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(
			/resetting the walk's output before the half-way replay through v2\.0\.0 failed — .*index\.lock.*cleared by hand/s,
		);
	});

	it("walkedTo in the commit matches the last note the committed tree actually carries, on the half-way path", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, "exit 1"),
		);

		const before = readLog(root).length;
		const r = walkAndCommit({ root, pluginRoot });
		expect(r.action).toBe("up-to-date");
		expect(readLog(root)).toHaveLength(before);
		expect(
			"walkedTo" in
				(fs.existsSync(path.join(root, ".claude/workflow-core.json"))
					? readJson(root, ".claude/workflow-core.json")
					: {}),
		).toBe(false);
	});

	it("the commit message body carries the stepsOwed this walk added", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note(
				"v2.0.0",
				{ contract: 2 },
				"true",
				"- [act] do a thing\n- [choice] pick a thing",
			),
		);

		walkAndCommit({ root, pluginRoot });
		const [subjectAndBody] = readLog(root);
		expect(subjectAndBody).toContain("- [act] (v2.0.0) do a thing");
		expect(subjectAndBody).toContain("- [choice] (v2.0.0) pick a thing");
	});

	it("exit code 3 from upgrade() — install behind pin — is handled, not treated as a crash", () => {
		pinAt("v2.0.0");
		commitAll(root, "pin ahead");

		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("up-to-date");
		expect(lines.join("\n")).toMatch(/install owes/);
	});

	it("commits a helper the walk created, with no note to walk (#1501)", () => {
		write(pluginRoot, "scripts/browse.py", "# the plugin's helper\n");

		const r = walkAndCommit({ root, pluginRoot });
		expect(r.action).toBe("committed");
		expect(git(["ls-files", "scripts/browse.py"], root).trim()).toBe(
			"scripts/browse.py",
		);
		expect(git(["status", "--porcelain"], root)).toBe("");
	});

	describe("in an adopter whose guard-registry gate refuses an expired anchor (#4078)", () => {
		const checker = path.join(__dirname, "..", "check-guard-registry.js");
		const buildCheckerEnv = () => ({
			...process.env,
			CLAUDE_PROJECT_DIR: root,
		});

		function leaveOlderRelease({ anchored }: { anchored: boolean }) {
			fs.rmSync(path.join(root, ".husky/post-merge"));
			fs.appendFileSync(path.join(root, ".husky/pre-push"), "# older shim\n");
			if (anchored) {
				const review = runInProcess(checker, ["--review", "--sole-writer"], {
					cwd: root,
					env: buildCheckerEnv(),
				});
				expect(review.status).toBe(0);
			}
			commitAll(root, "an older release's shims");
			const hook = path.join(root, ".git/hooks/pre-commit");
			fs.mkdirSync(path.dirname(hook), { recursive: true });
			fs.writeFileSync(
				hook,
				`#!/bin/sh\nCLAUDE_PROJECT_DIR="$PWD" exec "${process.execPath}" "${checker}" --against HEAD\n`,
				{ mode: 0o755 },
			);
		}

		beforeEach(() => vi.stubEnv("WFC_ANCHOR_LOCKS", "[]"));

		it("the planted gate refuses a shim edit committed with no re-anchor", () => {
			leaveOlderRelease({ anchored: true });
			fs.appendFileSync(path.join(root, ".husky/pre-commit"), "# drift\n");
			expect(() =>
				execFileSync("git", ["commit", "-qam", "unanchored"], {
					cwd: root,
					encoding: "utf8",
					stdio: "pipe",
				}),
			).toThrow(/STALE-PROSE\s+\.husky\/pre-commit/);
		});

		it("commits a shim it adds where the adopter keeps no anchors file", () => {
			leaveOlderRelease({ anchored: false });

			const r = walkAndCommit({ root, pluginRoot });

			expect(r.action).toBe("committed");
			expect(git(["status", "--porcelain"], root)).toBe("");
			expect(
				readJson(root, ".claude/guard-registry-anchors.json")[
					".husky/post-merge"
				],
			).toEqual(expect.any(String));
		});

		it("re-anchors the shims it adds and rewrites, and commits the anchors with them", () => {
			leaveOlderRelease({ anchored: true });
			const before = readJson(root, ".claude/guard-registry-anchors.json");

			const lines: string[] = [];
			const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });

			expect(lines.join("\n")).not.toMatch(/refused/);
			expect(r.action).toBe("committed");
			expect(git(["status", "--porcelain"], root)).toBe("");
			const committed = git(["show", "--name-only", "--format=", "HEAD"], root)
				.trim()
				.split("\n");
			expect(committed).toEqual(
				expect.arrayContaining([
					".claude/guard-registry-anchors.json",
					".husky/post-merge",
					".husky/pre-push",
				]),
			);
			const after = readJson(root, ".claude/guard-registry-anchors.json");
			expect(before[".husky/post-merge"]).toBeUndefined();
			expect(after[".husky/post-merge"]).toEqual(expect.any(String));
			expect(after[".husky/pre-push"]).not.toBe(before[".husky/pre-push"]);
			expect(after[".husky/pre-commit"]).toBe(before[".husky/pre-commit"]);
		});
	});

	it("leaves the rules files byte-identical when the root runs through another seat's symlinked plugins dir (#5433)", () => {
		const seat = fs.mkdtempSync(path.join(os.tmpdir(), "walk-seat-"));
		made.push(seat);
		fs.symlinkSync(path.dirname(pluginRoot), path.join(seat, "plugins"));
		const viaSeat = path.join(seat, "plugins", path.basename(pluginRoot));
		const rules = [
			".claude/workflow-core.md",
			".claude/workflow-core.reference.md",
		];
		const read = () =>
			rules.map((rel) => fs.readFileSync(path.join(root, rel), "utf8"));
		writeJson(root, ".claude/workflow-core.json", { founder: "A Founder" });
		bringCoreFiles({
			root,
			pluginRoot,
			dryRun: false,
			fresh: true,
			out: noop,
			record: null,
			pin: null,
		});
		commitAll(root, "rules at the real root");
		expect(walkAndCommit({ root, pluginRoot }).action).toBe("committed");
		const before = read();

		expect(walkAndCommit({ root, pluginRoot: viaSeat }).action).toBe(
			"up-to-date",
		);
		expect(read()).toEqual(before);
		expect(git(["status", "--porcelain"], root)).toBe("");
	});

	it("re-run after a committed walk changes nothing further", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			note("v2.0.0", { contract: 2 }, "true"),
		);

		expect(walkAndCommit({ root, pluginRoot }).action).toBe("committed");
		const after1 = readLog(root).length;
		expect(walkAndCommit({ root, pluginRoot }).action).toBe("up-to-date");
		expect(readLog(root)).toHaveLength(after1);
	});
});
