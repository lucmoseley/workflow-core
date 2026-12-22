// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTempRepo } from "./lib/precommit-gate-harness.js";
import { ROOT, writeCheckerDelegates } from "./lib/precommit-gate-testkit.ts";
import {
	BODY,
	CHECKER,
	CONFIG_READER,
	fixture,
	PY,
	runGate,
	temps,
} from "./lib/precommit-ruff-gate-testkit.ts";
import { PLUGIN_SELECT, REAL_RUFF } from "./lib/ruff-testkit.ts";

const CI = fs.readFileSync(
	path.join(ROOT, ".github", "workflows", "ci.yml"),
	"utf8",
);

describe("the ruff config an adopter's gate reads (#106)", () => {
	function plugin(): string {
		const { root } = buildTempRepo("ruff-plugin-", temps);
		fs.writeFileSync(path.join(root, "ruff.toml"), '[lint]\nselect = ["F"]\n');
		writeCheckerDelegates(root, [path.basename(CHECKER), CONFIG_READER]);
		return root;
	}

	it("passes the plugin's ruff.toml where the host has no ruff config", () => {
		const repo = fixture({ staged: { [PY]: BODY } });
		const at = plugin();
		const { args } = runGate(repo, at);
		expect(args[args.indexOf("--config") + 1]).toBe(path.join(at, "ruff.toml"));
		expect(args).toContain(PY);
	});

	it("keeps the path whole when the plugin root holds a space", () => {
		const repo = fixture({ staged: { [PY]: BODY } });
		const at = path.join(plugin(), "with space");
		fs.mkdirSync(at);
		fs.writeFileSync(path.join(at, "ruff.toml"), "[lint]\n");
		writeCheckerDelegates(at, [path.basename(CHECKER), CONFIG_READER]);
		const { args } = runGate(repo, at);
		expect(args[args.indexOf("--config") + 1]).toBe(path.join(at, "ruff.toml"));
	});

	for (const [name, file, body] of [
		["ruff.toml", "ruff.toml", "[lint]\n"],
		[".ruff.toml", ".ruff.toml", "[lint]\n"],
		[
			"a [tool.ruff] table in pyproject.toml",
			"pyproject.toml",
			"[tool.ruff]\n",
		],
	]) {
		it(`defers to the host's own ${name}`, () => {
			const repo = fixture({ staged: { [PY]: BODY } });
			fs.writeFileSync(path.join(repo.root, file), body);
			expect(runGate(repo, plugin()).args).not.toContain("--config");
		});
	}

	it("passes no --config when the plugin root carries no ruff.toml", () => {
		const repo = fixture({ staged: { [PY]: BODY } });
		const { root: bare } = buildTempRepo("ruff-bare-plugin-", temps);
		expect(runGate(repo, bare).args).not.toContain("--config");
	});
});

describe.skipIf(!REAL_RUFF)("with the real ruff", () => {
	function real(opts: {
		committed?: Record<string, string>;
		staged: Record<string, string>;
	}) {
		const repo = fixture(opts);
		fs.rmSync(path.join(repo.bin, "ruff"));
		fs.writeFileSync(path.join(repo.root, "ruff.toml"), PLUGIN_SELECT);
		return repo;
	}
	const inherited = "import os\n\nprint(1)\n";

	it("passes a one-line addition to a file with a pre-existing F401", () => {
		const repo = real({
			committed: { [PY]: inherited },
			staged: { [PY]: `# added\n${inherited}` },
		});
		const { code, output } = runGate(repo);
		expect(output).toMatch(/no ruff finding introduced/);
		expect(code).toBe(0);
	});

	it("refuses a new F821, naming the undefined name", () => {
		const repo = real({
			committed: { [PY]: inherited },
			staged: { [PY]: `${inherited}print(undefined_name)\n` },
		});
		const { code, output } = runGate(repo);
		expect(output).toMatch(/F821 Undefined name `undefined_name`/);
		expect(code).toBe(1);
	});
});

describe("the CI half of the same gate", () => {
	const step = (): string => {
		const m = /- name: Ruff\n((?:.*\n)*?)\n/.exec(CI);
		expect(m, "the Ruff step no longer parses out of ci.yml").not.toBeNull();
		return (m as RegExpExecArray)[1];
	};

	it("runs the same npm script the local by-hand route does", () => {
		expect(step()).toContain("npm run check:py");
	});

	it("hard-fails, carrying no continue-on-error and no absent-binary escape", () => {
		expect(step()).not.toContain("continue-on-error");
		expect(step()).not.toMatch(/command -v ruff/);
	});

	it("sits in the python job, which already paid for the pip install", () => {
		const python = CI.slice(CI.indexOf("\n  python:"));
		expect(python).toContain("- name: Ruff");
		expect(python).toContain(
			'python3 -m pip install --require-hashes --only-binary ":all:" -r requirements-dev.txt',
		);
		expect(python.indexOf("Install dependencies")).toBeLessThan(
			python.indexOf("- name: Ruff"),
		);
	});
});

describe("the ruff adoption's own invariants", () => {
	const requirements = fs.readFileSync(
		path.join(ROOT, "requirements-dev.in"),
		"utf8",
	);

	it("pins ruff exactly, as every other Python dependency here is pinned", () => {
		expect(requirements).toMatch(/^ruff==\d+\.\d+\.\d+$/m);
	});

	it("configures ruff in ruff.toml, the one place the rule set lives", () => {
		const cfg = fs.readFileSync(path.join(ROOT, "ruff.toml"), "utf8");
		const select = /select\s*=\s*\[([^\]]*)\]/.exec(cfg);
		expect(select, "ruff.toml no longer states a lint select").not.toBeNull();
		const codes = (select as RegExpExecArray)[1]
			.split(",")
			.map((c) => c.trim().replace(/"/g, ""))
			.filter(Boolean);
		expect(codes).toContain("F");
	});

	it("gates `ruff format` beside the lint, in the hook and in CI (#1332)", () => {
		const hook = fs.readFileSync(
			path.join(ROOT, ".husky", "pre-commit"),
			"utf8",
		);
		const pkg = JSON.parse(
			fs.readFileSync(path.join(ROOT, "package.json"), "utf8"),
		);
		expect(hook).toMatch(
			/^\s*with_lines "\$\{fmt_probe#flags:\}" node "\$\{WFC_PLUGIN_ROOT:-\.\}"\/scripts\/check-format-staged\.js/m,
		);
		expect(pkg.scripts["check:py"]).toMatch(/\bruff format --check \./);
		expect(CI).toMatch(/run: npm run check:py/);
	});
});
