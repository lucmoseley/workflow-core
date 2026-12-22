// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PROFILES } from "./lib/fault-profiles.js";
import {
	buildHookEnv,
	linkedCommit,
	plantSentinel,
	programs,
	quietPrograms,
	REPLAY_SENTINELS,
	type Result,
	rowOf,
	runAfterCommit,
	runPostCommit,
	STEPS,
	stubProgram,
} from "./lib/post-commit-testkit.ts";
import { commitOverSequencer } from "./lib/precommit-gate-testkit.ts";
import { GATES } from "./lib/precommit-gates.js";
import { CHECKERS_ENV } from "./lib/report-new-shared-faults-testkit.ts";
import { NOTICES } from "./lib/shared-fault-notices.js";
import {
	buildFail,
	copyIdentityRepoBeforeEach,
	REPO_ROOT,
	repo,
	temps,
} from "./lib/shared-fault-repo-testkit.ts";

describe("lib/shared-fault-notices.js's NOTICES", () => {
	const OwnGateBlock = new Set(["doc-map"]);
	const hook = fs.readFileSync(
		path.join(REPO_ROOT, ".husky", "pre-commit"),
		"utf8",
	);

	it("has a row for exactly the profiles lib/fault-profiles.js declares", () => {
		expect(Object.keys(NOTICES).sort()).toEqual(Object.keys(PROFILES).sort());
	});

	const cases = Object.entries(NOTICES).map(([profile, { script, gate }]) => {
		const name = path.basename(script);
		const row =
			GATES.find((g) => g.script === `scripts/${name}`) ??
			(OwnGateBlock.has(profile)
				? GATES.find((g) => g.id === profile)
				: undefined);
		const runs = row
			? [row.args.join(" ")]
			: hook
					.split("\n")
					.filter(
						(l) =>
							!l.trimStart().startsWith("#") && l.includes(`scripts/${name}`),
					);
		return { profile, gate, name, runs };
	});

	it.each(cases)(
		"$profile's gate is the flag the hook runs $name with",
		({ profile, gate, runs }) => {
			expect(runs.length).toBeGreaterThan(0);
			if (OwnGateBlock.has(profile)) {
				expect(gate).toBe("against");
				return;
			}
			const flags = new Set(
				runs.flatMap((l) => l.match(/--(against|index)\b/)?.[1] ?? []),
			);
			expect([...flags]).toEqual([gate]);
		},
	);
});

