import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { orFallback } from "./caught.js";
import { codeVersion } from "./code-version.mts";
import { configDir } from "./config-dir.js";
import { relativeUnder } from "./is-under.mts";
import { asObject, isStrings } from "./json-shape.mts";
import { noop } from "./noop.js";
import type { Payload } from "./replay-tree.mts";
import { hashOf, openResultStore } from "./result-store.mts";

// measured 2026-12-22, #8470: a week of main holds 1,142 commits touching scripts/, and one entry holds one commit's outputs
const COMMIT_LIMIT = 1500;

const REPLAY_CODE = "scripts/lib/replay-tree.mts";

export interface ReplayHost {
	code: string;
	node: string;
	platform: string;
	path: string;
	modules: string | null;
}

export interface KeptOutput {
	output: string;
	runs: string[];
}

export interface KeptOutputs {
	read: (sha: string) => Map<string, KeptOutput>;
	write: (sha: string, changes: Map<string, KeptOutput | null>) => void;
}

const NO_MODULES = "none";

function readModules(root: string): string | null {
	const modules = path.join(root, "node_modules");
	if (!fs.existsSync(modules)) return NO_MODULES;
	return orFallback(
		() =>
			hashOf(fs.readFileSync(path.join(modules, ".package-lock.json"), "utf8")),
		null,
	);
}

const readPathLessSessionDirs = () =>
	[...new Set((process.env.PATH ?? "").split(path.delimiter))]
		.filter((dir) => relativeUnder(configDir(), dir) === null)
		.join(path.delimiter);

export const readReplayHost = (root: string): ReplayHost => ({
	code: codeVersion(REPLAY_CODE),
	node: process.version,
	platform: `${process.platform} ${process.arch}`,
	path: readPathLessSessionDirs(),
	modules: readModules(root),
});

export const payloadKey = (rel: string, payload: Payload): string =>
	hashOf([rel, { ...payload, mask: payload.mask?.map((re) => re.source) }]);

export const THIS_RUN = crypto.randomUUID();

export const isSameRun = (a: KeptOutput, b: KeptOutput): boolean =>
	a.runs.some((run) => b.runs.includes(run));

function outputsIn(value: unknown): Map<string, KeptOutput> {
	const kept = new Map<string, KeptOutput>();
	for (const [key, raw] of Object.entries(asObject(value) ?? {})) {
		const entry = asObject(raw);
		if (typeof entry?.output === "string" && isStrings(entry.runs))
			kept.set(key, { output: entry.output, runs: entry.runs });
	}
	return kept;
}

const NOTHING_KEPT: KeptOutputs = { read: () => new Map(), write: noop };

// ruling:R8469-1
export function openKeptOutputs(root: string, host: ReplayHost): KeptOutputs {
	if (host.modules === null) return NOTHING_KEPT;
	const store = openResultStore(root, "census-outputs", COMMIT_LIMIT);
	const keyOf = (sha: string) => ({ sha, ...host });
	const read = (sha: string) => outputsIn(store.read(keyOf(sha)));
	return {
		read,
		write: (sha, changes) => {
			if (changes.size === 0) return;
			const kept = read(sha);
			for (const [key, entry] of changes)
				if (entry === null) kept.delete(key);
				else kept.set(key, entry);
			store.write(keyOf(sha), Object.fromEntries(kept));
		},
	};
}
