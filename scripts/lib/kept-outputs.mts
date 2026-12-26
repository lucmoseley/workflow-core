import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { codeVersion } from "./code-version.mts";
import { configDir } from "./config-dir.js";
import { readText } from "./file-read.js";
import { relativeUnder } from "./is-under.mts";
import { asObject, isStrings } from "./json-shape.mts";
import { noop } from "./noop.js";
import type { Payload } from "./replay-tree.mts";
import { COMMITS_KEPT, hashOf, openResultStore } from "./result-store.mts";

const REPLAY_CODE = "lib/replay-tree.mts";

export interface ReplayHost {
	code: string;
	node: string;
	platform: string;
	path: string;
	modules: string | null;
}

export interface KeptOutput {
	output: string;
	confirmedIn: string[];
}

export interface KeptOutputs {
	read: (sha: string) => Map<string, KeptOutput>;
	write: (sha: string, changes: Map<string, KeptOutput | null>) => void;
}

const NO_MODULES = "none";

function readModules(root: string): string | null {
	const modules = path.join(root, "node_modules");
	if (!fs.existsSync(modules)) return NO_MODULES;
	const lock = readText(path.join(modules, ".package-lock.json"));
	return lock.state === "read" ? hashOf(lock.data) : null;
}

const isAddedByCaller = (dir: string) =>
	!path.isAbsolute(dir) ||
	relativeUnder(configDir(), dir) !== null ||
	path.basename(dir) === "git-core" ||
	dir.split(path.sep).includes("node_modules");

const readMachinePath = () =>
	[...new Set((process.env.PATH ?? "").split(path.delimiter))]
		.filter((dir) => !isAddedByCaller(dir))
		.join(path.delimiter);

export const readReplayHost = (root: string): ReplayHost => ({
	code: codeVersion(REPLAY_CODE),
	node: process.version,
	platform: `${process.platform} ${process.arch}`,
	path: readMachinePath(),
	modules: readModules(root),
});

export const payloadKey = (rel: string, payload: Payload): string =>
	hashOf([rel, { ...payload, mask: payload.mask?.map((re) => re.source) }]);

export const THIS_RUN = crypto.randomUUID();

export const areConfirmedTogether = (a: KeptOutput, b: KeptOutput): boolean =>
	a.confirmedIn.some((run) => b.confirmedIn.includes(run));

function outputsIn(value: unknown): Map<string, KeptOutput> {
	const kept = new Map<string, KeptOutput>();
	for (const [key, raw] of Object.entries(asObject(value) ?? {})) {
		const entry = asObject(raw);
		if (typeof entry?.output === "string" && isStrings(entry.confirmedIn))
			kept.set(key, { output: entry.output, confirmedIn: entry.confirmedIn });
	}
	return kept;
}

const NOTHING_KEPT: KeptOutputs = { read: () => new Map(), write: noop };

export function openKeptOutputs(root: string, host: ReplayHost): KeptOutputs {
	if (host.modules === null) return NOTHING_KEPT;
	const store = openResultStore(root, "census-outputs", COMMITS_KEPT);
	const keyOf = (sha: string) => ({ sha, ...host }); // ruling:R8469-1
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
