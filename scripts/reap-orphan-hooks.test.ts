// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readRunningHooks } from "./lib/core-hooks.js";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { noop } from "./lib/noop.js";
import { readRegistry } from "./lib/orphan-hooks.js";
import { makeProcRoot, USER_HZ, writeEnviron } from "./lib/proc-fake.ts";
import { readProcTable } from "./lib/proc-table.js";
import {
	isGroupDead,
	killGroup,
	orphansReapToInit,
	startOrphan,
} from "./lib/process-fixture.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { waitUntil } from "./lib/wait-for.ts";

const SCRIPT = path.join(__dirname, "reap-orphan-hooks.js");
const emptyRepo = defineTemplate(emptyRepoTemplate);
const { ceilingS, invocations } = readRegistry(
	JSON.parse(
		fs.readFileSync(
			path.join(__dirname, "..", "self-plugin/hooks/hooks.json"),
			"utf8",
		),
	).hooks,
);
const guard = invocations.find(
	(i) => i.script.startsWith("guard-") && i.args.length === 0,
);
const GUARD = `node /elsewhere/scripts/${guard?.script}`;

let fixture: ReturnType<typeof makeProcRoot>;

beforeEach(() => {
	fixture = makeProcRoot();
});

afterEach(() => {
	fixture.remove();
});

function run(
	args: string[],
	env: Record<string, string> = { WFC_PROC: fixture.root },
	cwd?: string,
) {
	return runInProcess(SCRIPT, args, {
		env: {
			...process.env,
			WFC_SESSION_REAP_LOG: path.join(fixture.root, "session-reaps.jsonl"),
			...env,
		},
		...(cwd ? { cwd } : {}),
	});
}

function json(env?: Record<string, string>) {
	const res = run(["--json"], env);
	return {
		status: res.status,
		...(JSON.parse(res.stdout) as {
			outcome: string;
			summary: string;
			reaps: { pid: number; scope: string; killed: number[] }[];
			young: number;
			ceilingS: number;
		}),
	};
}

describe("reap-orphan-hooks", () => {
	it("names an orphaned guard past the ceiling, and kills nothing under a fixture root", () => {
		fixture.proc(4242, { argv: GUARD, ageS: ceilingS + 1 });

		const out = json();

		expect(out.status).toBe(0);
		expect(out.outcome).toBe("WARN");
		expect(out.ceilingS).toBe(ceilingS);
		expect(out.reaps).toEqual([
			expect.objectContaining({ pid: 4242, scope: "group", killed: [] }),
		]);
	});

	it("reports on stdout under --notify, the channel its SessionStart registration reads", () => {
		fixture.proc(4242, { argv: GUARD, ageS: ceilingS + 1 });

		const res = run(["--notify"]);

		expect(res.status).toBe(0);
		expect(res.stdout).toContain("ORPHAN-HOOK (1)");
		expect(res.stdout).toContain("pid 4242");
		expect(res.stdout).toContain("nothing was killed or logged");
	});

	it("names a suite run's process whose wrapper is gone, killing nothing under a fixture root (#3528)", () => {
		fixture.proc(4250, { argv: "node worker.js" });
		writeEnviron(fixture.root, 4250, ["WFC_INFLIGHT_OWNER=99999999"]);

		const res = run(["--json"]);
		const out = JSON.parse(res.stdout) as {
			outcome: string;
			orphanRuns: { killed: { pid: number; owner: number }[] };
		};

		expect(out.outcome).toBe("WARN");
		expect(out.orphanRuns.killed).toEqual([{ pid: 4250, owner: 99_999_999 }]);
	});

	it("names a process whose Claude session has ended, with its argv and session, run with no session in its own environment (#4342)", () => {
		fixture.proc(4260, { argv: "node forks.js", ageS: 7200 });
		writeEnviron(fixture.root, 4260, [
			"CLAUDE_CODE_SESSION_ID=sess-ended",
			"CLAUDE_PID=99999999",
		]);
		const env: Record<string, string> = { WFC_PROC: fixture.root };
		const bare = Object.fromEntries(
			Object.entries(process.env).filter(([k]) => !k.startsWith("CLAUDE_")),
		);

		const res = runInProcess(SCRIPT, ["--notify"], {
			env: { ...bare, ...env } as NodeJS.ProcessEnv,
		});

		expect(res.status).toBe(0);
		expect(res.stdout).toContain("ORPHAN-SESSION (1)");
		expect(res.stdout).toContain(
			"session sess-ended (leader pid 99999999) ended, tree of 1: node forks.js",
		);
		expect(res.stdout).toContain("nothing was killed or logged");
	});

	it("leaves a hook run inside the ceiling alone, and says nothing under --notify", () => {
		fixture.proc(4243, { argv: GUARD, ageS: ceilingS - 1 });

		const out = json();

		expect(out.outcome).toBe("OK");
		expect(out.young).toBe(1);
		expect(run(["--notify"]).stdout).toBe("");
	});

	it("skips, never all-clear, where /proc will not list", () => {
		const out = json({ WFC_PROC: path.join(fixture.root, "absent") });

		expect(out.status).toBe(0);
		expect(out.outcome).toBe("SKIP");
		expect(out.summary).toContain("could not be enumerated");
	});

	it("skips where /proc lists pids of which not one reads, the hidepid shape", () => {
		fs.mkdirSync(path.join(fixture.root, "4244"));

		const out = json();

		expect(out.outcome).toBe("SKIP");
		expect(out.summary).toContain("not one of them would read");
	});

	it("skips, killing nothing, where uptime will not read", () => {
		fixture.proc(4242, { argv: GUARD, ageS: ceilingS + 1 });
		fs.rmSync(path.join(fixture.root, "uptime"));

		const out = json();

		expect(out.status).toBe(0);
		expect(out.outcome).toBe("SKIP");
		expect(out.summary).toContain("no process's age can be derived");
	});

	it("is BROKEN, never all-clear, where a hook file will not parse", () => {
		const host = fs.mkdtempSync(path.join(os.tmpdir(), "reap-broken-host-"));
		try {
			fs.mkdirSync(path.join(host, ".claude"));
			fs.writeFileSync(path.join(host, ".claude", "settings.json"), "{");

			const out = json({
				WFC_PROC: fixture.root,
				CLAUDE_PROJECT_DIR: host,
			});

			expect(out.status).toBe(2);
			expect(out.outcome).toBe("BROKEN");
			expect(out.summary).toContain("settings.json is not valid JSON");
		} finally {
			fs.rmSync(host, { recursive: true, force: true });
		}
	});
});

