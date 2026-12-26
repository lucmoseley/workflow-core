import fs from "node:fs";
import path from "node:path";
import { afterEach, expect, vi } from "vitest";
import {
	BASELINE,
	buildPrinting,
	buildTreeIn,
	LIB_CORE,
	runIn,
	TAKES_LABEL,
	writeBaselineIn,
} from "./check-instruction-surface-testkit.ts";
import { git, landerSandbox, OWN_CORE, work } from "./lander-testkit.ts";
import {
	buildMember,
	mergedSha,
	stubGatedGit,
} from "./queue-lander-adapters-testkit.ts";
import { writeIn } from "./repo-tree-testkit.ts";

const CHECKER = "scripts/check-instruction-surface.js";
const labelIn = (at: string, expr: string) =>
	writeIn(
		at,
		TAKES_LABEL,
		`const { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: ${expr} };\n`,
	);
export const label = (expr: string) => labelIn(work, expr);
export const rowAt = (sha: string) =>
	JSON.parse(git(work, "show", `${sha}:${BASELINE}`)).guards[LIB_CORE];

export const REAL_CHECKER = `const { SPEC } = require(${JSON.stringify(path.join(OWN_CORE, CHECKER))});\nrequire(${JSON.stringify(path.join(OWN_CORE, "scripts/lib/check.js"))}).runCheck(SPEC);\n`;
export const ROOT_ARG =
	'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.argv[process.argv.indexOf("--root") + 1];\n';
export const checkerIn = (body: string) => () => writeIn(work, CHECKER, body);

const seedCensusIn = (at: string) => {
	writeIn(at, CHECKER, REAL_CHECKER);
	buildTreeIn(at);
	writeIn(
		at,
		LIB_CORE,
		'const { TRIED_WAY } = require("./takes-label.js");\nmodule.exports = { decide: (c) => c && { deny: TRIED_WAY } };\n',
	);
	writeIn(at, "scripts/lib/words.json", '{ "word": "one" }\n');
	labelIn(at, '"List what you tried, " + word');
	git(at, "add", "-A");
	git(at, "commit", "-qm", "census inputs");
	writeBaselineIn(at, {});
	const live = JSON.parse(fs.readFileSync(path.join(at, BASELINE), "utf8"));
	live.guards = {
		[LIB_CORE]: {
			digest: "",
			verdict: "at need",
			selfSufficient: "yes",
			payloads: [
				{
					name: "tried",
					...buildPrinting(`require("./${TAKES_LABEL}").TRIED_WAY`),
				},
				{
					name: "gate",
					argv: [
						"node",
						"-e",
						`process.exit(require("./${TAKES_LABEL}").TRIED_WAY ? 2 : 0)`,
					],
					stdin: "",
				},
			],
		},
	};
	writeIn(at, BASELINE, JSON.stringify(live, null, "\t"));
	expect(runIn(at, "--rebaseline", "--no-claim").status).toBe(0);
	git(at, "add", "-A");
	git(at, "commit", "-qm", "anchor the census");
};

export const installCensusSandbox = () => {
	landerSandbox({ coreHost: true, seedClone: seedCensusIn });
	afterEach(() => vi.restoreAllMocks());
};

export const readSeedSha = () => git(work, "rev-parse", "HEAD");

type GitOptions = NonNullable<Parameters<typeof stubGatedGit>[0]>;

const mergeOnto = (
	seed: string,
	members: ReturnType<typeof buildMember>[],
	options: GitOptions,
) => {
	const g = stubGatedGit(options);
	g.refs();
	return mergedSha(g.mergeMembers(seed, members).result);
};

export const mergeTwo = (
	seed: string,
	a: string,
	b: string,
	options: GitOptions = {},
) => mergeOnto(seed, [buildMember("a", a), buildMember("b", b)], options);

export const mergeLone = (seed: string, a: string, options: GitOptions = {}) =>
	mergeOnto(seed, [buildMember("a", a)], options);

export const captureStderr = () => {
	const real = fs.writeSync.bind(fs);
	let said = "";
	vi.spyOn(fs, "writeSync").mockImplementation(((
		fd: number,
		bytes: Buffer,
		offset?: number | null,
	) => {
		const from = offset ?? 0;
		if (fd !== 2) return real(fd, bytes, from);
		said += bytes.subarray(from).toString();
		return bytes.length - from;
	}) as typeof fs.writeSync);
	return () => said;
};
