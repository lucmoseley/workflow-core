// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFailOpenLog } from "./guard-log-fixture.ts";
import {
	cutWorktree,
	defineTemplate,
	mkScratchDir,
} from "./lib/git-fixture.ts";
import { projectSlug } from "./lib/project-slug.js";
import { writePsStub } from "./lib/ps-stub.ts";
import { runInProcess } from "./lib/run-in-process.js";

const RECORDER = path.resolve(__dirname, "record-divergence.js");
const REPORT = path.resolve(__dirname, "divergence-report.js");

let scratch: string;
let config: string;

const initRepo = (at: string, ...extra: string[]) => {
	git(path.dirname(at), "init", "--initial-branch=main", ...extra, at);
	git(at, "config", "user.email", "test@example.com");
	git(at, "config", "user.name", "test");
};

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.com",
			HUSKY: "0",
		},
	});

const buildShape = (work: string, ahead: number, behind: number) => {
	const origin = path.join(work, "origin.git");
	initRepo(work);
	initRepo(origin, "--bare");
	git(work, "remote", "add", "origin", origin);
	git(work, "commit", "--allow-empty", "--no-verify", "-m", "base");
	git(work, "push", "--quiet", "-u", "origin", "main");

	if (behind) {
		const other = mkScratchDir("divergence-other-");
		try {
			git(other, "clone", "--quiet", origin, ".");
			for (let i = 0; i < behind; i++)
				git(
					other,
					"commit",
					"--allow-empty",
					"--no-verify",
					"-m",
					`theirs${i}`,
				);
			git(other, "push", "--quiet", "origin", "main");
		} finally {
			fs.rmSync(other, { recursive: true, force: true });
		}
		git(work, "fetch", "--quiet", "origin");
		fs.rmSync(path.join(work, ".git", "FETCH_HEAD"));
	}
	for (let i = 0; i < ahead; i++)
		git(work, "commit", "--allow-empty", "--no-verify", "-m", `mine${i}`);
};

const SHAPES = [
	[0, 0],
	[0, 1],
	[1, 0],
	[1, 1],
	[1, 2],
	[2, 0],
	[2, 3],
] as const;

const shapes = defineTemplate(
	Object.fromEntries(
		SHAPES.map(([ahead, behind]) => [
			`${ahead}/${behind}`,
			(dir: string) => buildShape(dir, ahead, behind),
		]),
	),
);

const repoWith = (name: string, ahead: number, behind: number) =>
	shapes.instantiate(path.join(scratch, name), `${ahead}/${behind}`);

const run = ({
	stdin,
	env = {},
	entry = RECORDER,
}: {
	stdin: string;
	env?: Record<string, string>;
	entry?: string;
}) => {
	const r = runInProcess(entry, [], {
		stdin,
		cwd: scratch,
		env: { ...process.env, CLAUDE_CONFIG_DIR: config, ...env },
	});
	expect(r.stdout).toBe("");
	expect(r.stderr).toBe("");
	expect(r.status).toBe(0);
	return r;
};

const fire = (
	cwd: string,
	command: string,
	response: unknown,
	env: Record<string, string> = {},
) =>
	run({
		stdin: JSON.stringify({
			tool_name: "Bash",
			cwd,
			tool_input: { command },
			tool_response: response,
		}),
		env,
	});

const readRows = () => {
	const projects = path.join(config, "projects");
	if (!fs.existsSync(projects)) return [];
	const out: string[][] = [];
	for (const entry of fs.readdirSync(projects)) {
		const file = path.join(projects, entry, "divergence.log");
		if (!fs.existsSync(file)) continue;
		for (const line of fs.readFileSync(file, "utf8").split("\n"))
			if (line) out.push(line.split("\t"));
	}
	return out;
};

const FF_REFUSAL = {
	stdout: "",
	stderr: "fatal: Not possible to fast-forward, aborting.",
};
const PUSH_REJECT = {
	stdout: "",
	stderr:
		"! [rejected]        main -> main (fetch first)\nUpdates were rejected because the remote contains work",
};

beforeEach(() => {
	scratch = mkScratchDir("divergence-");
	config = path.join(scratch, "cfg");
});

afterEach(() => {
	fs.rmSync(scratch, { recursive: true, force: true });
});

