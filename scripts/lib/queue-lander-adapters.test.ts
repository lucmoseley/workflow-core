// @vitest-environment node
// measured 36.1-39.0 s alone at load 10-18, #7638
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bareRepoTemplate, defineTemplate } from "./git-fixture.ts";
import {
	buildInto,
	buildOwnClaimsEnv,
	hooksWiring,
	region,
	reviewIn,
	SELF_PLUGIN_HOOKS,
} from "./guard-registry-testkit.ts";
import {
	asAdopter,
	commit,
	commitAt,
	commitWithoutCheckout,
	git,
	landerSandbox,
	markers,
	OWN_CORE,
	pushQueue,
	remote,
	remoteHeads,
	stubHooks,
	tmp,
	work,
} from "./lander-testkit.ts";
import {
	queueGit,
	queueLogger,
	refusedRecord,
	verdictLedger,
} from "./queue-lander-adapters.js";
import { logEnqueue, queueLogFile } from "./queue-log.js";
import { copyRequireClosure } from "./require-closure-testkit.ts";
import { runInProcess } from "./run-in-process.js";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

// #4485
const require = createRequire(__filename);
const {
	TransientFault,
}: typeof import("./queue-lander.js") = require("./queue-lander.js");
const {
	PushRefused,
}: typeof import("./network-fault.js") = require("./network-fault.js");

landerSandbox({ coreHost: true });

const bareRepo = defineTemplate(bareRepoTemplate);

const isLive = (pid: string) => {
	try {
		return !/\) [ZX] /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
};

const stubCoreScript = (core: string, rel: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(core, rel)), { recursive: true });
	fs.writeFileSync(path.join(core, rel), body);
};

const mergedSha = (r: { kind: string; sha?: string }) => {
	expect(r.kind).toBe("merged");
	return r.sha ?? "";
};

// #7156
const runHookUnbudgeted = (
	hook: string,
	set: string,
	{ dir, limitMs }: { dir: string; limitMs: number },
) => {
	execFileSync(hook, set === "all" ? [] : [`--gates=${set}`], {
		cwd: dir,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: limitMs,
	});
};

const realRegistryGit = (options: Parameters<typeof queueGit>[1] = {}) =>
	queueGit(work, { runGates: runHookUnbudgeted, ...options });

// #7522
const stubGatedGit = (options: Parameters<typeof queueGit>[1] = {}) =>
	realRegistryGit({
		readRegistry: () => ({ outcome: "PASS", findings: [] }),
		...options,
	});

const onBatchPass = (body: string) =>
	`case "$*" in --gates=*) ;; *) ${body} ;; esac\n`;

describe("reading a ref's lander code (#7134)", () => {
	it("judges a ref by what it changes since it forked, not by what main changed since", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const writeLander = (rel: string) => () => {
			fs.mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
			fs.writeFileSync(path.join(work, rel), `${rel}\n`);
		};
		const own = commitAt("own", seed, writeLander("scripts/lib/lander-x.js"));
		const plain = commitWithoutCheckout("plain", seed);
		git(work, "checkout", "-q", "--detach", seed);
		writeLander("scripts/queue-lander.js")();
		const main = commit("main");

		const g = stubGatedGit({
			loaded: () => ["scripts/lib/lander-x.js", "scripts/queue-lander.js"],
		});

		expect(g.hasLanderCode(own, main)).toBe(true);
		expect(g.hasLanderCode(plain, main)).toBe(false);
	});
});

