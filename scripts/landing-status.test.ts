// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import core from "./lib/arbiter-core.js";
import { defineTemplate } from "./lib/git-fixture.ts";
import { WAIT_POLL_MS } from "./lib/landing-wait.js";
import { runInProcess } from "./lib/run-in-process.js";

const STATUS = path.resolve(__dirname, "../scripts/landing-status.js");
const SESSION = "landing-status-test-session";

let tmp: string;
let work: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const commitIn = (cwd: string, message: string) => {
	fs.writeFileSync(path.join(cwd, `${message}.txt`), message);
	git(cwd, "add", "-A");
	git(cwd, "commit", "-qm", message);
	return git(cwd, "rev-parse", "HEAD");
};
const commit = (message: string) => commitIn(work, message);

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

const NOW = Date.parse("2026-11-06T12:00:00Z");
const NO_QUEUE =
	"queue: none waiting; nothing landed or dropped in 7 days; depth p90 none.";

const runStatus = (args = ["--session", SESSION], cwd = work) =>
	runInProcess(STATUS, args, {
		cwd,
		env: {
			...process.env,
			WFC_MODULES: "",
			CLAUDE_PROJECT_DIR: work,
			WFC_NOW: new Date(NOW).toISOString(),
		},
	});

const queueLog = (...rows: [number, string, string, string][]) => {
	const dir = path.join(work, ".claude", "tmp", "markers");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, ".queue-log.jsonl"),
		rows
			.map(([min, event, name, sha]) =>
				JSON.stringify({
					at: new Date(NOW - min * 60_000).toISOString(),
					event,
					ref: `refs/heads/queue/${name}`,
					sha,
				}),
			)
			.join("\n"),
	);
};

const markers = () => path.join(work, ".claude", "tmp", "markers");

const worktree = (name: string) => {
	const tree = path.join(work, ".claude", "worktrees", name);
	git(work, "worktree", "add", "-q", "--detach", tree);
	const made = (NOW - 24 * 60 * 60_000) / 1000;
	fs.utimesSync(path.join(tree, ".git"), made, made);
	return tree;
};

const short = (sha: string) => sha.slice(0, 9);

beforeEach(() => {
	tmp = seeded.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "landing-status-")),
	);
	work = path.join(tmp, "work");
});

afterEach(() => {
	fs.rmSync(path.dirname(core.paths.commitLedger(SESSION, work)), {
		recursive: true,
		force: true,
	});
	fs.rmSync(tmp, { recursive: true, force: true });
});

it("reads a landed, a queued and an unpushed commit, after fetching", () => {
	const tree = worktree("s");
	const landed = commit("landed");
	git(work, "push", "-q", "origin", "HEAD:main");
	const queued = commit("queued");
	const unpushed = commit("unpushed");
	git(work, "push", "-q", "origin", `${queued}:refs/heads/queue/s`);
	git(work, "update-ref", "refs/remotes/origin/queue/s", landed);
	ledger(landed, queued, unpushed);

	const r = runStatus(["--session", SESSION], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").filter(Boolean).slice(0, 3)).toEqual([
		`landed: ${landed.slice(0, 9)} landed — on main`,
		`queued: ${queued.slice(0, 9)} queued — on queue/s, not yet on main`,
		`unpushed: ${unpushed.slice(0, 9)} unpushed — not pushed to queue/s`,
	]);
});

it("reads a commit as landed once the lander deleted its landed queue ref, the fetch pruning it", () => {
	const tree = worktree("s");
	const landed = commit("landed");
	git(work, "push", "-q", "origin", "HEAD:main");
	git(work, "update-ref", "refs/remotes/origin/queue/s", landed);
	const unpushed = commit("unpushed");
	ledger(landed, unpushed);

	const r = runStatus(["--session", SESSION], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").filter(Boolean).slice(0, 2)).toEqual([
		`landed: ${landed.slice(0, 9)} landed — on main`,
		`unpushed: ${unpushed.slice(0, 9)} unpushed — not pushed to queue/s`,
	]);
	expect(git(work, "for-each-ref", "refs/remotes/origin/queue/")).toBe("");
});

