// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TYPECHECK_ROW } from "./after-commit-notice-host.mts";
import { writeConfig } from "./after-commit-testkit.ts";
import { hookEnv, runAfterCommit } from "./post-commit-testkit.ts";
import {
	buildTempRepo,
	registerTempCleanup,
} from "./precommit-gate-harness.js";
import { SUITE_NOT_RUN_EXIT } from "./suite-output.js";
import { seedStoreOf, seedTree, storeTree } from "./tsc-seed.mts";
import { capKillWhy, tscLaunch } from "./tsc-slot.js";

const temps = registerTempCleanup();
const INFOS = ["tsconfig.tsbuildinfo", "sub/tsconfig.tsbuildinfo"];
const VERSION = "7.0.2";
// guess, #6387: past the file clock's coarse lag behind Date.now(), as a real tsc writes seconds after its start
const RUN_LEAD_MS = 1000;
// guess, #6387: the same lag, kept between a row's start and its stub's write
const STUB_LEAD_S = 0.1;
// guess, #6387: above any pid the kernel hands out
const DEAD_PID = 999_999_999;
const TYPECHECK = ["sh", "-c", "tsc --noEmit && tsc -p sub --noEmit"];

function buildRepo() {
	const repo = buildTempRepo("tsc-seed-", temps);
	temps.push(`${repo.root}-trees`);
	fs.mkdirSync(path.join(repo.root, "sub"));
	for (const name of ["tsconfig.json", "sub/tsconfig.json"])
		fs.writeFileSync(path.join(repo.root, name), "{}");
	const commit = (file: string, text: string) => {
		fs.writeFileSync(path.join(repo.root, file), text);
		repo.git("add", "-A");
		repo.git("commit", "-q", "-m", file);
		return repo.git("rev-parse", "HEAD").toString().trim();
	};
	const where = { cwd: repo.root, env: hookEnv() };
	const store = seedStoreOf(where);
	if (store === null) throw new Error("no git dir");
	return { ...repo, commit, where, store };
}

type Repo = ReturnType<typeof buildRepo>;

let trees = 0;
function treeAt(repo: Repo, sha: string): string {
	trees += 1;
	const dir = path.join(`${repo.root}-trees`, String(trees));
	repo.git("worktree", "add", "-q", "--detach", dir, sha);
	const pkg = path.join(dir, "node_modules", "typescript");
	fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
	fs.writeFileSync(
		path.join(pkg, "package.json"),
		JSON.stringify({ version: VERSION }),
	);
	fs.writeFileSync(path.join(pkg, "bin", "tsc"), "");
	fs.mkdirSync(path.join(dir, "node_modules", ".bin"));
	fs.symlinkSync(
		"../typescript/bin/tsc",
		path.join(dir, "node_modules", ".bin", "tsc"),
	);
	return dir;
}

const writeInfos = (tree: string) => {
	for (const rel of INFOS)
		fs.writeFileSync(path.join(tree, rel), `{"version":"${VERSION}"}`);
};

function storeRun(repo: Repo, sha: string): void {
	const tree = treeAt(repo, sha);
	const since = Date.now() - RUN_LEAD_MS;
	writeInfos(tree);
	expect(
		storeTree(repo.store, { commit: sha, tree, since, env: repo.where.env }),
	).toBeNull();
}

const warm = (tree: string) =>
	tscLaunch(tree, TYPECHECK, { scoped: true }).warm;

