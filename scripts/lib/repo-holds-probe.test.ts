// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readGhAnswer } from "./gh-fake.ts";
import { stubGhRoutes } from "./gh-stub.ts";
import {
	ISSUE,
	LOGGED_OUT,
	MIN,
	NOW,
	probedCheckout,
} from "./repo-hold-fixture.ts";
import {
	holdsDir,
	liftHold,
	raiseHold,
	readHolds,
	readTickHolds,
} from "./repo-holds.js";
import {
	at,
	breakHead,
	dotGit,
	ghLog,
	readFiled,
	readGhCalls,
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

const PROBE_TITLE = "Refill loop probe: shared .git failing in repo";
const repairHead = () =>
	fs.writeFileSync(dotGit("HEAD"), "ref: refs/heads/main\n");

describe("the probe hold (#3860)", () => {
	it("clears a hold raised by an unreadable main the tick after a session runs the repair script, with no hand lift (#3867)", () => {
		serve();
		const mainRef = dotGit("refs/heads/main");
		const tip = fs.readFileSync(mainRef, "utf8");
		fs.writeFileSync(mainRef, "");

		const broken = tick();

		expect(broken.text).toContain("repo hold raised: probe in");
		expect(broken.broken).toEqual([repo]);

		const repaired = runInProcess(
			path.join(__dirname, "..", "repair-main.js"),
			[],
			{
				cwd: repo,
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: repo,
					CLAUDE_CODE_SESSION_ID: "repairing-session",
				},
			},
		);
		expect(repaired.status, repaired.stderr).toBe(0);
		expect(fs.readFileSync(mainRef, "utf8")).toBe(tip);

		const cleared = tick(NOW + MIN);

		expect(cleared.text).toContain("repo hold cleared: probe in");
		expect(cleared.text).not.toContain("repo hold lifted");
		expect(cleared.broken).toEqual([]);
		expect(status(NOW + MIN)).toContain("holds:     none open");
	});

	it.each<[string, () => void, string]>([
		[
			"resolve main: names no commit",
			() => fs.writeFileSync(dotGit("refs/heads/main"), ""),
			"",
		],
	])(
		"logs a failing probe's %s text and raises the hold",
		(text, breakIt, modules) => {
			serve();
			vi.stubEnv("WFC_MODULES", modules);
			breakIt();

			const ticked = tick();

			expect(ticked.text).toContain(`probe failed in ${repo}: `);
			expect(ticked.text).toContain(text);
			expect(ticked.broken).toEqual([repo]);
			expect(status()).toContain("stops launches: yes");
		},
	);

	it("holds only the failing one of two served checkouts", () => {
		serve();
		const other = at("other");
		probedCheckout.instantiate(other);
		writeConfig(other);
		breakHead();

		const { broken, text } = tick(NOW, [repo, other]);

		expect(text).toContain(`probe failed in ${repo}`);
		expect(text).not.toContain(`probe failed in ${other}`);
		expect(broken).toEqual([repo]);
		expect(
			readTickHolds([repo, other], broken).holds.map((h) => h.root),
		).not.toContain(other);
	});

	it("stands with no issue where the filing fails, logged, and files on a later tick", () => {
		serve({ isFiling: false });
		breakHead();

		const refused = tick();

		expect(refused.text).toContain(
			"issue not filed, the next tick retries: file-issue: could not read o/r's label list",
		);
		expect(readFiled()).toHaveLength(0);
		expect(status()).toMatch(/no issue filed yet.*stops launches: yes/);
		expect(refused.broken).toEqual([repo]);

		serve();
		const filed = tick(NOW + MIN);

		expect(filed.text).toContain(`repo hold probe in ${repo}: filed #${ISSUE}`);
		expect(readFiled()).toHaveLength(1);
		expect(status(NOW + MIN)).toContain(`issue #${ISSUE}`);
	});

	it("files nothing where it cannot tell whether an issue is already open", () => {
		const routes = at("gh-routes-out");
		fs.mkdirSync(routes);
		vi.stubEnv(
			"WFC_GH",
			stubGhRoutes(routes, { "*": readGhAnswer(LOGGED_OUT) }, { log: ghLog() })
				.gh,
		);
		breakHead();

		const { text } = tick();

		expect(text).toContain("could not look for an open one");
		expect(readFiled()).toHaveLength(0);
		expect(status()).toContain("no issue filed yet");
	});

	it("clears, logged, where its issue will not close", () => {
		serve();
		breakHead();
		tick();
		repairHead();
		serve({ isClosing: false });

		const { broken, text } = tick(NOW + MIN);

		expect(text).toContain("repo hold cleared: probe in");
		expect(text).toContain(`could not close #${ISSUE}:`);
		expect(broken).toEqual([]);
	});

	it("stops launches where the store takes no record, filing nothing", () => {
		serve();
		fs.writeFileSync(at("repo-holds"), "a file, not a directory\n");
		breakHead();

		const { broken, text } = tick();

		expect(text).toContain("repo holds unread, read as not open this tick");
		expect(text).toContain(`repo hold probe in ${repo}: not kept:`);
		expect(broken).toEqual([repo]);
		expect(readTickHolds([repo], broken).holds).toEqual([
			{ root: repo, kind: "probe", issue: null, raisedAt: null },
		]);
		expect(readFiled()).toHaveLength(0);
	});

	it("writes over a torn record of its hold, taking up its open issue", () => {
		serve();
		breakHead();
		tick();
		fs.writeFileSync(path.join(store(), "probe.json"), "{ torn");

		serve({ open: [{ number: ISSUE, title: PROBE_TITLE }] });
		const { text } = tick(NOW + MIN);

		expect(text).toContain(
			`repo hold probe in ${repo}: took up open #${ISSUE}`,
		);
		expect(status(NOW + MIN)).not.toContain("unread:");
		expect(status(NOW + MIN)).toContain("stops launches: yes");
		expect(status(NOW + MIN)).toContain(`issue #${ISSUE}`);
		expect(readFiled()).toHaveLength(1);
		expect(fs.readdirSync(store())).toEqual(["probe.json"]);
	});

	it("closes its issue on a hand lift, and a still-broken .git raises it anew", () => {
		serve();
		breakHead();
		tick();

		const lifted = liftHold(repo, "probe");

		expect(lifted).toContain("repo hold lifted by hand: probe in");
		expect(lifted).not.toContain("could not close");
		expect(
			readGhCalls().filter((l) => l.startsWith(`issue close ${ISSUE} `)),
		).toHaveLength(1);
		expect(status()).toContain("none open");

		tick(NOW + MIN);

		expect(status(NOW + MIN)).toContain("stops launches: yes");
		expect(readFiled()).toHaveLength(2);
	});

	it("reads a hold raised on a linked worktree with a broken .git once it is repaired (#4402)", () => {
		serve();
		const worktree = at("worktree");
		execFileSync("git", ["worktree", "add", "-q", worktree], { cwd: repo });
		const admin = path.join(repo, ".git", "worktrees", "worktree");
		const head = fs.readFileSync(path.join(admin, "HEAD"), "utf8");
		fs.writeFileSync(path.join(admin, "HEAD"), "junk\n");

		const raised = tick(NOW, [worktree]);
		expect(raised.text).toContain("repo hold raised: probe in");

		fs.writeFileSync(path.join(admin, "HEAD"), head);

		expect(readHolds(worktree).holds.map((h) => h.id)).toEqual(["probe"]);
	});

	it("reads a hold raised on a linked worktree whose .git file is garbage once it is repaired (#4718)", () => {
		serve();
		const worktree = at("worktree");
		execFileSync("git", ["worktree", "add", "-q", worktree], { cwd: repo });
		const gitFile = path.join(worktree, ".git");
		const text = fs.readFileSync(gitFile, "utf8");
		fs.writeFileSync(gitFile, "garbage\n");

		const raised = tick(NOW, [worktree]);
		expect(raised.text).toContain("repo hold raised: probe in");
		const broken = holdsDir(worktree);
		fs.writeFileSync(path.join(broken, "probe.attached.job-a"), "");

		fs.writeFileSync(gitFile, text);

		const { holds } = readHolds(worktree);
		expect(holds.map((h) => [h.id, h.sessions])).toEqual([
			["probe", ["job-a"]],
		]);
		expect(fs.existsSync(broken)).toBe(false);
	});

	it("leaves a broken keying's hold where the repaired store holds its id, until that one lifts (#4718)", () => {
		serve();
		const worktree = at("worktree");
		execFileSync("git", ["worktree", "add", "-q", worktree], { cwd: repo });
		const gitFile = path.join(worktree, ".git");
		const text = fs.readFileSync(gitFile, "utf8");
		const raiseProbe = (root: string, act: string, now: number) =>
			raiseHold(root, {
				id: "probe",
				kind: "probe",
				act,
				issue: ISSUE,
				clearCheck: { probe: true },
				session: null,
				now,
			});
		raiseProbe(worktree, "before the break", NOW);
		fs.writeFileSync(gitFile, "garbage\n");
		raiseProbe(worktree, "while broken", NOW + MIN);
		const broken = holdsDir(worktree);
		fs.writeFileSync(path.join(broken, "probe.attached.job-a"), "");
		fs.writeFileSync(gitFile, text);

		expect(readHolds(worktree).holds.map((h) => [h.act, h.sessions])).toEqual([
			["before the break", ["job-a"]],
		]);
		expect(fs.readdirSync(broken)).toEqual(["probe.json"]);

		liftHold(worktree, "probe");

		expect(readHolds(worktree).holds.map((h) => h.act)).toEqual([
			"while broken",
		]);
		expect(fs.existsSync(broken)).toBe(false);
	});

	it("reports a broken keying's store it cannot adopt, and the tick runs on (#4718)", () => {
		serve();
		const worktree = at("worktree");
		execFileSync("git", ["worktree", "add", "-q", worktree], { cwd: repo });
		const gitFile = path.join(worktree, ".git");
		const text = fs.readFileSync(gitFile, "utf8");
		fs.writeFileSync(gitFile, "garbage\n");
		tick(NOW, [worktree]);
		const broken = holdsDir(worktree);
		fs.writeFileSync(gitFile, text);
		fs.chmodSync(broken, 0o000);
		try {
			const { text: logged } = tick(NOW + MIN, [worktree, repo]);

			expect(logged).toContain(`${broken}: `);
			expect(readHolds(worktree).unread).toEqual([
				expect.stringContaining("so repair the directory"),
			]);
		} finally {
			fs.chmodSync(broken, 0o755);
		}
		expect(readHolds(worktree).holds.map((h) => h.id)).toEqual(["probe"]);
	});
});
