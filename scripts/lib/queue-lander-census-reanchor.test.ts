// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	BASELINE,
	buildPrinting,
	buildTreeIn,
	LIB_CORE,
	runIn,
	TAKES_LABEL,
	writeBaselineIn,
} from "./check-instruction-surface-testkit.ts";
import {
	commitAt,
	git,
	landerSandbox,
	OWN_CORE,
	work,
} from "./lander-testkit.ts";
import { mergedSha, stubGatedGit } from "./queue-lander-adapters-testkit.ts";
import { writeIn } from "./repo-tree-testkit.ts";

landerSandbox({ coreHost: true });

const CHECKER = "scripts/check-instruction-surface.js";
const label = (expr: string) =>
	writeIn(
		work,
		TAKES_LABEL,
		`const { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: ${expr} };\n`,
	);
const rowAt = (sha: string) =>
	JSON.parse(git(work, "show", `${sha}:${BASELINE}`)).guards[LIB_CORE];

const seedCensus = () => {
	writeIn(
		work,
		CHECKER,
		`const { SPEC } = require(${JSON.stringify(path.join(OWN_CORE, CHECKER))});\nrequire(${JSON.stringify(path.join(OWN_CORE, "scripts/lib/check.js"))}).runCheck(SPEC);\n`,
	);
	buildTreeIn(work);
	writeIn(
		work,
		LIB_CORE,
		'const { TRIED_WAY } = require("./takes-label.js");\nmodule.exports = { decide: (c) => c && { deny: TRIED_WAY } };\n',
	);
	writeIn(work, "scripts/lib/words.json", '{ "word": "one" }\n');
	label('"List what you tried, " + word');
	git(work, "add", "-A");
	git(work, "commit", "-qm", "census inputs");
	writeBaselineIn(work, {});
	const live = JSON.parse(fs.readFileSync(path.join(work, BASELINE), "utf8"));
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
	writeIn(work, BASELINE, JSON.stringify(live, null, "\t"));
	expect(runIn(work, "--rebaseline", "--no-claim").status).toBe(0);
	git(work, "add", "-A");
	git(work, "commit", "-qm", "anchor the census");
	return git(work, "rev-parse", "HEAD");
};

const mergeTwo = (
	seed: string,
	a: string,
	b: string,
	options: Parameters<typeof stubGatedGit>[0] = {},
) => {
	const g = stubGatedGit(options);
	g.refs();
	return mergedSha(
		g.mergeMembers(seed, [
			{ name: "a", sha: a, pushedAt: 1 },
			{ name: "b", sha: b, pushedAt: 2 },
		]).result,
	);
};

const captureStderr = () => {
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

describe("the lander's census re-anchor (#7775)", () => {
	afterEach(() => vi.restoreAllMocks());

	it("re-anchors in the batch a row whose payloads a lib change left printing the same", () => {
		const seed = seedCensus();
		const was = rowAt(seed);
		const a = commitAt("a", seed, () =>
			label('["List what you tried, ", word].join("")'),
		);
		const b = commitAt("b", seed);

		const sha = mergeTwo(seed, a, b);

		expect(git(work, "log", "-1", "--format=%s", sha)).toMatch(
			/^Re-anchor census rows whose payloads replay unchanged or reworded at [0-9a-f]{9}$/,
		);
		const replayed = git(work, "rev-parse", `${sha}^`);
		const now = rowAt(sha);
		expect(now.digest).not.toBe(was.digest);
		expect(now.anchoredAt).toBe(replayed);
		expect(now.source).toBe(`replay @${replayed.slice(0, 9)}`);
		expect(now.verdict).toBe(was.verdict);
		expect(now.ownDigest).toBe(was.ownDigest);
		expect(git(work, "diff", "--name-only", replayed, sha)).toBe(BASELINE);
	});

	it("re-anchors and marks reworded a row whose payloads a lib change reworded (#8179)", () => {
		const seed = seedCensus();
		const was = rowAt(seed);
		const a = commitAt("a", seed, () => label('"Say what you tried, " + word'));
		const b = commitAt("b", seed);

		const sha = mergeTwo(seed, a, b);

		const replayed = git(work, "rev-parse", `${sha}^`);
		const now = rowAt(sha);
		expect(now.anchoredAt).toBe(replayed);
		expect(now.source).toBe(`reworded @${replayed.slice(0, 9)}`);
		expect(now.verdict).toBe(was.verdict);
		expect(now.ownDigest).toBe(was.ownDigest);
	});

	it("leaves a row whose payload outcome moved expired, and files it where it now fails open (#8179)", () => {
		const seed = seedCensus();
		const a = commitAt("a", seed, () => label('""'));
		const b = commitAt("b", seed);
		const logged = captureStderr();
		const filed: { rels: string[]; members: string[] }[] = [];

		const sha = mergeTwo(seed, a, b, {
			failsOpen: (found, members) => {
				filed.push({ rels: found.map((f) => f.rel), members });
				return ["fails-open ticket: #1"];
			},
		});

		expect(git(work, "log", "-1", "--format=%s", sha)).not.toMatch(
			/^Re-anchor census rows/,
		);
		expect(rowAt(sha)).toEqual(rowAt(seed));
		expect(logged()).toMatch(
			/^queue-lander: GUARD-CHANGED {2}scripts\/lib\/issue-create-label\.js has changed since it was measured .*census payloads tried, gate print differently/m,
		);
		expect(filed, logged()).toEqual([
			{ rels: [LIB_CORE], members: ["a", "b"] },
		]);
		expect(logged()).toMatch(/^queue-lander: fails-open ticket: #1$/m);
	});
});