describe("seeding the after-commit type-check from the parent's run (#6387)", () => {
	it("seeds a commit whose first parent has the stored entry, which reads warm", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		storeRun(repo, one);
		const two = repo.commit("a.ts", "2\n");
		const tree = treeAt(repo, two);
		expect(warm(tree)).toBe(false);

		expect(
			seedTree(repo.store, repo.where, { commit: two, tree }).outcome,
		).toBe("seeded");
		expect(warm(tree)).toBe(true);
	});

	it("copies the stored build info, never links it", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		storeRun(repo, one);
		const two = repo.commit("a.ts", "2\n");
		const tree = treeAt(repo, two);
		seedTree(repo.store, repo.where, { commit: two, tree });

		for (const rel of INFOS) {
			const seeded = path.join(tree, rel);
			const kept = path.join(repo.store, "files", rel);
			expect(fs.lstatSync(seeded).isFile()).toBe(true);
			expect(fs.statSync(seeded).ino).not.toBe(fs.statSync(kept).ino);
			fs.writeFileSync(seeded, "overwritten");
			expect(fs.readFileSync(kept, "utf8")).toContain(VERSION);
		}
	});

	it("leaves a worktree's first commit cold", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		const tree = treeAt(repo, one);
		expect(
			seedTree(repo.store, repo.where, { commit: one, tree }).outcome,
		).toBe("no entry");
		expect(fs.existsSync(path.join(tree, INFOS[0] ?? ""))).toBe(false);
	});

	it("leaves a commit whose parent's run stored nothing cold, as when it was superseded", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		storeRun(repo, one);
		repo.commit("a.ts", "2\n");
		const three = repo.commit("a.ts", "3\n");
		const tree = treeAt(repo, three);
		expect(
			seedTree(repo.store, repo.where, { commit: three, tree }).outcome,
		).toBe("not the parent");
		expect(warm(tree)).toBe(false);
	});

	it.each(["tsconfig.json", "sub/tsconfig.json"])(
		"leaves a commit that touches %s cold",
		(config) => {
			const repo = buildRepo();
			const one = repo.commit("a.ts", "1\n");
			storeRun(repo, one);
			const two = repo.commit(config, '{"compilerOptions":{}}');
			const tree = treeAt(repo, two);
			expect(
				seedTree(repo.store, repo.where, { commit: two, tree }).outcome,
			).toBe("tsconfig changed");
			expect(warm(tree)).toBe(false);
		},
	);

	it("leaves a seed that cannot be copied whole cold, with the fault named", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		storeRun(repo, one);
		const two = repo.commit("a.ts", "2\n");
		const tree = treeAt(repo, two);
		fs.writeFileSync(path.join(tree, INFOS[1] ?? ""), "already here");

		const seeded = seedTree(repo.store, repo.where, { commit: two, tree });
		expect(seeded).toMatchObject({ outcome: "copy failed" });
		expect(seeded).toHaveProperty("fault", expect.stringContaining("EEXIST"));
		expect(fs.existsSync(path.join(tree, INFOS[0] ?? ""))).toBe(false);
	});

	it("names the fault where the store cannot be written", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		const tree = treeAt(repo, one);
		writeInfos(tree);
		const store = path.join(repo.root, "a.ts", "seed");
		expect(
			storeTree(store, {
				commit: one,
				tree,
				since: Date.now() - RUN_LEAD_MS,
				env: repo.where.env,
			}),
		).toContain("ENOTDIR");
	});

	it("stores every build info a green run leaves, rewritten or not, and clears a dead run's half-made store", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		const tree = treeAt(repo, one);
		writeInfos(tree);
		const leftover = `${repo.store}.${DEAD_PID}`;
		fs.mkdirSync(leftover, { recursive: true });
		expect(
			storeTree(repo.store, { commit: one, tree, env: repo.where.env }),
		).toBeNull();
		expect(
			JSON.parse(
				fs.readFileSync(path.join(repo.store, "manifest.json"), "utf8"),
			).files.sort(),
		).toEqual([...INFOS].sort());
		expect(fs.existsSync(leftover)).toBe(false);
	});

	it("stores only the build info the run wrote, so a stale seed is not passed on", () => {
		const repo = buildRepo();
		const one = repo.commit("a.ts", "1\n");
		const tree = treeAt(repo, one);
		writeInfos(tree);
		const since = Date.now() + RUN_LEAD_MS;
		expect(
			storeTree(repo.store, { commit: one, tree, since, env: repo.where.env }),
		).toBeNull();
		expect(fs.existsSync(repo.store)).toBe(false);
	});
});

function mergeSide(repo: Repo, branch: string, files: string[]): string {
	repo.git("checkout", "-q", "-b", branch);
	for (const file of files) {
		fs.mkdirSync(path.dirname(path.join(repo.root, file)), { recursive: true });
		fs.writeFileSync(path.join(repo.root, file), `${branch}\n`);
	}
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", branch);
	repo.git("checkout", "-q", "-");
	repo.git("merge", "-q", "--no-ff", "--no-edit", branch);
	return repo.git("rev-parse", "HEAD").toString().trim();
}

const typedFiles = (n: number, dir = "side") =>
	Array.from({ length: n }, (_, i) => `${dir}/f${i}.ts`);

