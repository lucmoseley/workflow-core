// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { BIOME_STAGED_COMMAND } from "./lib/biome-allowlist.js";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./lib/precommit-gate-harness";
import { HOOK, LIB, ROOT } from "./lib/precommit-gate-testkit";
import {
	copyRequireClosure,
	launchedScripts,
} from "./lib/require-closure-testkit";
import { runInProcess } from "./lib/run-in-process";
import { takeRed } from "./lib/typecheck-red-host.js";

const temps = registerTempCleanup();
const INFER = path.join(ROOT, "scripts", "lib", "infer-commands.js");

function cut(anchor: string, last = anchor): string {
	const lines = HOOK.split("\n");
	const at = (needle: string) =>
		lines.findIndex(
			(l) => l.includes(needle) && !l.trimStart().startsWith("#"),
		);
	let start = at(anchor);
	expect(start, `no ${anchor} in .husky/pre-commit`).toBeGreaterThan(-1);
	while (!lines[start].startsWith("if ")) start--;
	const end = lines.findIndex((l, i) => i > at(last) && l === "fi");
	return lines.slice(start, end + 1).join("\n");
}

const GATES = {
	check_staged: cut("command check_staged"),
	typecheck: cut("command typecheck"),
	lint: cut("command lint"),
	test: cut("test-gate.js commit"),
};

const CLOSURE = [
	"scripts/lib/workflow-core-config.js",
	"scripts/lib/host-root.js",
	"scripts/lib/caught.js",
	"scripts/lib/test-gate.js",
	"scripts/lib/commit-key.js",
	"scripts/lib/isolated-worktree.js",
	"scripts/queue-run.js",
	"scripts/lib/infer-commands.js",
	"scripts/record-typecheck-red.js",
	...launchedScripts(`${LIB}\n${Object.values(GATES).join("\n")}`),
];

// #6250
function pluginCopy(prefix: string): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
	copyRequireClosure(dir, ROOT, CLOSURE);
	return dir;
}

const PLUGIN_ROOT = pluginCopy("declared-commands-plugin-");

const UNCLASSIFIED_ROOT = (() => {
	const dir = pluginCopy("declared-commands-unclassified-");
	fs.rmSync(path.join(dir, "scripts/lib/infer-commands.js"));
	fs.writeFileSync(
		path.join(dir, "scripts/biome-staged.js"),
		'require("node:fs").writeFileSync("RAN-check_staged", "");\n',
	);
	return dir;
})();

function fixture(config: object | null, staged = "app/x.ts"): string {
	const { root, git } = buildTempRepo("declared-commands-", temps);
	if (config) {
		fs.mkdirSync(path.join(root, ".claude"));
		fs.writeFileSync(
			path.join(root, ".claude/workflow-core.json"),
			JSON.stringify(config),
		);
	}
	fs.mkdirSync(path.join(root, "bin"));
	fs.writeFileSync(
		path.join(root, "bin/eslint"),
		"#!/bin/sh\ntouch RAN-lint\n",
		{
			mode: 0o755,
		},
	);
	fs.mkdirSync(path.dirname(path.join(root, staged)), { recursive: true });
	fs.writeFileSync(path.join(root, staged), "export {};\n");
	git("add", staged);
	return root;
}

function run(
	root: string,
	gate: string,
	searchPath = `${path.join(root, "bin")}:${process.env.PATH}`,
	extra: NodeJS.ProcessEnv = {},
) {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: searchPath,
		RAN_DIR: root,
		WFC_PLUGIN_ROOT: PLUGIN_ROOT,
	};
	delete env.CLAUDE_PROJECT_DIR;
	delete env.CLAUDE_CODE_SESSION_ID;
	Object.assign(env, extra);
	const r = spawnSync("sh", ["-ec", `{\n${LIB}\n${gate}\n:\n} 2>&1`], {
		cwd: root,
		env,
		encoding: "utf8",
	});
	return {
		code: r.status,
		out: r.stdout,
		ran: (name: string) => fs.existsSync(path.join(root, `RAN-${name}`)),
	};
}

