// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { walkAndCommit } from "./walk-and-commit.js";
import {
	buildNote,
	git,
	pluginRoot,
	readJson,
	readLog,
	readRemoteHead,
	root,
	secondNoteFailingAs,
	setUpWalk,
	write,
	writeJson,
} from "./walk-and-commit-testkit.ts";

setUpWalk();

describe("walkAndCommit", () => {
	it("a clean tree with notes to walk produces exactly one commit of the walk's output", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			buildNote(
				"v2.0.0",
				{ contract: 2, ignoreBlock: ["*.wfc-local"] },
				"true",
			),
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

	it("halts and reports on a refusing commit, leaving no commit and never pushing", () => {
		writeJson(pluginRoot, ".claude-plugin/plugin.json", {
			name: "workflow-core",
			version: "2.0.0",
		});
		write(
			pluginRoot,
			"migrations/v2.0.0.md",
			buildNote("v2.0.0", { contract: 2 }, "true"),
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
		secondNoteFailingAs("exit 1");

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
			buildNote("v2.0.0", { contract: 2 }, verify),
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

	it("a walk that throws and cannot reset says the tree is left for clearing by hand — the unresettable pair of 'a walk that throws after writing resets the tree' (#6297)", () => {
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
			buildNote(
				"v2.0.0",
				{ contract: 2 },
				`if [ -f '${failedOnce}' ]; then ${onReplay}; fi`,
			),
		);
		write(
			pluginRoot,
			"migrations/v3.0.0.md",
			buildNote("v3.0.0", { contract: 3 }, `touch '${failedOnce}'; exit 1`),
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
		secondNoteFailingAs("touch .git/index.lock; exit 1");

		const lines: string[] = [];
		const r = walkAndCommit({ root, pluginRoot, out: (l) => lines.push(l) });
		expect(r.action).toBe("broken");
		expect(lines.join("\n")).toMatch(
			/resetting the walk's output before the half-way replay through v2\.0\.0 failed — .*index\.lock.*cleared by hand/s,
		);
	});
});
