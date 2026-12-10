// @vitest-environment node
// full-sweep-only: #5528

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withStatusScript } from "./lib/adopter-skeleton.js";
import { buildPrintedAnswer, stubGhRoutes } from "./lib/gh-stub.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";
import { buildSeatEnv } from "./lib/seat-testkit.ts";

const SCRIPT = path.join(__dirname, "status-report.js");

const BASE = `# Code standards base

## Primitives

| Job | Primitive | Exemplar | Rule | Enforcing check |
|---|---|---|---|---|
| Writing output | \`writeFd\` | \`scripts/lib/write-fd.js\` | §N6 | \`scripts/check-out.js\` |

### §N6 · Output is synchronous — **hard**
`;

const CLEAN_CHECK = `process.stdout.write(JSON.stringify({ outcome: "OK", findings: [] }));\n`;

let dir: string;
let core: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "status-report-"));
	core = path.join(dir, "core");
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const write = (rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(core, rel)), { recursive: true });
	fs.writeFileSync(path.join(core, rel), body);
};

const buildCleanCoreEnv = () => {
	write("docs/code-standards-base.md", BASE);
	write("scripts/lib/write-fd.js", "");
	write("scripts/check-out.js", CLEAN_CHECK);
	fs.mkdirSync(path.join(dir, "gh"), { recursive: true });
	const gh = stubGhRoutes(path.join(dir, "gh"), {
		"issue list*": buildPrintedAnswer(
			JSON.stringify([
				{
					number: 7,
					title: "Heresy sweep due",
					labels: [],
					closedAt: "2026-10-01T00:00:00Z",
					createdAt: "2026-09-01T00:00:00Z",
				},
			]),
		),
		"issue view 7 --json comments": buildPrintedAnswer(
			JSON.stringify({
				comments: [{ body: "**Filed:** 3 heresies: #8, #9, #10" }],
			}),
		),
	});
	return {
		...process.env,
		...gh.env,
		GITHUB_ACTIONS: "",
		WFC_SCRIPT_ROOT: core,
	};
};

const COUNT_LINE =
	"primitives: 1 enforced, 0 open breaches, 3 new heresies since the last sweep.";

describe("a primitives checker answering OK", () => {
	it("prints the count line", async () => {
		const env = buildCleanCoreEnv();

		const r = await runInProcessAsync(SCRIPT, ["--only", "primitives"], {
			cwd: core,
			env: { ...env, CLAUDE_PROJECT_DIR: core },
		});

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("▸ primitives  — OK");
		expect(r.stdout).toContain(COUNT_LINE);
		expect(r.stdout).not.toContain("nothing to report from");
	});

	it("prints the count line through the script an adopter is given, by npm run status (#4151)", () => {
		const env = buildCleanCoreEnv();
		const adopter = path.join(dir, "adopter");
		fs.mkdirSync(path.join(adopter, "scripts", "lib"), { recursive: true });
		fs.writeFileSync(
			path.join(adopter, "package.json"),
			withStatusScript("{}\n").body as string,
		);
		fs.copyFileSync(
			path.join(__dirname, "lib", "resolve-core.js"),
			path.join(adopter, "scripts", "lib", "resolve-core.js"),
		);

		const r = spawnSync(
			"npm",
			["run", "status", "--", "--only", "primitives"],
			{
				cwd: adopter,
				encoding: "utf8",
				env: {
					...env,
					CLAUDE_PROJECT_DIR: adopter,
					WORKFLOW_CORE_DIR: path.resolve(__dirname, ".."),
				},
			},
		);

		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(COUNT_LINE);
	});
});