describe(".husky/post-commit's fault-notice step", () => {
	copyIdentityRepoBeforeEach();

	function commitOne() {
		fs.writeFileSync(path.join(repo.root, "a.txt"), "a");
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", "one");
	}

	const Notice: Result = { exit: 1, stdout: "a fault notice\n", stderr: "" };

	function runStep(cwd: string, answer: Result, env: NodeJS.ProcessEnv = {}) {
		const program = stubProgram("report-new-shared-faults.js", () => answer);
		const r = STEPS.newSharedFaultsRow(
			STEPS.buildRunIo({ cwd, env: buildHookEnv(env) }),
			programs,
		);
		expect(r.exit).toBe(0);
		return { ...r, program };
	}

	async function runRegistry(cwd: string) {
		quietPrograms();
		stubProgram("report-new-shared-faults.js", () => Notice);
		const start = rowOf("after-commit");
		const r = await runPostCommit({ cwd, env: buildHookEnv() }, [
			{
				...start,
				run: async (io) => {
					const after = await runAfterCommit({ cwd: io.cwd, env: io.env });
					return { exit: 0, stdout: after.stdout, stderr: after.stderr };
				},
			},
		]);
		expect(r.exit).toBe(0);
		return r;
	}

	it("prints what the program printed on stdout, run on this commit", () => {
		commitOne();

		const r = runStep(repo.root, Notice);

		expect(r.stdout).toBe("a fault notice\n");
		expect(r.program.mock.calls[0][0].args).toEqual([
			repo.git("rev-parse", "HEAD").toString().trim(),
		]);
	});

	it("says nothing where the program printed nothing", () => {
		commitOne();

		expect(
			runStep(repo.root, { exit: 0, stdout: "", stderr: "" }),
		).toMatchObject({ stdout: "", stderr: "" });
	});

	it("swallows a program that crashed rather than reported — no stack trace after a landed commit", () => {
		commitOne();

		const r = runStep(repo.root, {
			exit: 1,
			stdout: "",
			stderr:
				"Error: reporter exploded\n    at Object.<anonymous> (x.js:1:7)\n",
		});

		expect(r.stdout).toBe("");
		expect(r.stderr).toBe("");
	});

	it("names a program that throws in one line, never its stack, and the steps after it still run", async () => {
		commitOne();
		const quiet = quietPrograms();
		stubProgram("report-new-shared-faults.js", () => {
			throw new Error("reporter exploded");
		});

		const r = await runAfterCommit({ cwd: repo.root, env: buildHookEnv() });

		expect(r.exit).toBe(0);
		expect(r.stderr).toBe(
			"after-commit: the new-shared-faults step threw: reporter exploded\n",
		);
		expect(quiet.check).toHaveBeenCalledTimes(2);
	});

	it("prints the program's stderr on its exit 2, the could-not-answer code (lucmoseley/mantahostels#1750)", () => {
		commitOne();

		const r = runStep(repo.root, {
			exit: 2,
			stdout: "",
			stderr: "could not read the parent\n",
		});

		expect(r.stdout).toBe("could not read the parent\n");
	});

	it("hands the program none of the git redirects, the relative GIT_INDEX_FILE git exports into every hook among them", () => {
		commitOne();

		const { program } = runStep(repo.root, Notice, {
			GIT_DIR: ".git",
			GIT_WORK_TREE: ".",
		});

		const handed = program.mock.calls[0][0].env;
		for (const k of ["GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE"])
			expect(handed[k], k).toBeUndefined();
	});

	it.each(REPLAY_SENTINELS)(
		"stays quiet while %s is in the git dir, rather than attributing a replayed range one commit at a time",
		async (sentinel, kind) => {
			commitOne();
			plantSentinel(repo.root, sentinel, kind);

			expect((await runRegistry(repo.root)).stdout).not.toContain(
				"a fault notice",
			);
		},
	);

	it.each([
		["stays quiet mid revert sequence", true, false],
		["prints over a leftover sequencer (#3298)", false, true],
	])("%s", async (_name, live, prints) => {
		commitOne();
		commitOverSequencer(repo.root, live);

		const r = await runRegistry(repo.root);

		expect(r.stdout.includes("a fault notice\n")).toBe(prints);
	});

	it("prints where no replay is in progress", async () => {
		commitOne();

		expect((await runRegistry(repo.root)).stdout).toContain("a fault notice\n");
	});

	it("reads a linked worktree's commit from a clean environment, never the hook's index", () => {
		commitOne();
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "post-commit-linked-"));
		temps.push(dir);
		const { wt, env, redirects } = linkedCommit(repo.root, dir);
		expect(redirects.GIT_INDEX_FILE).toBeTruthy();
		const probe = path.join(dir, "git-probe-checker.js");
		fs.writeFileSync(
			probe,
			`const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = process.argv[process.argv.indexOf("--root") + 1];
const listed = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8" });
const known = new Set(listed.status === 0 ? listed.stdout.split("\\n") : []);
const docs = path.join(root, "docs");
const files = fs.existsSync(docs) ? fs.readdirSync(docs).map((f) => "docs/" + f) : [];
const findings = files.filter((f) => !known.has(f)).map((f) => (${buildFail.toString()})({ file: f }));
process.stdout.write(JSON.stringify({ findings }));
`,
		);

		const r = STEPS.newSharedFaultsRow(
			STEPS.buildRunIo({
				cwd: wt,
				env: {
					...env,
					CLAUDE_PROJECT_DIR: repo.root,
					[CHECKERS_ENV]: JSON.stringify({ "guard-registry": probe }),
				},
			}),
			programs,
		);

		expect(r.exit).toBe(0);
		expect(r.stdout, "the probe's git read no hook index").toContain(
			"docs/wt.md",
		);
	});
});
