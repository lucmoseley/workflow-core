// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildRepo,
	PY_BAD,
	PY_OK,
	SH_BAD,
	SH_OK,
	WAY_OUT,
	writeFailingRuff,
} from "./lib/check-format-staged-testkit.ts";
import { RUFF_INSTALL, SHFMT_INSTALL } from "./lib/formatters.js";
import {
	cutGateScript,
	expectFixtureSupplies,
	type TempRepo,
} from "./lib/precommit-gate-harness.js";
import { writeCheckerDelegates } from "./lib/precommit-gate-testkit.ts";
import { REAL_RUFF } from "./lib/ruff-testkit.ts";

describe("the .husky/pre-commit format gate", () => {
	const anchorPath = "check-format-staged.js";

	const probePath = "lib/formatters.js";

	function gate(
		r: TempRepo,
		env: object = {},
		probe?: string,
	): { code: number; output: string } {
		expectFixtureSupplies(anchorPath, [
			`scripts/${anchorPath}`,
			`scripts/${probePath}`,
		]);
		writeCheckerDelegates(r.root, [anchorPath, probePath]);
		if (probe) fs.writeFileSync(path.join(r.root, "scripts", probePath), probe);
		const run = spawnSync("sh", ["-c", cutGateScript(anchorPath)], {
			cwd: r.root,
			encoding: "utf8",
			env: {
				...process.env,
				WFC_RUFF: REAL_RUFF || "/nonexistent/ruff",
				...env,
			},
		});
		return { code: run.status ?? 1, output: `${run.stdout}${run.stderr}` };
	}

	it("refuses the commit on an unformatted staged script", () => {
		const { code, output } = gate(buildRepo({ "scripts/a.sh": SH_BAD }));
		expect(output).toMatch(
			/the format gate refused this commit's own shell or Python paths/,
		);
		expect(code).toBe(1);
	});

	it("refuses the commit when the formatter probe crashes rather than answering, never skipping (#1354)", () => {
		const { code, output } = gate(
			buildRepo({ "scripts/a.sh": SH_OK }),
			{},
			"process.exit(3);\n",
		);
		expect(output).toMatch(
			/the formatter probe failed, so the format gate refused/,
		);
		expect(code).toBe(2);
	});

	it("passes a commit that only deletes a shell path, never running the probe", () => {
		const r = buildRepo({ "scripts/a.sh": SH_OK });
		r.git("commit", "-qm", "add");
		r.git("rm", "-q", "--", "scripts/a.sh");
		const { code, output } = gate(r, {}, "process.exit(3);\n");
		expect(output).not.toMatch(/the formatter probe failed/);
		expect(code).toBe(0);
	});

	const withWorkflow = (r: TempRepo, command: string) => {
		const dir = path.join(r.root, ".github", "workflows");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, "ci.yml"), `      - run: ${command}\n`);
		return r;
	};
	const envNoShfmt = { WFC_SHFMT: "/nonexistent/shfmt" };
	const envNoRuff = { WFC_RUFF: "/nonexistent/ruff" };

	it("refuses a shell path where shfmt is missing and no workflow runs it, naming the install line and blaming no staged paths (#1463, #3812)", () => {
		const { code, output } = gate(
			buildRepo({ "scripts/a.sh": SH_OK }),
			envNoShfmt,
		);
		expect(output).toContain(SHFMT_INSTALL);
		expect(output).toMatch(
			/the format gate refused this commit, its checker unable to run/,
		);
		expect(output).not.toMatch(/own shell or Python paths/);
		expect(code).toBe(2);
	});

	it("skips the shell half where shfmt is missing and a workflow runs it (#1354, #1463)", () => {
		const r = withWorkflow(buildRepo({ "scripts/a.sh": SH_BAD }), "shfmt -d .");
		const { code, output } = gate(r, envNoShfmt);
		expect(output).toMatch(/SKIPPED 1 path\(s\) at --skip-shell/);
		expect(code).toBe(0);
	});

	it("refuses a Python path where ruff is missing and no workflow runs it, naming the install line (#1463)", () => {
		const { code, output } = gate(buildRepo({ "pkg/a.py": PY_OK }), envNoRuff);
		expect(output).toContain(RUFF_INSTALL);
		expect(output).toMatch(/the format gate refused/);
		expect(output).not.toMatch(/own shell or Python paths/);
		expect(code).toBe(2);
	});

	it("blames no staged paths where ruff fails on the empty blob too (#3825)", () => {
		const r = buildRepo({ "pkg/a.py": PY_OK });
		const { code, output } = gate(r, {
			WFC_RUFF: writeFailingRuff(r, "config"),
		});
		expect(output).toContain(WAY_OUT);
		expect(output).toMatch(
			/the format gate refused this commit, its checker unable to run/,
		);
		expect(output).not.toMatch(/own shell or Python paths/);
		expect(code).toBe(2);
	});

	it("skips the Python half where ruff is missing and a workflow runs it, saying so, and still refuses unformatted shell, naming it (#1354, #1463)", () => {
		const r = withWorkflow(
			buildRepo({ "pkg/a.py": PY_BAD, "scripts/a.sh": SH_BAD }),
			"ruff format --check .",
		);
		const { code, output } = gate(r, envNoRuff);
		expect(output).toMatch(/SKIPPED 1 path\(s\) at --skip-python/);
		expect(output).toMatch(/scripts\/a\.sh: not shfmt-formatted/);
		expect(code).toBe(1);
	});

	it("never runs the checker when no shell or Python path is staged", () => {
		const r = buildRepo({ "notes.md": "# x\n" });
		const run = spawnSync("sh", ["-c", cutGateScript(anchorPath)], {
			cwd: r.root,
			encoding: "utf8",
		});
		expect(run.status).toBe(0);
	});
});
