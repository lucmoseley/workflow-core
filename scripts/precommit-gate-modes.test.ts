// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dataOrNull, readText } from "./lib/file-read.js";
import { withoutGitRedirects } from "./lib/git-local-env.js";
import {
	registerTempCleanup,
	stagedRepo,
} from "./lib/precommit-gate-harness.js";
import { ROOT } from "./lib/precommit-gate-testkit.ts";

const temps = registerTempCleanup();

const LIBS = [
	"scripts/lib/precommit-gate.sh",
	"scripts/lib/local-hook.sh",
	"scripts/lib/hook-root.sh",
	"scripts/lib/hook-bound.sh",
];

const buildLoggingStub = (name: string, args = true) =>
	`require("node:fs").appendFileSync(process.env.STUB_LOG, [${JSON.stringify(name)}, ...(${args} ? process.argv.slice(2) : [])].join(" ") + "\\n");\nif ((process.env.STUB_RED ?? "").split(",").includes(${JSON.stringify(name)})) { console.error(${JSON.stringify(`${name} fault`)}); process.exitCode = 1; }\n`;
const buildPrintingStub = (by: Record<string, string>, otherwise: number) =>
	`const out = ${JSON.stringify(by)}[process.argv[2] ?? ""];\nif (out === undefined) process.exit(${otherwise});\nprocess.stdout.write(out);\n`;

const STUBS: Record<string, string> = {
	"scripts/precommit-dispatch.js": buildLoggingStub("dispatch"),
	"scripts/lib/workflow-core-config.js": `if (process.argv[3] !== "check_staged") process.exit(1);\nprocess.stdout.write('node "$WFC_PLUGIN_ROOT"/scripts/biome-staged.js\\n');\n`,
	"scripts/biome-staged.js": buildLoggingStub("biome"),
	"scripts/lib/test-gate.js": `process.stdout.write("true\\n");\n`,
	"scripts/lib/commit-key.js": `process.stdout.write("no stamp named\\n");\nprocess.exit(1);\n`,
	"scripts/in-flight-runs.js": "",
	"scripts/lib/isolated-worktree.js": buildLoggingStub("test-gate"),
	"scripts/mutation-hold-gate.js": buildLoggingStub("mutation-hold"),
	"scripts/check-vendored-skills.js": buildLoggingStub("staged-copy", false),
	"scripts/lib/formatters.js": buildPrintingStub(
		{ "lint-missing": "lint:skip\n", "skip-flags": "flags:\n" },
		2,
	),
	"scripts/check-swallowed-errors.js": buildLoggingStub("swallowed"),
	"scripts/check-format-staged.js": buildLoggingStub("format"),
};

function hookIn(local: string | null, red: string[] = []) {
	const { root, git } = stagedRepo(
		"gate-modes-",
		temps,
		{},
		{ "skills-lock.json": "{}\n", "a.py": "x = 1\n" },
	);
	git("symbolic-ref", "HEAD", "refs/heads/main");
	const core = path.join(root, ".git", "stub-core");
	for (const rel of LIBS) {
		fs.mkdirSync(path.dirname(path.join(core, rel)), { recursive: true });
		fs.copyFileSync(path.join(ROOT, rel), path.join(core, rel));
	}
	for (const [rel, body] of Object.entries(STUBS)) {
		fs.mkdirSync(path.dirname(path.join(core, rel)), { recursive: true });
		fs.writeFileSync(path.join(core, rel), body);
	}
	const log = path.join(root, ".git", "ran.log");
	const gitleaks = path.join(core, "gitleaks");
	fs.writeFileSync(gitleaks, `#!/bin/sh\necho gitleaks >>"$STUB_LOG"\n`, {
		mode: 0o755,
	});
	if (local !== null) {
		fs.mkdirSync(path.join(root, ".husky"), { recursive: true });
		fs.writeFileSync(path.join(root, ".husky", "pre-commit.local"), local);
	}
	const stamp = path.join(root, ".git", "wfc-precommit-stamp");
	return (...args: string[]) => {
		fs.rmSync(log, { force: true });
		fs.rmSync(stamp, { force: true });
		const r = spawnSync(
			"sh",
			[path.join(ROOT, ".husky", "pre-commit"), ...args],
			{
				cwd: root,
				encoding: "utf8",
				env: {
					...withoutGitRedirects(process.env),
					WFC_PLUGIN_ROOT: core,
					WFC_GITLEAKS: gitleaks,
					WFC_RUFF: "no-such-ruff-on-path",
					STUB_LOG: log,
					STUB_RED: red.join(","),
				},
			},
		);
		return {
			code: r.status,
			err: r.stderr,
			ran: dataOrNull(readText(log))?.trim().split("\n") ?? [],
			stamped: fs.existsSync(stamp),
		};
	};
}

