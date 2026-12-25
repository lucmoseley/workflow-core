import fs from "node:fs";
import path from "node:path";
import { beforeEach } from "vitest";
import { watchReplays } from "./census-kept-testkit.ts";
import { payloadsOf, replaySettled } from "./census-replay.mts";
import { dir, named, shaOf } from "./census-replay-testkit.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import type { ReplayHost } from "./kept-outputs.mts";
import { gitIn, writeIn } from "./repo-tree-testkit.ts";

export const REL = "scripts/guard.js";
const RECORD = "scripts/record.sh";

const watched = watchReplays(() => dir);
export const { ceiling, takeRuns, takeTreeCalls, storeDir } = watched;

export const readStoredOutputs = () =>
	fs
		.readdirSync(storeDir("census-outputs"))
		.map((name) => path.join(storeDir("census-outputs"), name));

export const buildCounted = (name: string, script: string, extra = {}) => ({
	name,
	argv: ["sh", "-c", `sh ${RECORD}; ${script}`],
	stdin: "",
	env: { RAN: watched.ranFile() },
	...extra,
});

export const buildReading = (extra = {}) =>
	buildCounted("read", "printf same", extra);

export const buildPrintingFile = () =>
	buildCounted("read", "cat scripts/a.txt");

export const buildRow = (anchor: string, payloads: unknown[]) => ({
	[REL]: { anchor: shaOf(anchor), payloads: payloadsOf(REL, payloads) },
});

export const settleAt = (
	rev: string,
	anchor: string,
	payload: unknown = buildReading(),
	host?: ReplayHost,
) =>
	named(
		replaySettled(dir, { sha: shaOf(rev), rev }, buildRow(anchor, [payload]), {
			ceiling,
			...(host && { host }),
		}).moved,
	);

const twoCommits = defineTemplate((at) => {
	identityRepoTemplate(at);
	writeIn(at, RECORD, 'cat scripts/a.txt >> "$RAN"\n');
	for (const body of ["one\n", "two\n"]) {
		writeIn(at, "scripts/a.txt", body);
		gitIn(at, "add", "-A");
		gitIn(at, "commit", "-q", "-m", "scripts/a.txt");
	}
});

beforeEach(() => {
	takeTreeCalls();
	twoCommits.instantiate(dir);
});