describe("merging a batch", () => {
	it("merges past a pre-commit hook it cannot execute, as git commits past one, saying no gate ran (#4545)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = ["a", "b"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(["pre-commit"], "exit 1\n");
		const hooks = path.resolve(
			work,
			git(work, "rev-parse", "--git-common-dir"),
			"hooks",
		);
		fs.chmodSync(path.join(hooks, "pre-commit"), 0o644);
		const stderr = spyStderr();
		try {
			expect(stubGatedGit().mergeMembers(seed, members).result.kind).toBe(
				"merged",
			);
		} finally {
			restoreStderr();
		}
		expect(stderr.mock.calls.join("")).toMatch(
			/pre-commit is not executable, so no gate ran on this merge/,
		);
		expect(fs.existsSync(path.join(hooks, "calls.log"))).toBe(false);
	});

	it("beats before each of a merge's gates, so a beat falls between every two of them (#5644)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = ["a", "b"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		const calls = stubHooks(["pre-commit"]);
		const ranAtBeat: number[] = [];
		const log = path.resolve(
			work,
			git(work, "rev-parse", "--git-common-dir"),
			"hooks",
			"calls.log",
		);
		const beat = () => {
			ranAtBeat.push(fs.existsSync(log) ? calls().length : 0);
		};
		expect(stubGatedGit({ beat }).mergeMembers(seed, members).result.kind).toBe(
			"merged",
		);
		const gates = calls().length;
		expect(gates).toBe(3);
		for (let ran = 0; ran < gates; ran++) expect(ranAtBeat).toContain(ran);
	});

	it("runs the batch gate set where the Actions run repeats the rest, the tested set where the local tester repeats the suite, and every gate where neither does (#4545, #5308)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 1 },
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];
		const calls = stubHooks(["pre-commit"]);

		queueGit(work, { ciRepeats: true }).mergeMembers(seed, members);
		expect(calls().at(-1)).toBe("pre-commit --gates=batch");
		queueGit(work, { suiteRepeats: true }).mergeMembers(seed, members);
		expect(calls().at(-1)).toBe("pre-commit --gates=tested");
		queueGit(work).mergeMembers(seed, members);
		expect(calls().at(-1)).toBe("pre-commit");
	});

	it("ends gates that trap SIGTERM at their limit, the processes they started with them, and refuses the merge with that reason rather than retrying it (#5308)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const lone = {
			name: "a",
			sha: commitWithoutCheckout("a", seed),
			pushedAt: 1,
		};
		const pids = path.join(tmp, "gate.pids");
		stubHooks(
			["pre-commit"],
			onBatchPass(
				`trap '' TERM; echo $$ >> '${pids}'; sh -c 'echo $$ >> "$0"; sleep 60' '${pids}'`,
			),
		);
		const stderr = spyStderr();
		let merged: unknown;
		try {
			// #4485 guess
			merged = queueGit(work, {
				mergeTimeoutMs: 2000,
				gateGraceMs: 500,
			}).mergeMembers(seed, [lone], { fresh: true }).result;
		} finally {
			restoreStderr();
		}
		expect(merged).toMatchObject({
			kind: "refused",
			name: "a",
			reason: expect.stringMatching(
				/^its gates ran past their 2 s limit and were ended, every process they started with them/,
			),
		});
		const started = fs.readFileSync(pids, "utf8").trim().split("\n");
		expect(started).toHaveLength(2);
		expect(started.filter(isLive)).toEqual([]);
		expect(stderr.mock.calls.join("")).toContain(
			"queue-lander: queue/a's merge refused: its gates ran past their 2 s limit",
		);
	});

	it("gives the merges to `started` before the batch's gates where the Actions run repeats the rest, and never where it does not (#4573)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 1 },
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];
		const calls = stubHooks(
			["pre-commit"],
			'case "$*" in --gates=batch) echo fixed > fix.txt && git add fix.txt ;; esac\n',
		);
		const started: { sha: string; before: string[] }[] = [];
		const record = (at: string) => started.push({ sha: at, before: calls() });

		const merged = stubGatedGit({
			ciRepeats: true,
		}).mergeMembers(seed, members, { started: record }).result;

		expect(started).toHaveLength(1);
		expect(started[0]?.before).toEqual([
			"pre-commit --gates=merge",
			"pre-commit --gates=merge",
		]);
		const sha = merged.kind === "merged" ? merged.sha : "";
		git(work, "fetch", "-q", work, sha);
		expect(git(work, "rev-parse", `${sha}^`)).toBe(started[0]?.sha);
		stubGatedGit().mergeMembers(seed, members, { started: record });
		expect(started).toHaveLength(1);
	});

	it("gives `started` only the whole batch's merges, not each member's re-merge after its gates refuse (#4573)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 1 },
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 2 },
		];
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=batch) [ -f b.txt ] && exit 1 ;; esac\n',
		);
		const started: string[] = [];

		expect(
			stubGatedGit({ ciRepeats: true }).mergeMembers(seed, members, {
				started: (sha) => started.push(sha),
			}).result,
		).toMatchObject({ kind: "refused", name: "b" });
		expect(started).toHaveLength(1);
	});

	it("names the member the batch's gates refuse alone, not the last one the refusal fell on (#4545)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 1 },
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 2 },
		];
		stubHooks(["pre-commit"], onBatchPass("[ -f b.txt ] && exit 1"));

		expect(queueGit(work).mergeMembers(seed, members).result).toMatchObject({
			kind: "refused",
			name: "b",
		});
	});

	it("names the member its own merge gates refuse on the stack, merging none again alone as a batch refusal does (#7050)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = ["p", "q", "r"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		const calls = stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(stubGatedGit().mergeMembers(seed, members).result).toMatchObject({
			kind: "refused",
			name: "q",
		});
		expect(calls()).toEqual([
			"pre-commit --gates=merge",
			"pre-commit --gates=merge",
		]);
	});

	it("leaves out each member its own gates refuse on the stack but pass alone, merging the rest in the same pass (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const main = commitWithoutCheckout("main", seed);
		const members = ["p", "q", "r", "s"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f p.txt ] && { [ -f q.txt ] || [ -f s.txt ]; } && exit 1 ;; esac\nexit 0\n',
		);

		const { result, deferred } = stubGatedGit().mergeMembers(main, members, {
			defer: { onto: main, names: ["q", "r", "s"] },
		});

		expect(deferred).toEqual(["q", "s"]);
		const sha = result.kind === "merged" ? result.sha : "";
		git(work, "fetch", "-q", work, sha);
		expect(
			git(work, "ls-tree", "--name-only", sha)
				.split("\n")
				.filter((f) => /^[pqrs]\.txt$/.test(f)),
		).toEqual(["p.txt", "r.txt"]);
	});

	it("returns the refusal of a member that fails alone as well, carrying the members left out before it (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const main = commitWithoutCheckout("main", seed);
		const members = ["p", "q", "r"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f r.txt ] && exit 1; [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(
			stubGatedGit().mergeMembers(main, members, {
				defer: { onto: main, names: ["q", "r"] },
			}),
		).toMatchObject({
			result: { kind: "refused", name: "r" },
			deferred: ["q"],
			alone: { kind: "refused", name: "r" },
		});
	});

	it("returns the first member's refusal, with its merge alone, where every member is left out, deferring the rest (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const base = commitWithoutCheckout("x", seed);
		const main = commitWithoutCheckout("main", seed);
		const members = ["p", "q"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -f x.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(
			stubGatedGit().mergeMembers(base, members, {
				defer: { onto: main, names: ["p", "q"] },
			}),
		).toMatchObject({
			result: { kind: "refused", name: "p" },
			deferred: ["q"],
			alone: { kind: "merged" },
		});
	});

	it("keeps the linked node_modules through the reset past a member left out, where .gitignore matches directories only (#7080)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const main = commitAt("main", seed, () =>
			fs.writeFileSync(path.join(work, ".gitignore"), "node_modules/\n"),
		);
		const members = ["p", "q", "r"].map((name, i) => ({
			name,
			sha: commitWithoutCheckout(name, seed),
			pushedAt: i,
		}));
		fs.mkdirSync(path.join(work, "node_modules"));
		fs.writeFileSync(path.join(work, "node_modules", "marker"), "");
		stubHooks(
			["pre-commit"],
			'case "$*" in --gates=merge) [ -e node_modules/marker ] || exit 1; [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
		);

		expect(
			stubGatedGit().mergeMembers(main, members, {
				defer: { onto: main, names: ["q", "r"] },
			}),
		).toMatchObject({ result: { kind: "merged" }, deferred: ["q"] });
	});

	describe("merging the same stack again (#7253)", () => {
		const merges = (sha: string) => {
			git(work, "fetch", "-q", work, sha);
			return git(work, "log", "--format=%H %s", `${sha}`)
				.split("\n")
				.filter((l) => / Merge queue\//.test(l));
		};
		const mergeOf = (sha: string, name: string) =>
			merges(sha).find((l) => l.includes(` Merge queue/${name} `));
		it("re-merges only from a retaken member, keeping the merges before it", () => {
			const seed = git(work, "rev-parse", "HEAD");
			const [a, b, c] = ["a", "b", "c"].map((name, i) => ({
				name,
				sha: commitWithoutCheckout(name, seed),
				pushedAt: i,
			}));
			if (!a || !b || !c) throw new Error("three members");
			const calls = stubHooks(["pre-commit"]);
			const g = stubGatedGit();
			const first = mergedSha(g.mergeMembers(seed, [a, b, c]).result);
			const moved = {
				...b,
				sha: commitAt("b", b.sha, () =>
					fs.writeFileSync(path.join(work, "b2.txt"), "b2"),
				),
			};
			const ran = calls().length;

			const again = mergedSha(g.mergeMembers(seed, [a, moved, c]).result);

			expect(
				calls()
					.slice(ran)
					.map((l) => l.trimEnd()),
			).toEqual([
				"pre-commit --gates=merge",
				"pre-commit --gates=merge",
				"pre-commit",
			]);
			expect(mergeOf(again, "a")).toBe(mergeOf(first, "a"));
			expect(mergeOf(again, "b")).not.toBe(mergeOf(first, "b"));
			expect(git(work, "show", `${again}:b2.txt`)).toBe("b2");
		});

		it("re-merges only the members after one dropped mid-stack, onto the last good merge", () => {
			const seed = git(work, "rev-parse", "HEAD");
			const clash = (body: string) => () =>
				fs.writeFileSync(path.join(work, "clash.md"), body);
			const a = {
				name: "a",
				sha: commitAt("a", seed, clash("one")),
				pushedAt: 1,
			};
			const b = {
				name: "b",
				sha: commitAt("b", seed, clash("two")),
				pushedAt: 2,
			};
			const c = {
				name: "c",
				sha: commitWithoutCheckout("c", seed),
				pushedAt: 3,
			};
			const calls = stubHooks(["pre-commit"]);
			const g = stubGatedGit();
			expect(g.mergeMembers(seed, [a, b, c]).result).toMatchObject({
				kind: "conflict",
				name: "b",
			});
			const ran = calls().length;

			const merged = mergedSha(g.mergeMembers(seed, [a, c]).result);

			expect(
				calls()
					.slice(ran)
					.map((l) => l.trimEnd()),
			).toEqual(["pre-commit --gates=merge", "pre-commit"]);
			expect(merges(merged)).toHaveLength(2);
		});

		it("defers a member after a kept prefix as it would after that prefix merged anew", () => {
			const seed = git(work, "rev-parse", "HEAD");
			const main = commitWithoutCheckout("main", seed);
			const p = {
				name: "p",
				sha: commitWithoutCheckout("p", seed),
				pushedAt: 1,
			};
			const q = {
				name: "q",
				sha: commitWithoutCheckout("q", seed),
				pushedAt: 2,
			};
			stubHooks(
				["pre-commit"],
				'case "$*" in --gates=merge) [ -f p.txt ] && [ -f q.txt ] && exit 1 ;; esac\nexit 0\n',
			);
			const g = stubGatedGit();
			mergedSha(g.mergeMembers(main, [p]).result);

			const { result, deferred } = g.mergeMembers(main, [p, q], {
				defer: { onto: main, names: ["q"] },
			});

			expect(deferred).toEqual(["q"]);
			expect(merges(mergedSha(result))).toHaveLength(1);
		});
	});

	it("commits what the batch's gates stage on top of the merges, as a member's commit took its hook's edits (#4545)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const members = [
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 1 },
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];
		stubHooks(
			["pre-commit"],
			onBatchPass("echo fixed > fix.txt && git add fix.txt"),
		);

		const merged = stubGatedGit().mergeMembers(seed, members).result;

		expect(merged.kind).toBe("merged");
		const sha = merged.kind === "merged" ? merged.sha : "";
		git(work, "fetch", "-q", work, sha);
		expect(git(work, "log", "-1", "--format=%s", sha)).toBe(
			"Take the batch's gate fixes",
		);
		expect(git(work, "show", `${sha}:fix.txt`)).toBe("fixed");
		expect(git(work, "log", "-1", "--format=%s", `${sha}^`)).toMatch(
			/^Merge queue\/b /,
		);
	});

	it("gates a batch member staging a shell path in a merge tree linking the checkout's node_modules and worktreeLinks, so the format gate's loadShfmt finds shfmt (#5451)", () => {
		fs.writeFileSync(path.join(work, ".gitignore"), "node_modules\n.fmt\n");
		fs.mkdirSync(path.join(work, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(work, ".claude/workflow-core.json"),
			JSON.stringify({ worktreeLinks: [".fmt"] }),
		);
		const seed = commit("declare links");
		const core = path.join(tmp, "core");
		copyRequireClosure(core, OWN_CORE, ["scripts/lib/formatters.js"]);
		fs.mkdirSync(path.join(work, "node_modules", "@wasm-fmt"), {
			recursive: true,
		});
		fs.symlinkSync(
			path.join(OWN_CORE, "node_modules", "@wasm-fmt", "shfmt"),
			path.join(work, "node_modules", "@wasm-fmt", "shfmt"),
		);
		fs.mkdirSync(path.join(work, ".fmt"));
		fs.writeFileSync(path.join(work, ".fmt", "rules"), "");
		const members = [
			{
				name: "a",
				sha: commitAt("a", seed, () =>
					fs.writeFileSync(path.join(work, "a.sh"), "echo a\n"),
				),
				pushedAt: 1,
			},
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];
		vi.stubEnv("WFC_SHFMT", undefined);
		stubHooks(
			["pre-commit"],
			`node -e 'process.exit(require(${JSON.stringify(path.join(core, "scripts/lib/formatters.js"))}).loadShfmt() ? 0 : 1)' && [ -f .fmt/rules ] || exit 1\n`,
		);

		const merged = stubGatedGit().mergeMembers(seed, members).result;
		expect(merged.kind, JSON.stringify(merged)).toBe("merged");
		expect(
			fs.existsSync(path.join(work, "node_modules", "@wasm-fmt", "shfmt")),
		).toBe(true);
		expect(fs.existsSync(path.join(work, ".fmt", "rules"))).toBe(true);
	});

	it("throws, merging nothing, where node_modules cannot be linked into the merge tree, as onto tracking its own copy is a setup fault (#5451)", () => {
		fs.mkdirSync(path.join(work, "node_modules"));
		fs.writeFileSync(path.join(work, "node_modules", "tracked.js"), "");
		const seed = commit("track node_modules");
		const members = [
			{ name: "a", sha: commitWithoutCheckout("a", seed), pushedAt: 1 },
			{ name: "b", sha: commitWithoutCheckout("b", seed), pushedAt: 2 },
		];

		expect(() => stubGatedGit().mergeMembers(seed, members)).toThrow(
			/could not link node_modules into/,
		);
	});

	describe("a batch tree judged whole on its guard-registry faults (#4807)", () => {
		const guard = "scripts/guard-pair.sh";
		const staleMain = () => {
			buildInto(work, {
				claude: region(
					"- Pairs hold. **Enforced** (#4807): `scripts/guard-pair.sh` denies it.",
				),
				files: {
					[guard]: "#!/bin/sh\nexit 2\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(guard),
				},
			});
			reviewIn(work, [guard], buildOwnClaimsEnv(work));
			commit("registry");
			fs.writeFileSync(path.join(work, guard), "#!/bin/sh\nexit 3\n");
			const main = commit("expire the row");
			git(work, "push", "-q", "origin", `${main}:main`);
			return main;
		};
		const buildMember = (name: string, sha: string) => ({
			name,
			sha,
			pushedAt: 1,
		});
		const staleRow = {
			severity: "FAIL",
			tag: "stale",
			file: guard,
			match: guard,
			message: `${guard}'s row is stale`,
		};

		it("holds a lone member whose only stale row main holds too as stale-base, naming the row, off the real checker", () => {
			const main = staleMain();
			const a = commitWithoutCheckout("a", main);

			const r = realRegistryGit().mergeMembers(main, [
				buildMember("a", a),
			]).result;
			expect(r.kind).toBe("stale-base");
			if (r.kind !== "stale-base") return;
			expect(r.onto).toBe(main);
			expect(r.rows).toEqual([expect.stringContaining(guard)]);
		});

		describe("off a seeded reading of each tree's faults (#7334)", () => {
			const faultsFile = "registry-faults.json";
			const readRegistry = (sha: string) =>
				git(work, "ls-tree", "--name-only", sha, faultsFile) === ""
					? { outcome: "PASS", findings: [] }
					: JSON.parse(git(work, "show", `${sha}:${faultsFile}`));
			const writeFaults =
				(...findings: unknown[]) =>
				() =>
					fs.writeFileSync(
						path.join(work, faultsFile),
						JSON.stringify({ outcome: "FAIL", findings }),
					);
			const seededMain = () =>
				commitAt(
					"expire the row",
					git(work, "rev-parse", "HEAD"),
					writeFaults(staleRow),
				);

			it("holds a merged batch whose only stale row main holds too as stale-base, naming the row", () => {
				const main = seededMain();
				const a = commitWithoutCheckout("a", main);
				const b = commitWithoutCheckout("b", main);

				const r = stubGatedGit({ readRegistry }).mergeMembers(main, [
					buildMember("a", a),
					buildMember("b", b),
				]).result;
				expect(r.kind).toBe("stale-base");
				if (r.kind !== "stale-base") return;
				expect(r.onto).toBe(main);
				expect(r.rows).toEqual([expect.stringContaining(guard)]);
			});

			it("refuses a batch adding a stale row a clean main lacks, naming its member", () => {
				const clean = git(work, "rev-parse", "HEAD");
				const a = commitAt("a", clean, writeFaults(staleRow));

				const r = stubGatedGit({ readRegistry }).mergeMembers(clean, [
					buildMember("a", a),
				]).result;
				expect(r).toMatchObject({ kind: "refused", name: "a" });
				expect(r.kind === "refused" && r.reason).toContain(guard);
			});

			it("merges a batch carrying the re-anchor", () => {
				const main = seededMain();
				const fix = commitAt("fix", main, () =>
					fs.rmSync(path.join(work, faultsFile)),
				);

				expect(
					stubGatedGit({ readRegistry }).mergeMembers(main, [
						buildMember("fix", fix),
					]).result,
				).toEqual({
					kind: "merged",
					sha: fix,
				});
			});
		});

		describe("off a checker that gives no reading (#4904)", () => {
			const core = () => path.join(tmp, "plugin");
			const checker = (body: string) =>
				stubCoreScript(core(), "scripts/check-guard-registry.js", body);
			const envelope = (outcome: string) =>
				`process.stdout.write(${JSON.stringify(JSON.stringify({ outcome, summary: `${outcome}: stub` }))});\n`;
			beforeEach(() => {
				asAdopter();
				vi.stubEnv("WORKFLOW_CORE_DIR", core());
			});

			it("merges a batch whose stale row its checker SKIPped, saying so, as a SKIP gates nothing (mantahostels#155)", () => {
				const main = git(work, "rev-parse", "HEAD");
				const a = commitWithoutCheckout("a", main);
				checker(
					`process.stdout.write(${JSON.stringify(JSON.stringify({ outcome: "SKIP", summary: "SKIP: stub", findings: [staleRow] }))});\n`,
				);
				const stderr = spyStderr();
				try {
					expect(
						realRegistryGit().mergeMembers(main, [buildMember("a", a)]).result,
					).toEqual({
						kind: "merged",
						sha: a,
					});
				} finally {
					restoreStderr();
				}
				expect(stderr.mock.calls.join("")).toMatch(
					new RegExp(
						`check-guard-registry\\.js over ${a.slice(0, 7)}[0-9a-f]* skipped, so no guard-registry fault was judged: SKIP: stub`,
					),
				);
			});

			it("throws a plain error, naming the commit, on a BROKEN envelope and on output that is no envelope", () => {
				const main = git(work, "rev-parse", "HEAD");
				const a = commitWithoutCheckout("a", main);
				const g = realRegistryGit();
				const fault = () => {
					try {
						g.mergeMembers(main, [buildMember("a", a)]);
					} catch (err) {
						expect(err).not.toBeInstanceOf(TransientFault);
						return String(err);
					}
					return "no throw";
				};

				checker(envelope("BROKEN"));
				expect(fault()).toMatch(
					new RegExp(
						`check-guard-registry\\.js over ${a.slice(0, 7)}[0-9a-f]* could not judge it: BROKEN: stub$`,
					),
				);
				checker("process.stderr.write('boom\\n'); process.exit(2);\n");
				expect(fault()).toMatch(/gave no --json envelope \(exit 2\): boom$/);
			});

			it("throws a TransientFault where the checker outruns the merge timeout", () => {
				const main = git(work, "rev-parse", "HEAD");
				const a = commitWithoutCheckout("a", main);
				checker("setTimeout(() => {}, 60_000);\n");

				// #4485 guess
				let thrown: unknown;
				try {
					realRegistryGit({ mergeTimeoutMs: 3000 }).mergeMembers(main, [
						buildMember("a", a),
					]);
				} catch (err) {
					thrown = err;
				}
				expect(thrown).toBeInstanceOf(TransientFault);
				expect(String(thrown)).toContain("timed out after 3 s");
			});
		});
	});
});