const declared = {
	check_staged: "touch RAN-check_staged",
	typecheck: "touch RAN-typecheck",
	lint: "switches the gate on; it runs eslint itself",
	test: 'touch "$RAN_DIR/RAN-test"',
};

describe.each(Object.keys(GATES) as (keyof typeof GATES)[])(
	"the pre-commit %s gate",
	(name) => {
		it("exits 0 with its one skip line, running nothing, where the command is undeclared", () => {
			const { code, out, ran } = run(fixture({}), GATES[name]);
			expect(code).toBe(0);
			expect(ran(name)).toBe(false);
			expect(out).toBe(
				`SKIP: commands.${name} is undeclared in .claude/workflow-core.json\n`,
			);
		});

		it("runs where the command is declared", () => {
			const { code, out, ran } = run(
				fixture({ commands: { [name]: declared[name] } }),
				GATES[name],
			);
			expect(code).toBe(0);
			expect(ran(name)).toBe(true);
			expect(out).not.toContain("SKIP:");
		});

		it("refuses the commit on a contract the reader does not read, as BROKEN naming the contract, and runs no command", () => {
			const { code, out, ran } = run(
				fixture({ contract: 9, commands: { [name]: declared[name] } }),
				GATES[name],
			);
			expect(code).toBe(1);
			expect(out).toMatch(/^BROKEN: .*declares contract 9/);
			expect(ran(name)).toBe(false);
		});
	},
);

it("fails the commit where the declared check_staged command fails", () => {
	const { code } = run(
		fixture({ commands: { check_staged: "exit 3" } }),
		GATES.check_staged,
	);
	expect(code).toBe(1);
});

it("reports a red declared typecheck without blocking the commit", () => {
	const { code, out } = run(
		fixture({ commands: { typecheck: "echo tsc-said-no; exit 1" } }),
		GATES.typecheck,
	);
	expect(code).toBe(0);
	expect(out).toContain("tsc-said-no");
	expect(out).toContain("is RED — reporting only");
});

const SID = "11111111-2222-3333-4444-555555555555";
const RED = "echo tsc-said-no; exit 1";

describe("the record a red declared typecheck leaves for its session (#3824)", () => {
	function commitPiped(typecheck: string, sid = SID) {
		const root = fixture({ commands: { typecheck } });
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CLAUDE_CODE_SESSION_ID: sid,
			RAN_DIR: root,
			WFC_PLUGIN_ROOT: PLUGIN_ROOT,
		};
		delete env.CLAUDE_PROJECT_DIR;
		const r = spawnSync(
			"sh",
			["-ec", `{\n${LIB}\n${GATES.typecheck}\n:\n} 2>&1 | tail -1`],
			{ cwd: root, env, encoding: "utf8" },
		);
		return { root, heard: r.stdout };
	}

	it("carries the command and its output past the pipe", () => {
		const { root, heard } = commitPiped(RED);
		expect(heard).not.toMatch(/^tsc-said-no$/m);
		expect(takeRed(root, SID, () => undefined)).toMatchObject({
			command: RED,
			output: "tsc-said-no\n",
			cut: false,
		});
	});

	it.each([
		["a green command", "true", SID],
		["a held slot", "exit 75", SID],
		["no session id", RED, ""],
	])("records nothing on %s", (_name, typecheck, sid) => {
		const { root } = commitPiped(typecheck, sid);
		const markers = path.join(root, ".claude/tmp/markers");
		const left = fs.existsSync(markers) ? fs.readdirSync(markers) : [];
		expect(left.filter((f) => f.startsWith(".typecheck-red-"))).toEqual([]);
	});
});

it("skips the declared typecheck at once, saying so, where its no-wait try finds the type-check slot held (#3278)", () => {
	const command = '[ "$WFC_TSC_NO_WAIT" = 1 ] && exit 75; touch RAN-typecheck';
	const { code, out, ran } = run(
		fixture({ commands: { typecheck: command } }),
		GATES.typecheck,
	);
	expect(code).toBe(0);
	expect(ran("typecheck")).toBe(false);
	expect(out).toBe(
		`pre-commit: the type-check slot is held — ${command} skipped, not waited for, as this commit holds .git/index.lock (#3278). ci.yml's Typecheck step is the gate.\n`,
	);
});

