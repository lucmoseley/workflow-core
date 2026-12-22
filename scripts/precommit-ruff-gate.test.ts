// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { RUFF_INSTALL } from "./lib/formatters.js";
import { expectFixtureSupplies } from "./lib/precommit-gate-harness.js";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import {
	ANCHOR,
	BODY,
	CHECKER,
	CONFIG_READER,
	fixture,
	gateFragment,
	PY,
	runGate,
} from "./lib/precommit-ruff-gate-testkit.ts";

const OUTSIDE = "scripts/thing.js";

const OLD = "# FINDING F401 `os` imported but unused\n";

const NEW = "# FINDING F821 Undefined name `x`\n";

describe("the pre-commit ruff gate", () => {
	it("does not run ruff when the commit stages no Python file", () => {
		const repo = fixture({
			staged: { [OUTSIDE]: "const a = 1;\n", "docs/x.md": "# x\n" },
			ruffExit: 1,
		});
		const { code, invoked } = runGate(repo);
		expect(invoked).toBe(false);
		expect(code).toBe(0);
	});

	it("runs ruff on a staged .py and passes when it is green", () => {
		const repo = fixture({ staged: { [PY]: BODY }, ruffExit: 0 });
		const { code, args } = runGate(repo);
		expect(args).toContain(PY);
		expect(code).toBe(0);
	});

	it("fires on a .py ANYWHERE, not only under scripts/", () => {
		const elsewhere = "tools/one_off.py";
		const repo = fixture({ staged: { [elsewhere]: BODY }, ruffExit: 0 });
		expect(runGate(repo).args).toContain(elsewhere);
	});

	it("refuses a finding the commit introduces, naming it and offering ruff check --fix as the way out", () => {
		const repo = fixture({
			committed: { [PY]: `${OLD}${BODY}` },
			staged: { [PY]: `${OLD}${NEW}${BODY}` },
		});
		const { code, output } = runGate(repo);
		expect(code).toBe(1);
		expect(output).toMatch(/F821 Undefined name `x`/);
		expect(output).toMatch(/the ruff gate refused this commit's own/);
		expect(output).toMatch(/ruff check --fix <path>/);
		expect(output).toMatch(/never delete the code to pass/);
		expect(output).toMatch(
			/Vendored or third-party code alone goes in `ruffExclude` in \.claude\/workflow-core\.json: it is not this repo's code to fix/,
		);
		expect(output).not.toMatch(/research instrument/);
		expect(output).not.toMatch(/F401/);
	});

	it("prints no fix-the-findings remedy when its checker exits 2 on a ruff that cannot lint (#3812)", () => {
		const repo = fixture({ staged: { [PY]: BODY }, ruffExit: 3 });
		const { code, output } = runGate(repo);
		expect(code).toBe(2);
		expect(output).toMatch(/BROKEN: ruff exited 3/);
		expect(output).toMatch(
			/the ruff gate refused this commit, its checker unable to run/,
		);
		expect(output).toMatch(
			/This is the tool, not your change: repair what the line above names/,
		);
		expect(output).not.toMatch(/own Python paths/);
		expect(output).not.toMatch(/ruff check --fix/);
		expect(output).not.toMatch(/Fix the findings/);
		expect(output).not.toMatch(/ruffExclude/);
	});

	it("passes a one-line addition to a file whose findings predate the commit", () => {
		const repo = fixture({
			committed: { [PY]: `${OLD}${BODY}` },
			staged: { [PY]: `# one more line\n${OLD}${BODY}` },
		});
		const { code, args } = runGate(repo);
		expect(args).toContain(PY);
		expect(code).toBe(0);
	});

	it("hands ruff only the commit's own Python paths", () => {
		const repo = fixture({
			staged: { [PY]: BODY, [OUTSIDE]: "const a = 1;\n" },
			ruffExit: 0,
		});
		const { args } = runGate(repo);
		expect(args).toContain(PY);
		expect(args).not.toContain(OUTSIDE);
	});

	it("reads the commit's staged paths, NOT the whole tree", () => {
		const tracked = "scripts/untouched.py";
		const repo = fixture({ staged: {}, ruffExit: 0 });
		fs.mkdirSync(path.join(repo.root, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(repo.root, tracked), BODY);
		repo.git("add", "--", tracked);
		repo.git("commit", "-qm", "tracked");

		fs.writeFileSync(path.join(repo.root, PY), BODY);
		repo.git("add", "--", PY);

		const { code, args } = runGate(repo);
		expect(args).toContain(PY);
		expect(args).not.toContain(tracked);
		expect(code).toBe(0);
	});

	it("drops a deletion from a commit that ALSO stages a live .py", () => {
		const gone = "scripts/gone.py";
		const repo = fixture({ staged: {}, ruffExit: 0 });
		fs.mkdirSync(path.join(repo.root, "scripts"), { recursive: true });
		fs.writeFileSync(
			path.join(repo.root, gone),
			`# gone\n${"# distinct\n".repeat(12)}print(1)\n`,
		);
		repo.git("add", "--", gone);
		repo.git("commit", "-qm", "add");
		repo.git("rm", "-q", "--", gone);

		fs.mkdirSync(path.join(repo.root, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(repo.root, PY), BODY);
		repo.git("add", "--", PY);

		const { code, args } = runGate(repo);
		expect(args).toContain(PY);
		expect(args).not.toContain(gone);
		expect(code).toBe(0);
	});

	it("lints a staged .py the worktree no longer holds", () => {
		const repo = fixture({ staged: { [PY]: BODY }, ruffExit: 0 });
		fs.rmSync(path.join(repo.root, PY));
		const { code, args } = runGate(repo);
		expect(args).toContain(PY);
		expect(code).toBe(0);
	});

	it("drops a path the commit UNTRACKS but leaves on disk", () => {
		const untracked = "scripts/retired.py";
		const repo = fixture({ staged: {}, ruffExit: 0 });
		fs.mkdirSync(path.join(repo.root, "scripts"), { recursive: true });
		fs.writeFileSync(
			path.join(repo.root, untracked),
			`# retired\n${"# distinct\n".repeat(12)}print(1)\n`,
		);
		repo.git("add", "--", untracked);
		repo.git("commit", "-qm", "add");
		repo.git("rm", "-q", "--cached", "--", untracked);

		fs.writeFileSync(path.join(repo.root, PY), BODY);
		repo.git("add", "--", PY);

		const { code, args } = runGate(repo);
		expect(args).toContain(PY);
		expect(args).not.toContain(untracked);
		expect(code).toBe(0);
	});

	it("refuses a .py commit when ruff is not on PATH and no workflow runs ruff check, naming the install line (#1563)", () => {
		const repo = fixture({
			staged: { [PY]: BODY },
			stub: false,
			workflow: "      - run: ruff format --check .\n",
		});
		const { code, output } = runGate(repo);
		expect(code).toBe(2);
		expect(output).toMatch(
			/nothing CI runs reaches ruff check, so the ruff gate refused this commit/,
		);
		expect(output).toContain(`Install it: ${RUFF_INSTALL}`);
		expect(output).not.toMatch(/SKIPPED/);
	});

	it("warns and PASSES when ruff is not on PATH and a workflow runs ruff check, naming that workflow (#1563)", () => {
		const repo = fixture({
			staged: { [PY]: BODY },
			stub: false,
			workflow: "      - run: ruff check .\n",
		});
		const { code, output } = runGate(repo);
		expect(code).toBe(0);
		expect(output).toMatch(/ruff is not on PATH — the ruff gate is SKIPPED/);
		expect(output).toMatch(/NOT blocked/);
		expect(output).toContain(
			`ruff check runs in .github/workflows/lint.yml, which can catch what this lets through when it next runs. Install it: ${RUFF_INSTALL}`,
		);
		expect(output).not.toMatch(/ci\.yml/);
	});

	it("refuses rather than skips when the missing-ruff probe crashes", () => {
		const repo = fixture({
			staged: { [PY]: BODY },
			stub: false,
			workflow: "      - run: ruff check .\n",
		});
		fs.writeFileSync(
			path.join(repo.root, "scripts", CONFIG_READER),
			"process.exit(3);\n",
		);
		const { code, output } = runGate(repo);
		expect(code).toBe(2);
		expect(output).toMatch(
			/the ruff probe failed, so the ruff gate refused this commit/,
		);
	});

	it("says nothing about a missing binary on a commit staging no Python", () => {
		const repo = fixture({
			staged: { [OUTSIDE]: "const a = 1;\n" },
			stub: false,
		});
		expect(runGate(repo).output).not.toMatch(/SKIPPED/);
	});

	it("hands ruff no rule selection, matching check:py", () => {
		const pkg = JSON.parse(
			fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
		);
		expect(pkg.scripts["check:py"]).toBe(
			"ruff check . && ruff format --check .",
		);
		const repo = fixture({
			committed: { [PY]: `${OLD}${BODY}` },
			staged: { [PY]: `${OLD}${BODY}\n` },
		});
		for (const a of runGate(repo).args)
			expect(a).not.toMatch(/^--(extend-)?(select|ignore|fixable)\b/);
		const invocation =
			/node "\$\{WFC_PLUGIN_ROOT:-\.\}"\/scripts\/check-ruff-introduced\.js ([^|]*)\|\| \{/.exec(
				gateFragment(),
			);
		expect(
			invocation,
			"the gate no longer invokes the checker on a `||` line",
		).not.toBeNull();
		expect((invocation as RegExpExecArray)[1].trim()).toBe(
			`\${ruff_cfg:+--config "$ruff_cfg"}`,
		);
	});

	it("supplies its fixture exactly the scripts the gate invokes", () => {
		expectFixtureSupplies(ANCHOR, [CHECKER, `scripts/${CONFIG_READER}`]);
	});
});