describe("a bare run writes nothing; --write reaches the writers (#4449)", () => {
	const runTrim = (args: string[]) => {
		const home = path.join(dir, "home");
		fs.mkdirSync(path.join(home, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(home, ".claude", "history.jsonl"),
			`${JSON.stringify({ display: "x", timestamp: Date.now(), sessionId: "s" })}\n`,
		);
		const watch = path.join(dir, "watch.jsonl");
		return runInProcessAsync(SCRIPT, ["--only", "history-trim", ...args], {
			env: {
				...process.env,
				HOME: home,
				...buildSeatEnv(home),
				GITHUB_ACTIONS: "",
				WFC_HISTORY_TRIM_WATCH: watch,
			},
		}).then((r) => ({ ...r, recorded: fs.existsSync(watch) }));
	};

	it("records no reading without --write", async () => {
		const r = await runTrim([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("history-trim");
		expect(r.recorded).toBe(false);
	});

	it("records it with --write", async () => {
		const r = await runTrim(["--write"]);
		expect(r.status).toBe(0);
		expect(r.recorded).toBe(true);
	});
});

const ARGV_CHECK = `process.stdout.write("local argv " + JSON.stringify(process.argv.slice(2)));\n`;

describe("an adopter's own statusChecks rows (#6012)", () => {
	const buildAdopter = (config?: object) => {
		const adopter = path.join(dir, "adopter");
		fs.mkdirSync(path.join(adopter, "scripts", "lib"), { recursive: true });
		fs.mkdirSync(path.join(adopter, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(adopter, "scripts", "check-local.js"),
			ARGV_CHECK,
		);
		if (config)
			fs.writeFileSync(
				path.join(adopter, ".claude", "workflow-core.json"),
				JSON.stringify(config),
			);
		return adopter;
	};

	const runIn = (adopter: string, args: string[]) =>
		runInProcessAsync(SCRIPT, args, {
			cwd: adopter,
			env: { ...buildCleanCoreEnv(), CLAUDE_PROJECT_DIR: adopter },
		});

	it("renders an adopter row in the core's table under npm run status", () => {
		const env = buildCleanCoreEnv();
		const adopter = buildAdopter({
			statusChecks: [["primitives-local", "scripts/check-local.js"]],
		});
		fs.writeFileSync(
			path.join(adopter, "package.json"),
			withStatusScript("{}\n").body as string,
		);
		fs.copyFileSync(
			path.join(__dirname, "lib", "resolve-core.js"),
			path.join(adopter, "scripts", "lib", "resolve-core.js"),
		);

		const r = spawnSync(
			"npm",
			["run", "status", "--", "--only", "primitives"],
			{
				cwd: adopter,
				encoding: "utf8",
				env: {
					...env,
					CLAUDE_PROJECT_DIR: adopter,
					WORKFLOW_CORE_DIR: path.resolve(__dirname, ".."),
				},
			},
		);

		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(COUNT_LINE);
		expect(r.stdout).toContain("▸ primitives-local\nlocal argv []");
		expect(r.stdout).toContain("2 checker(s) run");
	});

	it("runs an adopter row alone when --only names only it", async () => {
		const adopter = buildAdopter({
			statusChecks: [["local-lint", "scripts/check-local.js", "--deep"]],
		});

		const r = await runIn(adopter, ["--only", "local-lint"]);

		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(r.stdout).toContain('▸ local-lint\nlocal argv ["--deep"]');
		expect(r.stdout).toContain("1 checker(s) run");
	});

	it("still refuses an --only that matches neither list", async () => {
		const adopter = buildAdopter({
			statusChecks: [["local-lint", "scripts/check-local.js"]],
		});

		const r = await runIn(adopter, ["--only", "no-such-row"]);

		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(
			/^no checker matches --only no-such-row\n\nusage: node \S*status-report\.js/,
		);
	});

	it("prints the same report with no statusChecks key as with no config", async () => {
		const bare = await runIn(buildAdopter(), ["--only", "primitives"]);
		fs.rmSync(path.join(dir, "adopter"), { recursive: true, force: true });
		const keyless = await runIn(buildAdopter({ name: "x" }), [
			"--only",
			"primitives",
		]);

		expect(bare.status).toBe(0);
		expect(keyless.stderr).toBe(bare.stderr);
		expect(keyless.stdout).toBe(bare.stdout);
	});

	it("warns on and skips a malformed entry and one clashing with a core row", async () => {
		const adopter = buildAdopter({
			statusChecks: [
				["local-lint", "scripts/check-local.js"],
				["local-abs", "/etc/passwd"],
				["local-short"],
				["primitives", "scripts/check-local.js"],
			],
		});

		const r = await runIn(adopter, ["--only", "local"]);

		expect(r.status).toBe(0);
		expect(r.stderr).toContain('"statusChecks[1]" is not');
		expect(r.stderr).toContain('"statusChecks[2]" is not');
		expect(r.stderr).toContain(
			'"statusChecks" row "primitives" is a core row\'s name — entry dropped',
		);
		expect(r.stdout).toContain("▸ local-lint\nlocal argv []");
		expect(r.stdout).toContain("1 checker(s) run");
	});

	it("prints none of the config's other warnings", async () => {
		const adopter = buildAdopter({ bogusKey: 1, retro: 5 });

		const r = await runIn(adopter, ["--only", "primitives"]);

		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
	});

	it("runs the core rows when the config does not parse", async () => {
		const adopter = buildAdopter();
		fs.writeFileSync(
			path.join(adopter, ".claude", "workflow-core.json"),
			"{not json",
		);

		const r = await runIn(adopter, ["--only", "primitives"]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(COUNT_LINE);
		expect(r.stderr).toMatch(
			/workflow-core\.json does not parse: .* — no adopter rows run/,
		);
	});

	it("never hands an adopter row --write", async () => {
		const adopter = buildAdopter({
			statusChecks: [["local-lint", "scripts/check-local.js"]],
		});

		const r = await runIn(adopter, ["--only", "local-lint", "--write"]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("▸ local-lint\nlocal argv []");
	});
});