const typecheckArmedBy = (staged: string) => {
	const root = fixture({ commands: { typecheck: declared.typecheck } }, staged);
	const { code, ran } = run(root, GATES.typecheck);
	expect(code).toBe(0);
	return ran("typecheck");
};

it.each([
	"scripts/lib/x.js",
	".claude/skills/s/scripts/x.js",
	"scripts/x.ts",
	"tsconfig.json",
])(
	"runs the declared typecheck on a commit staging only %s (#3796)",
	(staged) => {
		expect(typecheckArmedBy(staged)).toBe(true);
	},
);

it("leaves the declared typecheck unrun on a commit staging only docs/x.md", () => {
	expect(typecheckArmedBy("docs/x.md")).toBe(false);
});

it("skips the declared lint gate, saying so, where eslint is not on PATH", () => {
	const root = fixture({ commands: { lint: declared.lint } });
	const { code, out, ran } = run(
		root,
		GATES.lint,
		`${path.dirname(process.execPath)}:/usr/bin:/bin`,
	);
	expect(code).toBe(0);
	expect(out).toBe(
		"SKIP: commands.lint is declared, but eslint is not on PATH\n",
	);
	expect(ran("lint")).toBe(false);
});

it("refuses the commit where the declared test command is red, printing its output", () => {
	const { code, out } = run(
		fixture({ commands: { test: "echo 'not ok 1 - contract'; exit 1" } }),
		GATES.test,
	);
	expect(code).toBe(1);
	expect(out).toContain("not ok 1 - contract");
	expect(out).toContain("the declared test command is RED");
});

describe("the test gate beside the committing session's own in-flight touched run (#5716)", () => {
	const Own = "sess-in-flight";
	const scratch = () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "in-flight-tmp-"));
		temps.push(dir);
		return dir;
	};
	const queued = (session: string, args: string[]) => {
		const tmp = scratch();
		const queueDir = path.join(tmp, "wfc-suite-queue");
		fs.mkdirSync(queueDir);
		fs.writeFileSync(
			path.join(queueDir, `run-${process.pid}.json`),
			JSON.stringify({
				pid: process.pid,
				at: Date.parse("2026-11-24T10:00:00.000Z"),
				session,
				args,
			}),
		);
		return tmp;
	};
	const Touched: string[] = [];
	const gateRun = (extra: NodeJS.ProcessEnv) => {
		const root = fixture({ commands: { test: declared.test } });
		return run(root, GATES.test, undefined, extra);
	};

	it("refuses the commit, naming the run and saying to commit again once it ends, and runs nothing", () => {
		const { code, out, ran } = gateRun({
			CLAUDE_CODE_SESSION_ID: Own,
			TMPDIR: queued(Own, Touched),
		});
		expect(code).toBe(3);
		expect(ran("test")).toBe(false);
		expect(out).toContain(
			`pre-commit: this session's own touched test run is still in flight — PID ${process.pid}, started 2026-11-24T10:00:00.000Z, \`npm run test\` — so this commit is refused before '${declared.test}' runs beside it (#5716).\n  Commit again once that run ends: its notification brings its verdict.\n`,
		);
	});

	it.each([
		[
			"another session's run",
			{ CLAUDE_CODE_SESSION_ID: Own },
			"sess-other",
			Touched,
		],
		["no session id", {}, Own, Touched],
		[
			"a named run of its own",
			{ CLAUDE_CODE_SESSION_ID: Own },
			Own,
			[...Touched, "a.test.ts"],
		],
	])("runs as today beside %s", (_name, env, session, argv) => {
		const { code, out, ran } = gateRun({
			...env,
			TMPDIR: queued(session, argv),
		});
		expect(out).not.toContain("in flight");
		expect(code).toBe(0);
		expect(ran("test")).toBe(true);
	});

	it("runs as today where the queue will not read, saying it could not check", () => {
		const tmp = scratch();
		fs.writeFileSync(path.join(tmp, "wfc-suite-queue"), "not a directory");
		const { code, out, ran } = gateRun({
			CLAUDE_CODE_SESSION_ID: Own,
			TMPDIR: tmp,
		});
		expect(out).toContain(
			"pre-commit: this session's test-run records would not read, so the commit goes ahead without checking for an in-flight touched run (#5716).\n",
		);
		expect(code).toBe(0);
		expect(ran("test")).toBe(true);
	});

	it.each(["batch", "tested"])(
		"leaves the lander's %s path untouched",
		(gates) => {
			const { code, out, ran } = gateRun({
				CLAUDE_CODE_SESSION_ID: Own,
				TMPDIR: queued(Own, Touched),
				wfc_gates: gates,
			});
			expect(out).not.toContain("in flight");
			expect(code).toBe(0);
			expect(ran("test")).toBe(false);
		},
	);
});

