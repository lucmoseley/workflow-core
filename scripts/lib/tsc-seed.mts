import fs from "node:fs";
import path from "node:path";
import { pidAlive } from "./arbiter-proc.js";
import { caught, ignoreFailure, orFallback } from "./caught.js";
import { scrubbedGitEnv, spawnGitSync } from "./git.js";
import { readHookGitDir } from "./hook-entry.js";
import { isUnder, relativeUnder } from "./is-under.mts";
import { asObject } from "./json-shape.mts";
import { CAP_KILL_SAID, CHECKOUT_TSCONFIGS } from "./tsc-slot.js";

export const capKilledIn = (output: string): boolean =>
	CAP_KILL_SAID.test(output);

const SEED_DIR = "wfc-tsc-seed";
const MANIFEST = "manifest.json";
const FILES = "files";
const BUILD_INFO = ".tsbuildinfo";

interface Where {
	cwd: string;
	env: NodeJS.ProcessEnv;
}

interface Entry {
	commit: string;
	files: string[];
}

type Seeded =
	| {
			outcome:
				| "seeded"
				| "no entry"
				| "merge commit"
				| "not the parent"
				| "tsconfig changed";
	  }
	| { outcome: "copy failed"; fault: string };

export function seedStoreOf({ cwd, env }: Where): string | null {
	const gitDir = readHookGitDir(cwd, env);
	return gitDir ? path.join(gitDir, SEED_DIR) : null;
}

function readGit({ cwd, env }: Where, args: string[]): string | null {
	const r = spawnGitSync(args, { cwd, env, encoding: "utf8" });
	return r.status === 0 && !r.error ? String(r.stdout) : null;
}

const isBuildInfoPath = (rel: string): boolean =>
	rel.endsWith(BUILD_INFO) &&
	!path.isAbsolute(rel) &&
	relativeUnder("/", path.join("/", rel)) === rel;

function readEntry(store: string): Entry | null {
	return orFallback(() => {
		const m = asObject(
			JSON.parse(fs.readFileSync(path.join(store, MANIFEST), "utf8")),
		);
		const files = m?.files;
		if (typeof m?.commit !== "string" || !Array.isArray(files)) return null;
		const named = files.filter(
			(f): f is string => typeof f === "string" && isBuildInfoPath(f),
		);
		return named.length > 0 && named.length === files.length
			? { commit: m.commit, files: named }
			: null;
	}, null);
}

function copyInto(store: string, tree: string, files: string[]): Seeded {
	const copied: string[] = [];
	try {
		const realTree = fs.realpathSync(tree);
		for (const rel of files) {
			const to = path.join(tree, rel);
			if (!isUnder(fs.realpathSync(path.dirname(to)), [realTree], path.sep))
				return { outcome: "copy failed", fault: `${rel} leads out of ${tree}` };
			fs.copyFileSync(
				path.join(store, FILES, rel),
				to,
				fs.constants.COPYFILE_EXCL,
			);
			copied.push(to);
		}
		return { outcome: "seeded" };
	} catch (e) {
		return { outcome: "copy failed", fault: caught(e).message };
	} finally {
		if (copied.length < files.length)
			for (const file of copied) ignoreFailure(() => fs.rmSync(file));
	}
}

// #6355
export function seedTree(
	store: string,
	where: Where,
	{ commit, tree }: { commit: string; tree: string },
): Seeded {
	const entry = readEntry(store);
	if (entry === null) return { outcome: "no entry" };
	if (readGit(where, ["rev-parse", "--verify", "-q", `${commit}^2`]) !== null)
		return { outcome: "merge commit" };
	const parent = readGit(where, [
		"rev-parse",
		"--verify",
		"-q",
		`${commit}^1`,
	])?.trim();
	if (parent !== entry.commit) return { outcome: "not the parent" };
	const configs = readGit(where, [
		"diff-tree",
		"--no-commit-id",
		"--name-only",
		"-r",
		parent,
		commit,
		"--",
		CHECKOUT_TSCONFIGS,
	]);
	if (configs === null || configs.trim() !== "")
		return { outcome: "tsconfig changed" };
	return copyInto(store, tree, entry.files);
}

// #6387
function readWrittenBuildInfo(
	tree: string,
	env: NodeJS.ProcessEnv,
	since: number | undefined,
) {
	const r = spawnGitSync(["ls-files", "-z", "-o", "--", `*${BUILD_INFO}`], {
		cwd: tree,
		env: scrubbedGitEnv(env),
		encoding: "utf8",
	});
	if (r.status !== 0 || r.error) return [];
	return String(r.stdout)
		.split("\0")
		.filter(
			(rel) =>
				isBuildInfoPath(rel) &&
				orFallback(() => {
					const st = fs.lstatSync(path.join(tree, rel));
					return st.isFile() && (since === undefined || st.mtimeMs >= since);
				}, false),
		);
}

function sweepDeadTemps(store: string): void {
	const dir = path.dirname(store);
	const lead = `${path.basename(store)}.`;
	for (const name of orFallback(() => fs.readdirSync(dir), [] as string[])) {
		if (!name.startsWith(lead)) continue;
		const pid = Number(name.slice(lead.length));
		if (Number.isInteger(pid) && pid > 0 && !pidAlive(pid))
			ignoreFailure(() =>
				fs.rmSync(path.join(dir, name), { recursive: true, force: true }),
			);
	}
}

export function storeTree(
	store: string,
	{
		commit,
		tree,
		since,
		env,
	}: { commit: string; tree: string; since?: number; env: NodeJS.ProcessEnv },
): string | null {
	const files = readWrittenBuildInfo(tree, env, since);
	if (files.length === 0) return null;
	sweepDeadTemps(store);
	const temp = `${store}.${process.pid}`;
	try {
		fs.rmSync(temp, { recursive: true, force: true });
		for (const rel of files) {
			const to = path.join(temp, FILES, rel);
			fs.mkdirSync(path.dirname(to), { recursive: true });
			fs.copyFileSync(path.join(tree, rel), to);
		}
		fs.writeFileSync(
			path.join(temp, MANIFEST),
			JSON.stringify({ commit, files } satisfies Entry),
		);
		fs.rmSync(store, { recursive: true, force: true });
		fs.renameSync(temp, store);
		return null;
	} catch (e) {
		ignoreFailure(() => fs.rmSync(temp, { recursive: true, force: true }));
		return caught(e).message;
	}
}
