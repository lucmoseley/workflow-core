// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	biomeFixture,
	buildDeclaresBiome,
	MAPPED,
	MARKER_STUB,
} from "./lib/precommit-declared-biome-testkit.ts";
import { ROOT } from "./lib/precommit-gate-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const INFER = path.join(ROOT, "scripts", "lib", "infer-commands.js");

describe("the pre-commit check_staged gate on a biome check --staged command (#2775)", () => {
	it.each(["b\\iome check --staged", "bi''ome check --staged"])(
		"refuses %s, whose quoting hides the word biome, before it runs (#3414)",
		(command) => {
			const { run: commit } = biomeFixture(
				command,
				buildDeclaresBiome("unused"),
			);
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain("quotes or backslash-escapes a word");
			expect(ran("check_staged")).toBe(false);
		},
	);

	it.each([
		"bi$@ome check --staged",
		"bi$*ome check --staged",
		"{bi,x}ome check --staged",
	])(
		"refuses %s, whose expansion may hide the word biome, before it runs (#3445)",
		(command) => {
			const { run: commit } = biomeFixture(
				command,
				buildDeclaresBiome("unused"),
			);
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain("cannot be read");
			expect(ran("check_staged")).toBe(false);
		},
	);

	it("runs a biome-staged.js command unclassified", () => {
		const { run: commit } = biomeFixture(
			MAPPED,
			{},
			{
				unclassified: true,
			},
		);
		const { code, out, ran } = commit();
		expect(code, out).toBe(0);
		expect(ran("check_staged"), out).toBe(true);
	});

	it.each(["eslint --max-warnings=0 app", "./scripts/my-check.sh"])(
		"runs the unrelated %s as before, unclassified",
		(command) => {
			const { root, run: commit } = biomeFixture(
				command,
				{},
				{
					unclassified: true,
				},
			);
			fs.writeFileSync(path.join(root, "bin/eslint"), MARKER_STUB, {
				mode: 0o755,
			});
			fs.writeFileSync(path.join(root, "scripts/my-check.sh"), MARKER_STUB, {
				mode: 0o755,
			});
			const { code, out, ran } = commit();
			expect(code, out).toBe(0);
			expect(ran("check_staged"), out).toBe(true);
		},
	);

	it("classifies a command holding a brace, and runs it where it mentions no biome or package manager (#3545)", () => {
		const { root, run: commit } = biomeFixture("eslint {app,lib}");
		fs.writeFileSync(path.join(root, "bin/eslint"), MARKER_STUB, {
			mode: 0o755,
		});
		const { code, out, ran } = commit();
		expect(code, out).toBe(0);
		expect(ran("check_staged"), out).toBe(true);
	});

	it("runs eslint $(…) over an unparsable package.json, which it never reads (#3546)", () => {
		const { root, run: commit } = biomeFixture(
			"eslint $(git diff --cached --name-only)",
		);
		fs.writeFileSync(path.join(root, "package.json"), "{ not json");
		fs.writeFileSync(path.join(root, "scripts/package.json"), "{}");
		fs.writeFileSync(path.join(root, "bin/eslint"), MARKER_STUB, {
			mode: 0o755,
		});
		const { code, out, ran } = commit();
		expect(code, out).toBe(0);
		expect(ran("check_staged"), out).toBe(true);
	});

	it.each([
		["yarn check:staged", "never rewritten"],
		["pnpm check:staged", "never rewritten"],
		["bun check:staged", "never rewritten"],
		["npm test", "never rewritten"],
		["npm start", "never rewritten"],
		["node_modules/.bin/bi?me check --staged", "cannot be read"],
		["A=1 B=2 sh", "cannot be read"],
		["cat f | sh", "cannot be read"],
		["cat f | bash -s", "cannot be read"],
		["parallel < f", "cannot be read"],
		["sem < f", "cannot be read"],
		["sh<gate.sh", "cannot be read"],
		["sh\t-s", "cannot be read"],
		["cat f\nsh", "cannot be read"],
	])("refuses %s before it runs, naming %j (#3851)", (command, shape) => {
		const { run: commit } = biomeFixture(command, {
			scripts: {
				"check:staged": "biome check --staged",
				test: "biome check --staged",
				start: "biome check --staged",
			},
			devDependencies: { "@biomejs/biome": "2.0.0" },
		});
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain(shape);
		expect(ran("check_staged")).toBe(false);
	});

	it("reaches the classifier on npx before npx runs, failing where the classifier is gone (#3851)", () => {
		const { root, run: commit } = biomeFixture(
			"npx eslint",
			{},
			{
				unclassified: true,
			},
		);
		fs.writeFileSync(path.join(root, "bin/npx"), MARKER_STUB, { mode: 0o755 });
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain("scripts/lib/infer-commands.js");
		expect(ran("check_staged")).toBe(false);
	});

	it.each([
		"uv run ruff check app",
		"pre-commit run --all-files",
		"my-lint.sh --dry-run",
	])(
		"runs %s, holding only a run or a shell file's name, unclassified (#3851)",
		(command) => {
			const { root, run: commit } = biomeFixture(
				command,
				{},
				{
					unclassified: true,
				},
			);
			const name = command.split(" ")[0] ?? "";
			fs.writeFileSync(path.join(root, "bin", name), MARKER_STUB, {
				mode: 0o755,
			});
			const { code, out, ran } = commit();
			expect(code, out).toBe(0);
			expect(ran("check_staged"), out).toBe(true);
		},
	);

	it.each(["sh ./scripts/my-check.sh", "bash ./scripts/my-check.sh"])(
		"classifies %s, then runs it (#3851)",
		(command) => {
			const { root, run: commit } = biomeFixture(
				command,
				buildDeclaresBiome("unused"),
			);
			fs.writeFileSync(path.join(root, "scripts/my-check.sh"), MARKER_STUB);
			const { code, out, ran } = commit();
			expect(code, out).toBe(0);
			expect(ran("check_staged"), out).toBe(true);
		},
	);

	it("runs an npm run whose script runs no biome check --staged", () => {
		const { run: commit } = biomeFixture("npm run check:staged", {
			scripts: { "check:staged": "touch RAN-check_staged" },
		});
		const { code, out, ran } = commit();
		expect(code, out).toBe(0);
		expect(ran("check_staged"), out).toBe(true);
	});
});

