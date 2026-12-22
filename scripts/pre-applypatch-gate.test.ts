// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { renderHookShim } from "./lib/adopter-skeleton.js";
import { HAS_GITLEAKS } from "./lib/gitleaks-testkit.ts";
import { huskyHooks } from "./lib/husky-testkit.ts";
import {
	attempt,
	buildProbe,
	buildScannerStub,
	buildSideBranch,
	buildSidePatch,
	diverge,
	gitLog,
	HOOK_REL,
	PRINTER_REL,
	run,
	temps,
} from "./lib/pre-applypatch-gate-testkit.ts";
import { buildTempRepo } from "./lib/precommit-gate-harness.js";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const HOOK = fs.readFileSync(path.join(ROOT, HOOK_REL), "utf8");

describe(".husky/pre-applypatch", () => {
	it("is the hook husky actually dispatches", () => {
		expect(fs.existsSync(path.join(ROOT, HOOK_REL))).toBe(true);
		expect(huskyHooks()).toContain("pre-applypatch");
	});

	it("runs gitleaks ALONE, never the gate stack", () => {
		const code = HOOK.split("\n").filter((l) => !l.trimStart().startsWith("#"));
		expect(code.join("\n")).not.toMatch(/sh -e|npm run/);
		expect(code.filter((l) => l.includes("gitleaks")).length).toBe(1);
	});

	it("runs the command .husky/pre-commit runs, spelled once, and exits 0 on its pass", () => {
		const scan = `"\${WFC_GITLEAKS:-gitleaks}" git --staged --redact`;
		expect(HOOK.split(scan).length - 1).toBe(1);
		expect(HOOK).toContain(`${scan} && exit 0`);
		expect(
			fs.readFileSync(path.join(ROOT, ".husky", "pre-commit"), "utf8"),
		).toContain(scan);
	});

	it.each([HOOK_REL, PRINTER_REL])(
		"%s reads its route from lib/commit-route.js and spells no marker of its own",
		(rel) => {
			const text = fs
				.readFileSync(path.join(ROOT, rel), "utf8")
				.split("\n")
				.filter((l) => !/^\s*(#|\/?\*|$)/.test(l))
				.join("\n");
			expect(text).not.toMatch(
				/rebase-merge|\/rebase-apply|rebase-apply\/|CHERRY_PICK_HEAD|REVERT_HEAD|sequencer|MERGE_HEAD|AUTO_MERGE|BISECT_LOG|GIT_REFLOG_ACTION/,
			);
		},
	);

	it("refuses through the printer", () => {
		const printer = fs.readFileSync(path.join(ROOT, PRINTER_REL), "utf8");
		expect(printer).toContain('require("./lib/commit-route.js")');
		expect(printer).toContain('commitRoute("pre-applypatch"');
		expect(HOOK).toContain("/scripts/pre-applypatch-refusal.js");
	});
});

describe("the premise: which hooks these two routes reach", () => {
	it("`git am` reaches pre-applypatch and neither pre-commit nor prepare-commit-msg", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		const patch = buildSidePatch(p);
		p.git("reset", "-q", "--hard", "HEAD");
		p.reset();

		const r = attempt(p.root, "am", patch);
		expect(p.fired()).toEqual([]);
		if (HAS_GITLEAKS) expect(r.code).toBe(0);
	});

	it("`git rebase --apply` reaches it too, so the backend choice is no escape", () => {
		const p = buildProbe();
		buildSideBranch(p, { "side.txt": "side\n" });
		diverge(p);
		p.git("checkout", "-q", "side");
		p.reset();

		const r = attempt(p.root, "rebase", "--apply", p.base);
		expect(p.fired()).toEqual([]);
		if (HAS_GITLEAKS) expect(r.code).toBe(0);
	});
});

describe("an adopter's pre-applypatch, run from the plugin through its shim (#1839)", () => {
	it("finds its printer under $WFC_PLUGIN_ROOT where set", () => {
		expect(HOOK).toContain(
			`"\${WFC_PLUGIN_ROOT:-$(dirname "$0")/..}/scripts/pre-applypatch-refusal.js"`,
		);
	});

	function adopter() {
		const { root, git } = buildTempRepo("pre-applypatch-adopter-", temps);
		const plugin = fs.mkdtempSync(`${root}-plugin-`);
		temps.push(plugin);
		fs.mkdirSync(path.join(plugin, "scripts"));
		fs.copyFileSync(
			path.join(ROOT, PRINTER_REL),
			path.join(plugin, PRINTER_REL),
		);
		fs.symlinkSync(
			path.join(ROOT, "scripts", "lib"),
			path.join(plugin, "scripts", "lib"),
		);
		fs.mkdirSync(path.join(plugin, ".husky"));
		fs.copyFileSync(
			path.join(ROOT, HOOK_REL),
			path.join(plugin, ".husky", "pre-applypatch"),
		);
		fs.mkdirSync(path.join(root, "scripts", "lib"), { recursive: true });
		fs.copyFileSync(
			path.join(ROOT, "scripts", "lib", "resolve-core.js"),
			path.join(root, "scripts", "lib", "resolve-core.js"),
		);
		fs.mkdirSync(path.join(root, ".husky"));
		fs.writeFileSync(
			path.join(root, ".husky", "pre-applypatch"),
			renderHookShim("pre-applypatch"),
			{ mode: 0o755 },
		);
		fs.writeFileSync(path.join(root, "base.txt"), "base\n");
		git("add", "--", "base.txt");
		git("commit", "-qm", "base");
		git("checkout", "-q", "-b", "side");
		fs.writeFileSync(path.join(root, "side.txt"), "side\n");
		git("add", "--", "side.txt");
		git("commit", "-qm", "side");
		git("format-patch", "-q", "-1", "-o", path.join(root, ".git", "p"));
		git("checkout", "-q", "-");
		git("config", "core.hooksPath", ".husky");
		const am = () => {
			const dir = path.join(root, ".git", "p");
			return run(
				root,
				["am", ...fs.readdirSync(dir).map((f) => path.join(dir, f))],
				{
					WFC_GITLEAKS: buildScannerStub(plugin, 1),
					WORKFLOW_CORE_DIR: plugin,
				},
			);
		};
		return { plugin, am };
	}

	it("runs the plugin's printer, naming `git am --abort` on a refused `git am`", () => {
		const r = adopter().am();
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("STUB SCANNER");
		expect(r.output).toContain("Clear it with:  git am --abort");
	});

	it("still refuses, naming the plugin's path, where the plugin has no printer", () => {
		const a = adopter();
		fs.rmSync(path.join(a.plugin, PRINTER_REL));
		const r = a.am();
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("STUB SCANNER");
		expect(r.output).toContain(
			`its route could not be named (${a.plugin}/scripts/pre-applypatch-refusal.js would not run)`,
		);
		expect(r.output).not.toContain("IN PROGRESS");
	});
});

describe("the pre-applypatch hook's own linting", () => {
	it("is in check:sh's file set, which pre-commit's shell gate shares (#1828)", () => {
		const set = runInProcess(
			path.join(ROOT, "scripts/lib/formatters.js"),
			["shell-files", "--tracked"],
			{ cwd: ROOT },
		).stdout;
		expect(set.split("\n")).toContain(".husky/pre-applypatch");
	});
});

describe("the copied fixture is isolated from its template (mantahostels#2068)", () => {
	it("a commit made in the copy leaves the template untouched", () => {
		const p = buildProbe();
		fs.writeFileSync(path.join(p.root, "only-in-copy.txt"), "x\n");
		p.git("add", "--", "only-in-copy.txt");
		p.git("commit", "-qm", "only in the copy");
		expect(gitLog(p, "--oneline").toString()).toContain("only in the copy");

		const fresh = buildProbe();
		expect(gitLog(fresh, "--oneline").toString()).not.toContain(
			"only in the copy",
		);
	});
});
