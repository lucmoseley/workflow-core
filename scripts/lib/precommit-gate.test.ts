// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commandPath } from "./command-path-testkit.ts";
import { run, temps } from "./precommit-gate-lib-testkit.ts";
import { CORE_ROOT, LIB_COMMANDS, ROOT } from "./precommit-gate-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

describe("gate_tmpdir", () => {
	it("removes every directory it handed out, however the hook leaves", () => {
		const { output } = run(
			`gate_tmpdir; a="$GATE_DIR"
gate_tmpdir; b="$GATE_DIR"
echo "DIRS $a $b"
exit 3`,
		);

		const [, a, b] = /DIRS (\S+) (\S+)/.exec(output) as RegExpExecArray;
		expect(a).not.toBe(b);
		expect(fs.existsSync(a)).toBe(false);
		expect(fs.existsSync(b)).toBe(false);
	});

	it.each([
		["HUP", 129],
		["INT", 130],
		["TERM", 143],
	])("removes every directory on SIG%s, exiting %i", (signal, status) => {
		const { code, output } = run(
			`gate_tmpdir
echo "DIR[$GATE_DIR]"
kill -${signal} $$
echo SURVIVED`,
		);

		const dir = /DIR\[(.+)\]/.exec(output)?.[1] as string;
		expect(output).not.toContain("SURVIVED");
		expect(code).toBe(status);
		expect(fs.existsSync(dir)).toBe(false);
	});

	it("registers the directory in the caller's shell, not a subshell", () => {
		const { output } = run(`gate_tmpdir; echo "LIST[$GATE_TMPDIRS]"`);

		expect(output).toMatch(/LIST\[\S+\n\]/);
	});

	it("removes a directory whose path contains a space", () => {
		const holder = fs.mkdtempSync(path.join(os.tmpdir(), "gate space-"));
		temps.push(holder);
		const victim = path.join(holder, "keep");
		fs.mkdirSync(victim);

		const { output } = run(
			`export TMPDIR=${shellQuote(holder)}
gate_tmpdir
echo "DIR[$GATE_DIR]"`,
		);

		const dir = /DIR\[(.+)\]/.exec(output)?.[1] as string;
		expect(dir.startsWith(holder)).toBe(true);
		expect(fs.existsSync(dir)).toBe(false);
		expect(fs.existsSync(victim)).toBe(true);
	});
});

describe("armed_live and tool_gate (#1504)", () => {
	it("drops a deletion, an untracked-but-kept path and a path gone from the worktree", () => {
		const { output } = run(
			`git rm -q docs/gone.md
git rm -q --cached docs/kept.md
rm docs/vanished.md
armed '^docs/'
printf 'LIVE[%s]\\n' "$(armed_live)"`,
			{
				committed: { "docs/gone.md": "g\n", "docs/kept.md": "k\n" },
				staged: { "docs/live.md": "x\n", "docs/vanished.md": "v\n" },
			},
		);
		expect(output).toContain("LIVE[docs/live.md]");
	});

	it("keeps a staged path gone from the worktree under --index, and still drops a deletion", () => {
		const { output } = run(
			`git rm -q docs/gone.md
rm docs/vanished.md
armed '^docs/'
printf 'INDEX[%s]\\n' "$(armed_live --index | tr '\\n' ' ')"`,
			{
				committed: { "docs/gone.md": "g\n" },
				staged: { "docs/live.md": "x\n", "docs/vanished.md": "v\n" },
			},
		);
		expect(output).toContain("INDEX[docs/live.md docs/vanished.md ]");
	});

	it("never calls the tool with an empty list, and says nothing about a missing binary then", () => {
		const { output } = run(
			`git rm -q docs/gone.md
armed '^docs/'
if tool_gate no-such-linter "x"; then echo RUN; else echo PASSED; fi`,
			{ committed: { "docs/gone.md": "g\n" } },
		);
		expect(output).toContain("PASSED");
		expect(output).not.toContain("SKIPPED");
	});

	it("skips a missing binary with the one wording, naming the install hint", () => {
		const { code, output } = run(
			`armed '^docs/'
if tool_gate no-such-linter "fetch it from the release page."; then echo RUN; fi`,
			{ staged: { "docs/a.md": "x\n" } },
		);
		expect(code).toBe(0);
		expect(output).toContain(
			"pre-commit: no-such-linter is not on PATH — its gate is SKIPPED, this commit is NOT blocked.",
		);
		expect(output).toContain(
			"npm install does not supply it; fetch it from the release page.",
		);
		expect(output).not.toContain("RUN");
		expect(output).not.toMatch(/what this lets through/);
	});

	const noShellcheck = (): NodeJS.ProcessEnv => {
		const bin = fs.mkdtempSync(path.join(os.tmpdir(), "no-shellcheck-"));
		temps.push(bin);
		for (const cmd of ["sh", "node", ...LIB_COMMANDS]) {
			const abs = commandPath(cmd);
			fs.symlinkSync(abs, path.join(bin, cmd));
		}
		return { ...process.env, PATH: bin, WFC_PLUGIN_ROOT: ROOT };
	};

	it("names the workflow that runs a missing tool, through npm scripts too (#1629)", () => {
		const { code, output } = run(
			`armed '^docs/'
if tool_gate shellcheck "x"; then echo RUN; fi`,
			{
				committed: {
					".github/workflows/lint.yml": "      - run: npm run check:sh\n",
					"package.json": JSON.stringify({
						scripts: { "check:sh": "shellcheck scripts/*.sh" },
					}),
				},
				staged: { "docs/a.md": "x\n" },
				env: noShellcheck(),
			},
		);
		expect(code).toBe(0);
		expect(output).toContain(
			"shellcheck runs in .github/workflows/lint.yml, which can catch what this lets through when it next runs.",
		);
		expect(output).not.toContain("RUN");
	});

	it("says no workflow runs a missing tool where none does, never naming ci.yml (#1629)", () => {
		const { code, output } = run(
			`armed '^docs/'
if tool_gate shellcheck "x"; then echo RUN; fi`,
			{ staged: { "docs/a.md": "x\n" }, env: noShellcheck() },
		);
		expect(code).toBe(0);
		expect(output).toContain(
			"No workflow under .github/workflows/ runs shellcheck, so nothing catches what this lets through.",
		);
		expect(output).not.toMatch(/ci\.yml/);
	});

	it("says it could not read the workflows where ci-runs.js crashes, rather than naming none (#1629)", () => {
		const plugin = fs.mkdtempSync(path.join(os.tmpdir(), "crashing-plugin-"));
		temps.push(plugin);
		fs.mkdirSync(path.join(plugin, "scripts", "lib"), { recursive: true });
		fs.writeFileSync(
			path.join(plugin, "scripts", "lib", "ci-runs.js"),
			"process.exit(3);\n",
		);
		const { code, output } = run(
			`armed '^docs/'
if tool_gate shellcheck "x"; then echo RUN; fi`,
			{
				staged: { "docs/a.md": "x\n" },
				env: { ...noShellcheck(), WFC_PLUGIN_ROOT: plugin },
			},
		);
		expect(code).toBe(0);
		expect(output).toContain(
			"Could not read which workflows run shellcheck: scripts/lib/ci-runs.js failed.",
		);
		expect(output).not.toMatch(/No workflow under/);
	});

	it("sets tool_paths and runs where the binary is on PATH", () => {
		const { output } = run(
			`armed '^docs/'
if tool_gate sh "x"; then echo "RUN[$tool_paths]"; fi`,
			{ staged: { "docs/a.md": "x\n" } },
		);
		expect(output).toContain("RUN[docs/a.md]");
	});
});

