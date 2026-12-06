// @vitest-environment node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { dropRecord } from "./lib/lander-records.js";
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
	stubTester,
	work,
} from "./lib/lander-testkit.ts";
import { logEnqueue, queueLogFile } from "./lib/queue-log.js";

const stubTracker = installStubTracker();

landerSandbox({ coreHost: true });

describe("a run", () => {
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