describe("the adapters", () => {
	it("compare-and-deletes a queue ref only at the sha it was given, keeping one that moved and telling one gone", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a1 = commitAt("a", seed);
		const a2 = commit("a2");
		git(work, "push", "-q", "origin", `${a2}:refs/heads/queue/a`);
		const g = stubGatedGit();

		expect(g.deleteRef("queue/a", a1)).toBe("moved");
		expect(git(remote, "rev-parse", "queue/a")).toBe(a2);
		expect(g.deleteRef("queue/a", a2)).toBe("deleted");
		expect(g.deleteRef("queue/a", a2)).toBe("gone");
		expect(remoteHeads()).not.toContain("queue/a");
	});

	it("returns the remote's refusal of a push to main, as a ruleset's, and throws on a main that moved under it", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = commit("a");
		const hook = path.join(remote, "hooks", "pre-receive");
		fs.writeFileSync(
			hook,
			"#!/bin/sh\necho 'GH013: rule violations' >&2\nexit 1\n",
			{
				mode: 0o755,
			},
		);
		const g = stubGatedGit();

		expect(g.pushMain(a, [])).toEqual({
			kind: "refused",
			line: expect.stringMatching(/^! \[remote rejected\] .*main/),
		});
		expect(git(remote, "rev-parse", "main")).toBe(seed);
		fs.rmSync(hook);
		const b = commit("b");
		expect(g.pushMain(b, [])).toEqual({ kind: "pushed" });
		git(work, "checkout", "-q", "--detach", seed);
		const c = commit("c");
		expect(() => g.pushMain(c, [])).toThrow();
		expect(git(remote, "rev-parse", "main")).toBe(b);
	});

	describe("ruleFailures reads the push's rule-suite record (#6428)", () => {
		let asked: string[] = [];
		beforeEach(() => {
			asked = [];
		});
		const suites =
			(...evaluations: Record<string, string>[]) =>
			(api: string) => {
				asked.push(api);
				return api.includes("?")
					? [
							{ id: 4, after_sha: "a1" },
							{ id: 7, after_sha: "a1" },
							{ id: 9, after_sha: "b1" },
						]
					: { id: 7, rule_evaluations: evaluations };
			};

		it("returns the failing rules of the sha's newest record, read from the code repo's main", () => {
			const g = stubGatedGit({
				readRuleSuite: suites(
					{
						rule_type: "required_status_checks",
						result: "fail",
						details: 'Required status check "Suite passed" is expected.',
					},
					{ rule_type: "non_fast_forward", result: "pass" },
				),
			});

			expect(g.ruleFailures("a1")).toEqual([
				{
					rule: "required_status_checks",
					details: 'Required status check "Suite passed" is expected.',
				},
			]);
			expect(asked[0]).toMatch(
				/rule-suites\?ref=refs\/heads\/main&rule_suite_result=fail&.*per_page=100/,
			);
			expect(asked[1]).toMatch(/rule-suites\/7$/);
		});

		it("returns null where no failed record names the sha", () => {
			expect(
				stubGatedGit({ readRuleSuite: suites() }).ruleFailures("c1"),
			).toBeNull();
			expect(asked).toHaveLength(1);
		});
	});

	it("pushes main only while each leased queue ref holds its leased sha, leaving the refs as they are (#5326)", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed);
		const b = pushQueue("b", seed);
		const g = stubGatedGit();
		const leases = [
			{ name: "a", sha: a },
			{ name: "b", sha: b },
		];

		expect(g.pushMain(a, leases)).toEqual({ kind: "pushed" });
		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(git(remote, "rev-parse", "queue/a")).toBe(a);
		git(work, "push", "-q", "origin", ":refs/heads/queue/b");
		git(work, "checkout", "-q", "--detach", a);
		const c = commit("c");
		expect(g.pushMain(c, leases)).toEqual({ kind: "lease-lost", names: ["b"] });
		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(remoteHeads()).not.toContain("queue/b");
	});

	it("throws on a push to main GitHub refused on its own internal fault, for the run to retry, rather than returning it as a refusal (#4497)", () => {
		const a = commit("a");
		const hook = path.join(work, ".git", "hooks", "pre-push");
		fs.writeFileSync(
			hook,
			"#!/bin/sh\necho ' ! [remote rejected] HEAD -> main (fatal error in commit_refs_rules)' >&2\nexit 1\n",
			{ mode: 0o755 },
		);

		expect(() => stubGatedGit().pushMain(a, [])).toThrow(
			/fatal error in commit_refs_rules/,
		);
	});

	it("returns the remote's refusal of a push to main though its pre-push hook quoted a network fault (#4513)", () => {
		const a = commit("a");
		fs.writeFileSync(
			path.join(work, ".git", "hooks", "pre-push"),
			"#!/bin/sh\necho 'test said: Connection reset' >&2\n",
			{ mode: 0o755 },
		);
		fs.writeFileSync(
			path.join(remote, "hooks", "pre-receive"),
			"#!/bin/sh\necho 'GH013: rule violations' >&2\nexit 1\n",
			{ mode: 0o755 },
		);

		expect(stubGatedGit().pushMain(a, [])).toEqual({
			kind: "refused",
			line: expect.stringMatching(/^! \[remote rejected\] .*main/),
		});
	});

	it("throws a push whose hook quoted a network fault as a refusal, never a fault to retry (#4513)", () => {
		const a = commit("a");
		fs.writeFileSync(
			path.join(work, ".git", "hooks", "pre-push"),
			"#!/bin/sh\necho 'test said: Connection reset' >&2\nexit 1\n",
			{ mode: 0o755 },
		);

		let thrown: unknown;
		try {
			stubGatedGit().pushMain(a, []);
		} catch (err) {
			thrown = err;
		}

		expect(thrown).toBeInstanceOf(PushRefused);
		expect((thrown as { stderr: string }).stderr).toContain("Connection reset");
	});

	it("creates a dropped ref, takes it made already at the same sha, refuses it at another, and lists it", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = commit("a");
		git(work, "push", "-q", "origin", `${a}:refs/heads/queue/a`);
		const g = stubGatedGit();

		g.createRef("dropped/a", a);
		g.createRef("dropped/a", a);
		expect(() => g.createRef("dropped/a", seed)).toThrow(/stale info/);
		expect(git(remote, "rev-parse", "dropped/a")).toBe(a);
		expect(g.refs().dropped).toEqual([{ ref: "dropped/a", sha: a }]);
	});

	it("lists the dropped refs a remote naming the tracker holds, and only that remote's, and deletes one there by name (#5539, #5629)", () => {
		const a = commit("a");
		const config = path.join(work, ".claude", "workflow-core.json");
		fs.mkdirSync(path.dirname(config), { recursive: true });
		fs.writeFileSync(config, JSON.stringify({ tracker: "acme/tracker" }));
		for (const [name, ref] of [
			["tracker", "dropped/a"],
			["other", "dropped/b"],
		] as const) {
			const bare = bareRepo.instantiate(path.join(tmp, `${name}.git`));
			const url = `https://github.com/acme/${name}.git`;
			git(work, "config", `url.${bare}.insteadOf`, url);
			git(work, "remote", "add", name === "tracker" ? "archive" : name, url);
			git(
				work,
				"push",
				"-q",
				bare,
				`${a}:refs/heads/${ref}`,
				`${a}:refs/heads/main`,
			);
		}

		const g = stubGatedGit();
		const { dropped, trackerDropped } = g.refs();

		expect(dropped).toEqual([]);
		expect(trackerDropped).toEqual([
			{ ref: "dropped/a", sha: a, remote: "archive" },
		]);

		expect(g.deleteRef("dropped/a", a, "archive")).toBe("deleted");
		expect(g.refs().trackerDropped).toEqual([]);
		expect(
			git(path.join(tmp, "tracker.git"), "branch", "--list"),
		).not.toContain("dropped/a");
	});

	it("merges a lone member descending from main as a new commit where asked fresh, never its own sha", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = commitWithoutCheckout("a", seed);
		const g = stubGatedGit();
		g.refs();
		const member = { name: "a", sha: a, pushedAt: 1 };

		expect(g.mergeMembers(seed, [member]).result).toEqual({
			kind: "merged",
			sha: a,
		});
		const fresh = g.mergeMembers(seed, [member], { fresh: true }).result;

		expect(fresh.kind).toBe("merged");
		const sha = fresh.kind === "merged" ? fresh.sha : "";
		expect(sha).not.toBe(a);
		expect(git(work, "rev-parse", `${sha}^2`)).toBe(a);
		expect(git(work, "rev-parse", `${sha}^1`)).toBe(seed);
	});

	describe("a generated-only file (#4541)", () => {
		const genFile = "gen.list";
		const generated = new Map([[genFile, { generator: "gen.js" }]]);
		const txtsAt = (sha: string) =>
			git(work, "ls-tree", "-r", "--name-only", sha)
				.split("\n")
				.filter((f) => f.endsWith(".txt"));
		const tracked = `require("node:child_process").execFileSync("git", ["ls-files", "*.txt"], { encoding: "utf8" }).split("\\n").filter(Boolean).sort()`;
		const listing = `require("node:fs").writeFileSync("${genFile}", ${tracked}.join("\\n") + "\\n");`;
		const counting = `require("node:fs").writeFileSync("${genFile}", ${tracked}.length + "\\n");`;
		const runGen = () =>
			expect(
				runInProcess(path.join(work, "gen.js"), [], { cwd: work }).status,
			).toBe(0);
		const seeded = (body: string) => {
			fs.writeFileSync(path.join(work, "gen.js"), body);
			fs.writeFileSync(path.join(work, "seed-gen.txt"), "seed-gen");
			git(work, "add", "-A");
			runGen();
			return commit("seed-gen");
		};
		const pushGenerated = (name: string, from: string, extra?: () => void) =>
			commitAt(name, from, () => {
				extra?.();
				fs.writeFileSync(path.join(work, `${name}.txt`), name);
				git(work, "add", "-A");
				runGen();
			});
		const clash = (body: string) => () =>
			fs.writeFileSync(path.join(work, "clash.md"), body);
		const members = (a: string, b: string) => [
			{ name: "a", sha: a, pushedAt: 1 },
			{ name: "b", sha: b, pushedAt: 2 },
		];
		const genAt = (sha: string) =>
			`${git(work, "show", `${sha}:${genFile}`)}\n`;
		const merge = (
			seed: string,
			a: string,
			b: string,
			{
				ciRepeats = false,
				started,
			}: { ciRepeats?: boolean; started?: (sha: string) => void } = {},
		) => {
			const g = stubGatedGit({ regenerated: generated, ciRepeats });
			g.refs();
			return g.mergeMembers(seed, members(a, b), { started }).result;
		};
		it("lands a merge whose text-merged copy is clean but stale", () => {
			const seed = seeded(counting);
			const a = pushGenerated("a", seed);
			const b = pushGenerated("b", seed);
			expect(genAt(a)).toBe(genAt(b));

			const sha = mergedSha(merge(seed, a, b));

			expect(genAt(sha)).toBe(`${Number(genAt(a)) + 1}\n`);
		});

		it("lands a merge whose only conflict is the generated file", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed);
			const b = pushGenerated("b", seed);

			const sha = mergedSha(merge(seed, a, b));

			expect(genAt(sha)).toBe(`${txtsAt(sha).sort().join("\n")}\n`);
			expect(txtsAt(sha)).toEqual(expect.arrayContaining(["a.txt", "b.txt"]));
		});

		it("renders with the merged tree's generator, a member's change to it included", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed, () =>
				fs.writeFileSync(path.join(work, "gen.js"), counting),
			);
			const b = pushGenerated("b", seed);

			const sha = mergedSha(merge(seed, a, b));

			expect(genAt(sha)).toBe(`${txtsAt(sha).length}\n`);
		});

		it("renders once per stack, in a commit the sha given to `started` carries (#7253)", () => {
			const runs = path.join(tmp, "gen.runs");
			const seed = seeded(
				`require("node:fs").appendFileSync(${JSON.stringify(runs)}, "run\\n");${listing}`,
			);
			const a = pushGenerated("a", seed);
			const b = pushGenerated("b", seed);
			fs.rmSync(runs, { force: true });
			const started: string[] = [];

			const sha = mergedSha(
				merge(seed, a, b, {
					ciRepeats: true,
					started: (at) => started.push(at),
				}),
			);

			expect(fs.readFileSync(runs, "utf8")).toBe("run\n");
			expect(started).toEqual([sha]);
			expect(git(work, "log", "-1", "--format=%s", sha)).toBe(
				"Regenerate the batch's derived files",
			);
			expect(genAt(sha)).toBe(`${txtsAt(sha).sort().join("\n")}\n`);
		});

		it("renders nothing where every member is already on the base, its stale copy left as it is (#7253)", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed);
			git(work, "checkout", "-q", "--detach", a);
			fs.writeFileSync(path.join(work, "late.txt"), "late");
			git(work, "add", "-A");
			const onto = commit("late, unrendered");

			expect(mergedSha(merge(onto, a, seed))).toBe(onto);
		});

		it("still drops a merge conflicting in any other file, naming that file", () => {
			const seed = seeded(listing);
			const a = commitAt("a", seed, clash("one"));
			const b = commitAt("b", seed, clash("two"));

			expect(merge(seed, a, b)).toEqual({
				kind: "conflict",
				name: "b",
				files: ["clash.md"],
			});
		});

		it("drops a merge conflicting in the generated file and another, naming both", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed, clash("one"));
			const b = pushGenerated("b", seed, clash("two"));

			expect(merge(seed, a, b)).toEqual({
				kind: "conflict",
				name: "b",
				files: ["clash.md", genFile],
			});
		});

		it("drops a merge whose member deleted the generated file, rather than render it back", () => {
			const seed = seeded(listing);
			const a = pushGenerated("a", seed);
			const b = commitAt("b", seed, () => fs.rmSync(path.join(work, genFile)));

			expect(merge(seed, a, b)).toEqual({
				kind: "conflict",
				name: "b",
				files: [genFile],
			});
		});
	});

	it("regenerates an adopter's read-edges with its resolved core's generator, WFC_PLUGIN_ROOT unset, dropping no member (#5309)", () => {
		vi.stubEnv("WFC_PLUGIN_ROOT", undefined);
		const edges = "docs/test-read-edges.json";
		const generator = path.resolve(__dirname, "../generate-test-read-edges.js");
		const render = () => {
			git(work, "add", "-A");
			expect(runInProcess(generator, [], { cwd: work }).status).toBe(0);
		};
		asAdopter();
		fs.mkdirSync(path.join(work, "docs"), { recursive: true });
		for (const name of ["a", "b"])
			fs.writeFileSync(path.join(work, "docs", `${name}.md`), name);
		render();
		const seed = commit("adopter seed");
		expect(
			fs.existsSync(path.join(work, "scripts/generate-test-read-edges.js")),
		).toBe(false);
		const pushRendered = (name: string) =>
			commitAt(name, seed, () => {
				fs.writeFileSync(
					path.join(work, `${name}.test.ts`),
					`import fs from "node:fs";\nimport path from "node:path";\nfs.readFileSync(path.resolve(__dirname, "docs/${name}.md"));\n`,
				);
				render();
			});
		const a = pushRendered("a");
		const b = pushRendered("b");
		const g = stubGatedGit();
		g.refs();

		const r = g.mergeMembers(seed, [
			{ name: "a", sha: a, pushedAt: 1 },
			{ name: "b", sha: b, pushedAt: 2 },
		]).result;

		expect(r.kind).toBe("merged");
		const sha = r.kind === "merged" ? r.sha : "";
		git(work, "checkout", "-q", "--detach", sha);
		const landed = fs.readFileSync(path.join(work, edges), "utf8");
		render();
		expect(fs.readFileSync(path.join(work, edges), "utf8")).toBe(landed);
		expect(landed).toContain("a.test.ts");
		expect(landed).toContain("b.test.ts");
	});

	describe("an adopter's tree whose hook resolves a core other than the lander's own install (#5314)", () => {
		const edges = "docs/test-read-edges.json";
		const twoMembers = () => {
			asAdopter();
			fs.mkdirSync(path.join(work, "docs"), { recursive: true });
			fs.writeFileSync(path.join(work, edges), "{}\n");
			const seed = commit("adopter seed");
			const members = ["a", "b"].map((name, i) => ({
				name,
				sha: commitAt(name, seed, () =>
					fs.writeFileSync(path.join(work, `${name}.md`), name),
				),
				pushedAt: i + 1,
			}));
			return { seed, members };
		};

		it("runs the read-edges generator and the registry checker from the core the tree resolves", () => {
			const core = path.join(tmp, "pinned-core");
			const ran = path.join(tmp, "ran");
			const stub = (rel: string, extra = "") =>
				stubCoreScript(
					core,
					rel,
					`require("node:fs").appendFileSync(${JSON.stringify(ran)}, ${JSON.stringify(`${rel}\n`)});\n${extra}`,
				);
			stub("scripts/generate-test-read-edges.js");
			stub(
				"scripts/check-guard-registry.js",
				`process.stdout.write(${JSON.stringify(JSON.stringify({ outcome: "OK", summary: "OK: stub" }))});\n`,
			);
			const { seed, members } = twoMembers();
			vi.stubEnv("WORKFLOW_CORE_DIR", core);

			const r = realRegistryGit().mergeMembers(seed, members).result;

			expect(r.kind).toBe("merged");
			const lines = fs.readFileSync(ran, "utf8").split("\n");
			expect(lines).toContain("scripts/generate-test-read-edges.js");
			expect(lines).toContain("scripts/check-guard-registry.js");
		});

		it("refuses the member whose merge meets a tree resolving no core, carrying the resolver's reason", () => {
			const { seed, members } = twoMembers();
			vi.stubEnv("WORKFLOW_CORE_DIR", undefined);
			vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(tmp, "config"));

			const r = stubGatedGit().mergeMembers(seed, members).result;

			expect(r).toMatchObject({ kind: "refused", name: "a" });
			expect(r.kind === "refused" ? r.reason : "").toMatch(
				/^its tree's scripts\/lib\/resolve-core\.js finds no workflow-core to run its gate scripts with: resolve-core: no workflow-core directory for pin none — WORKFLOW_CORE_DIR and WORKFLOW_CORE_CHECKOUT are unset/,
			);
		});
	});

	it("throws a merge that times out as a transient fault, for the run to retry, never a refusal that drops it", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = commitWithoutCheckout("a", seed);
		const b = commitWithoutCheckout("b", seed);
		const g = stubGatedGit({ mergeTimeoutMs: 1 });
		g.refs();

		expect(() =>
			g.mergeMembers(seed, [
				{ name: "a", sha: a, pushedAt: 1 },
				{ name: "b", sha: b, pushedAt: 2 },
			]),
		).toThrow(TransientFault);
	});

	it("logs a land or drop row a crash repeats once, and a take row each time", () => {
		fs.mkdirSync(markers(), { recursive: true });
		const logQueue = queueLogger(work);
		const m = { name: "a", sha: "a1" };

		for (const event of [
			"take",
			"land",
			"land",
			"take",
			"drop",
			"drop",
		] as const)
			logQueue(event, m);

		const rows = fs
			.readFileSync(queueLogFile(work), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l).event);
		expect(rows).toEqual(["take", "land", "take", "drop"]);
	});

	it("lists each queue ref with its logged push time, its committer time where the log names none at its sha", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed);
		const b = pushQueue("b", seed);
		const other = commit("other");
		git(work, "push", "-q", "origin", `${other}:main`);
		fs.mkdirSync(markers(), { recursive: true });
		const log = queueLogFile(work);
		const at = Date.now();
		logEnqueue(log, { ref: "refs/heads/queue/a", sha: a, at });
		logEnqueue(log, { ref: "refs/heads/queue/b", sha: a, at: at + 1000 });

		const { main, queue } = stubGatedGit().refs();

		expect(main).toBe(other);
		expect(queue).toEqual([
			{ name: "a", sha: a, pushedAt: at },
			{
				name: "b",
				sha: b,
				pushedAt: Number(git(work, "log", "-1", "--format=%ct", b)) * 1000,
			},
		]);
	});

	it("removes an empty loose object and fetches it again, so the step's retry reads it whole", () => {
		const seed = git(work, "rev-parse", "HEAD");
		const elsewhere = path.join(tmp, "elsewhere");
		git(tmp, "clone", "-q", remote, elsewhere);
		fs.writeFileSync(path.join(elsewhere, "a.txt"), "a");
		git(elsewhere, "add", "-A");
		git(
			elsewhere,
			"-c",
			"user.email=t@t",
			"-c",
			"user.name=t",
			"commit",
			"-qm",
			"a",
		);
		const a = git(elsewhere, "rev-parse", "HEAD");
		git(elsewhere, "push", "-q", "origin", `${a}:refs/heads/queue/a`);
		const g = stubGatedGit();
		g.refs();
		const object = path.join(
			work,
			".git",
			"objects",
			a.slice(0, 2),
			a.slice(2),
		);
		fs.chmodSync(object, 0o644);
		fs.writeFileSync(object, "");
		const member = { name: "a", sha: a, pushedAt: 1 };

		expect(() => g.mergeMembers(seed, [member])).toThrow(
			/^a broken git object, removed and fetched again: /,
		);

		expect(g.mergeMembers(seed, [member]).result).toEqual({
			kind: "merged",
			sha: a,
		});
	});

	it("reads back a verdict and a refusal another instance wrote", () => {
		const verdicts = path.join(markers(), "v.jsonl");
		fs.mkdirSync(markers(), { recursive: true });
		const LedgeredAt = "2026-11-06T12:00:00.000Z";
		vi.stubEnv("WFC_NOW", LedgeredAt);
		verdictLedger(verdicts).add("s1", ["b.ts", "a.ts"], {
			kind: "red",
			files: ["a.ts"],
		});
		verdictLedger(verdicts).add("s3", [], {
			kind: "red",
			files: ["a.ts"],
			retried: true,
		});
		verdictLedger(verdicts).add("s4", [], {
			kind: "red",
			files: [],
			noRun: true,
		});
		verdictLedger(verdicts).add("s5", [], {
			kind: "red",
			files: [],
			typecheck: ["a.js(1,1): error TS1: x"],
		});
		const cited = {
			kind: "red" as const,
			files: ["a.ts"],
			run: 31,
			failures: [
				{ file: "a.ts", test: "a > b", message: "expected 1", signature: "s" },
				{ file: "a.ts", test: "a > c" },
			],
		};
		verdictLedger(verdicts).add("s7", [], cited);
		verdictLedger(verdicts).add("s7", ["a.ts"], { kind: "green", named: 32 });
		verdictLedger(verdicts).add("s1", [], { kind: "green", run: 7 });
		verdictLedger(verdicts).add("s6", [], {
			kind: "green",
			run: 8,
			cleared: ["a.ts"],
		});
		verdictLedger(verdicts).add("s1", ["a.ts"], { kind: "green" }, 2);
		const noFile = {
			kind: "red" as const,
			files: [],
			jobs: ["Lint and types"],
		};
		verdictLedger(verdicts).add("s1", [], noFile, 0);
		expect(
			verdictLedger(verdicts).get("s1", ["a.ts", "b.ts"])?.verdict,
		).toEqual({
			kind: "red",
			files: ["a.ts"],
		});
		expect(verdictLedger(verdicts).get("s1", [])?.verdict).toEqual({
			kind: "green",
			run: 7,
		});
		expect(verdictLedger(verdicts).get("s6", [])?.verdict).toEqual({
			kind: "green",
			run: 8,
			cleared: ["a.ts"],
		});
		expect(verdictLedger(verdicts).get("s3", [])?.verdict).toEqual({
			kind: "red",
			files: ["a.ts"],
			retried: true,
		});
		expect(verdictLedger(verdicts).get("s7", [])?.verdict).toEqual(cited);
		expect(verdictLedger(verdicts).get("s7", ["a.ts"])?.verdict).toEqual({
			kind: "green",
			named: 32,
		});
		expect(verdictLedger(verdicts).get("s4", [])?.verdict).toEqual({
			kind: "red",
			files: [],
			noRun: true,
		});
		expect(verdictLedger(verdicts).get("s5", [])?.verdict).toEqual({
			kind: "red",
			files: [],
			typecheck: ["a.js(1,1): error TS1: x"],
		});
		expect(verdictLedger(verdicts).get("s4", [])?.at).toBe(
			Date.parse(LedgeredAt),
		);
		fs.appendFileSync(
			verdicts,
			`${JSON.stringify({ sha: "s5", files: [], verdict: { kind: "green" } })}\n`,
		);
		expect(verdictLedger(verdicts).get("s5", [])).toEqual({
			verdict: { kind: "green" },
			at: 0,
		});
		expect(verdictLedger(verdicts).get("s2", [])).toBeNull();
		expect(verdictLedger(verdicts).get("s1", ["a.ts"])).toBeNull();
		expect(verdictLedger(verdicts).get("s1", ["a.ts"], 2)?.verdict).toEqual({
			kind: "green",
		});
		expect(verdictLedger(verdicts).get("s1", [], 0)?.verdict).toEqual(noFile);
		const refused = refusedRecord(path.join(markers(), "r.jsonl"));
		refused.add("s1", "GH013: rule violations");
		expect(refusedRecord(path.join(markers(), "r.jsonl")).refusalOf("s1")).toBe(
			"GH013: rule violations",
		);
		expect(refused.refusalOf("s2")).toBeNull();
	});
});
