// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	configPath,
	init,
	initialised,
	readConfig,
	repo,
	write,
} from "./init-adopter-fixture.ts";

const biomeStaged = 'node "$WFC_PLUGIN_ROOT"/scripts/biome-staged.js';

describe("a complete day-one config (#715)", () => {
	// #2540
	it.each([
		[
			"biome check --staged --no-errors-on-unmatched --error-on-warnings",
			`${biomeStaged} --no-errors-on-unmatched --error-on-warnings`,
		],
		["npx @biomejs/biome check --staged", biomeStaged],
		["biome check --changed", "npm run check:staged"],
		[
			"biome check --staged --only=lint/style",
			`${biomeStaged} --only=lint/style`,
		],
	])("infers check_staged from a %j script as %s", (script, command) => {
		const { dir } = repo();
		write(
			dir,
			"package.json",
			JSON.stringify({
				scripts: { "check:staged": script },
				devDependencies: { "@biomejs/biome": "2.0.0" },
			}),
		);
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		expect(readConfig(dir).commands.check_staged).toBe(command);
	});

	it("maps an inferred write-flag script with --write dropped, printing the note and leaving the script as written (#2773)", () => {
		const { dir } = repo();
		const script = "biome check --staged --write --no-errors-on-unmatched";
		const pkg = {
			scripts: { "check:staged": script },
			devDependencies: { "@biomejs/biome": "2.5.15" },
		};
		write(dir, "package.json", JSON.stringify(pkg));
		const r = init(dir, "--founder", "A Founder", "--no-tracker");
		expect(r.status).toBe(0);
		expect(readConfig(dir).commands.check_staged).toBe(
			'node "$WFC_PLUGIN_ROOT"/scripts/biome-staged.js --no-errors-on-unmatched',
		);
		expect(r.stdout).toMatch(
			/^commands .*check_staged: node "\$WFC_PLUGIN_ROOT"\/scripts\/biome-staged\.js --no-errors-on-unmatched \(inferred from package\.json — auto-fix on commit dropped; /m,
		);
		expect(
			JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")),
		).toEqual({
			...pkg,
			scripts: {
				...pkg.scripts,
				status: "node scripts/lib/resolve-core.js scripts/status-report.js",
			},
		});
	});

	it.each([
		[
			"biome check --staged && tsc",
			{ "@biomejs/biome": "2.0.0" },
			"holds more than that one command",
			`Declare check_staged instead as '${biomeStaged}' for the Biome part`,
		],
		[
			"biome check --staged --changed",
			{ "@biomejs/biome": "2.0.0" },
			"--changed",
			"Declare check_staged without '--changed'.",
		],
		[
			"npx @biomejs/biome check --staged",
			{},
			"does not declare @biomejs/biome",
			"Add @biomejs/biome to devDependencies.",
		],
	])(
		"refuses an inferred %j script, writing nothing and naming the way out (#2774)",
		(script, devDependencies, shape, wayOut) => {
			const { dir } = repo();
			write(
				dir,
				"package.json",
				JSON.stringify({
					scripts: { "check:staged": script },
					devDependencies,
				}),
			);
			const r = init(dir, "--founder", "A Founder", "--no-tracker");
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(
				'check_staged "npm run check:staged" (inferred from package.json) runs biome check --staged',
			);
			expect(r.stderr).toContain(shape);
			expect(r.stderr).toContain(wayOut);
			expect(fs.existsSync(configPath(dir))).toBe(false);
		},
	);

	it.each([
		["an npm run whose script", "npm run check:staged"],
		[
			"a direct biome check --staged that",
			"biome check --staged --no-errors-on-unmatched",
		],
	])(
		"refuses %s would map as an explicit --command, naming the mapped command (#2774)",
		(_, command) => {
			const { dir } = repo();
			write(
				dir,
				"package.json",
				JSON.stringify({
					scripts: {
						"check:staged": "biome check --staged --no-errors-on-unmatched",
					},
					devDependencies: { "@biomejs/biome": "2.0.0" },
				}),
			);
			const r = init(
				dir,
				"--founder",
				"A Founder",
				"--no-tracker",
				"--command",
				`check_staged=${command}`,
			);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(`check_staged "${command}" (--command)`);
			expect(r.stderr).toContain(
				`an explicit value is never rewritten. Declare check_staged instead as '${biomeStaged} --no-errors-on-unmatched'.`,
			);
			expect(fs.existsSync(configPath(dir))).toBe(false);
		},
	);

	it("accepts an explicit biome-staged.js --command unparsed (#2774)", () => {
		const { dir } = repo();
		const command = `${biomeStaged} --reporter-file=out.json`;
		const r = init(
			dir,
			"--founder",
			"A Founder",
			"--no-tracker",
			"--command",
			`check_staged=${command}`,
		);
		expect(r.status, r.stderr).toBe(0);
		expect(readConfig(dir).commands.check_staged).toBe(command);
	});

	it("leaves a kept config's biome check --staged check_staged to the hook (#2774)", () => {
		const { dir } = initialised();
		write(
			dir,
			"package.json",
			JSON.stringify({
				scripts: { "check:staged": "biome check --staged && tsc" },
				devDependencies: { "@biomejs/biome": "2.0.0" },
			}),
		);
		write(
			dir,
			".claude/workflow-core.json",
			JSON.stringify({
				...readConfig(dir),
				commands: { check_staged: "npm run check:staged" },
			}),
		);
		const r = init(dir, "--no-tracker");
		expect(r.status, r.stderr).toBe(0);
		expect(readConfig(dir).commands.check_staged).toBe("npm run check:staged");
	});

	// #2583
	it("infers no check_staged from a lint-staged script alone (#2587)", () => {
		const { dir } = repo();
		write(
			dir,
			"package.json",
			JSON.stringify({ scripts: { "lint-staged": "lint-staged" } }),
		);
		expect(init(dir, "--founder", "A Founder", "--no-tracker").status).toBe(0);
		expect(readConfig(dir).commands).toBeUndefined();
	});

	it("refuses an explicit yarn run biome check --staged, writing nothing (#3944)", () => {
		const { dir } = repo();
		write(
			dir,
			"package.json",
			JSON.stringify({ devDependencies: { "@biomejs/biome": "2.5.15" } }),
		);
		const r = init(
			dir,
			"--founder",
			"A Founder",
			"--no-tracker",
			"--command",
			"check_staged=yarn run biome check --staged --write",
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("runs Biome through");
		expect(r.stderr).toContain(
			'node "$WFC_PLUGIN_ROOT"/scripts/biome-staged.js',
		);
		expect(fs.existsSync(path.join(dir, ".claude/workflow-core.json"))).toBe(
			false,
		);
	});

	it.each([
		["a check:staged script", "npx lint-staged && tsc", []],
		["a --command", "biome check .", ["--command", "check_staged=npm run pre"]],
	])(
		"refuses a check_staged from %s running lint-staged, writing nothing and naming biome-staged.js (#2587)",
		(_, script, args) => {
			const { dir } = repo();
			write(
				dir,
				"package.json",
				JSON.stringify({
					scripts: { "check:staged": script, pre: "lint-staged" },
				}),
			);
			const r = init(dir, "--founder", "A Founder", "--no-tracker", ...args);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("runs lint-staged");
			expect(r.stderr).toContain(
				'node "$WFC_PLUGIN_ROOT"/scripts/biome-staged.js',
			);
			expect(fs.existsSync(path.join(dir, ".claude/workflow-core.json"))).toBe(
				false,
			);
		},
	);
});
