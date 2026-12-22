// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { mkScratchDir } from "./git-fixture.ts";
import { runInTree } from "./isolated-worktree.js";
import { objectOrThrow, stringMembers } from "./json-shape.mts";
import { keptSpawn } from "./kept-spawn.js";
import { writeIn } from "./repo-tree-testkit.ts";
import { buildGithead, copyMerge } from "./touched-tests-merge-testkit.ts";
import {
	buildRepo,
	dirs,
	git,
	MERGE_PARENTS_ENV,
} from "./touched-tests-testkit.ts";

const require = createRequire(import.meta.url);

const QUEUE_RUN = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
	"queue-run.js",
);

describe("a merge's own content under `head` (#5334)", () => {
	const unmerged = () => {
		const env = { ...process.env };
		for (const k of Object.keys(env))
			if (k.startsWith("GITHEAD_") || k === MERGE_PARENTS_ENV) delete env[k];
		return env;
	};

	describe("selected in the gate's throwaway worktree, not the committing checkout", () => {
		const probeDir = mkScratchDir("touched-probe-");
		const probe = path.join(probeDir, "probe.js");
		fs.writeFileSync(
			probe,
			`const { selectTouched } = require(${JSON.stringify(require.resolve("./touched-tests.js"))});
const r = selectTouched(process.cwd(), { from: "head", loadEdges: () => ({}), renderEdges: () => ({}) });
process.stdout.write(JSON.stringify({ cwd: process.cwd(), changed: r.changed }));
`,
		);
		afterAll(() => fs.rmSync(probeDir, { recursive: true, force: true }));
		const gateRun = (dir: string, extra: NodeJS.ProcessEnv = {}) => {
			const r = runInTree(dir, git(dir, "write-tree"), `node ${probe}`, {
				env: { ...unmerged(), ...extra },
			});
			if (r.error !== null) throw new Error(r.error);
			expect(r.status).toBe(0);
			const out = objectOrThrow(JSON.parse(r.output), "the probe's output", {
				cwd: "string",
			});
			expect(out.cwd).not.toBe(dir);
			return stringMembers(out.changed);
		};

		it("takes the parents from MERGE_HEAD on a resolution commit", () => {
			expect(gateRun(copyMerge("conflicted").dir)).toEqual(["lib/setup.js"]);
		});

		it("takes the parents from GITHEAD_<sha> on pre-merge-commit's route", () => {
			const premerge = copyMerge("premerge");
			expect(gateRun(premerge.dir, buildGithead(premerge))).toEqual([
				"lib/a.js",
			]);
		});

		it("keeps merge parents already handed to it over its checkout's own", () => {
			const premerge = copyMerge("premerge");
			expect(
				gateRun(premerge.dir, { [MERGE_PARENTS_ENV]: premerge.main }),
			).toEqual(["lib/a.js"]);
		});

		it("selects the changes over HEAD on an ordinary commit", () => {
			const dir = buildRepo();
			writeIn(dir, "doc.md", "# staged\n");
			git(dir, "add", "doc.md");
			expect(gateRun(dir)).toEqual(["doc.md"]);
		});
	});

	it("hands the checkout's merge parents to an overlay a gate run in place moves into", () => {
		const probeDir = mkScratchDir("touched-probe-");
		dirs.push(probeDir);
		const probe = path.join(probeDir, "overlay-probe.js");
		fs.writeFileSync(
			probe,
			`const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { selectTouched } = require(${JSON.stringify(require.resolve("./touched-tests.js"))});
const overlay = process.argv[2];
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).split("\\n").filter(Boolean);
git("worktree", "add", "-q", "--detach", overlay, "HEAD");
for (const f of git("diff", "--name-only", "--diff-filter=d", "HEAD"))
	fs.copyFileSync(f, path.join(overlay, f));
for (const f of git("diff", "--name-only", "--diff-filter=D", "HEAD"))
	fs.rmSync(path.join(overlay, f));
for (const f of git("ls-files", "--others", "--exclude-standard")) {
	fs.mkdirSync(path.dirname(path.join(overlay, f)), { recursive: true });
	fs.copyFileSync(f, path.join(overlay, f));
}
const r = selectTouched(overlay, { from: "head", loadEdges: () => ({}), renderEdges: () => ({}) });
process.stdout.write(JSON.stringify(r.changed));
`,
		);
		const { dir } = copyMerge("conflicted");
		const overlay = mkScratchDir("touched-overlay-");
		dirs.push(overlay);
		const tmp = mkScratchDir("touched-tmp-");
		dirs.push(tmp);
		const env = { ...unmerged(), CLAUDE_PROJECT_DIR: dir, TMPDIR: tmp };
		const r = keptSpawn("fd").spawnSync(
			process.execPath,
			[
				QUEUE_RUN,
				"--gate",
				"--tree",
				"4b825dc642cb6eb9a060e54bf8d69288fbee4904",
				"--",
				`node ${probe} ${overlay}`,
			],
			{ cwd: dir, env, encoding: "utf8" },
		);
		expect(r.status, r.stderr).toBe(0);
		expect(JSON.parse(r.stdout.trim().split("\n").at(-1) ?? "")).toEqual([
			"lib/setup.js",
		]);
	});
});