it("says the remote could not be read and claims no state", () => {
	ledger(commit("work"));
	git(work, "remote", "set-url", "origin", path.join(tmp, "gone.git"));

	const r = runStatus();

	expect(r.status).toBe(1);
	expect(r.stderr).toMatch(/could not read origin's main and queue refs/);
	expect(r.stderr).toMatch(/No state claimed\./);
	expect(r.stderr).toMatch(/Check `git fetch origin` works/);
	expect(r.stdout).toBe("");
});

it("leaves out a commit an amend replaced, reporting its replacement", () => {
	const tree = worktree("s");
	const old = commit("work");
	git(work, "commit", "-q", "--amend", "-m", "work amended");
	const amended = git(work, "rev-parse", "HEAD");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/queue/s");
	ledger(old, amended);

	const r = runStatus(["--session", SESSION], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").find(Boolean)).toBe(
		`queued: ${amended.slice(0, 9)} work amended — on queue/s, not yet on main`,
	);
	expect(r.stdout).not.toContain(old.slice(0, 9));
});

it("ends on the queue's line: the refs waiting, the oldest's wait and the 7-day figures off the queue log", () => {
	const sha = commit("waiting");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/queue/alpha");
	queueLog(
		[100, "enqueue", "gone", "0".repeat(40)],
		[70, "land", "gone", "0".repeat(40)],
		[42, "enqueue", "alpha", sha],
	);
	ledger();

	const r = runStatus();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").filter(Boolean)).toEqual([
		`Session ${SESSION} made no commit here.`,
		"queue: 1 waiting, the oldest queue/alpha for 0 h 42 min; time in queue over 7 days p50 0 h 30 min, p90 0 h 30 min across 1 landed or dropped; depth p90 1.",
	]);
});

it("names the queue lander's last run end where it was held, passing over a lock's turn-away (#5436)", () => {
	fs.mkdirSync(markers(), { recursive: true });
	const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
	const reason =
		"main is stale: main at aaaaaaaaa holds 1 gating guard-registry fault(s), so no batch onto it lands; main must be re-anchored first: findings: x";
	fs.writeFileSync(
		path.join(markers(), ".lander.log"),
		[
			`${at(30)} exit no queue ref waits`,
			`${at(10)} merge-members onto aaaaaaaaa: queue/alpha`,
			`${at(9)} exit held: ${reason}`,
			`${at(5)} exit another lander holds the lock`,
			"",
		].join("\n"),
	);
	ledger();

	const r = runStatus();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").filter(Boolean)).toEqual([
		`Session ${SESSION} made no commit here.`,
		`held: the queue lander's last run, at ${at(9)}, ended held: ${reason}`,
		NO_QUEUE,
	]);
});

it("dates a queue ref pushed again from its earliest pending push", () => {
	const first = commit("first");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/queue/alpha");
	const again = commit("again");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/queue/alpha");
	queueLog([90, "enqueue", "alpha", first], [5, "enqueue", "alpha", again]);
	ledger();

	const r = runStatus();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toMatch(/the oldest queue\/alpha for 1 h 30 min;/);
});

it("says so where the session made no commit", () => {
	ledger();

	const r = runStatus();

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toMatch(/made no commit here/);
});

it("refuses to run with no session id, naming --session as the way out", () => {
	const env: NodeJS.ProcessEnv = { ...process.env, WFC_MODULES: "" };
	delete env.CLAUDE_CODE_SESSION_ID;

	const r = runInProcess(STATUS, [], { cwd: work, env });

	expect(r.status).toBe(2);
	expect(r.stderr).toMatch(
		/^no session id: pass --session <id> or run inside a session\n\nusage: node /,
	);
});

it("fails with exit 1 outside a git checkout", () => {
	const outside = fs.mkdtempSync(path.join(os.tmpdir(), "landing-status-out-"));
	try {
		const r = runStatus(["--session", SESSION], outside);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("landing-status: not in a git checkout");
	} finally {
		fs.rmSync(outside, { recursive: true, force: true });
	}
});

it("reads the session's own queue ref as queued, before the queue's line", () => {
	const tree = worktree("alpha");
	const sha = commit("waiting");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/queue/alpha");
	queueLog([42, "enqueue", "alpha", sha]);
	ledger();

	const r = runStatus(["--session", SESSION], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").filter(Boolean)).toEqual([
		`Session ${SESSION} made no commit here.`,
		`queued: queue/alpha at ${short(sha)} — waiting for the lander's next batch`,
		"queue: 1 waiting, the oldest queue/alpha for 0 h 42 min; nothing landed or dropped in 7 days; depth p90 none.",
	]);
});

