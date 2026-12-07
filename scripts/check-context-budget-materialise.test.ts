// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { CheckContext } from "./lib/check.js";
import { materialisePathspecs } from "./lib/context-budget-pathspecs.js";
import { defineTemplate, identityRepoTemplate } from "./lib/git-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-context-budget.js");
const REPO = path.resolve(__dirname, "..");

function extractHead(dir: string) {
	const tar = path.join(dir, "tree.tar");
	execFileSync("git", ["archive", "--format=tar", "-o", tar, "HEAD"], {
		cwd: REPO,
	});
	execFileSync("tar", ["-xf", tar, "-C", dir]);
	fs.rmSync(tar);
}

function copyListed(whole: string, dir: string, pathspecs: string[]) {
	const listing = execFileSync(
		"git",
		["ls-tree", "-r", "-z", "HEAD", "--", ...pathspecs],
		{ cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
	);
	for (const record of listing.split("\0")) {
		const tab = record.indexOf("\t");
		if (tab === -1 || record.startsWith("160000")) continue;
		const rel = record.slice(tab + 1);
		const [from, to] = [path.join(whole, rel), path.join(dir, rel)];
		fs.mkdirSync(path.dirname(to), { recursive: true });
		if (record.startsWith("120000")) fs.symlinkSync(fs.readlinkSync(from), to);
		else fs.copyFileSync(from, to);
	}
}

function figures(root: string) {
	const r = runInProcess(SCRIPT, ["--root", root, "--json"], {
		env: {
			...process.env,
			WFC_MODULES: undefined,
			WFC_TRACKER_TEXT_FILE: path.join(root, "no-such-text-module.js"),
			WFC_GH: path.join(root, "no-such-gh"),
		},
	});
	const j = JSON.parse(r.stdout);
	return {
		outcome: j.outcome,
		findings: j.findings.map((f: { tag: string }) => f.tag),
		pool: j.total,
		injection: j.injection.total,
		session: Object.fromEntries(
			Object.entries(j.session.tools).map(([tool, g]) => [
				tool,
				(g as { bytes: number }).bytes,
			]),
		),
		fragments: j.session.fragmentBytes,
		ratchet: j.session.ratchet.total,
		direct: j.session.direct.total,
		plugins: j.plugins.tokens,
		descriptions: [j.descriptions.ownBytes, j.descriptions.vendoredBytes],
		rules: j.rules.count,
		unadmitted: j.unadmitted.length,
	};
}

describe("--against's materialised trees", () => {
	it("measure HEAD as the plain run over HEAD's whole tree does", () => {
		const work = fs.mkdtempSync(
			path.join(os.tmpdir(), "ctxbudget-materialise-"),
		);
		onTestFinished(() => fs.rmSync(work, { recursive: true, force: true }));
		const whole = fs.mkdtempSync(path.join(work, "whole-"));
		const fetched = fs.mkdtempSync(path.join(work, "fetched-"));
		extractHead(whole);
		const ctx = new CheckContext([], { usage: "" });
		vi.stubEnv("CLAUDE_PROJECT_DIR", REPO);
		copyListed(whole, fetched, materialisePathspecs(ctx, "HEAD"));

		const plain = figures(whole);
		expect(plain.outcome, "the plain run must measure something").not.toBe(
			"BROKEN",
		);
		expect(
			figures(fetched),
			"a file the plain run reads is missing from the checker's pathspecs",
		).toEqual(plain);
	});
});

describe("#7137 (the pathspecs read a revision's hooks in the checkout that owns it)", () => {
	const buildHooksJson = (command: string) =>
		JSON.stringify({
			hooks: {
				PostToolUse: [
					{ matcher: "Bash", hooks: [{ type: "command", command }] },
				],
			},
		});
	const commitHooks = (cwd: string, hooksJson: string) => {
		fs.writeFileSync(path.join(cwd, "self-plugin/hooks/hooks.json"), hooksJson);
		execFileSync("git", ["commit", "-qam", "hooks"], { cwd });
	};
	const wiredRepo = defineTemplate((dir) => {
		identityRepoTemplate(dir);
		fs.mkdirSync(path.join(dir, "scripts"));
		fs.writeFileSync(path.join(dir, "scripts/place-new-issue.sh"), "exit 0\n");
		fs.mkdirSync(path.join(dir, "self-plugin/hooks"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, "self-plugin/hooks/hooks.json"),
			buildHooksJson(`"\${CLAUDE_PLUGIN_ROOT}"/../scripts/place-new-issue.sh`),
		);
		execFileSync("git", ["add", "-A"], { cwd: dir });
		execFileSync("git", ["commit", "-qm", "wire"], { cwd: dir });
	});
	const pathspecsIn = (cwd: string, host: string | undefined) => {
		const before = process.cwd();
		onTestFinished(() => process.chdir(before));
		process.chdir(cwd);
		vi.stubEnv("CLAUDE_PROJECT_DIR", host);
		return materialisePathspecs(new CheckContext([], { usage: "" }), "HEAD");
	};
	const scratch = () => {
		const work = fs.realpathSync(
			fs.mkdtempSync(path.join(os.tmpdir(), "ctxbudget-worktree-")),
		);
		onTestFinished(() => fs.rmSync(work, { recursive: true, force: true }));
		return work;
	};

	it.each([
		["the main checkout", "main"],
		["the linked worktree", "linked"],
		["no checkout", undefined],
	] as const)(
		"list a script a linked worktree's HEAD wires through the plugin root while the main checkout's HEAD does not, CLAUDE_PROJECT_DIR naming %s",
		(_, declared) => {
			const work = scratch();
			const main = wiredRepo.instantiate(path.join(work, "main"));
			const linked = path.join(work, "linked");
			execFileSync("git", ["worktree", "add", "-q", "--detach", linked], {
				cwd: main,
			});
			commitHooks(main, buildHooksJson("true"));
			const host = { main, linked, undefined }[String(declared)];

			expect(pathspecsIn(linked, host)).toContain("scripts/place-new-issue.sh");
		},
	);

	it("refuse, naming the revision, when HEAD's hooks cannot be read", () => {
		const main = wiredRepo.instantiate(path.join(scratch(), "main"));
		commitHooks(main, "{ not json");

		expect(() => pathspecsIn(main, main)).toThrow(
			/cannot read the hooks HEAD registers/,
		);
	});
});
