// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readTrackedFiles } from "./doc-map.js";
import {
	buildFixture,
	NO_ANNOTATIONS,
	ROW,
	runGate,
	runProgram,
	STUB_MARKER,
	STUBBED,
	temps,
} from "./doc-map-gate-program-testkit.ts";
import { ROOT } from "./precommit-gate-testkit.ts";
import type { PrecommitGate } from "./precommit-gates.js";
import { runInProcess } from "./run-in-process.js";

const PORTS = "scripts/lib/doc-map-gate-ports.js";

const PROGRAM_FILE = "scripts/lib/doc-map-gate-program.js";

const portScripts = () =>
	[
		...new Set(
			[
				...fs
					.readFileSync(path.join(ROOT, PORTS), "utf8")
					.matchAll(/"([\w-]+\.js)"/g),
			].map((m) => `scripts/${m[1]}`),
		),
	].sort();

const armingOf = (row: PrecommitGate) =>
	"pattern" in row.arm ? row.arm.pattern.source.replaceAll("\\/", "/") : "";

const withPattern = (edit: (source: string) => string): PrecommitGate => {
	const source = armingOf(ROW);
	const mutant = edit(source);
	expect(mutant).not.toBe(source);
	return { ...ROW, arm: { pattern: new RegExp(mutant) } };
};

function parityGap(
	arming: string,
	checker: string = fs.readFileSync(
		path.join(ROOT, "scripts", "lib", "doc-map.js"),
		"utf8",
	),
	tracked: string[] = readTrackedFiles(ROOT),
): string | null {
	const decl = /const SCOPE = \[([^\]]*)\]/.exec(checker);
	if (!decl) return "SCOPE no longer parses out of lib/doc-map.js";
	const scope = [...decl[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]);
	if (scope.length === 0) return "SCOPE parsed empty";

	const pattern = /^\^\(([^)]*)\)$/.exec(arming);
	if (!pattern)
		return "the gate's arming pattern is no longer one `^(…)` group";

	const isDir = (m: string) => tracked.some((f) => f.startsWith(`${m}/`));
	const spelled = scope
		.map((m) =>
			isDir(m)
				? `${m.replaceAll(".", "\\.")}/`
				: `${m.replaceAll(".", "\\.")}$`,
		)
		.sort();
	const alternatives = pattern[1].split("|").sort();

	return JSON.stringify(alternatives) === JSON.stringify(spelled)
		? null
		: `row matches ${JSON.stringify(alternatives)}, SCOPE is ${JSON.stringify(spelled)}`;
}

const UNTRACKED_REPORT = [
	"1 doc-map register entr(ies) name a file present on disk but not yet tracked by git:",
	"  docs/research/fresh.md",
	"",
	"Likely mid-ticket: the register edit and the file's own commit are separate steps.",
	"",
	"Files no Section C route reaches:",
	"  docs/research/unreached-noise.md",
].join("\n");

