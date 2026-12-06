// @vitest-environment node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	build,
	buildOwnClaimsEnv,
	hooksWiring,
	region,
	removeTemps,
	reviewIn,
	run as runRegistry,
	SELF_PLUGIN_HOOKS,
} from "./lib/guard-registry-testkit.ts";
import {
	dropRecord,
	pipelineRecord,
	redPathAtRest,
} from "./lib/lander-records.js";
import {
	commit,
	git,
	installStubTracker,
	landerSandbox,
	markers,
	pushQueue,
	remote,
	remoteHeads,
	runLander,
	stubHooks,
	stubRedWhile,
	stubTester,
	work,
} from "./lib/lander-testkit.ts";
import { logEnqueue, queueLogFile } from "./lib/queue-log.js";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

const stubTracker = installStubTracker();

landerSandbox({ coreHost: true });
afterEach(removeTemps);

// #4485

const START_LANDER = path.resolve(__dirname, "start-lander.js");
const ANCHORS = ".claude/guard-registry-anchors.json";

const pushQueueAt = (name: string, from: string, date: string) => {
	git(work, "checkout", "-q", "--detach", from);
	fs.writeFileSync(path.join(work, `${name}.txt`), name);
	git(work, "add", "-A");
	execFileSync(
		"git",
		["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", name],
		{ cwd: work, env: { ...process.env, GIT_COMMITTER_DATE: date } },
	);
	const sha = git(work, "rev-parse", "HEAD");
	git(work, "push", "-q", "origin", `${sha}:refs/heads/queue/${name}`);
	return sha;
};

