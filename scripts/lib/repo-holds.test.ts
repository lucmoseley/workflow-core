// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AS_ROOT } from "./as-root-testkit.ts";
import { deadPid } from "./dead-pid-testkit.ts";
import { writeFaultyGit } from "./git-fault-fake.ts";
import { ISSUE, NOW, probedCheckout } from "./repo-hold-fixture.ts";
import {
	dropLiftedJobs,
	holdsDir,
	liftHold,
	raiseHold,
	readHolds,
	readLiftedHolds,
	readTickHolds,
	writeNotice,
} from "./repo-holds.js";
import {
	at,
	dir,
	repo,
	repoHoldsSandbox,
	serve,
	status,
	store,
	tick,
	writeConfig,
} from "./repo-holds-testkit.ts";
import { runInProcess } from "./run-in-process.js";

repoHoldsSandbox();

const failOnLog = (line: string) => {
	throw new Error(line);
};

describe("a repo hold's clear check (#3857)", () => {
	const raise = (clearCheck: { command: string } | { issueClosed: number }) =>
		raiseHold(repo, {
			kind: "park",
			act: "repair main",
			issue: 12,
			clearCheck,
			session: null,
			now: NOW,
		});

	it("lifts at once where its check passes, with one line for its clear and no raise", () => {
		serve();
		raise({ command: "true" });

		const { text } = tick();

		expect(text.match(/repo hold cleared/g)).toHaveLength(1);
		expect(text).not.toContain("repo hold raised");
		expect(status()).toContain("none open");
	});

	it("stays while its issue is open and lifts once it is closed", () => {
		raise({ issueClosed: 12 });
		serve({ states: { 12: "OPEN" } });
		tick();
		expect(status()).toContain("repair main");

		serve({ states: { 12: "CLOSED" } });
		const { text } = tick();

		expect(text).toContain("passed issue #12 closed");
		expect(status()).toContain("none open");
	});

	it("stays, logged, where its issue will not read", () => {
		raise({ issueClosed: 13 });
		serve({ states: { 12: "CLOSED" } });

		const { text } = tick();

		expect(text).toContain("could not read #13:");
		expect(status()).toContain("repair main");
	});

	it("logs an unreadable store and reads it as no hold open", () => {
		serve();
		fs.writeFileSync(at("repo-holds"), "a file, not a directory\n");

		const { broken, text } = tick();

		expect(text).toContain("repo holds unread, read as not open this tick");
		expect(broken).toEqual([]);
		expect(readTickHolds([repo], broken).holds).toEqual([]);
	});

	it("keeps, logged, a hold whose clear check cannot start", () => {
		serve();
		const { id } = raise({ command: "true" });
		const file = path.join(store(), `${id}.json`);
		const record = JSON.parse(fs.readFileSync(file, "utf8"));
		record.clearCheck.command = "tr\0ue";
		fs.writeFileSync(file, JSON.stringify(record));

		const { broken, text } = tick();

		expect(text).toContain(`repo hold ${id}: clear check did not finish`);
		expect(broken).toEqual([]);
		expect(status()).toContain("repair main");
	});

	it.skipIf(AS_ROOT)("leaves a hold whose lift throws to its own tick", () => {
		serve();
		const { id } = raise({ command: "true" });
		fs.chmodSync(store(), 0o555);
		try {
			const { broken, text } = tick();

			expect(text).toContain(`repo hold ${id}: not settled`);
			expect(broken).toEqual([]);
		} finally {
			fs.chmodSync(store(), 0o755);
		}
		expect(status()).toContain("repair main");
	});

	it("reads a record whose id would leave the store as no hold", () => {
		serve();
		fs.writeFileSync(at("victim"), "kept\n");
		const { id } = raise({ command: "true" });
		const file = path.join(store(), `${id}.json`);
		const record = JSON.parse(fs.readFileSync(file, "utf8"));
		fs.writeFileSync(file, JSON.stringify({ ...record, id: "../../victim" }));

		const { text } = tick();

		expect(text).toContain("not a hold");
		expect(fs.existsSync(at("victim"))).toBe(true);
	});
});