describe("record-divergence.js", () => {
	it("records a refused ff-only pull with the divergence that caused it", () => {
		const work = repoWith("diverged", 2, 3);
		fire(work, "git pull --ff-only", FF_REFUSAL);

		const [row] = readRows();
		expect(row).toBeDefined();
		const [when, repo, kind, ahead, behind, state, sessions, ref, marker] = row;
		expect(when).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.000Z$/);
		expect(repo).toBe("diverged");
		expect(kind).toBe("pull");
		expect(ahead).toBe("2");
		expect(behind).toBe("3");
		expect(state).toBe("diverged");
		expect(sessions).toMatch(/^(\d+|-)$/);
		expect(ref).toBe("origin/main");
		expect(marker).toBe("Not possible to fast-forward");
	});

	it("records a pull that exited non-zero, whose output PostToolUseFailure carries in `error` (#4446)", () => {
		const work = repoWith("failed-call", 1, 2);
		run({
			stdin: JSON.stringify({
				hook_event_name: "PostToolUseFailure",
				tool_name: "Bash",
				cwd: work,
				tool_input: { command: "git pull --ff-only origin main" },
				error: "Exit code 128\nfatal: Not possible to fast-forward, aborting.",
			}),
		});
		expect(readRows().map((r) => r.slice(1, 6))).toEqual([
			["failed-call", "pull", "1", "2", "diverged"],
		]);
	});

	it("records a rejected push that exited non-zero, from PostToolUseFailure's `error` (#4446)", () => {
		const work = repoWith("failed-push", 2, 0);
		run({
			stdin: JSON.stringify({
				hook_event_name: "PostToolUseFailure",
				tool_name: "Bash",
				cwd: work,
				tool_input: { command: "git push origin main" },
				error: `Exit code 1\n${PUSH_REJECT.stderr}`,
			}),
		});
		expect(readRows().map((r) => r.slice(1, 3))).toEqual([
			["failed-push", "push"],
		]);
	});

	it("stamps the row at WFC_NOW where it is set", () => {
		const work = repoWith("pinned", 1, 1);
		fire(work, "git pull --ff-only", FF_REFUSAL, {
			WFC_NOW: "2026-10-25T01:02:03.987Z",
		});
		expect(readRows()[0][0]).toBe("2026-10-25T01:02:03.000Z");
	});

	it("counts the payload's linked worktree, not the main checkout the hook runs from (#4271)", () => {
		const main = repoWith("seam", 2, 3);
		const wt = cutWorktree(main);
		git(wt, "reset", "-q", "--hard", "origin/main");
		git(wt, "commit", "--allow-empty", "--no-verify", "-m", "wt");
		const r = runInProcess(RECORDER, [], {
			stdin: JSON.stringify({
				tool_name: "Bash",
				cwd: wt,
				tool_input: { command: "git pull --ff-only" },
				tool_response: FF_REFUSAL,
			}),
			cwd: main,
			env: {
				...process.env,
				CLAUDE_CONFIG_DIR: config,
				CLAUDE_PROJECT_DIR: main,
			},
		});
		expect(r.status).toBe(0);
		expect(readRows().map((row) => row.slice(1, 6))).toEqual([
			["seam", "pull", "1", "0", "ahead"],
		]);
	});

	it("files a `git -C` refusal under the repo it was refused in", () => {
		const here = repoWith("session-repo", 0, 0);
		const there = repoWith("elsewhere", 2, 3);
		fire(here, `git -C ${there} pull --ff-only`, FF_REFUSAL);
		expect(readRows()).toHaveLength(1);
		expect(readRows()[0].slice(1, 6)).toEqual([
			"elsewhere",
			"pull",
			"2",
			"3",
			"diverged",
		]);
	});

	it("drops the row where the `-C` path does not resolve", () => {
		const here = repoWith("unresolved-C", 1, 1);
		fire(here, "git -C $WORKTREE pull --ff-only", FF_REFUSAL, {
			WORKTREE: here,
		});
		expect(readRows()).toEqual([]);
	});

	it("writes nothing, and says nothing, for an empty trailing segment (#2388)", () => {
		fire(repoWith("quiet", 1, 1), "ls; ", FF_REFUSAL);
		expect(readRows()).toEqual([]);
	});

	it("writes nothing when switched off", () => {
		const work = repoWith("off", 1, 1);
		fire(work, "git pull --ff-only", FF_REFUSAL, {
			WFC_NO_DIVERGENCE_LOG: "1",
		});
		expect(readRows()).toEqual([]);
	});

	it("writes and logs nothing on no payload at all", () => {
		const work = repoWith("empty", 1, 1);
		run({ stdin: "", env: { CLAUDE_PROJECT_DIR: work } });
		expect(readRows()).toEqual([]);
		expect(readFailOpenLog(config, work)).toBe("");
	});

	it("logs a payload that is not JSON, a fault that would leave the log silently empty", () => {
		const work = repoWith("garbled", 1, 1);
		run({ stdin: "{not json", env: { CLAUDE_PROJECT_DIR: work } });
		expect(readRows()).toEqual([]);
		expect(readFailOpenLog(config, work)).toMatch(
			/record-divergence\.js.*payload did not parse as JSON/,
		);
	});

	it("logs and allows where its core throws", () => {
		const work = repoWith("threw", 1, 1);
		const at = path.join(scratch, "broken");
		const lib = path.join(at, "scripts", "lib");
		fs.mkdirSync(lib, { recursive: true });
		const entry = path.join(at, "scripts", "record-divergence.js");
		fs.copyFileSync(RECORDER, entry);
		for (const f of fs.readdirSync(path.join(__dirname, "lib")))
			if (f !== "divergence-row.js")
				fs.symlinkSync(path.join(__dirname, "lib", f), path.join(lib, f));
		fs.writeFileSync(
			path.join(lib, "divergence-row.js"),
			'module.exports = { divergenceRow() { throw new Error("broke"); } };\n',
		);
		run({
			stdin: JSON.stringify({
				tool_name: "Bash",
				cwd: work,
				tool_input: { command: "git pull --ff-only" },
				tool_response: FF_REFUSAL,
			}),
			env: { CLAUDE_PROJECT_DIR: work },
			entry,
		});
		expect(readRows()).toEqual([]);
		expect(readFailOpenLog(config, work)).toMatch(
			/recorder threw — no divergence row written: Error: broke/,
		);
	});

	it("says nothing and exits 0 where the log directory cannot be made", () => {
		const work = repoWith("unwritable", 1, 1);
		fs.mkdirSync(scratch, { recursive: true });
		fs.writeFileSync(config, "a file where the config dir should be");
		fire(work, "git pull --ff-only", FF_REFUSAL);
		expect(fs.readFileSync(config, "utf8")).toBe(
			"a file where the config dir should be",
		);
	});

	it("files each repo under its own project directory", () => {
		fire(repoWith("alpha", 1, 1), "git pull --ff-only", FF_REFUSAL);
		fire(repoWith("beta", 1, 1), "git pull --ff-only", FF_REFUSAL);
		const dirs = fs
			.readdirSync(path.join(config, "projects"))
			.filter((d) =>
				fs.existsSync(path.join(config, "projects", d, "divergence.log")),
			);
		expect(dirs).toHaveLength(2);
		expect(
			readRows()
				.map((r) => r[1])
				.sort(),
		).toEqual(["alpha", "beta"]);
	});

	it("appends rather than replacing", () => {
		const work = repoWith("twice", 1, 1);
		fire(work, "git pull --ff-only", FF_REFUSAL);
		fire(work, "git push origin main", PUSH_REJECT);
		expect(readRows().map((r) => r[2])).toEqual(["pull", "push"]);
	});

	it("counts sessions off the ps at WFC_PS, one per Claude bg-pty-host (#1305)", () => {
		const work = repoWith("counted", 1, 1);
		const ps = writePsStub(scratch, [
			"10 1 /home/u/.local/share/claude/versions/2.1.234 bg-pty-host --job a /spare/a.pty.sock",
			"11 1 claude bg-pty-host --job b /spare/b.pty.sock",
			"12 1 C:\\Users\\u\\claude.exe bg-pty-host --job c",
			"13 11 claude bg-spare",
			"14 1 vim bg-pty-host",
		]);
		fire(work, "git pull --ff-only", FF_REFUSAL, { WFC_PS: ps });
		expect(readRows()[0][6]).toBe("3");
	});

	it("records sessions as `-` where WFC_PS names no binary, and still writes the row", () => {
		const work = repoWith("nops", 1, 1);
		fire(work, "git pull --ff-only", FF_REFUSAL, {
			WFC_PS: path.join(scratch, "absent-ps"),
		});
		expect(readRows()[0][6]).toBe("-");
	});

	it("slugs the project directory exactly as lib/project-slug.js does", () => {
		const work = repoWith("slugged", 1, 1);
		fire(work, "git pull --ff-only", FF_REFUSAL);
		expect(
			fs.existsSync(
				path.join(config, "projects", projectSlug(work), "divergence.log"),
			),
		).toBe(true);
	});

	it("names the repository, not the worktree it was refused in", () => {
		const work = repoWith("mainline", 1, 1);
		const tree = path.join(scratch, "throwaway");
		git(work, "worktree", "add", "--quiet", "--detach", tree);
		fire(tree, "git pull --ff-only", FF_REFUSAL);
		expect(readRows()[0][1]).toBe("mainline");
	});

	it("counts a session worktree against its own queue ref (#2408, #4458)", () => {
		const work = repoWith("queued", 1, 0);
		const tree = path.join(work, ".claude", "worktrees", "q");
		git(work, "worktree", "add", "--quiet", "--detach", tree);
		git(work, "push", "--quiet", "origin", "HEAD~1:refs/heads/queue/q");
		fire(tree, "git push origin HEAD:refs/heads/queue/q", PUSH_REJECT);
		expect(readRows()[0].slice(3, 6)).toEqual(["1", "0", "ahead"]);
		expect(readRows()[0][7]).toBe("origin/queue/q");
	});

	it("counts against the configured upstream where the repo has no origin/main", () => {
		const work = repoWith("trunked", 2, 0);
		git(work, "push", "--quiet", "origin", "HEAD~2:refs/heads/trunk");
		git(work, "fetch", "--quiet", "origin");
		git(work, "branch", "--quiet", "-u", "origin/trunk");
		git(work, "update-ref", "-d", "refs/remotes/origin/main");
		fire(work, "git pull --ff-only", FF_REFUSAL);
		expect(readRows()[0].slice(3, 6)).toEqual(["2", "0", "ahead"]);
		expect(readRows()[0][7]).toBe("origin/trunk");
	});

	const soloRepo = defineTemplate((dir) => {
		initRepo(dir);
		git(dir, "commit", "--allow-empty", "--no-verify", "-m", "only");
	});

	it("records `unknown` rather than nothing where there is no ref to count against", () => {
		const bare = soloRepo.instantiate(path.join(scratch, "solo"));
		fire(bare, "git pull --ff-only", FF_REFUSAL);
		expect(readRows()[0].slice(3, 6)).toEqual(["-", "-", "unknown"]);
		expect(readRows()[0][7]).toBe("-");
	});
});

