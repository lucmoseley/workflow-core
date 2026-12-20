// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { init, readConfig, repo, write } from "./init-adopter-fixture.ts";

describe("a complete day-one config (#715)", () => {
	it("--corpus writes the own tracker, then workflow-core, then the extras", () => {
		const { dir, git } = repo();
		git("remote", "add", "origin", "https://github.com/acme/widget.git");
		const r = init(
			dir,
			"--founder",
			"A Founder",
			"--corpus",
			"acme/rulings,lucmoseley/workflow-core-tracker",
			"--no-tracker",
		);
		expect(r.status).toBe(0);
		expect(readConfig(dir).corpus).toEqual([
			"acme/widget",
			"lucmoseley/workflow-core-tracker",
			"acme/rulings",
		]);
	});

	it("leaves corpus undeclared with no --corpus", () => {
		const { dir, git } = repo();
		git("remote", "add", "origin", "https://github.com/acme/widget.git");
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		expect(readConfig(dir)).not.toHaveProperty("corpus");
	});

	it("refuses --corpus where no own tracker resolves, writing nothing", () => {
		const { dir } = repo();
		const r = init(
			dir,
			"--founder",
			"A Founder",
			"--corpus",
			"acme/rulings",
			"--no-tracker",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("own tracker");
		expect(fs.existsSync(path.join(dir, ".claude"))).toBe(false);
	});

	it.each([
		["a bare --corpus", ["--corpus"]],
		["a tracker not of owner/name shape", ["--corpus", "rulings"]],
	])("refuses %s, saying what --corpus wants", (_, args) => {
		const { dir, git } = repo();
		git("remote", "add", "origin", "https://github.com/acme/widget.git");
		const r = init(dir, "--founder", "A Founder", "--no-tracker", ...args);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--corpus wants");
	});

	it("infers every command from package.json scripts, into the config and CLAUDE.md", () => {
		const { dir } = repo();
		write(
			dir,
			"package.json",
			JSON.stringify({
				scripts: {
					test: "vitest run",
					lint: "eslint .",
					typecheck: "tsc --noEmit",
					check: "biome check .",
					"check:staged": "biome check --staged",
				},
				devDependencies: { "@biomejs/biome": "2.0.0" },
			}),
		);
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status).toBe(0);
		expect(readConfig(dir).commands).toEqual({
			test: "npm run test",
			lint: "npm run lint",
			typecheck: "npm run typecheck",
			check: "npm run check",
			check_staged: 'node "$WFC_PLUGIN_ROOT"/scripts/biome-staged.js',
		});
		expect(r.stdout).toContain(
			"commands test: npm run test (inferred from package.json)",
		);
		expect(fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8")).toContain(
			"`npm run test`",
		);
	});

	it("counts npm init's placeholder test script as none, falling through to pytest config", () => {
		const { dir } = repo();
		write(
			dir,
			"package.json",
			JSON.stringify({
				scripts: { test: 'echo "Error: no test specified" && exit 1' },
			}),
		);
		write(dir, "pyproject.toml", "[tool.pytest.ini_options]\naddopts = -q\n");
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		expect(readConfig(dir).commands).toEqual({ test: "python3 -m pytest" });
	});

	it("takes pytest config ahead of *.test.js files", () => {
		const { dir } = repo();
		write(dir, "pytest.ini", "[pytest]\n");
		write(dir, "lib/a.test.js", "");
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		expect(readConfig(dir).commands).toEqual({ test: "python3 -m pytest" });
	});

	it("runs *.test.js files with node --test, never counting node_modules'", () => {
		const { dir } = repo();
		write(dir, "node_modules/dep/x.test.js", "");
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		expect(readConfig(dir)).not.toHaveProperty("commands");

		const other = repo().dir;
		write(other, "src/deep/a.test.js", "");
		expect(init(other, "--founder", "A Founder", "--no-tracker").status).toBe(
			0,
		);
		expect(readConfig(other).commands).toEqual({ test: "node --test" });
	});

	it("gives an empty repo none, and says so", () => {
		const { dir } = repo();
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("commands none");
		expect(readConfig(dir)).not.toHaveProperty("commands");
	});

	it("shows the inferred set under --dry-run, writing nothing", () => {
		const { dir } = repo();
		write(dir, "package.json", JSON.stringify({ scripts: { lint: "x" } }));
		const r = init(dir, "--founder", "A Founder", "--no-tracker", "--dry-run");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"commands lint: npm run lint (inferred from package.json)",
		);
		expect(fs.existsSync(path.join(dir, ".claude"))).toBe(false);
	});

	it("lets --command override an inferred one", () => {
		const { dir } = repo();
		write(dir, "package.json", JSON.stringify({ scripts: { test: "x" } }));
		const r = init(
			dir,
			"--founder",
			"A Founder",
			"--command",
			"test=make test",
			"--no-tracker",
		);
		expect(r.status).toBe(0);
		expect(readConfig(dir).commands).toEqual({ test: "make test" });
		expect(r.stdout).toContain("commands test: make test (--command)");
	});
});
