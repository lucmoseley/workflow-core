// @vitest-environment node
// #7782
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
	OWN_CORE,
	stubHooks,
	tmp,
	work,
} from "./lander-testkit.ts";
import { queueGit } from "./queue-lander-adapters.js";
import {
	mergedSha,
	realRegistryGit,
	stubCoreScript,
	stubGatedGit,
} from "./queue-lander-adapters-testkit.ts";
import { copyRequireClosure } from "./require-closure-testkit.ts";
import { buildEntry, type Row, writeRegister } from "./rulings-testkit.ts";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

// #4485
const require = createRequire(__filename);
const {
	TransientFault,
}: typeof import("./queue-lander.js") = require("./queue-lander.js");

landerSandbox({ coreHost: true });

const isLive = (pid: string) => {
	try {
		return !/\) [ZX] /.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
};

const onBatchPass = (body: string) =>
	`case "$*" in --gates=*) ;; *) ${body} ;; esac\n`;

describe("merging a batch", () => {
	it("merges two members that each record a ruling from one register state, conflict-free and keeping both entries (#7822)", () => {
		const record = (rows: readonly Row[]) => () =>
			writeRegister(work, rows, {});
		const base = commitAt(
			"register",
			git(work, "rev-parse", "HEAD"),
			record([buildEntry("R1")]),
		);
		const members = [
			{
				name: "a",
				sha: commitAt(
					"a",
					base,
					record([buildEntry("R1"), buildEntry("R10-1")]),
				),
				pushedAt: 1,
			},
			{
				name: "b",
				sha: commitAt(
					"b",
					base,
					record([buildEntry("R1"), buildEntry("R11-1")]),
				),
				pushedAt: 2,
			},
		];
		const sha = mergedSha(stubGatedGit().mergeMembers(base, members).result);
		const register = git(work, "show", `${sha}:.claude/rulings/register.jsonl`);
		expect(
			register
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l).id),
		).toEqual(["R1", "R10-1", "R11-1"]);
	});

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
