// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { TYPECHECK_ROW } from "./after-commit-notice-host.mts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { withoutGitRedirects } from "./git-local-env.js";
import { buildHookEnv, runAfterCommit } from "./post-commit-testkit.ts";
import { gitIn, registerTempCleanup } from "./precommit-gate-harness.js";
import { signalStatus } from "./signal-status.js";
import { SUITE_NOT_RUN_EXIT } from "./suite-output.js";
import { seedStoreOf, seedTree, storeTree } from "./tsc-seed.mts";
import { buildInfosCurrent, capKillWhy, tscLaunch } from "./tsc-slot.js";
import { CONFIG_PATH } from "./workflow-core-config.js";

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

const writeInfos = (tree: string) => {
	for (const rel of INFOS)
		fs.writeFileSync(path.join(tree, rel), `{"version":"${VERSION}"}`);
};

type Step = { commit: Record<string, string> } | { merge: string[] };

const buildEdit = (n: number): Step => ({ commit: { "a.ts": `${n}\n` } });
const buildMerge = (files: string[]): Step => ({ merge: files });
const typedFiles = (n: number, dir = "side") =>
	Array.from({ length: n }, (_, i) => `${dir}/f${i}.ts`);
const mergesInARow = (n: number) =>
	Array.from({ length: n }, (_, i) => buildMerge(typedFiles(1, `m${i}`)));
const TOUCHED_CONFIG = '{"compilerOptions":{}}';

const BRANCHES: Record<string, Step[]> = {
	edit: [buildEdit(2)],
	"edit-twice": [buildEdit(2), buildEdit(3)],
	"tsconfig.json": [{ commit: { "tsconfig.json": TOUCHED_CONFIG } }],
	"sub/tsconfig.json": [{ commit: { "sub/tsconfig.json": TOUCHED_CONFIG } }],
	merge: [buildMerge(typedFiles(3)), buildEdit(2)],
	"merges-2": [...mergesInARow(2), buildEdit(2)],
	"merges-3": [...mergesInARow(3), buildEdit(2)],
	"merges-4": [...mergesInARow(4), buildEdit(2)],
	"plain-36": [
		{
			commit: {
				...Object.fromEntries(typedFiles(35).map((f) => [f, "1\n"])),
				"a.ts": "2\n",
			},
		},
	],
	"merge-35-untyped": [
		buildMerge([...typedFiles(34), "side/notes.md", "side/data.json"]),
		buildEdit(2),
	],
	"merge-36": [buildMerge(typedFiles(35)), buildEdit(2)],
	"merge-sub-config": [buildMerge(["sub/tsconfig.json"]), buildEdit(2)],
	"merge-out-40": [buildMerge(typedFiles(40, "out")), buildEdit(2)],
};

interface Shape {
	tsconfig?: string;
	typecheck?: string;
	stored?: boolean;
	branches?: string[];
}

type Git = ReturnType<typeof gitIn>;

function whereIn(cwd: string) {
	const where = { cwd, env: buildHookEnv() };
	const store = seedStoreOf(where);
	if (store === null) throw new Error("no git dir");
	return { where, store };
}

function storeHead(dir: string, git: Git): void {
	const { where, store } = whereIn(dir);
	const since = Date.now() - RUN_LEAD_MS;
	writeInfos(dir);
	const commit = git("rev-parse", "HEAD").toString().trim();
	const fault = storeTree(store, { commit, tree: dir, since, env: where.env });
	if (fault !== null) throw new Error(fault);
	for (const rel of INFOS) fs.rmSync(path.join(dir, rel));
}

const dataOf = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;

class ImportStream {
	private text = "";
	private marks = 0;

	commit(
		ref: string,
		files: Record<string, string>,
		parents: number[] = [],
	): number {
		const [from, ...merged] = parents;
		const mark = ++this.marks;
		this.text += `commit refs/heads/${ref}\nmark :${mark}\ncommitter t <t@t> 0 +0000\n${dataOf(ref)}`;
		if (from !== undefined) this.text += `from :${from}\n`;
		for (const parent of merged) this.text += `merge :${parent}\n`;
		for (const [rel, body] of Object.entries(files))
			this.text += `M 100644 inline ${rel}\n${dataOf(body)}`;
		this.text += "\n";
		return mark;
	}

