import fs from "node:fs";
import path from "node:path";
import { pidAlive } from "./arbiter-proc.js";
import { caught, ignoreFailure, orFallback } from "./caught.js";
import { scrubbedGitEnv, spawnGitSync } from "./git.js";
import { readHookGitDir } from "./hook-entry.js";
import { isUnder, relativeUnder } from "./is-under.mts";
import { asObject } from "./json-shape.mts";
import { CAP_KILL_SAID, CHECKOUT_TSCONFIGS } from "./tsc-slot.js";
import { tsconfigScope } from "./tsconfig-scope.mts";

export const capKilledIn = (output: string): boolean =>
	CAP_KILL_SAID.test(output);

const SEED_DIR = "wfc-tsc-seed";
const MANIFEST = "manifest.json";
const FILES = "files";
const BUILD_INFO = ".tsbuildinfo";
// guess, workflow-core#6916: past the longest run of merges workflow-core#6911 saw, 2
const MERGES_WALKED = 3;
// measured, workflow-core#6911: the largest diff whose seeded peak stayed under the warm cap
const TYPED_FILES_SEEDED = 35;
const TYPED = /\.(?:[cm]?[jt]s|[jt]sx)$/;

interface Where {
	cwd: string;
	env: NodeJS.ProcessEnv;
}

interface Entry {
	commit: string;
	files: string[];
}

export const NO_STORE = "no store";

export type SeedOutcome = Seeded["outcome"] | typeof NO_STORE;

type Seeded =
	| { outcome: "seeded"; files: string[] }
	| {
			outcome:
				| "no entry"
				| "not the parent"
				| "past the merge walk"
				| "diff unread"
				| "tsconfig changed"
				| "too many typed files";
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
		return { outcome: "seeded", files };
	} catch (e) {
		return { outcome: "copy failed", fault: caught(e).message };
	} finally {
		if (copied.length < files.length)
			for (const file of copied) ignoreFailure(() => fs.rmSync(file));
	}
}

function walkRefusal(
	where: Where,
	commit: string,
	stored: string,
): Seeded | null {
	const walked = readGit(where, [
		"rev-list",
		"--first-parent",
		"--parents",
		`--max-count=${MERGES_WALKED + 2}`,
		commit,
	]);
	const lines = walked?.trim().split("\n") ?? [];
	for (const line of lines.slice(1)) {
		const [sha, ...parents] = line.split(" ");
		if (sha === stored) return null;
		if (parents.length < 2) return { outcome: "not the parent" };
	}
	return {
		outcome:
			lines.length < MERGES_WALKED + 2
				? "not the parent"
				: "past the merge walk",
	};
}

// workflow-core#6355
export function seedTree(
	store: string,
	where: Where,
	{ commit, tree }: { commit: string; tree: string },
): Seeded {
	const entry = readEntry(store);
	if (entry === null) return { outcome: "no entry" };
	const refused = walkRefusal(where, commit, entry.commit);
	if (refused !== null) return refused;
	const diff = [
		"diff",
		"--no-renames",
		"--name-only",
		"-z",
		entry.commit,
		commit,
	];
	const configs = readGit(where, [...diff, "--", CHECKOUT_TSCONFIGS]);
	const changed = readGit(where, diff)?.split("\0").filter(Boolean);
	if (configs === null || changed === undefined)
		return { outcome: "diff unread" };
	if (configs !== "") return { outcome: "tsconfig changed" };
	const scope = tsconfigScope(tree);
	const typed = changed.filter(
		(rel) => TYPED.test(rel) && (!scope.ok || scope.covers(rel)),
	);
	if (typed.length > TYPED_FILES_SEEDED)
		return { outcome: "too many typed files" };
	return copyInto(store, tree, entry.files);
}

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
