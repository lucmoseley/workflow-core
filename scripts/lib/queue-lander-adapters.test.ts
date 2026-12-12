// @vitest-environment node
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { bareRepoTemplate, defineTemplate } from "./git-fixture.ts";
import {
	commit,
	commitAt,
	commitWithoutCheckout,
	git,
	landerSandbox,
	markers,
	pushQueue,
	remote,
	remoteHeads,
	tmp,
	work,
} from "./lander-testkit.ts";
import {
	queueLogger,
	refusedRecord,
	verdictLedger,
} from "./queue-lander-adapters.js";
import { stubGatedGit } from "./queue-lander-adapters-testkit.ts";
import { logEnqueue, queueLogFile } from "./queue-log.js";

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