describe("the dispatcher row", () => {
	it("is a program row gating the lander's batch, its script this module", () => {
		expect(ROW).toMatchObject({
			script: PROGRAM_FILE,
			kind: "program",
			policy: "gate",
			lander: "batch",
			args: [],
		});
	});

	it("supplies exactly the scripts the ports run", () => {
		expect(portScripts()).toEqual(STUBBED);
	});

	it("covers exactly the SCOPE check-doc-map.js enforces", () => {
		expect(parityGap(armingOf(ROW))).toBeNull();
	});

	it("reports a gap when the regex loses a SCOPE member", () => {
		expect(
			parityGap(armingOf(ROW).replace("|CLAUDE\\.md$", "")),
		).not.toBeNull();
	});

	it("spells a new directory member of SCOPE as a directory (#17)", () => {
		const checker = 'const SCOPE = ["docs", ".claude", "scripts", "CLAUDE.md"]';
		const tracked = ["docs/a.md", ".claude/x", "scripts/b.js", "CLAUDE.md"];
		const gateArmedOn = (alts: string) => `^(${alts})`;
		expect(
			parityGap(
				gateArmedOn("docs/|\\.claude/|scripts/|CLAUDE\\.md$"),
				checker,
				tracked,
			),
		).toBeNull();
		expect(
			parityGap(
				gateArmedOn("docs/|\\.claude/|scripts$|CLAUDE\\.md$"),
				checker,
				tracked,
			),
		).not.toBeNull();
	});

	const arms = (rel: string, row = ROW) =>
		"pattern" in row.arm && row.arm.pattern.test(rel);

	it("arms on a path under each SCOPE member", () => {
		for (const rel of [
			"docs/research/note.md",
			".claude/skills/x/SKILL.md",
			"hooks/hooks.json",
			"self-plugin/hooks/hooks.json",
			"AGENTS.md",
			"CLAUDE.md",
			"PRODUCT.md",
			"DESIGN.md",
			"GLOSSARY.md",
		])
			expect(arms(rel), rel).toBe(true);
	});

	it("does not arm on a path outside the scope, or one that only resembles it", () => {
		for (const rel of [
			"app/page.tsx",
			"scripts/thing.js",
			"my-docs/a.md",
			"vendor/CLAUDE.md",
		])
			expect(arms(rel), rel).toBe(false);
	});

	it("arms on a look-alike path when the pattern loses its anchor", () => {
		const mutant = withPattern((p) => p.replace("^(docs/", "(docs/"));
		expect(arms("my-docs/a.md", mutant)).toBe(true);
	});

	it("stops covering CLAUDE.md when its alternative is dropped", () => {
		const mutant = withPattern((p) => p.replace("|CLAUDE\\.md$", ""));
		expect(arms("CLAUDE.md", mutant)).toBe(false);
	});

	it("runs the gate for a commit touching the scope, refusing on the checker's failure", async () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
		});

		const { code, output } = await runGate(repo);
		expect(code, output).toBe(1);
		expect(output).toContain(STUB_MARKER);
	});

	it("does not run the gate for a commit outside the map's scope", async () => {
		const repo = buildFixture({
			staged: { "app/page.tsx": "x\n", "scripts/thing.js": "x\n" },
			checkerExit: 1,
		});

		const { code, output } = await runGate(repo);
		expect(code, output).toBe(0);
		expect(output).not.toContain(STUB_MARKER);
	});

	it("runs the gate out of scope when the path filter is dropped", async () => {
		const repo = buildFixture({
			staged: { "app/page.tsx": "x\n" },
			checkerExit: 1,
		});

		const mutant: PrecommitGate = { ...ROW, arm: { always: true } };
		const { code, output } = await runGate(repo, mutant);
		expect(code, output).not.toBe(0);
		expect(output).toContain(STUB_MARKER);
	});

	it("fires on a deletion", async () => {
		const repo = buildFixture({ staged: {}, checkerExit: 1 });
		const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
		fs.mkdirSync(path.join(repo, "docs"), { recursive: true });
		fs.writeFileSync(path.join(repo, "docs", "gone.md"), "x\n");
		git("add", "--", "docs/gone.md");
		git("commit", "-qm", "add doc");
		git("rm", "-q", "--", "docs/gone.md");

		const { code, output } = await runGate(repo);
		expect(code, output).not.toBe(0);
		expect(output).toContain(STUB_MARKER);
	});
});

