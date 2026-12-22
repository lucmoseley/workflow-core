// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { bringCoreFiles } from "./core-owned-files.js";
import { noop } from "./noop.js";
import { walkAndCommit } from "./walk-and-commit.js";
import {
	commitAll,
	git,
	made,
	note,
	pinAt,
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
		secondNoteFailingAs("exit 1");

		const before = readRemoteHead();
		walkAndCommit({ root, pluginRoot });
		expect(readRemoteHead()).toBe(before);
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