	tag(name: string, mark: number): void {
		this.text += `reset refs/tags/${name}\nfrom :${mark}\n\n`;
	}

	write(dir: string): void {
		execFileSync("git", ["fast-import", "--quiet"], {
			cwd: dir,
			input: this.text,
			env: withoutGitRedirects(process.env),
		});
	}
}

function growBranch(stream: ImportStream, name: string, s0: number): void {
	let head = s0;
	for (const [i, step] of (BRANCHES[name] ?? []).entries()) {
		const tag = `${name}.${i + 1}`;
		if ("merge" in step) {
			const sideFiles = Object.fromEntries(
				step.merge.map((f) => [f, `${tag}\n`]),
			);
			const side = stream.commit(`${tag}-side`, sideFiles, [head]);
			head = stream.commit(name, sideFiles, [head, side]);
		} else head = stream.commit(name, step.commit, [head]);
		stream.tag(tag, head);
	}
}

const configOf = (typecheck: string | undefined) =>
	typecheck === undefined
		? {}
		: { [CONFIG_PATH]: JSON.stringify({ commands: { typecheck } }) };

const buildShape = (shape: Shape) => (dir: string) => {
	identityRepoTemplate(dir);
	const git = gitIn(dir);
	const stream = new ImportStream();
	const s0 = stream.commit("main", {
		"tsconfig.json": shape.tsconfig ?? "{}",
		"sub/tsconfig.json": "{}",
		...configOf(shape.typecheck),
		"a.ts": "1\n",
	});
	stream.tag("s0", s0);
	for (const name of shape.branches ?? []) growBranch(stream, name, s0);
	stream.write(dir);
	git("reset", "-q", "--hard");
	if (shape.stored) storeHead(dir, git);
};

const ROW_COMMAND = ". ./row.sh";

const SHAPES = {
	cold: buildShape({}),
	stored: buildShape({
		stored: true,
		branches: Object.keys(BRANCHES).filter((name) => name !== "merge-out-40"),
	}),
	include: buildShape({
		stored: true,
		tsconfig: JSON.stringify({ include: ["*.ts"] }),
		branches: ["merge-out-40"],
	}),
	row: buildShape({ typecheck: ROW_COMMAND, branches: ["edit"] }),
};

type ShapeName = keyof typeof SHAPES;

const shapes = defineTemplate(SHAPES);

let root = "";
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-seed-"));
	temps.push(root, `${root}-trees`);
});

function repoOf(shape: ShapeName) {
	shapes.instantiate(root, shape);
	const git = gitIn(root);
	const sha = (rev: string) => git("rev-parse", rev).toString().trim();
	return { root, git, sha, ...whereIn(root) };
}

type Repo = ReturnType<typeof repoOf>;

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

const warm = (tree: string) =>
	tscLaunch(tree, TYPECHECK, { scoped: true }).warm;