describe("a real orphaned guard", () => {
	let dir: string;
	let pid = 0;
	afterEach(() => {
		if (pid) killGroup(pid);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	async function sweepOrphanHook(
		args = ["--json"],
		prepare: () => void = noop,
	) {
		dir = emptyRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "reap-orphan-hooks-real-")),
		);
		fs.mkdirSync(path.join(dir, ".claude"));
		prepare();
		const name = `reap-fixture-${process.pid}.sh`;
		fs.writeFileSync(
			path.join(dir, ".claude", "settings.json"),
			JSON.stringify({
				hooks: {
					SessionStart: [
						{ hooks: [{ type: "command", command: `bash scripts/${name}` }] },
					],
				},
			}),
		);
		const script = path.join(dir, "scripts", name);
		fs.mkdirSync(path.dirname(script));
		fs.writeFileSync(script, "sleep 300\n");
		pid = startOrphan("bash", script);
		await waitUntil(
			"the orphan to exec its script",
			() => readProcTable("/proc")?.procs.get(pid)?.argv[1] === script,
		);

		const live = readProcTable("/proc")?.procs ?? new Map();
		const start = live.get(pid)?.startTicks ?? 0;
		const adopter = readRegistry(readRunningHooks(dir, { quiet: true }));
		const fake = makeProcRoot(start / USER_HZ + adopter.ceilingS + 1);
		try {
			for (const p of live.values()) if (p.pgid === pid) fake.real(p.pid);
			const ppid = live.get(pid)?.ppid ?? 0;
			if (ppid > 1) fake.real(ppid);

			const res = run(
				args,
				{
					WFC_PROC: fake.root,
					WFC_REAP_FAKE_ROOT: "kill",
					CLAUDE_PROJECT_DIR: dir,
				},
				dir,
			);

			expect(res.status).toBe(0);
			await waitUntil("the group to die", () => isGroupDead(pid));
			return res;
		} finally {
			fake.remove();
		}
	}

	it.runIf(orphansReapToInit())(
		"is killed with its group and logged in the canonical checkout's markers",
		async () => {
			await sweepOrphanHook();
			const log = path.join(
				dir,
				".claude/tmp/markers/.orphan-hook-reaps.jsonl",
			);
			const lines = fs
				.readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((l) => JSON.parse(l));
			expect(lines).toEqual([
				expect.objectContaining({
					pid,
					pgid: pid,
					scope: "group",
					byPgid: true,
					killed: expect.arrayContaining([pid]),
				}),
			]);
		},
	);

	it.runIf(orphansReapToInit())(
		"says the log write failed, naming the file, and never 'logged', where the markers log cannot be written",
		async () => {
			const res = await sweepOrphanHook(["--notify"], () =>
				fs.mkdirSync(
					path.join(dir, ".claude/tmp/markers/.orphan-hook-reaps.jsonl"),
					{
						recursive: true,
					},
				),
			);
			const log = path.join(
				dir,
				".claude/tmp/markers/.orphan-hook-reaps.jsonl",
			);
			expect(res.stdout).toContain(
				`Killed, but the log write to ${log} failed`,
			);
			expect(res.stdout).not.toContain("logged to");
		},
	);
});