it("reads a landed stay with the main sha the green ledger and main's first-parent path name", () => {
	const tree = worktree("alpha");
	const base = git(work, "rev-parse", "HEAD");
	const member = commit("member");
	git(work, "checkout", "-q", "--detach", base);
	git(work, "merge", "-q", "--no-ff", "--no-edit", member);
	const merged = git(work, "rev-parse", "HEAD");
	git(work, "push", "-q", "origin", "HEAD:main");
	queueLog([60, "enqueue", "alpha", member], [10, "land", "alpha", member]);
	fs.writeFileSync(
		path.join(markers(), ".landing-green-ledger"),
		`${merged} ${new Date(NOW).toISOString()}\n`,
	);
	ledger();

	const r = runStatus(["--session", SESSION], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain(
		`landed: queue/alpha at ${short(member)} — on main at ${short(merged)}\n`,
	);
});

it("reads a dropped stay with its fix ticket and dropped ref off the drop record", () => {
	const tree = worktree("alpha");
	const sha = commit("dropped");
	git(work, "push", "-q", "origin", "HEAD:refs/heads/dropped/alpha");
	queueLog([60, "enqueue", "alpha", sha], [10, "drop", "alpha", sha]);
	fs.writeFileSync(
		path.join(markers(), ".queue-lander-drops.json"),
		JSON.stringify([
			{
				name: "alpha",
				sha,
				ref: "dropped/alpha",
				onto: sha,
				cause: { kind: "conflict", name: "alpha", files: ["a.txt"] },
				ticket: 4999,
				at: NOW - 10 * 60_000,
			},
		]),
	);
	ledger();

	const r = runStatus(["--session", SESSION], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain(
		`dropped: queue/alpha at ${short(sha)} — fix ticket #4999; kept as dropped/alpha on origin\n  dropped because, `,
	);
});

it("adds no per-ref line for a worktree with no queue ref and no queue-log row", () => {
	const tree = worktree("alpha");
	ledger();

	const r = runStatus(["--session", SESSION], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").filter(Boolean)).toEqual([
		`Session ${SESSION} made no commit here.`,
		NO_QUEUE,
	]);
});

it("--wait exits at once where nothing is queued, the reading then its wait line", () => {
	const tree = worktree("s");
	const landed = commit("landed");
	git(work, "push", "-q", "origin", "HEAD:main");
	ledger(landed);

	const r = runStatus(["--session", SESSION, "--wait"], tree);

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout.split("\n").filter(Boolean)).toEqual([
		`landed: ${short(landed)} landed — on main`,
		NO_QUEUE,
		"wait: nothing of this session's is queued, so there is nothing to wait for.",
	]);
});

const waitWhile = (tree: string, midWait: () => void) => {
	const wait = vi.spyOn(Atomics, "wait").mockImplementation((...args) => {
		if (args[3] === WAIT_POLL_MS) midWait();
		return "timed-out";
	});
	try {
		return runStatus(["--session", SESSION, "--wait"], tree);
	} finally {
		wait.mockRestore();
	}
};

it("--wait reads a queue ref withdrawn mid-wait as withdrawn, never landed (#8471)", () => {
	const tree = worktree("s");
	const queued = commitIn(tree, "queued");
	git(tree, "push", "-q", "origin", "HEAD:refs/heads/queue/s");
	ledger(queued);

	const r = waitWhile(tree, () => {
		git(tree, "reset", "-q", "--hard", "HEAD~1");
		git(tree, "push", "-q", "origin", ":refs/heads/queue/s");
	});

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).not.toContain("landed:");
	expect(r.stdout).not.toContain("wait: landed");
	expect(r.stdout).toContain(`wait: withdrawn — ${short(queued)} `);
});

it("--wait reads an unledgered sha as landed off main, its ref gone before its land row (#8471)", () => {
	const tree = worktree("s");
	const queued = commitIn(tree, "queued");
	git(tree, "push", "-q", "origin", "HEAD:refs/heads/queue/s");
	git(tree, "reset", "-q", "--hard", "HEAD~1");
	ledger();

	const r = waitWhile(tree, () => {
		git(tree, "push", "-q", "origin", `${queued}:main`);
		git(tree, "push", "-q", "origin", ":refs/heads/queue/s");
	});

	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain(`landed: ${short(queued)} queued — on main`);
	expect(r.stdout).toContain("wait: landed — every queued commit is on main");
});

it("refuses --for with no step, and --for without --wait (#8307)", () => {
	const blank = runStatus(["--session", SESSION, "--wait", "--for", " "]);
	expect(blank.status).toBe(2);
	expect(blank.stderr).toContain("--for names no step");
	const alone = runStatus(["--session", SESSION, "--for", "cut the release"]);
	expect(alone.status).toBe(2);
	expect(alone.stderr).toContain("--for goes with --wait");
});

it("waits as --wait does where --for names the step (#8307)", () => {
	ledger();
	const r = runStatus(["--session", SESSION, "--wait", "--for", "cut it"]);
	expect(r.status, r.stderr).toBe(0);
	expect(r.stdout).toContain("wait: nothing of this session's is queued");
});