const PROVEN =
	'if [ -n "$WFC_VERDICT_PROBE" ]; then echo " FAIL  $1"; exit 1; fi; [ -n "$1" ] || touch "$RAN_DIR/RAN-test"';
const CANARY = "canary.test.ts";

function canaryFixture(body: string, canary: string | null) {
	const root = fixture({
		commands: { test: "run-tests", ...(canary ? { testCanary: canary } : {}) },
	});
	fs.writeFileSync(path.join(root, "bin/run-tests"), `#!/bin/sh\n${body}\n`, {
		mode: 0o755,
	});
	fs.writeFileSync(path.join(root, CANARY), "fails under the probe\n");
	return root;
}

it("stands the test gate down once the command's verdict probe passes, running nothing (#5294)", () => {
	const { code, out, ran } = run(canaryFixture(PROVEN, CANARY), GATES.test);
	expect(code).toBe(0);
	expect(ran("test")).toBe(false);
	expect(out).toContain("verdict probe: running");
	expect(out).toContain(
		"SKIP: commands.test is gated at push, where the lander runs the full suite — its verdict probe passed for this command, runner and canary\n",
	);
});

it("keeps the test gate where no canary is declared, saying so and where the contract is written", () => {
	const { code, out, ran } = run(canaryFixture(PROVEN, null), GATES.test);
	expect(code).toBe(0);
	expect(ran("test")).toBe(true);
	expect(out).toContain("no canary declared (`commands.testCanary`)");
	expect(out).toContain("docs/code-standards-base.md");
});

it("keeps the test gate on a failed probe, naming the clause the command broke", () => {
	const { code, out, ran } = run(
		canaryFixture('touch "$RAN_DIR/RAN-test"', CANARY),
		GATES.test,
	);
	expect(code).toBe(0);
	expect(ran("test")).toBe(true);
	expect(out).toContain("the verdict probe failed: it exits 0 on a red");
});

const MARKER_STUB =
	'#!/bin/sh\ntouch RAN-check_staged\ncase " $* " in *" --write "*) echo rewritten > app/x.ts ;; esac\n';

function biomeFixture(
	checkStaged: string,
	pkg: object = {},
	{ unclassified = false } = {},
): { root: string; run: () => ReturnType<typeof run> } {
	const root = fixture({ commands: { check_staged: checkStaged } });
	fs.mkdirSync(path.join(root, "scripts"));
	fs.writeFileSync(path.join(root, "bin/biome"), MARKER_STUB, { mode: 0o755 });
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify(pkg));
	const extra = unclassified ? { WFC_PLUGIN_ROOT: UNCLASSIFIED_ROOT } : {};
	return { root, run: () => run(root, GATES.check_staged, undefined, extra) };
}

const buildDeclaresBiome = (script: string) => ({
	scripts: { "check:staged": script },
	devDependencies: { "@biomejs/biome": "2.0.0" },
});