describe("infer-commands.js check-staged", () => {
	it.each(["npm run check:staged", "echo npm run x"])(
		"exits 1 on %j over a package.json that does not parse, naming the hook's way out rather than init's --command (#3192)",
		(command) => {
			const { root } = biomeFixture(command);
			fs.writeFileSync(path.join(root, "package.json"), "{ not json");
			const r = runInProcess(INFER, ["check-staged", command], {
				cwd: root,
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				`pre-commit: check_staged "${command}" (.claude/workflow-core.json) cannot be checked: ${path.join(root, "package.json")} does not parse (`,
			);
			expect(r.stderr).toContain(
				`Fix it, or declare check_staged in .claude/workflow-core.json as 'node "$WFC_PLUGIN_ROOT"/scripts/biome-staged.js <flags>' or another command naming no npm, pnpm, yarn, bun, bunx, npx or biome and with no expansion or glob for a command's name, no parallel and no shell reading stdin, which the hook checks without reading package.json.`,
			);
			expect(r.stderr).not.toContain("--command");
		},
	);

	it("passes a command that runs no script, reading no unparsable package.json (#3546)", () => {
		const { root } = biomeFixture("eslint $(git diff --cached --name-only)");
		fs.writeFileSync(path.join(root, "package.json"), "{ not json");
		const r = runInProcess(
			INFER,
			["check-staged", "eslint $(git diff --cached --name-only)"],
			{ cwd: root },
		);
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
	});

	it("exits 2 on a missing command, printing the usage", () => {
		const { root } = biomeFixture("npm run check:staged");
		const r = runInProcess(INFER, ["check-staged"], { cwd: root });
		expect(r.status).toBe(2);
		expect(r.stderr).toBe("usage: infer-commands.js check-staged <command>\n");
	});
});