describe("a tick's sweep of dead writers' asides (#7648)", () => {
	it("removes a dead writer's aside and keeps a live one's", () => {
		serve();
		fs.mkdirSync(store(), { recursive: true });
		const dead = path.join(
			store(),
			`.probe.replay.job.${deadPid()}.0badc0de.tmp`,
		);
		const live = path.join(
			store(),
			`.probe.replay.job.${process.pid}.0badc0de.tmp`,
		);
		fs.writeFileSync(dead, "{}");
		fs.writeFileSync(live, "{}");

		tick();

		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(live)).toBe(true);
	});
});

describe("a hold raised through repo-hold.js from a linked worktree git refuses (#4880)", () => {
	const Cli = path.join(__dirname, "..", "repo-hold.js");
	let worktree: string;
	let gitFile: string;
	let text: string;
	const raiseFrom = (cwd: string, projectDir = cwd) => {
		const run = runInProcess(
			Cli,
			[
				"raise",
				"--act",
				"repair main",
				"--issue",
				"12",
				"--clear-command",
				"false",
			],
			{
				cwd,
				env: {
					...process.env,
					HOME: dir,
					CLAUDE_PROJECT_DIR: projectDir,
					CLAUDE_CODE_SESSION_ID: "",
				},
			},
		);
		expect(run.status, run.stderr).toBe(0);
		expect(run.stdout).toContain("repair main");
	};
	const readActs = (root: string) =>
		readHolds(root).holds.map((h) => [h.act, h.checkout]);

	beforeEach(() => {
		worktree = at("worktree");
		execFileSync("git", ["worktree", "add", "-q", worktree], { cwd: repo });
		gitFile = path.join(worktree, ".git");
		text = fs.readFileSync(gitFile, "utf8");
	});

	it("holds in the main checkout where the worktree's registration is broken", () => {
		const admin = path.join(repo, ".git", "worktrees", "worktree");
		const head = fs.readFileSync(path.join(admin, "HEAD"), "utf8");
		fs.writeFileSync(path.join(admin, "HEAD"), "junk\n");

		raiseFrom(worktree);
		fs.writeFileSync(path.join(admin, "HEAD"), head);

		expect(readActs(repo)).toEqual([["repair main", repo]]);
	});

	it("reaches the main checkout's store once a garbage .git file is repaired, naming it", () => {
		fs.writeFileSync(gitFile, "garbage\n");
		raiseFrom(worktree);
		const broken = holdsDir(worktree);
		expect(readActs(repo)).toEqual([]);

		fs.writeFileSync(gitFile, text);

		expect(readActs(repo)).toEqual([["repair main", repo]]);
		expect(fs.existsSync(broken)).toBe(false);
	});

	it("keys a raise from a garbage worktree's subdirectory where its repair adopts from", () => {
		const sub = path.join(worktree, "sub");
		fs.mkdirSync(sub);
		fs.writeFileSync(gitFile, "garbage\n");
		vi.stubEnv("CLAUDE_PROJECT_DIR", "");
		raiseFrom(sub, "");

		fs.writeFileSync(gitFile, text);

		expect(readActs(repo)).toEqual([["repair main", repo]]);
	});

	it("reports a repaired worktree's store it cannot adopt, then adopts it once it reads", () => {
		fs.writeFileSync(gitFile, "garbage\n");
		raiseFrom(worktree);
		const broken = holdsDir(worktree);
		fs.writeFileSync(gitFile, text);
		fs.chmodSync(broken, 0o000);
		try {
			expect(readHolds(repo).unread).toEqual([
				expect.stringContaining("named nothing reads nowhere"),
			]);
		} finally {
			fs.chmodSync(broken, 0o755);
		}
		expect(readActs(repo)).toEqual([["repair main", repo]]);
		expect(readHolds(repo).unread).toEqual([]);
	});
});