describe("seeding the after-commit type-check from the parent's run (#6387)", () => {
	it("seeds a commit whose first parent has the stored entry, which reads warm", () => {
		const repo = repoOf("stored");
		const two = repo.sha("edit.1");
		const tree = treeAt(repo, two);
		expect(warm(tree)).toBe(false);

		expect(
			seedTree(repo.store, repo.where, { commit: two, tree }).outcome,
		).toBe("seeded");
		expect(warm(tree)).toBe(true);
	});

	it("names the build infos it seeded, which read current, and none before it seeds (#7499)", () => {
		const repo = repoOf("stored");
		const two = repo.sha("edit.1");
		const tree = treeAt(repo, two);
		const infos = INFOS.map((rel) => path.join(tree, rel));
		expect(buildInfosCurrent(tree, infos)).toBe(false);

		const seeded = seedTree(repo.store, repo.where, { commit: two, tree });
		expect(seeded.outcome === "seeded" && [...seeded.files].sort()).toEqual(
			[...INFOS].sort(),
		);
		expect(buildInfosCurrent(tree, infos)).toBe(true);
	});

	it("copies the stored build info, never links it", () => {
		const repo = repoOf("stored");
		const two = repo.sha("edit.1");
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
		const repo = repoOf("cold");
		const one = repo.sha("s0");
		const tree = treeAt(repo, one);
		expect(
			seedTree(repo.store, repo.where, { commit: one, tree }).outcome,
		).toBe("no entry");
		expect(fs.existsSync(path.join(tree, INFOS[0] ?? ""))).toBe(false);
	});

	it("leaves a commit whose parent's run stored nothing cold, as when it was superseded", () => {
		const repo = repoOf("stored");
		const three = repo.sha("edit-twice.2");
		const tree = treeAt(repo, three);
		expect(
			seedTree(repo.store, repo.where, { commit: three, tree }).outcome,
		).toBe("not the parent");
		expect(warm(tree)).toBe(false);
	});

	it.each(["tsconfig.json", "sub/tsconfig.json"])(
		"leaves a commit that touches %s cold",
		(config) => {
			const repo = repoOf("stored");
			const two = repo.sha(`${config}.1`);
			const tree = treeAt(repo, two);
			expect(
				seedTree(repo.store, repo.where, { commit: two, tree }).outcome,
			).toBe("tsconfig changed");
			expect(warm(tree)).toBe(false);
		},
	);

	it("leaves a seed that cannot be copied whole cold, with the fault named", () => {
		const repo = repoOf("stored");
		const two = repo.sha("edit.1");
		const tree = treeAt(repo, two);
		fs.writeFileSync(path.join(tree, INFOS[1] ?? ""), "already here");

		const seeded = seedTree(repo.store, repo.where, { commit: two, tree });
		expect(seeded).toMatchObject({ outcome: "copy failed" });
		expect(seeded).toHaveProperty("fault", expect.stringContaining("EEXIST"));
		expect(fs.existsSync(path.join(tree, INFOS[0] ?? ""))).toBe(false);
	});

	it("names the fault where the store cannot be written", () => {
		const repo = repoOf("cold");
		const one = repo.sha("s0");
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
		const repo = repoOf("cold");
		const one = repo.sha("s0");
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
		const repo = repoOf("cold");
		const one = repo.sha("s0");
		const tree = treeAt(repo, one);
		writeInfos(tree);
		const since = Date.now() + RUN_LEAD_MS;
		expect(
			storeTree(repo.store, { commit: one, tree, since, env: repo.where.env }),
		).toBeNull();
		expect(fs.existsSync(repo.store)).toBe(false);
	});
});

describe("seeding across a merge from main (#6916)", () => {
	function seed(rev: string, shape: ShapeName = "stored") {
		const repo = repoOf(shape);
		const sha = repo.sha(rev);
		const tree = treeAt(repo, sha);
		return {
			outcome: seedTree(repo.store, repo.where, { commit: sha, tree }).outcome,
			warm: warm(tree),
		};
	}

	it("seeds the commit after a merge whose first parent is the stored commit, which reads warm", () => {
		expect(seed("merge.2")).toEqual({ outcome: "seeded", warm: true });
	});

	it("seeds a merge commit whose first parent is the stored commit", () => {
		expect(seed("merge.1").outcome).toBe("seeded");
	});

	it.each([
		[2, "seeded"],
		[3, "seeded"],
		[4, "past the merge walk"],
	])("after %i merges in a row, reads %s", (n, outcome) => {
		expect(seed(`merges-${n}.${n + 1}`).outcome).toBe(outcome);
	});

	it("leaves a plain commit of 36 typed files after the stored one cold", () => {
		expect(seed("plain-36.1").outcome).toBe("too many typed files");
	});

	it("counts no file outside tsconfig.json's include", () => {
		expect(seed("merge-out-40.2", "include").outcome).toBe("seeded");
	});

	it("seeds at 35 typed files, counting no file tsc does not type", () => {
		expect(seed("merge-35-untyped.2").outcome).toBe("seeded");
	});

	it("leaves the commit after a merge whose diff from the stored commit holds 36 typed files cold", () => {
		expect(seed("merge-36.2")).toEqual({
			outcome: "too many typed files",
			warm: false,
		});
	});

	it("leaves the commit after a merge that brings a tsconfig change cold", () => {
		expect(seed("merge-sub-config.2")).toEqual({
			outcome: "tsconfig changed",
			warm: false,
		});
	});
});

