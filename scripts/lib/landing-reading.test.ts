// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import core from "./arbiter-core.js";
import { defineTemplate } from "./git-fixture.ts";
import { readLanding } from "./landing-reading.mts";

const SESSION = "landing-reading-test-session";

let tmp: string;
let work: string;
let tree: string;
let said: string[];

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commitIn = (cwd: string, message: string) => {
	git(cwd, "commit", "-q", "--allow-empty", "-m", message);
	return git(cwd, "rev-parse", "HEAD");
};

const seeded = defineTemplate((root) => {
	const bare = path.join(root, "remote.git");
	const clone = path.join(root, "work");
	git(root, "init", "-q", "--bare", "-b", "main", bare);
	git(root, "clone", "-q", bare, clone);
	git(clone, "config", "user.email", "t@t");
	git(clone, "config", "user.name", "t");
	commitIn(clone, "seed");
	git(clone, "push", "-q", "origin", "HEAD:main");
});

const ledger = (...shas: string[]) => {
	const file = core.paths.commitLedger(SESSION, work);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, shas.map((s) => `${s}\n`).join(""));
};

const pushToQueue = () =>
	git(tree, "push", "-q", "origin", "HEAD:refs/heads/queue/s");
const withdraw = () => git(tree, "push", "-q", "origin", ":refs/heads/queue/s");
const stepBack = () => git(tree, "reset", "-q", "--hard", "HEAD~1");

const readWaiting = (...waited: string[]) => {
	const r = readLanding(
		{
			root: work,
			cwd: tree,
			sessionId: SESSION,
			ledgerRoot: work,
			fail: (line) => said.push(line),
		},
		waited,
	);
	if ("fault" in r) throw new Error(said.join("\n"));
	return r;
};

beforeEach(() => {
	said = [];
	tmp = seeded.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "landing-reading-")),
	);
	work = path.join(tmp, "work");
	tree = path.join(work, ".claude", "worktrees", "s");
	git(work, "worktree", "add", "-q", "--detach", tree);
});

afterEach(() => {
	fs.rmSync(path.dirname(core.paths.commitLedger(SESSION, work)), {
		recursive: true,
		force: true,
	});
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("reads a waited sha as pending on its queue ref, then left once the ref is withdrawn under it (#8471)", () => {
	const sha = commitIn(tree, "queued");
	pushToQueue();
	ledger(sha);
	expect(readWaiting().states.get(sha)).toBe("pending");

	withdraw();

	expect(readWaiting(sha).states.get(sha)).toBe("left");
});

it("has no state for a waited sha withdrawn and then corrected away, paired with 'reads an unledgered waited sha as landed off main' (#8471)", () => {
	const sha = commitIn(tree, "queued");
	pushToQueue();
	ledger(sha);
	stepBack();
	withdraw();

	const r = readWaiting(sha);

	expect(r.states.has(sha)).toBe(false);
	expect(r.queueRead).toBe(true);
});

it("reads an unledgered waited sha as landed off main, its ref gone before its land row (#8471)", () => {
	const sha = commitIn(tree, "queued");
	pushToQueue();
	stepBack();
	ledger();
	expect(readWaiting().states.get(sha)).toBe("pending");

	git(tree, "push", "-q", "origin", `${sha}:main`);
	withdraw();

	expect(readWaiting(sha).states.get(sha)).toBe("landed");
});

it("says the queue half would not read, keeping the commits it did read (#8471)", () => {
	const sha = commitIn(tree, "landed");
	git(tree, "push", "-q", "origin", "HEAD:main");
	ledger(sha);
	const log = path.join(work, ".claude", "tmp", "markers", ".queue-log.jsonl");
	fs.mkdirSync(log, { recursive: true });

	const r = readWaiting(sha);

	expect(r.queueRead).toBe(false);
	expect(r.states.get(sha)).toBe("landed");
	expect(said.join("\n")).toContain("could not read the landing queue");
});

it("says no commit was made here only where no commit's state follows (#8660)", () => {
	const sha = commitIn(tree, "waited on, made by another session");
	pushToQueue();
	ledger();

	expect(readWaiting(sha).lines.join("\n")).not.toContain(
		"made no commit here",
	);
	expect(readWaiting().lines.join("\n")).toContain("made no commit here");
});