describe("a run", () => {
	it("lands two queue refs onto main as one merged batch, ledgers it green and deletes both refs", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed);
		const b = pushQueue("b", seed);

		const r = await runLander(stubTester(0));

		expect(r.status).toBe(0);
		expect(r.stdout).toContain("exit no queue ref waits");
		const main = git(remote, "rev-parse", "main");
		expect(git(remote, "rev-list", "--count", `${seed}..${main}`)).toBe("4");
		expect(git(remote, "merge-base", "--is-ancestor", a, main)).toBe("");
		expect(git(remote, "merge-base", "--is-ancestor", b, main)).toBe("");
		expect(
			git(remote, "rev-list", "--first-parent", `${seed}..${main}`).split("\n"),
		).toHaveLength(2);
		expect(remoteHeads()).not.toContain("refs/heads/queue/");
		expect(remoteHeads()).not.toContain("refs/heads/lander/");
		expect(
			fs.readFileSync(path.join(markers(), ".landing-green-ledger"), "utf8"),
		).toContain(main);
	});

	it("runs the merge gate set on each member's merge and the batch set once, and no post-commit hook (#4545)", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		pushQueue("a", seed);
		pushQueue("b", seed);
		const calls = stubHooks(["pre-commit", "commit-msg", "post-commit"]);

		const r = await runLander(stubTester(0));

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("exit no queue ref waits");
		expect(calls()).toEqual([
			"pre-commit --gates=merge",
			"pre-commit --gates=merge",
			"pre-commit",
		]);
	});

	it("lands a lone queue ref that descends from main as pushed, with no merge commit", async () => {
		const a = pushQueue("a", git(work, "rev-parse", "HEAD"));

		const r = await runLander(stubTester(0));

		expect(r.status).toBe(0);
		expect(git(remote, "rev-parse", "main")).toBe(a);
	});

	it("merges refs in the order the queue log says they were pushed, not by their committer times", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueueAt("a", seed, "2026-11-02T00:00:00Z");
		const b = pushQueueAt("b", seed, "2026-11-01T00:00:00Z");
		fs.mkdirSync(markers(), { recursive: true });
		const log = queueLogFile(work);
		const at = Date.now();
		logEnqueue(log, { ref: "refs/heads/queue/a", sha: a, at: at - 2000 });
		logEnqueue(log, { ref: "refs/heads/queue/b", sha: b, at: at - 1000 });

		const r = await runLander(stubTester(0));

		expect(r.stdout).toContain("exit no queue ref waits");
		const merges = git(
			remote,
			"log",
			"--first-parent",
			"--format=%s",
			`${seed}..main`,
		).split("\n");
		expect(merges[0]).toMatch(/^Merge queue\/b /);
		expect(merges[1]).toMatch(/^Merge queue\/a /);
	});

	it("lands a lone ref that descends from a main that moved since its batch was taken, with no merge commit", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const moved = commit("moved");
		git(work, "push", "-q", "origin", `${moved}:main`);
		const a = pushQueue("a", moved);
		fs.mkdirSync(markers(), { recursive: true });
		pipelineRecord(path.join(markers(), ".queue-lander-batch.json")).write({
			line: [
				{
					slot: 0,
					members: [{ name: "a", sha: a, pushedAt: 1 }],
					deferred: [],
					dropped: [],
					onto: seed,
					integration: a,
					phase: "testing",
					...redPathAtRest(),
				},
			],
			search: null,
			depth: 2,
		});

		const r = await runLander(stubTester(0));

		expect(r.stdout).toContain(`merge-members onto ${moved.slice(0, 9)}`);
		expect(git(remote, "rev-parse", "main")).toBe(a);
	});

	it("settles a conflict in the anchors file with the registry merge driver and lands both refs", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		fs.mkdirSync(path.join(work, ".claude"), { recursive: true });
		const writeANCHORS = (rows: Record<string, string>) =>
			fs.writeFileSync(
				path.join(work, ANCHORS),
				`${JSON.stringify(rows, null, "\t")}\n`,
			);
		writeANCHORS({ "x.js": "0000" });
		const base = commit("anchors");
		git(work, "push", "-q", "origin", `${base}:main`);
		fs.writeFileSync(
			path.join(work, ".git", "info", "attributes"),
			`${ANCHORS} merge=registry-anchors\n`,
		);
		git(
			work,
			"config",
			"merge.registry-anchors.driver",
			`node ${shellQuote(path.resolve(__dirname, "merge-registry-anchors.js"))} %O %A %B`,
		);
		pushQueue("a", base, () =>
			writeANCHORS({ "a.js": "aaaa", "x.js": "0000" }),
		);
		pushQueue("b", base, () =>
			writeANCHORS({ "b.js": "bbbb", "x.js": "0000" }),
		);
		expect(seed).not.toBe(base);

		const r = await runLander(stubTester(0));

		expect(r.stdout).toContain("exit no queue ref waits");
		const main = git(remote, "rev-parse", "main");
		expect(JSON.parse(git(remote, "show", `${main}:${ANCHORS}`))).toEqual({
			"a.js": "aaaa",
			"b.js": "bbbb",
			"x.js": "0000",
		});
	});

	const libAHunks = "a1() { :; }\n\n\n\n\n\na2() { :; }\n";
	it.each([
		{
			why: "different libraries of one guard-registry row (#4514)",
			a: { file: "scripts/lib/a.sh", body: "a1() { exit 1; }\n" },
			b: { file: "scripts/lib/b.sh", body: "b() { exit 1; }\n" },
		},
		{
			why: "different hunks of one library of a guard-registry row, which git merges cleanly (#6784)",
			a: {
				file: "scripts/lib/a.sh",
				body: libAHunks.replace("a1() { :; }", "a1() { exit 1; }"),
			},
			b: {
				file: "scripts/lib/a.sh",
				body: libAHunks.replace("a2() { :; }", "a2() { exit 1; }"),
			},
		},
	])(
		"lands two refs that changed $why in one batch, the row carried",
		async (edit) => {
			const guard = "scripts/guard-pair.sh";
			const fixture = build({
				claude: region(
					"- Pairs hold. **Enforced** (#4514): `scripts/guard-pair.sh` denies it.",
				),
				files: {
					[guard]:
						'#!/bin/sh\nsource "$(dirname "$0")/lib/a.sh"\nsource "$(dirname "$0")/lib/b.sh"\nexit 2\n',
					"scripts/lib/a.sh": libAHunks,
					"scripts/lib/b.sh": "b() { :; }\n",
					[SELF_PLUGIN_HOOKS]: hooksWiring(guard),
				},
			});
			fs.cpSync(fixture, work, { recursive: true });
			const review = () => reviewIn(work, [guard], buildOwnClaimsEnv(work));
			review();
			const base = commit("registry");
			git(work, "push", "-q", "origin", `${base}:main`);
			fs.writeFileSync(
				path.join(work, ".git", "info", "attributes"),
				`${ANCHORS} merge=registry-anchors\n`,
			);
			git(
				work,
				"config",
				"merge.registry-anchors.driver",
				`node ${shellQuote(path.resolve(__dirname, "merge-registry-anchors.js"))} %O %A %B`,
			);
			const a = pushQueue("a", base, () => {
				fs.writeFileSync(path.join(work, edit.a.file), edit.a.body);
				review();
			});
			const b = pushQueue("b", base, () => {
				fs.writeFileSync(path.join(work, edit.b.file), edit.b.body);
				review();
			});
			const hooks = path.resolve(
				work,
				git(work, "rev-parse", "--git-common-dir"),
				"hooks",
			);
			fs.mkdirSync(hooks, { recursive: true });
			fs.writeFileSync(
				path.join(hooks, "pre-commit"),
				"#!/bin/sh\nWFC_RULES_DIR= WFC_RULES_FALLBACK_DIR= CLAUDE_CODE_SESSION_ID=lander WFC_ANCHOR_LOCKS='[]' exec node scripts/check-guard-registry.js --against HEAD\n",
				{ mode: 0o755 },
			);

			const r = await runLander(stubTester(0));

			expect(r.status, r.stderr).toBe(0);
			expect(r.stdout).not.toContain("drop-member");
			expect(r.stdout).toContain("exit no queue ref waits");
			const main = git(remote, "rev-parse", "main");
			expect(git(remote, "merge-base", "--is-ancestor", a, main)).toBe("");
			expect(git(remote, "merge-base", "--is-ancestor", b, main)).toBe("");
			git(work, "checkout", "-q", "--detach", main);
			const stale = runRegistry(work).json.warnings.filter(
				(w) => w.guard === guard,
			);
			expect(stale).toEqual([]);
			const refused = fs.readFileSync(
				`${process.env.WFC_GUARD_CODE_DIR}.refused`,
				"utf8",
			);
			expect(refused.split("\n")).toContain(main);
		},
	);

	it("drops a ref conflicting with main to dropped/<name>, files its fix ticket and lands the other, logging each", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const shared = path.join(work, "shared.txt");
		fs.writeFileSync(shared, "main\n");
		const main = commit("main");
		git(work, "push", "-q", "origin", `${main}:main`);
		const a = pushQueue("a", seed, () => fs.writeFileSync(shared, "a\n"));
		const b = pushQueue("b", seed);
		fs.mkdirSync(markers(), { recursive: true });
		const log = queueLogFile(work);
		const at = Date.now();
		logEnqueue(log, { ref: "refs/heads/queue/a", sha: a, at: at - 2000 });
		logEnqueue(log, { ref: "refs/heads/queue/b", sha: b, at: at - 1000 });
		const { gh, readStore } = stubTracker();

		const r = await runLander(stubTester(0), gh.env);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(
			`drop-member queue/a@${a.slice(0, 9)} as dropped/a`,
		);
		expect(r.stdout).toContain("exit no queue ref waits");
		expect(git(remote, "rev-parse", "dropped/a")).toBe(a);
		expect(remoteHeads()).not.toContain("refs/heads/queue/");
		const landed = git(remote, "rev-parse", "main");
		expect(git(remote, "merge-base", "--is-ancestor", b, landed)).toBe("");
		expect(
			spawnSync("git", ["merge-base", "--is-ancestor", a, landed], {
				cwd: remote,
			}).status,
		).toBe(1);
		const [ticket] = readStore();
		expect(ticket.title).toBe("Fix queue/a, dropped by the queue lander: a");
		expect(ticket.labels.map((l: { name: string }) => l.name)).toEqual(
			expect.arrayContaining(["takes:implement", "kind:ticket"]),
		);
		expect(ticket.body).toContain(a);
		expect(ticket.body).toContain("- `shared.txt`");
		expect(ticket.body).toContain("`dropped/a`");
		const drops = dropRecord(
			path.join(markers(), ".queue-lander-drops.json"),
		).read();
		expect(drops.map((d) => [d.ref, d.ticket])).toEqual([
			["dropped/a", ticket.number],
		]);
		const rows = fs
			.readFileSync(log, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l))
			.filter((row) => row.event !== "enqueue")
			.map((row) => `${row.event} ${row.ref.slice("refs/heads/".length)}`);
		expect(rows).toEqual([
			"take queue/a",
			"take queue/b",
			"drop queue/a",
			"land queue/b",
		]);
	});

	it("drops a ref whose merge a gate refuses with the gate's verdict lines and its end, not its first line, and lands the other", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed, () =>
			fs.writeFileSync(path.join(work, "gated.txt"), "a\n"),
		);
		const b = pushQueue("b", seed);
		const hook = path.join(git(work, "rev-parse", "--git-common-dir"), "hooks");
		fs.mkdirSync(path.resolve(work, hook), { recursive: true });
		fs.writeFileSync(
			path.resolve(work, hook, "pre-commit"),
			[
				"#!/bin/sh",
				"[ -e gated.txt ] || exit 0",
				"echo 'OK: a linked worktree' >&2",
				"echo 'not carried gated.txt — both sides changed lib.js.' >&2",
				'for i in $(seq 41); do echo "rule: $i" >&2; done',
				"printf '\\033[31mSTALE-PROSE\\033[0m gated.txt\\n' >&2",
				"echo 'run: re-anchor gated.txt' >&2",
				"exit 1",
				"",
			].join("\n"),
			{ mode: 0o755 },
		);
		const { gh, readStore } = stubTracker();

		const r = await runLander(stubTester(0), gh.env);

		expect(r.status, r.stderr).toBe(0);
		expect(git(remote, "rev-parse", "dropped/a")).toBe(a);
		expect(
			git(
				remote,
				"merge-base",
				"--is-ancestor",
				b,
				git(remote, "rev-parse", "main"),
			),
		).toBe("");
		const [drop] = dropRecord(
			path.join(markers(), ".queue-lander-drops.json"),
		).read();
		expect(drop.cause).toEqual({
			kind: "refused",
			name: "a",
			reason: expect.stringMatching(
				/^\[…\]\nnot carried gated\.txt — both sides changed lib\.js\.\n\[…\]\nrule: 4\n[\s\S]*\nrule: 41\nSTALE-PROSE gated\.txt\nrun: re-anchor gated\.txt$/,
			),
		});
		const [ticket] = readStore();
		expect(ticket.body).toContain(
			"its merge was refused, the refusal's verdict lines and its end:\n\n```text\n[…]\nnot carried gated.txt — both sides changed lib.js.\n[…]\nrule: 4\n",
		);
	});

	it("lands a batch red only where main is red too, filing the base-red ticket, ledgering the batch's runs by their pass and keeping the base check on the batch record", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		pushQueue("a", seed);
		pushQueue("b", seed);
		const { gh, readStore } = stubTracker();

		const r = await runLander(stubTester(1, "scripts/x.test.ts\n"), gh.env);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain(`file-base-red main@${seed.slice(0, 9)}`);
		const main = git(remote, "rev-parse", "main");
		expect(git(remote, "rev-list", "--count", `${seed}..${main}`)).toBe("4");
		const [ticket] = readStore();
		expect(ticket.title).toBe(
			"`main` is red: failures the queue lander blames on no member",
		);
		expect(ticket.body).toContain(`- Main: \`${seed}\``);
		const rows = fs
			.readFileSync(
				path.join(markers(), ".queue-lander-verdicts.jsonl"),
				"utf8",
			)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		expect(rows.map((row) => [row.sha, row.files, row.pass])).toEqual([
			[main, [], undefined],
			[main, ["scripts/x.test.ts"], 2],
		]);
		const { search } = JSON.parse(
			fs.readFileSync(path.join(markers(), ".queue-lander-batch.json"), "utf8"),
		);
		expect(search.bases).toEqual([
			{
				sha: seed,
				files: ["scripts/x.test.ts"],
				verdict: { kind: "red", files: ["scripts/x.test.ts"] },
			},
		]);
	});
});