describe("a real process of an ended session", () => {
	let dir: string;
	let pid = 0;
	afterEach(() => {
		if (pid) killGroup(pid);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	async function sweepEndedSession(log: string, args = ["--json"]) {
		dir = emptyRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "reap-ended-session-")),
		);
		const res0 = spawnSync(
			"bash",
			[
				"-c",
				"setsid bash -c 'sleep 300 & wait' </dev/null >/dev/null 2>&1 & echo $!",
			],
			{
				encoding: "utf8",
				env: {
					...process.env,
					CLAUDE_CODE_SESSION_ID: "sess-real-ended",
					CLAUDE_PID: String(process.pid),
				},
			},
		);
		pid = Number(res0.stdout.trim());
		expect(pid).toBeGreaterThan(1);
		await waitUntil("the session's sleep child", () =>
			[...(readProcTable("/proc")?.procs.values() ?? [])].some(
				(p) => p.ppid === pid && p.argv[0] === "sleep",
			),
		);
		const live = readProcTable("/proc")?.procs ?? new Map();
		const fake = makeProcRoot();
		try {
			for (const p of live.values())
				if (p.pid === pid || p.ppid === pid) fake.real(p.pid);
			const ppid = live.get(pid)?.ppid ?? 0;
			if (ppid > 1) fake.real(ppid);

			const res = run(
				args,
				{
					WFC_PROC: fake.root,
					WFC_REAP_FAKE_ROOT: "kill",
					CLAUDE_PROJECT_DIR: dir,
					WFC_SESSION_REAP_LOG: log.replace("<dir>", dir),
				},
				dir,
			);

			expect(res.status).toBe(0);
			await waitUntil("the group to die", () => isGroupDead(pid));
			return res;
		} finally {
			fake.remove();
		}
	}

	const logLines = (file: string) =>
		fs
			.readFileSync(file, "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));

	it.runIf(orphansReapToInit())(
		"is killed with its tree and logged naming its session (#4342)",
		async () => {
			await sweepEndedSession("<dir>/session-reaps.jsonl");
			const lines = logLines(path.join(dir, "session-reaps.jsonl"));
			expect(lines).toEqual([
				expect.objectContaining({
					pid,
					scope: "tree",
					session: { id: "sess-real-ended", leader: process.pid },
					killed: expect.arrayContaining([pid]),
				}),
			]);
			expect(lines[0].killed).toHaveLength(2);
		},
	);

	it.runIf(orphansReapToInit())(
		"makes a missing log directory and writes the line there",
		async () => {
			const res = await sweepEndedSession(
				"<dir>/state/workflow-core/reaps.jsonl",
				["--notify"],
			);
			const log = path.join(dir, "state/workflow-core/reaps.jsonl");
			expect(logLines(log)).toEqual([expect.objectContaining({ pid })]);
			expect(res.stdout).toContain(`Killed, and logged to ${log}.`);
		},
	);

	it.runIf(orphansReapToInit())(
		"says the log write failed, naming the file, and never 'logged', where the line cannot be written",
		async () => {
			const res = await sweepEndedSession("<dir>/.git/HEAD/reaps.jsonl", [
				"--notify",
			]);
			const log = path.join(dir, ".git/HEAD/reaps.jsonl");
			expect(res.stdout).toContain(
				`Killed, but the log write to ${log} failed`,
			);
			expect(res.stdout).not.toContain("logged to");
		},
	);
});

describe("a session start after the timer's kills", () => {
	let dir: string;
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("names the logged kills no start here has named, then never again (#4342)", () => {
		dir = emptyRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "reap-unseen-")),
		);
		const log = path.join(dir, "session-reaps.jsonl");
		fs.writeFileSync(
			log,
			`${JSON.stringify({
				at: "2026-11-05T03:00:00.000Z",
				pid: 6001,
				argv: "node forks.js",
				killed: [6001],
				session: { id: "sess-gone", leader: 5000 },
			})}\n`,
		);
		const env = {
			WFC_PROC: fixture.root,
			WFC_REAP_FAKE_ROOT: "kill",
			CLAUDE_PROJECT_DIR: dir,
			CLAUDE_CODE_SESSION_ID: "sess-now",
			WFC_SESSION_REAP_LOG: log,
		};

		const first = run(["--notify"], env, dir);
		const second = run(["--notify"], env, dir);

		expect(first.stdout).toContain(
			"2026-11-05T03:00:00.000Z: pid 6001, session sess-gone (leader pid 5000) ended: node forks.js",
		);
		expect(second.stdout).not.toContain("sess-gone");
	});

	it("warns of an unreadable kill log, naming it and the remedy, and finishes its run", () => {
		dir = emptyRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "reap-unseen-")),
		);
		const log = path.join(dir, ".git/HEAD/session-reaps.jsonl");
		const res = run(
			["--notify"],
			{
				WFC_PROC: fixture.root,
				WFC_REAP_FAKE_ROOT: "kill",
				CLAUDE_PROJECT_DIR: dir,
				CLAUDE_CODE_SESSION_ID: "sess-now",
				WFC_SESSION_REAP_LOG: log,
			},
			dir,
		);
		expect(res.status).toBe(0);
		expect(res.stdout).toContain(
			`ORPHAN-SESSION: will not read the timer's kill log, so its kills go unnamed — ${log}: `,
		);
		expect(res.stdout).toContain("Repair the file or move it aside");
		expect(res.stdout).toMatch(/^WARN: 1 .*unread kill log/m);
	});
});