describe("seeding across a merge from main (#6916)", () => {
	function afterMerges(sides: string[][], tsconfig = "{}") {
		const repo = buildRepo();
		fs.writeFileSync(path.join(repo.root, "tsconfig.json"), tsconfig);
		const ours = repo.commit("a.ts", "1\n");
		storeRun(repo, ours);
		const merges = sides.map((files, i) => mergeSide(repo, `side${i}`, files));
		const after = repo.commit("a.ts", "2\n");
		const seed = (sha: string) => {
			const tree = treeAt(repo, sha);
			return {
				outcome: seedTree(repo.store, repo.where, { commit: sha, tree })
					.outcome,
				warm: warm(tree),
			};
		};
		return { merges, after, seed };
	}

	it("seeds the commit after a merge whose first parent is the stored commit, which reads warm", () => {
		const { after, seed } = afterMerges([typedFiles(3)]);
		expect(seed(after)).toEqual({ outcome: "seeded", warm: true });
	});

	it("seeds a merge commit whose first parent is the stored commit", () => {
		const { merges, seed } = afterMerges([typedFiles(3)]);
		expect(seed(merges[0] ?? "").outcome).toBe("seeded");
	});

	it.each([
		[2, "seeded"],
		[3, "seeded"],
		[4, "past the merge walk"],
	])("after %i merges in a row, reads %s", (n, outcome) => {
		const { after, seed } = afterMerges(
			Array.from({ length: n }, (_, i) => typedFiles(1, `m${i}`)),
		);
		expect(seed(after).outcome).toBe(outcome);
	});

	it("leaves a plain commit of 36 typed files after the stored one cold", () => {
		const repo = buildRepo();
		const ours = repo.commit("a.ts", "1\n");
		storeRun(repo, ours);
		fs.mkdirSync(path.join(repo.root, "side"));
		for (const file of typedFiles(35))
			fs.writeFileSync(path.join(repo.root, file), "1\n");
		const two = repo.commit("a.ts", "2\n");
		const tree = treeAt(repo, two);
		expect(
			seedTree(repo.store, repo.where, { commit: two, tree }).outcome,
		).toBe("too many typed files");
	});

	it("counts no file outside tsconfig.json's include", () => {
		const { after, seed } = afterMerges(
			[typedFiles(40, "out")],
			JSON.stringify({ include: ["*.ts"] }),
		);
		expect(seed(after).outcome).toBe("seeded");
	});

	it("seeds at 35 typed files, counting no file tsc does not type", () => {
		const { after, seed } = afterMerges([
			[...typedFiles(34), "side/notes.md", "side/data.json"],
		]);
		expect(seed(after).outcome).toBe("seeded");
	});

	it("leaves the commit after a merge whose diff from the stored commit holds 36 typed files cold", () => {
		const { after, seed } = afterMerges([typedFiles(35)]);
		expect(seed(after)).toEqual({
			outcome: "too many typed files",
			warm: false,
		});
	});

	it("leaves the commit after a merge that brings a tsconfig change cold", () => {
		const { after, seed } = afterMerges([["sub/tsconfig.json"]]);
		expect(seed(after)).toEqual({ outcome: "tsconfig changed", warm: false });
	});
});

describe("the after-commit type-check row's seed store (#6387)", () => {
	const writeInfo = `sleep ${STUB_LEAD_S}; printf '{"version":"${VERSION}"}' > tsconfig.tsbuildinfo`;

	function rowRepo(typecheck: string) {
		const repo = buildRepo();
		writeConfig(repo.root, JSON.stringify({ commands: { typecheck } }));
		const sha = repo.commit("a.js", "1\n");
		const tree = treeAt(repo, sha);
		const run = () =>
			runAfterCommit(repo.where, [TYPECHECK_ROW], tree).then(() => tree);
		return { repo, sha, tree, run };
	}

	const stored = (repo: Repo) =>
		fs.existsSync(path.join(repo.store, "manifest.json"));

	it.each([
		["green", `${writeInfo}`],
		["red", `${writeInfo}; exit 1`],
	])("stores a run that ends %s on a tsc exit", async (_, typecheck) => {
		const { repo, sha, run } = rowRepo(typecheck);
		await run();
		expect(stored(repo)).toBe(true);
		expect(
			JSON.parse(
				fs.readFileSync(path.join(repo.store, "manifest.json"), "utf8"),
			),
		).toEqual({ commit: sha, files: ["tsconfig.tsbuildinfo"] });
	});

	it.each([
		["a stopped run", `${writeInfo}; kill -TERM $$`],
		[
			"a cap-killed run",
			`${writeInfo}; echo "queue-run.js: ${capKillWhy(1750, 2050)}."`,
		],
		["a run refused before it ran", `${writeInfo}; exit ${SUITE_NOT_RUN_EXIT}`],
	])("stores nothing for %s", async (_, typecheck) => {
		const { repo, run } = rowRepo(typecheck);
		await run();
		expect(stored(repo)).toBe(false);
	});

	it("prints a store it could not keep in the row's report", async () => {
		const { repo, tree } = rowRepo(writeInfo);
		const gitDir = path.dirname(repo.store);
		fs.chmodSync(gitDir, 0o555);
		const r = await runAfterCommit(repo.where, [TYPECHECK_ROW], tree).finally(
			() => fs.chmodSync(gitDir, 0o755),
		);
		expect(r.stderr).toContain(
			"this type-check's build info could not be kept",
		);
	});

	it("seeds the next commit's run from the stored entry", async () => {
		const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-seed-log-"));
		temps.push(logDir);
		const log = path.join(logDir, "log");
		const { repo, run } = rowRepo(
			`if [ -e tsconfig.tsbuildinfo ]; then echo seeded >> ${log}; else echo cold >> ${log}; fi; ${writeInfo}`,
		);
		await run();
		repo.commit("a.js", "2\n");
		const tree = treeAt(repo, "HEAD");
		await runAfterCommit(repo.where, [TYPECHECK_ROW], tree);
		expect(fs.readFileSync(log, "utf8")).toBe("cold\nseeded\n");
	});
});