describe("with_lines (#5542)", () => {
	it("appends each non-empty line as one argument, spaces and globs kept whole", () => {
		const { code, output } = run(
			`list="a b
*

c"
with_lines "$list" sh -c 'printf "[%s]" "$@"' argv0 first`,
		);
		expect(code).toBe(0);
		expect(output).toContain("[first][a b][*][c]");
	});

	it("runs the command alone over an empty list, and returns its status", () => {
		const { output } = run(
			`with_lines "" sh -c 'echo "argc=$#"; exit 3' argv0 || echo "rc=$?"`,
		);
		expect(output).toContain("argc=0");
		expect(output).toContain("rc=3");
	});
});

describe("skip_undeclared (#1504)", () => {
	const reader = (code: number) =>
		`{ cmd="$(sh -c 'echo "touch RAN"; [ ${code} -ne 1 ] || echo "SKIP: undeclared" >&2; exit ${code}')" || skip_undeclared; }`;

	it("runs the printed command on the reader's 0", () => {
		const { code, output } = run(`if ${reader(0)}; then echo "RUN[$cmd]"; fi`);
		expect(code).toBe(0);
		expect(output).toContain("RUN[touch RAN]");
	});

	it("skips with the reader's own SKIP line on its 1", () => {
		const { code, output } = run(
			`if ${reader(1)}; then echo RUN; fi\necho PASSED`,
		);
		expect(code).toBe(0);
		expect(output).toContain("SKIP: undeclared");
		expect(output).toContain("PASSED");
		expect(output).not.toContain("RUN");
	});

	it.each([2, 124, 137])(
		"refuses the commit on the reader's %i, a reader killed at hook-bound.sh's limit among them (#4187)",
		(status) => {
			const { code, output } = run(
				`if ${reader(status)}; then echo RUN; fi\necho PASSED`,
			);
			expect(code).toBe(1);
			expect(output).not.toContain("RUN");
			expect(output).not.toContain("PASSED");
		},
	);
});

describe("the library and the hook", () => {
	it("is sourced by .husky/pre-commit, above the first gate", () => {
		const hook = fs.readFileSync(
			path.join(ROOT, ".husky", "pre-commit"),
			"utf8",
		);
		const source = hook.indexOf(`. ${CORE_ROOT}scripts/lib/precommit-gate.sh`);

		expect(source).toBeGreaterThan(-1);
		expect(source).toBeLessThan(hook.indexOf("|| skip_undeclared"));
		expect(source).toBeLessThan(hook.search(/^if .*\barmed /m));
	});
});