describe("the after-commit type-check row's seed store (#6387)", () => {
	const writeInfo = `sleep ${STUB_LEAD_S}; printf '{"version":"${VERSION}"}' > tsconfig.tsbuildinfo`;

	function rowRepo(script: string) {
		const repo = repoOf("row");
		const rowTree = (rev: string) => {
			const tree = treeAt(repo, repo.sha(rev));
			fs.writeFileSync(path.join(tree, "row.sh"), script);
			return tree;
		};
		const sha = repo.sha("s0");
		const tree = rowTree(sha);
		const run = () =>
			runAfterCommit(repo.where, [TYPECHECK_ROW], {
				committedTree: () => tree,
			}).then(() => tree);
		return { repo, sha, tree, rowTree, run };
	}

	const stored = (repo: Repo) =>
		fs.existsSync(path.join(repo.store, "manifest.json"));

	it.each([
		["green", `${writeInfo}`],
		["red", `${writeInfo}; exit 1`],
	])("stores a run that ends %s on a tsc exit", async (_, script) => {
		const { repo, sha, run } = rowRepo(script);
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
	])("stores nothing for %s", async (_, script) => {
		const { repo, run } = rowRepo(script);
		await run();
		expect(stored(repo)).toBe(false);
	});

	it("prints a store it could not keep in the row's report", async () => {
		const { repo, tree } = rowRepo(writeInfo);
		const gitDir = path.dirname(repo.store);
		fs.chmodSync(gitDir, 0o555);
		const r = await runAfterCommit(repo.where, [TYPECHECK_ROW], {
			committedTree: () => tree,
		}).finally(() => fs.chmodSync(gitDir, 0o755));
		expect(r.stderr).toContain(
			"this type-check's build info could not be kept",
		);
	});

	it("seeds the next commit's run from the stored entry", async () => {
		const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "tsc-seed-log-"));
		temps.push(logDir);
		const log = path.join(logDir, "log");
		const { repo, rowTree, run } = rowRepo(
			`if [ -e tsconfig.tsbuildinfo ]; then echo seeded >> ${log}; else echo cold >> ${log}; fi; ${writeInfo}`,
		);
		await run();
		repo.git("checkout", "-q", "--detach", "edit.1");
		const tree = rowTree("HEAD");
		await runAfterCommit(repo.where, [TYPECHECK_ROW], {
			committedTree: () => tree,
		});
		expect(fs.readFileSync(log, "utf8")).toBe("cold\nseeded\n");
	});

	it("starts no type-check once a signal lands while its tree is being seeded, where the run before it started one (#8184)", async () => {
		const {
			repo,
			tree: unsignalled,
			rowTree,
			run,
		} = rowRepo(`touch started; ${writeInfo}`);
		await run();
		repo.git("checkout", "-q", "--detach", "edit.1");
		const tree = rowTree("HEAD");
		const stopped: string[] = [];
		await runAfterCommit(repo.where, [TYPECHECK_ROW], {
			committedTree: () => tree,
			interrupted: async () =>
				fs.existsSync(path.join(tree, "tsconfig.tsbuildinfo"))
					? signalStatus("SIGTERM")
					: null,
			stopped: (id) => stopped.push(id),
		});
		expect(fs.existsSync(path.join(unsignalled, "started"))).toBe(true);
		expect(fs.existsSync(path.join(tree, "started"))).toBe(false);
		expect(stopped).toEqual([TYPECHECK_ROW]);
	});

	it("still prints a seeding fault where a signal then stops the run (#8184)", async () => {
		const { repo, rowTree, run } = rowRepo(writeInfo);
		await run();
		repo.git("checkout", "-q", "--detach", "edit.1");
		const tree = rowTree("HEAD");
		fs.writeFileSync(path.join(tree, "tsconfig.tsbuildinfo"), "{}");
		let signal: number | null = null;
		const r = await runAfterCommit(repo.where, [TYPECHECK_ROW], {
			committedTree: () => {
				signal = signalStatus("SIGTERM");
				return tree;
			},
			interrupted: async () => signal,
		});
		expect(r.stderr).toContain(
			"this type-check's build info could not be seeded",
		);
	});
});