const MAPPED = `${BIOME_STAGED_COMMAND} --no-errors-on-unmatched`;

describe("the pre-commit check_staged gate on a biome check --staged command (#2775)", () => {
	it("refuses an npm run whose script maps, naming the mapped command, before the script runs", () => {
		const { run: commit } = biomeFixture(
			"npm run check:staged",
			buildDeclaresBiome("biome check --staged --no-errors-on-unmatched"),
		);
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain(
			'pre-commit: check_staged "npm run check:staged" (.claude/workflow-core.json) runs biome check --staged through package.json script "check:staged"',
		);
		expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
		expect(ran("check_staged")).toBe(false);
	});

	it.each([
		"yarn run biome check --staged --write",
		"bun run biome check --staged --write",
	])(
		"refuses %j, a run no script answers, before it runs (#3944)",
		(command) => {
			const { run: commit } = biomeFixture(command, {
				devDependencies: { "@biomejs/biome": "2.0.0" },
			});
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain("runs Biome through");
			expect(out).toContain(
				`Declare check_staged instead as '${BIOME_STAGED_COMMAND} <flags>'`,
			);
			expect(ran("check_staged")).toBe(false);
		},
	);

	it("refuses a write-flag script the same way, leaving its worktree file unwritten", () => {
		const { root, run: commit } = biomeFixture(
			"npm run check:staged",
			buildDeclaresBiome(
				"biome check --staged --write --no-errors-on-unmatched",
			),
		);
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain("auto-fix on commit dropped");
		expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
		expect(ran("check_staged")).toBe(false);
		expect(fs.readFileSync(path.join(root, "app/x.ts"), "utf8")).toBe(
			"export {};\n",
		);
	});

	it.each(["pnpm run", "npm rum", "npm urn", "npm ur"])(
		"refuses a %s whose script maps, as the npm run one (#3627)",
		(verb) => {
			const { run: commit } = biomeFixture(
				`${verb} check:staged`,
				buildDeclaresBiome("biome check --staged --no-errors-on-unmatched"),
			);
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
			expect(ran("check_staged")).toBe(false);
		},
	);

	it("refuses a declared check_staged that is itself biome check --staged", () => {
		const { run: commit } = biomeFixture(
			"biome check --staged --no-errors-on-unmatched",
			buildDeclaresBiome("unused"),
		);
		const { code, out, ran } = commit();
		expect(code).toBe(1);
		expect(out).toContain(`Declare check_staged instead as '${MAPPED}'.`);
		expect(ran("check_staged")).toBe(false);
	});

	describe("through npm's workspace selectors (#4041)", () => {
		const inWorkspace = (command: string, scripts: object) => {
			const fixtureRun = biomeFixture(command, {
				workspaces: ["web"],
				devDependencies: { "@biomejs/biome": "2.0.0" },
			});
			const web = path.join(fixtureRun.root, "web");
			fs.mkdirSync(web);
			fs.writeFileSync(
				path.join(web, "package.json"),
				JSON.stringify({ scripts }),
			);
			return fixtureRun;
		};

		it.each([
			"npm run cs -w web",
			"npm run cs --workspace=web",
			"npm -w web run cs",
			"npm --workspace web run cs",
			"npm run cs --workspaces",
			"npm run cs -ws",
			"npm run --workspaces cs",
		])("refuses %s before Biome runs", (command) => {
			const { run: commit } = inWorkspace(command, {
				cs: "biome check --staged --write",
			});
			const { code, out, ran } = commit();
			expect(code).toBe(1);
			expect(out).toContain("runs it in web");
			expect(out).toContain(`'${BIOME_STAGED_COMMAND} <flags>'`);
			expect(ran("check_staged")).toBe(false);
		});

		it("runs npm run lint -w web, whose script runs no Biome", () => {
			const { run: commit } = inWorkspace("npm run lint -w web", {
				lint: "touch ../RAN-check_staged",
			});
			const { code, ran } = commit();
			expect(code).toBe(0);
			expect(ran("check_staged")).toBe(true);
		});
	});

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