describe("the red path", () => {
	it("isolates each member alone, drops the one red alone twice with its fix ticket, and lands the other", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed);
		const b = pushQueue("b", seed);
		fs.mkdirSync(markers(), { recursive: true });
		const log = queueLogFile(work);
		const at = Date.now();
		logEnqueue(log, { ref: "refs/heads/queue/a", sha: a, at: at - 2000 });
		logEnqueue(log, { ref: "refs/heads/queue/b", sha: b, at: at - 1000 });
		const { gh, readStore } = stubTracker();

		const r = await runLander(stubRedWhile("b"), gh.env);

		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toContain("exit no queue ref waits");
		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(git(remote, "rev-parse", "dropped/b")).toBe(b);
		const [ticket] = readStore();
		expect(ticket.title).toBe("Fix queue/b, dropped by the queue lander: b");
		const iso = /as ([0-9a-f]{40}), it failed these files twice/.exec(
			ticket.body,
		)?.[1];
		expect(git(work, "merge-base", "--is-ancestor", b, iso ?? "")).toBe("");
		expect(remoteHeads()).not.toContain("refs/heads/lander/");
		expect(ticket.body).toContain("- `scripts/b.test.ts`");
	});

	it("settles a collision by landing the members in push order, dropping the one whose step brings the failure back", async () => {
		const seed = git(work, "rev-parse", "HEAD");
		const a = pushQueue("a", seed);
		const b = pushQueue("b", seed);
		fs.mkdirSync(markers(), { recursive: true });
		const log = queueLogFile(work);
		const at = Date.now();
		logEnqueue(log, { ref: "refs/heads/queue/a", sha: a, at: at - 2000 });
		logEnqueue(log, { ref: "refs/heads/queue/b", sha: b, at: at - 1000 });
		const { gh, readStore } = stubTracker();

		const r = await runLander(stubRedWhile("b", "a"), gh.env);

		expect(r.status, r.stderr).toBe(0);
		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(git(remote, "rev-parse", "dropped/b")).toBe(b);
		expect(remoteHeads()).not.toContain("refs/heads/queue/");
		const [ticket] = readStore();
		expect(ticket.body).toContain("each member of its batch passed alone");
		expect(ticket.body).toContain("after `queue/a` landed");
	});
});

describe("the lock", () => {
	it("keeps a second queue lander and its launcher off while a live one holds the pidfile", async () => {
		const holder = spawn("sh", ["-c", "sleep 60", "queue-lander.js"], {
			stdio: "ignore",
		});
		try {
			fs.mkdirSync(markers(), { recursive: true });
			fs.writeFileSync(path.join(markers(), ".lander.pid"), `${holder.pid}\n`);

			const run = await runLander(stubTester(0));
			const start = runInProcess(START_LANDER, [], {
				cwd: work,
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: work,
				},
			});

			expect(run.stdout).toContain("exit another lander holds the lock");
			expect(start.stdout).toContain(
				`SKIP: a lander is already running (pid ${holder.pid})`,
			);
		} finally {
			holder.kill();
		}
	});
});