describe("a lifted hold's record (#3863)", () => {
	const raiseOn = (session: string, issue: number) =>
		raiseHold(repo, {
			kind: "park",
			act: "repair main",
			issue,
			clearCheck: { command: "false" },
			session,
			now: NOW,
		});

	it("drops a settled session from a record kept for its clear notice, so no later tick judges it again", () => {
		const hold = raiseOn("gonejob", ISSUE);
		writeNotice(path.join(store(), `${hold.id}.notice`), {
			raise: { at: NOW, tries: 1, outcome: "dispatched" },
			clear: null,
			isUnsetLogged: false,
		});
		serve();
		liftHold(repo, hold.id);
		const [lifted] = readLiftedHolds([repo], failOnLog);
		expect(lifted).toMatchObject({
			jobs: ["gonejob"],
			isClearNoticeOwed: true,
		});

		dropLiftedJobs(
			lifted as Parameters<typeof dropLiftedJobs>[0],
			["gonejob"],
			failOnLog,
		);

		expect(readLiftedHolds([repo], failOnLog)).toMatchObject([
			{ jobs: [], isClearNoticeOwed: true },
		]);
	});

	it("goes once a hand lift's sessions are all taken up and no clear is owed", () => {
		const hold = raiseOn("job8", 12);
		fs.writeFileSync(path.join(store(), `${hold.id}.attached.job9`), "");
		serve();
		liftHold(repo, hold.id);
		const [lifted] = readLiftedHolds([repo], failOnLog);
		expect(lifted?.jobs.sort()).toEqual(["job8", "job9"]);

		dropLiftedJobs(
			lifted as Parameters<typeof dropLiftedJobs>[0],
			["job8", "job9"],
			failOnLog,
		);

		expect(fs.readdirSync(path.join(store(), "lifted"))).toEqual([]);
	});
});

describe("a tick's store resolution (#4398)", () => {
	const load = createRequire(__filename);
	const holds: typeof import("./repo-holds.js") = load("./repo-holds.js");
	const { tendHoldNotices }: typeof import("./repo-hold-notices.js") = load(
		"./repo-hold-notices.js",
	);

	const countTickForks = (run: (calls: () => void) => void) => {
		serve();
		const other = at("other");
		probedCheckout.instantiate(other);
		writeConfig(other);
		const served = [repo, other];
		raiseHold(repo, {
			kind: "park",
			act: "repair main",
			issue: 12,
			clearCheck: { issueClosed: 12 },
			session: null,
			now: NOW,
		});
		const counter = writeFaultyGit(
			{ words: ["--git-common-dir"] },
			{ script: ":" },
			{ under: dir },
		);
		vi.stubEnv("WFC_GIT", counter.git);
		const lines: string[] = [];
		const log = (l: string) => lines.push(l);
		run(() => {
			const broken = holds.tendHolds(served, served, NOW, { log });
			holds.readTickHolds(served, broken);
			holds.attachProbeParks(broken, [], log);
			holds.readLiftedHolds(served, log);
			tendHoldNotices(served, { agents: null, isPaused: false }, NOW, log);
		});
		return counter.hits();
	};

	it("forks git for each served checkout's common dir once a tick", () => {
		expect(countTickForks((calls) => holds.withTickStores(calls))).toBe(2);
	});

	it("forks them anew on the next tick", () => {
		expect(
			countTickForks((calls) => {
				holds.withTickStores(calls);
				holds.withTickStores(calls);
			}),
		).toBe(4);
	});

	it("keeps nothing outside a tick, as the CLI's calls run", () => {
		expect(countTickForks((calls) => calls())).toBeGreaterThan(2);
	});

	it("asks git once a tick where it will not name the common dir, and again on the next, so a repair keys anew", () => {
		const counter = writeFaultyGit(
			{ words: ["--git-common-dir"] },
			{ exit: 128 },
			{ under: dir },
		);
		vi.stubEnv("WFC_GIT", counter.git);
		const twice = () => {
			holds.holdsDir(repo);
			holds.holdsDir(repo);
		};

		holds.withTickStores(twice);
		holds.withTickStores(twice);

		expect(counter.hits()).toBe(2);
	});
});