describe("divergence-report.js", () => {
	const buildEnv = () => ({
		...process.env,
		CLAUDE_CONFIG_DIR: config,
		WFC_CLAUDE_CONFIG_A: config,
		WFC_CLAUDE_CONFIG_B: config,
		WFC_CLAUDE_CONFIG_C: config,
	});

	const report = (...args: string[]) => {
		const r = runInProcess(REPORT, args, { env: buildEnv(), cwd: scratch });
		expect(r.status).toBe(0);
		return r.stdout;
	};

	it("says so plainly when nothing has been recorded", () => {
		fs.mkdirSync(config, { recursive: true });
		expect(report()).toMatch(/No divergence rows recorded yet/);
	});

	it("summarises each repo separately, which is the whole point", () => {
		fire(repoWith("noisy", 1, 2), "git pull --ff-only", FF_REFUSAL);
		fire(repoWith("noisy2", 0, 1), "git pull --ff-only", FF_REFUSAL);
		const out = JSON.parse(report("--json"));
		expect(Object.keys(out.byRepo).sort()).toEqual(["noisy", "noisy2"]);
		expect(out.byRepo.noisy.state.diverged).toBe(1);
		expect(out.byRepo.noisy2.state.behind).toBe(1);
		expect(out.byRepo.noisy.medianBehindOnPull).toBe(2);
	});

	it("counts a row once however many config dirs reach the same log", () => {
		fire(repoWith("once", 1, 1), "git pull --ff-only", FF_REFUSAL);
		const out = JSON.parse(report("--json"));
		expect(out.byRepo.once.refusals).toBe(1);
	});

	it("separates pull counts from push counts, the push ones being a lower bound", () => {
		const work = repoWith("both", 2, 0);
		fire(work, "git pull --ff-only", FF_REFUSAL);
		fire(work, "git push origin main", PUSH_REJECT);
		const out = JSON.parse(report("--json"));
		expect(out.byRepo.both.pull).toBe(1);
		expect(out.byRepo.both.push).toBe(1);
		expect(report()).toMatch(/on push \(lower bound\)/);
	});

	it("counts session-checkout.js's land rows in a column of their own", () => {
		const dir = path.join(config, "projects", "-landed");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "divergence.log"),
			"2026-11-05T03:09:09.000Z\tlanded\tland\t2\t1\tdiverged\t9\torigin/landing\t! [rejected]\n",
		);
		const out = JSON.parse(report("--json"));
		expect(out.byRepo.landed.land).toBe(1);
		expect(out.byRepo.landed.medianBehindOnLand).toBe(1);
		expect(report()).toMatch(/0 pull, 0 push, 1 land/);
	});

	it("keeps rows from --since on, compared as instants", () => {
		const dir = path.join(config, "projects", "-windowed");
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "divergence.log"),
			[
				"2026-11-01T00:00:00.000Z\twindowed\tpull\t1\t1\tdiverged\t1\torigin/main\t-",
				"2026-11-05T03:09:09.000Z\twindowed\tpull\t1\t1\tdiverged\t1\torigin/main\t-",
				"",
			].join("\n"),
		);
		const rows = (since: string) => {
			const r = runInProcess(REPORT, ["--json", "--since", since], {
				env: { ...buildEnv(), WFC_NOW: "2026-11-06T00:00:00Z" },
				cwd: scratch,
			});
			expect(r.status).toBe(0);
			return JSON.parse(r.stdout).rows.map((row: { when: string }) => row.when);
		};
		expect(rows("30d")).toHaveLength(2);
		expect(rows("2d")).toEqual(["2026-11-05T03:09:09.000Z"]);
		expect(rows("2026-11-02")).toEqual(["2026-11-05T03:09:09.000Z"]);
		expect(rows("2026-11-05T11:09:09+08:00")).toEqual([
			"2026-11-05T03:09:09.000Z",
		]);
		expect(rows("2026-11-05T03:09:09.001Z")).toEqual([]);
	});

	it("prints the resolved window as UTC instants, in text and JSON (#7554)", () => {
		fs.mkdirSync(config, { recursive: true });
		const runReport = (...args: string[]) =>
			runInProcess(REPORT, args, {
				env: { ...buildEnv(), WFC_NOW: "2026-11-06T08:00:00+08:00" },
				cwd: scratch,
			}).stdout;
		expect(runReport("--since", "2d")).toMatch(
			/^Window: from 2026-11-04T00:00:00\.000Z to 2026-11-06T00:00:00\.000Z, half-open\n/,
		);
		expect(runReport()).toMatch(
			/^Window: until 2026-11-06T00:00:00\.000Z, half-open\n/,
		);
		const json = JSON.parse(runReport("--json", "--since", "2026-11-01"));
		expect([json.since, json.until]).toEqual([
			"2026-11-01T00:00:00.000Z",
			"2026-11-06T00:00:00.000Z",
		]);
	});

	it("prints the rows themselves on --rows", () => {
		fire(repoWith("shown", 1, 1), "git pull --ff-only", FF_REFUSAL);
		expect(report("--rows")).toMatch(/shown\s+pull\s+\+1\/-1\s+diverged/);
	});

	it("refuses a --since it cannot read rather than silently reporting everything", () => {
		fs.mkdirSync(config, { recursive: true });
		const r = runInProcess(REPORT, ["--since", "yesterday"], {
			env: buildEnv(),
			cwd: scratch,
		});
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("--since takes an RFC 3339 time");
	});
});