const LOCAL = 'echo local >>"$STUB_LOG"\n';

describe("the pre-commit hook's modes (#8106)", () => {
	it("runs the per-commit set alone with no argument, as git and commit-paths call it: no content gate and no .local", () => {
		const r = hookIn(LOCAL)();
		expect(r.code, r.err).toBe(0);
		expect(r.ran).toEqual([
			"dispatch",
			"gitleaks",
			"test-gate run --gate true",
			"mutation-hold",
		]);
		expect(r.stamped).toBe(true);
	});

	it("runs every content gate and then .local on --gates=range, and no test gate, mutation hold, gitleaks or tree stamp", () => {
		const r = hookIn(LOCAL)("--gates=range");
		expect(r.code, r.err).toBe(0);
		expect(r.ran).toEqual([
			"dispatch --gates=range",
			"biome",
			"staged-copy",
			"swallowed",
			"format",
			"local",
		]);
		expect(r.stamped).toBe(false);
	});

	it("runs both halves on --gates=all, as the lander asks", () => {
		const r = hookIn(LOCAL)("--gates=all");
		expect(r.code, r.err).toBe(0);
		expect(r.ran.map((l) => l.split(" ")[0])).toEqual([
			"dispatch",
			"biome",
			"gitleaks",
			"staged-copy",
			"swallowed",
			"format",
			"test-gate",
			"mutation-hold",
			"local",
		]);
		expect(r.stamped).toBe(true);
	});

	it("reports every refusing gate and .local in one range run, leaving no stamp", () => {
		const local = `${LOCAL}echo "local fault" >&2\nexit 3\n`;
		const r = hookIn(local, ["dispatch", "biome", "staged-copy", "format"])(
			"--gates=range",
		);
		expect(r.code).toBe(1);
		for (const id of ["dispatch", "biome", "staged-copy", "format", "local"])
			expect(r.err).toContain(`${id} fault`);
		expect(r.ran.map((l) => l.split(" ")[0])).toEqual([
			"dispatch",
			"biome",
			"staged-copy",
			"swallowed",
			"format",
			"local",
		]);
		expect(r.stamped).toBe(false);
	});

	it.each([
		{ refuser: "a core gate", red: ["dispatch"] },
		{ refuser: ".local", red: [] },
	])(
		"refuses a range run $refuser refuses, though .local sets an exit trap of its own",
		({ red }) => {
			const local = `trap : EXIT\n${red.length > 0 ? "" : "gate_refuse 1\n"}`;
			const r = hookIn(local, red)("--gates=range");
			expect(r.code).toBe(1);
			expect(r.stamped).toBe(false);
		},
	);

	it("starts neither the test gate nor the mutation hold after a refusal, naming each as not run", () => {
		const r = hookIn(LOCAL, ["dispatch"])("--gates=all");
		expect(r.code).toBe(1);
		expect(r.err).toContain("pre-commit: not run: 'true'");
		expect(r.err).toContain("pre-commit: not run: the mutation hold");
		expect(r.ran.map((l) => l.split(" ")[0])).not.toContain("test-gate");
		expect(r.ran).not.toContain("mutation-hold");
		expect(r.ran).toContain("local");
		expect(r.stamped).toBe(false);
	});

	it("refuses the range run on a .local naming a script the repo lacks, and passes a commit by it", () => {
		const run = hookIn("node scripts/no-such-local-gate.js\n");
		const range = run("--gates=range");
		expect(range.code).toBe(1);
		expect(range.err).toContain("scripts/no-such-local-gate.js");
		expect(run().code).toBe(0);
	});
});