describe("PROGRAM's exits and input channels", () => {
	it("prints nothing and exits 0 when the checker passes", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 0,
		});

		expect(runProgram(repo)).toEqual({ code: 0, output: "" });
	});

	it("throws a spawn failure naming its error, where the checker's own exit is propagated (#5818)", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 0,
		});
		vi.stubEnv("WFC_GIT", path.join(repo, "no-such-git"));

		expect(() => runProgram(repo)).toThrow(
			"could not run git checkout-index (ENOENT)",
		);
	});

	it("exits 2 from its direct entry on a spawn failure, naming it, where the checker's own exit is propagated (#5818)", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 0,
		});

		const run = runInProcess(path.join(ROOT, PROGRAM_FILE), [], {
			cwd: repo,
			env: { ...NO_ANNOTATIONS, WFC_GIT: path.join(repo, "no-such-git") },
		});
		expect(run.status, run.stderr).toBe(2);
		expect(run.stderr).toContain(
			"doc-map gate: could not run git checkout-index (ENOENT)",
		);
	});

	it("refuses a BROKEN checker run on its own exit code, comparing nothing with HEAD — the pair of 'refuses a commit that adds a row for a file it does not contain' (#5831)", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 2,
		});

		const { code, output } = runProgram(repo);
		expect(code, output).toBe(2);
		expect(output).toContain(STUB_MARKER);
		expect(output).toContain("checker could not run (exit 2, above)");
		expect(output).toContain(
			"Clear the cause its report above names, then commit again.",
		);
		expect(output).not.toContain("NOT in HEAD");
	});

	it("passes a failing check whose every fault is inherited, still replaying its report", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
			newFaultsExit: 0,
		});

		const { code, output } = runProgram(repo);
		expect(code, output).toBe(0);
		expect(output).toContain(STUB_MARKER);
		expect(output).toContain("already in HEAD");
	});

	it("says the comparison could not run when its script is gone, blaming the commit for nothing", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
		});
		fs.rmSync(path.join(repo, "scripts", "checker-new-faults.js"));

		const { code, output } = runProgram(repo);
		expect(code, output).toBe(1);
		expect(output).toContain("could not tell inherited doc-map faults");
		expect(output).not.toContain("NOT in HEAD");
		expect(output).toContain("diagnostics, not findings");
		expect(output).toContain("MODULE_NOT_FOUND");
	});

	it("fails closed when HEAD holds no baseline to compare against", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
			docMapInHead: false,
			newFaultsExit: 0,
		});

		const { code, output } = runProgram(repo);
		expect(code, output).toBe(1);
		expect(output).toContain("no readable HEAD baseline for the doc-map check");
	});

	it("refuses a commit that adds a row for a file it does not contain", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 0,
			checkerStdout: UNTRACKED_REPORT,
			headMap: "# Section A\n| `docs/other.md` | a note | `reference` |\n",
		});

		const { code, output } = runProgram(repo);
		expect(code, output).toBe(1);
		expect(output).toContain(
			"this commit adds the doc-map Section A row(s) below and not the file(s) they name:\n  docs/research/fresh.md",
		);
		expect(output).not.toContain("unreached-noise.md");
	});

	it("refuses an argument as a bad invocation, running nothing", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
		});

		const run = runInProcess(path.join(ROOT, PROGRAM_FILE), ["--force"], {
			cwd: repo,
			env: NO_ANNOTATIONS,
		});
		expect(run.status).toBe(2);
		expect(`${run.stdout}${run.stderr}`).toBe(
			"unknown flag: --force\n\nusage: node doc-map-gate-program.js (takes no arguments)\n",
		);
	});

	it("exits 143 on a SIGTERM that ends the checker, leaving no scratch behind", () => {
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 1,
			newFaultsExit: 0,
		});
		fs.writeFileSync(
			path.join(repo, "scripts", "check-doc-map.js"),
			'if (!process.argv.includes("--json")) process.kill(process.pid, "SIGTERM");\n' +
				"else console.log('{}');\n",
		);
		const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-sig-"));
		temps.push(scratch);
		vi.stubEnv("TMPDIR", scratch);
		expect(runProgram(repo, { TMPDIR: scratch })).toEqual({
			code: 143,
			output: "",
		});
		expect(fs.readdirSync(scratch)).toEqual([]);
	});

	it("runs the scripts under WFC_PLUGIN_ROOT when it is set", () => {
		const plugin = fs.mkdtempSync(path.join(os.tmpdir(), "doc-map-plugin-"));
		temps.push(plugin);
		const repo = buildFixture({
			staged: { "docs/research/note.md": "x\n" },
			checkerExit: 3,
			scriptsDir: path.join(plugin, "scripts"),
		});

		const { code, output } = runProgram(repo, { WFC_PLUGIN_ROOT: plugin });
		expect(code, output).toBe(3);
		expect(output).toContain(STUB_MARKER);
	});
});
