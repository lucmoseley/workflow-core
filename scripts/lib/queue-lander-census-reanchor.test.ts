// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { censusFailsOpenFiler } from "./census-fails-open-issue.mts";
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
	stubHooks,
	tmp,
	work,
} from "./lander-testkit.ts";
import { noop } from "./noop.js";
import { mergedSha, stubGatedGit } from "./queue-lander-adapters-testkit.ts";
import { escapeRe } from "./regex-group.mts";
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

const REAL_CHECKER = `const { SPEC } = require(${JSON.stringify(path.join(OWN_CORE, CHECKER))});\nrequire(${JSON.stringify(path.join(OWN_CORE, "scripts/lib/check.js"))}).runCheck(SPEC);\n`;
const ROOT_ARG =
	'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.argv[process.argv.indexOf("--root") + 1];\n';
const checkerIn = (body: string) => () => writeIn(work, CHECKER, body);

const seedCensus = () => {
	writeIn(work, CHECKER, REAL_CHECKER);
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

	it("files one severe ticket for a row that now fails open, and no second while that ticket is open, commenting a different payload on it once (#8179, #8297)", () => {
		const seed = seedCensus();
		const open: { title: string; number: number; body: string }[] = [];
		const filings: string[][] = [];
		const refreshed: number[] = [];
		const comments: string[] = [];
		const failsOpen = censusFailsOpenFiler({
			openIssue: (title) => {
				const found = open.find((i) => i.title === title);
				return found
					? {
							number: found.number,
							labels: ["urgent", "bug", "takes:implement", "kind:ticket"],
							body: found.body,
						}
					: null;
			},
			fileIssue: (args, body) => {
				filings.push(args);
				const number = 40 + filings.length;
				open.push({
					title: args[args.indexOf("--title") + 1] ?? "",
					number,
					body,
				});
				return {
					status: 0,
					stdout: `Filed #${number}: https://x/${number}\n`,
					stderr: "",
				};
			},
			refresh: (n) => {
				refreshed.push(n);
				return `Refreshed #${n}.`;
			},
			readIssueTexts: (n) => [
				...open.filter((i) => i.number === n).map((i) => i.body),
				...comments,
			],
			comment: (_n, text) => {
				comments.push(text);
			},
			addLabels: noop,
			close: noop,
		});
		const logged = captureStderr();

		const first = mergeTwo(
			seed,
			commitAt("a", seed, () => label('""')),
			commitAt("b", seed),
			{ failsOpen },
		);
		mergeTwo(first, commitAt("c", first), commitAt("d", first), {
			failsOpen,
		});

		expect(filings, logged()).toHaveLength(1);
		const [filing] = filings;
		expect(
			filing?.slice(filing.indexOf("--severe"), filing.indexOf("--severe") + 2),
		).toEqual(["--severe", "fails-open"]);
		expect(open[0]?.title).toContain(LIB_CORE);
		expect(open[0]?.body).toContain("`a`, `b`");
		expect(refreshed).toEqual([]);
		expect(logged()).toMatch(/^queue-lander: Filed #41: https:\/\/x\/41$/m);
		expect(logged()).toMatch(
			/^queue-lander: fails-open ticket: #41 is open and already names this\.$/m,
		);
		expect(comments).toEqual([]);

		const said = (tip: string, name: string) =>
			`a payload it refused at its anchor 111111111 now pass at ${tip}: ${name} from deny to silence.`;
		const filed = open[0]?.body;
		expect(
			failsOpen([{ rel: LIB_CORE, said: said("222222222", "other") }], ["e"]),
		).toEqual([
			"fails-open ticket: #41 is open, and this batch's payloads are commented on it.",
		]);
		failsOpen([{ rel: LIB_CORE, said: said("333333333", "other") }], ["f"]);
		expect(comments).toEqual([
			`**Fails open:** \`${LIB_CORE}\`: ${said("222222222", "other")}\n\nBatch members: \`e\`.`,
		]);
		expect(open[0]?.body).toBe(filed);
		expect(filings).toHaveLength(1);
	});

	it("leaves the anchors file as merged where the census step fails, saying why (#8179)", () => {
		const seed = seedCensus();
		const atGate = path.join(tmp, "anchors-at-gate");
		stubHooks(
			["pre-commit"],
			`case "$*" in --gates=all | "") cp ${BASELINE} '${atGate}' ;; esac\n`,
		);
		const a = commitAt(
			"a",
			seed,
			checkerIn(
				`${ROOT_ARG}fs.writeFileSync(path.join(root, ${JSON.stringify(BASELINE)}), "{ half-written");\nprocess.stderr.write("BROKEN: the replay died mid-write\\n");\nprocess.exit(2);\n`,
			),
		);
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b);

		expect(git(work, "log", "-1", "--format=%s", sha)).not.toMatch(
			/^Re-anchor census rows/,
		);
		const merged = git(work, "show", `${seed}:${BASELINE}`);
		expect(git(work, "show", `${sha}:${BASELINE}`)).toBe(merged);
		expect(fs.readFileSync(atGate, "utf8").trim()).toBe(merged.trim());
		expect(logged()).toMatch(
			/^queue-lander: census replay at [0-9a-f]{9}: .*exit.*2.*, so no row is re-anchored: BROKEN: the replay died mid-write$/m,
		);
	});

	it("restores the anchors file where the re-anchor commit fails, saying why (#8179)", () => {
		const seed = seedCensus();
		const atGate = path.join(tmp, "anchors-at-gate");
		stubHooks(
			["pre-commit"],
			`case "$*" in --gates=all | "") cp ${BASELINE} '${atGate}' ;; esac\n`,
		);
		const a = commitAt("a", seed, () => {
			label('"Say what you tried, " + word');
			checkerIn(
				`require("node:child_process").execFileSync("git", ["config", "commit.gpgSign", "true"]);\nrequire("node:child_process").execFileSync("git", ["config", "gpg.program", "false"]);\n${REAL_CHECKER}`,
			)();
		});
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b);

		expect(git(work, "log", "-1", "--format=%s", sha)).not.toMatch(
			/^Re-anchor census rows/,
		);
		const merged = git(work, "show", `${seed}:${BASELINE}`);
		expect(git(work, "show", `${sha}:${BASELINE}`)).toBe(merged);
		expect(fs.readFileSync(atGate, "utf8").trim()).toBe(merged.trim());
		expect(logged()).toMatch(
			new RegExp(
				`^queue-lander: census re-anchor at [0-9a-f]{9} not committed, so ${escapeRe(BASELINE)} is restored: Command failed: git -c core.hooksPath=/dev/null commit[\\s\\S]*gpg failed to sign`,
				"m",
			),
		);
	});

	it("lands the batch where filing a row that fails open fails, saying so (#8179)", () => {
		const seed = seedCensus();
		const a = commitAt("a", seed, () => label('""'));
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b, {
			failsOpen: () => {
				throw new Error("the tracker is down");
			},
		});

		expect(rowAt(sha)).toEqual(rowAt(seed));
		expect(logged()).toMatch(
			/^queue-lander: census replay at [0-9a-f]{9} found 1 row\(s\) failing open, and filing them failed: the tracker is down$/m,
		);
	});

	it("runs the step under a batch checker that predates the reworded split (#8179)", () => {
		const seed = seedCensus();
		const filed: string[] = [];
		const oldChecker = `${ROOT_ARG}const flags = process.argv.slice(2).filter((a, i, all) => a.startsWith("--") && all[i - 1] !== "--root" && a !== "--root");
if (flags.join(" ") !== "--reanchor-replayed") {
	process.stderr.write("unknown flag: " + flags.join(" ") + "\\n");
	process.exit(2);
}
const file = path.join(root, ${JSON.stringify(BASELINE)});
const live = JSON.parse(fs.readFileSync(file, "utf8"));
const at = require("node:child_process").execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const row = live.guards[${JSON.stringify(LIB_CORE)}];
row.anchoredAt = at;
row.source = "replay @" + at.slice(0, 9);
fs.writeFileSync(file, JSON.stringify(live, null, "\\t"));
process.stderr.write("OK: re-anchored 1 census row(s) at " + at.slice(0, 9) + " on an unchanged replay; none stays expired.\\n");
`;
		const a = commitAt("a", seed, () => {
			label('"Say what you tried, " + word');
			checkerIn(oldChecker)();
		});
		const b = commitAt("b", seed);
		const logged = captureStderr();

		const sha = mergeTwo(seed, a, b, {
			failsOpen: (found) => {
				filed.push(...found.map((f) => f.rel));
				return [];
			},
		});

		expect(git(work, "log", "-1", "--format=%s", sha), logged()).toMatch(
			/^Re-anchor census rows whose payloads replay unchanged or reworded at [0-9a-f]{9}$/,
		);
		const replayed = git(work, "rev-parse", `${sha}^`);
		expect(rowAt(sha)).toEqual({
			...rowAt(seed),
			anchoredAt: replayed,
			source: `replay @${replayed.slice(0, 9)}`,
		});
		expect(logged()).toContain(
			`queue-lander: census replay at ${replayed.slice(0, 9)}: OK: re-anchored 1 census row(s) at ${replayed.slice(0, 9)} on an unchanged replay; none stays expired.`,
		);
		expect(filed).toEqual([]);
	});
});
