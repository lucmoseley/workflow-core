// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stubGhScript } from "./lib/gh-stub.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { MARKERS_REL } from "./lib/marker-root.js";
import { plantDeadLock, plantLiveLock } from "./lib/pid-lock-testkit.ts";
import { queueExitLogPath, tscSeedLogPath } from "./lib/queue-exit-log.js";
import { runInProcess } from "./lib/run-in-process.js";
import { shellQuote } from "./lib/sh-quote.mts";

const SCRIPT = path.join(__dirname, "report-suite-queue-wait.js");
const TITLE = "Suite queue wait is over its daily limit";
const STAMP = ".suite-queue-wait-read";
const LOCK = ".suite-queue-wait-read.lock";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-10-20T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

let home: string;
let repo: string;
let markers: string;
let exitLog: string;

const pluginRepo = defineTemplate((dir) => {
	fs.mkdirSync(path.join(dir, ".claude-plugin"), { recursive: true });
	execFileSync("git", ["init", "-q", dir]);
	fs.writeFileSync(
		path.join(dir, ".claude-plugin", "plugin.json"),
		JSON.stringify({ name: "workflow-core" }),
	);
});

beforeEach(() => {
	home = fs.mkdtempSync(path.join(os.tmpdir(), "queue-wait-"));
	repo = pluginRepo.instantiate(path.join(home, "repo"));
	declareTest("npm run test");
	markers = path.join(repo, MARKERS_REL);
	fs.mkdirSync(markers, { recursive: true });
	exitLog = queueExitLogPath(repo) as string;
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

function declareTest(test: string | null) {
	fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(repo, ".claude", "workflow-core.json"),
		JSON.stringify({ commands: test === null ? {} : { test } }),
	);
}

interface Exit {
	at: number;
	waitS: number;
	reason?: string;
	kind?: string;
	session?: string | null;
	pid?: number;
	empty?: boolean;
	skipped?: boolean;
	background?: boolean;
	joined?: { pid: number; session: string | null };
	seed?: string;
	warm?: boolean;
}

const buildExit = (e: Exit) => ({
	reason: "opened",
	kind: "bare",
	session: "s-1",
	empty: false,
	pid: 1,
	...e,
	at: iso(e.at),
});

const log = (...exits: Exit[]) =>
	fs.appendFileSync(
		exitLog,
		exits.map((e) => `${JSON.stringify(buildExit(e))}\n`).join(""),
	);

const waited = (hours: number) => log({ at: NOW - HOUR, waitS: hours * 3600 });

function stubGh(
	{
		open = [] as { number: number; title: string }[],
		closed = [] as { title: string; closedAt: number }[],
	} = {},
	{ failing = false } = {},
) {
	const argv = path.join(home, "gh-argv.log");
	const openFile = path.join(home, "open.json");
	const allFile = path.join(home, "all.json");
	const openRows = open.map((o) => ({
		...o,
		labels: [{ name: "takes:wayfinder" }],
		closedAt: null,
	}));
	fs.writeFileSync(openFile, JSON.stringify(openRows));
	fs.writeFileSync(
		allFile,
		JSON.stringify([
			...openRows,
			...[...closed]
				.sort((a, b) => b.closedAt - a.closedAt)
				.map((c, i) => ({
					number: 100 - i,
					title: c.title,
					labels: [],
					closedAt: iso(c.closedAt),
				})),
		]),
	);
	const script = [
		"#!/bin/sh",
		`printf '%s\\n' "$*" >> ${shellQuote(argv)}`,
		'if [ "$1" = "issue" ] && [ "$2" = "list" ]; then',
		'  case "$*" in',
		`    *"--state all"*) cat ${shellQuote(allFile)} ;;`,
		`    *) cat ${shellQuote(openFile)} ;;`,
		"  esac",
		'elif [ "$1" = "issue" ] && [ "$2" = "view" ]; then',
		"  echo 'an older body'",
		'elif [ "$1" = "issue" ] && [ "$2" = "create" ]; then',
		"  echo https://github.com/o/r/issues/999",
		"fi",
	].join("\n");
	const bodyLog = path.join(home, "issue-body-argv.log");
	const bodyScript = path.join(home, "issue-body.js");
	fs.writeFileSync(
		bodyScript,
		`require("node:fs").appendFileSync(${JSON.stringify(bodyLog)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	const read = (f: string) =>
		fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "";
	return {
		env: {
			...stubGhScript(home, script, { failing }).env,
			WFC_ISSUE_BODY: bodyScript,
		},
		calls: () => read(argv),
		creates: () =>
			read(argv)
				.split("\n")
				.filter((l) => l.startsWith("issue create")),
		bodyCalls: () => read(bodyLog),
	};
}

const config = () => path.join(home, "config");

const run = (
	gh: { env: Record<string, string> },
	at = NOW,
	args: string[] = [],
) =>
	runInProcess(SCRIPT, args, {
		cwd: repo,
		env: {
			...process.env,
			...gh.env,
			CLAUDE_PROJECT_DIR: repo,
			CLAUDE_CONFIG_DIR: config(),
			WFC_CLAUDE_CONFIG_A: config(),
			WFC_CLAUDE_CONFIG_B: config(),
			WFC_CLAUDE_CONFIG_C: config(),
			WFC_NOW: iso(at),
		},
	});

const readErrorLog = () => readGuardErrorsLog(config());

const dryRun = () => {
	const r = run(stubGh(), NOW, ["--dry-run"]);
	expect(r.status).toBe(0);
	return r.stdout;
};

describe("the window", () => {
	it("counts only the part of a wait inside it", () => {
		log({ at: NOW, waitS: 2 * 3600 });
		expect(dryRun()).toContain(
			"Dry run: 2.0 h of session wall-clock queue wait in the last 24 h",
		);
	});

	it("counts a wait that began before the 24 h only from the window's start", () => {
		log({ at: NOW - 23 * HOUR, waitS: 3 * 3600 });
		expect(dryRun()).toContain(
			"Dry run: 1.0 h of session wall-clock queue wait in the last 24 h",
		);
	});

	it("splits a wait across the two days it spans, counting the run on each", () => {
		log({ at: Date.parse("2026-10-18T00:30:00Z"), waitS: 3600 });
		const out = dryRun();
		expect(out).toContain("| 2026-10-17 | 1 | 0.5 |");
		expect(out).toContain("| 2026-10-18 | 1 | 0.5 |");
		expect(out).toContain("| 2026-10-19 | 0 | 0.0 |");
	});
});

describe("a wait that joined a queued same-key `tsc` run (#5639)", () => {
	beforeEach(() => {
		log(
			{ at: NOW - HOUR, waitS: 1800, kind: "tsc", session: "a" },
			{
				at: NOW - HOUR,
				waitS: 900,
				kind: "tsc",
				session: "b",
				joined: { pid: 1, session: "a" },
			},
		);
	});

	it("counts in the wait hours but not the queued runs, on a line of its own", () => {
		const out = dryRun();
		expect(out).toMatch(
			/\*\*0\.8 h\*\* of suite queue wait .* over 1 queued run\(s\):/,
		);
		expect(out).toContain(
			"1 more wait(s) joined a queued same-key `tsc` run rather than queue their own, 0.3 h of that wait (#5639).",
		);
		expect(out).toContain(
			"Dry run: 0.8 h of session wall-clock queue wait in the last 24 h",
		);
	});

	it("counts as no run in the daily, kind and session Runs columns", () => {
		const out = dryRun();
		expect(out).toContain("| `tsc` | 1 | 0.8 |");
		expect(out).toContain("| `b` | 0 | 0.3 |");
		expect(out).toMatch(/\| \d{4}-\d{2}-\d{2} \(to now\) \| 1 \| 0\.8 \|/);
	});
});

describe("a background wait the after-commit run queued (#6384)", () => {
	beforeEach(() => {
		log(
			{
				at: NOW - HOUR,
				waitS: 1800,
				kind: "tsc",
				session: "a",
				pid: 1,
				background: true,
			},
			{ at: NOW - HOUR, waitS: 600, kind: "tsc", session: "a", pid: 2 },
		);
	});

	it("leaves it out of the figure, naming its runs and wait on a line of its own", () => {
		const out = dryRun();
		expect(out).toContain(
			"Dry run: 0.2 h of session wall-clock queue wait in the last 24 h",
		);
		expect(out).toMatch(
			/\*\*0\.2 h\*\* of suite queue wait .* over 1 queued run\(s\):/,
		);
		expect(out).toContain(
			"1 background wait(s), queued by the after-commit run or a lander, 0.5 h of wait, left out of the figure and the daily series: no session sat through that wait. The kind table below counts it, and the session table where a session launched it (#6384).",
		);
	});

	it("leaves it out of the daily series and keeps it in the kind and session tables", () => {
		const out = dryRun();
		expect(out).toMatch(/\| \d{4}-\d{2}-\d{2} \(to now\) \| 1 \| 0\.2 \|/);
		expect(out).toContain("| `tsc` | 2 | 0.7 |");
		expect(out).toContain("| `a` | 2 | 0.7 |");
	});

	it("keeps a lander's wait, which no session launched, out of the session table and in the kind table (#8525); 'leaves it out of the daily series…' holds the passing pair", () => {
		log({
			at: NOW - HOUR,
			waitS: 2400,
			kind: "lander",
			session: null,
			pid: 4,
			background: true,
		});
		const out = dryRun();
		expect(out).toContain("| `lander` | 1 | 0.7 |");
		expect(out).not.toContain("(no session)");
	});

	it("counts a session's own wait that joined it", () => {
		log({
			at: NOW - HOUR,
			waitS: 1200,
			kind: "tsc",
			session: "b",
			pid: 3,
			joined: { pid: 1, session: "a" },
		});
		expect(dryRun()).toContain("Dry run: 0.5 h of session wall-clock");
	});
});

describe("after-commit type-checks by seed outcome (#7297)", () => {
	const ran = (seed: string | undefined, warm: boolean, extra = {}) =>
		log({
			at: NOW - HOUR,
			waitS: 0,
			kind: "tsc",
			background: true,
			...(seed === undefined ? {} : { seed }),
			warm,
			...extra,
		});

	it("counts each opened run cold or warm under its outcome, most cold first", () => {
		ran("seeded", true);
		ran("too many typed files", false);
		ran("too many typed files", false);
		ran("seeded", false);
		const out = dryRun();
		expect(out).toContain(
			"| Seed outcome | Cold | Warm |\n| --- | --- | --- |\n| `too many typed files` | 2 | 0 |\n| `seeded` | 1 | 1 |\n",
		);
	});

	it("counts an after-commit type-check that ran unqueued from its own log (#7499)", () => {
		ran("not the parent", false);
		fs.writeFileSync(
			tscSeedLogPath(repo) as string,
			`${JSON.stringify(
				buildExit({
					at: NOW - HOUR,
					waitS: 0,
					kind: "tsc",
					background: true,
					seed: "not the parent",
					warm: true,
				}),
			)}\n`,
		);
		expect(dryRun()).toContain("| `not the parent` | 1 | 1 |\n");
	});

	it("leaves out a session's own run, a joined run and one outside the window, and counts unseeded and unopened rows apart", () => {
		ran("seeded", false, { background: false });
		ran("seeded", false, { reason: "killed" });
		ran("seeded", false, { at: NOW - 2 * DAY });
		ran("seeded", false, { joined: { pid: 9, session: "a" } });
		ran(undefined, false);
		const out = dryRun();
		expect(out).toContain(
			"| --- | --- | --- |\n\n1 more logged no seed outcome.\n\n1 more never opened: killed or timed out.",
		);
	});
});

describe("each launching session's wall-clock wait (#5740)", () => {
	const buildElevenMin = (e: Partial<Exit>) => ({
		at: NOW - HOUR,
		waitS: 660,
		...e,
	});

	it("counts one session's three runs waiting the same 11 min once", () => {
		log(
			buildElevenMin({ pid: 1 }),
			buildElevenMin({ pid: 2 }),
			buildElevenMin({ pid: 3 }),
		);
		const out = dryRun();
		expect(out).toMatch(
			/\*\*0\.2 h\*\* of suite queue wait .* over 3 queued run\(s\): each launching session's wall-clock wait, its overlapping waits counted once, summed across sessions\. Summed per run, the wait is 0\.6 h\./,
		);
		expect(out).toContain("Dry run: 0.2 h of session wall-clock queue wait");
		expect(out).toContain("| `s-1` | 3 | 0.6 |");
	});

	it("counts two sessions each waiting the same 11 min twice", () => {
		log(
			buildElevenMin({ session: "a" }),
			buildElevenMin({ session: "b", pid: 2 }),
		);
		expect(dryRun()).toContain("Dry run: 0.4 h of session wall-clock");
	});

	it("counts runs with no session each on its own, by pid", () => {
		log(
			buildElevenMin({ session: null, pid: 1 }),
			buildElevenMin({ session: null, pid: 2 }),
		);
		expect(dryRun()).toContain("Dry run: 0.4 h of session wall-clock");
	});

	it("counts one session's overlapping waits only inside the window", () => {
		log(
			{ at: NOW - 23 * HOUR, waitS: 3 * 3600 },
			{
				at: NOW - 22.5 * HOUR,
				waitS: 3 * 3600,
				pid: 2,
			},
		);
		expect(dryRun()).toContain("Dry run: 1.5 h of session wall-clock");
	});

	it("counts commit-gate waits in the figure", () => {
		log({ at: NOW - HOUR, waitS: 2 * 3600, kind: "gate" });
		const out = dryRun();
		expect(out).toContain("Dry run: 2.0 h of session wall-clock");
		expect(out).toContain("| `gate` | 1 | 2.0 |");
	});

	it("gives the daily series as the session wall-clock figure", () => {
		log(
			buildElevenMin({ pid: 1 }),
			buildElevenMin({ pid: 2 }),
			buildElevenMin({ pid: 3 }),
		);
		const out = dryRun();
		expect(out).toContain("| Day | Runs | Session wall-clock wait (h) |");
		expect(out).toMatch(/\| \d{4}-\d{2}-\d{2} \(to now\) \| 3 \| 0\.2 \|/);
	});

	it("counts a joined wait inside its own session's union", () => {
		log(buildElevenMin({ kind: "tsc", pid: 1 }), {
			...buildElevenMin({ kind: "tsc", pid: 2 }),
			joined: { pid: 9, session: "other" },
		});
		expect(dryRun()).toContain("Dry run: 0.2 h of session wall-clock");
	});

	it("files on the session figure, not the summed one", () => {
		log(
			{ at: NOW - HOUR, waitS: 1.5 * 3600 },
			{
				at: NOW - HOUR,
				waitS: 1.5 * 3600,
				pid: 2,
			},
		);
		const gh = stubGh();
		const r = run(gh);
		expect(r.stdout).toContain("1.5 h of session wall-clock queue wait");
		expect(gh.creates()).toEqual([]);
	});

	it("files where two sessions' waits reach 2 h between them", () => {
		log(
			{ at: NOW - HOUR, waitS: 1.5 * 3600, session: "a" },
			{ at: NOW - HOUR, waitS: 1.5 * 3600, session: "b", pid: 2 },
		);
		const gh = stubGh();
		const r = run(gh);
		expect(r.stdout).toContain("3.0 h of session wall-clock queue wait");
		expect(gh.creates()).toHaveLength(1);
	});
});

describe("the body carries #1157 Q7's breakdown", () => {
	let printed = "";
	const body = () => printed;
	beforeEach(() => {
		const at = (h: number) => NOW - h * HOUR;
		log(
			{ at: at(1), waitS: 1800, kind: "bare", session: "a" },
			{ at: at(2), waitS: 1200, kind: "changed", session: "b" },
			{ at: at(3), waitS: 900, kind: "full", session: "c" },
			{ at: at(4), waitS: 600, kind: "named", session: "d" },
			{ at: at(5), waitS: 300, kind: "bare", session: "e" },
			{ at: at(6), waitS: 360, kind: "bare", session: "f", empty: true },
			{ at: at(7), waitS: 60, kind: "other", session: "e" },
			{ at: at(7), waitS: 720, reason: "killed", session: null },
			{
				at: at(8),
				waitS: 0,
				reason: "left",
				session: "g",
				empty: true,
				skipped: true,
			},
			{ at: NOW - 3 * DAY, waitS: 3600 },
		);
		fs.appendFileSync(exitLog, 'not json\n{"at":"2026-10-20"}\n');
		printed = dryRun();
	});

	it("states the figure and the limit", () => {
		expect(body()).toMatch(
			/\*\*1\.6 h\*\* of suite queue wait .* over 8 queued run/,
		);
		expect(body()).toContain("The limit is 2 h, fixed in hours");
		expect(body()).toContain("the session that takes this issue may make");
	});

	it("gives 14 days of daily wait, today last", () => {
		const days = body().match(/^\| 2026-\d\d-\d\d.*$/gm) ?? [];
		expect(days).toHaveLength(14);
		expect(days[0]).toContain("2026-10-07");
		expect(days[13]).toContain("2026-10-20 (to now) | 8 |");
		expect(days[10]).toBe("| 2026-10-17 | 1 | 1.0 |");
	});

	it("splits the window by run kind", () => {
		expect(body()).toContain("| `bare` | 4 | 0.9 |");
		expect(body()).toContain("| `changed` | 1 | 0.3 |");
		expect(body()).toContain("| `full` | 1 | 0.3 |");
		expect(body()).toContain("| `named` | 1 | 0.2 |");
		expect(body()).toContain("| `other` | 1 | 0.0 |");
	});

	it("names the five sessions with most wait, most first", () => {
		const rows = body()
			.split("## The 5 launching sessions")[1]
			.split("##")[0]
			.match(/^\| `.*$/gm);
		expect(rows?.map((r) => r.split("`")[1])).toEqual([
			"a",
			"b",
			"c",
			"(no session)",
			"d",
		]);
	});

	it("counts the empty-selection and killed waits", () => {
		expect(body()).toContain(
			"1 run(s) left the queue with an empty selection, after 0.1 h of wait. 1 more skipped it at once",
		);
		expect(body()).toContain("1 wait(s) ended by a signal, after 0.2 h");
	});

	it("says how many lines would not parse", () => {
		expect(body()).toContain("2 log line(s) would not parse");
	});

	it("says how many records a crash zeroed, apart from the lines that would not parse (#5775)", () => {
		fs.appendFileSync(
			exitLog,
			`\0\0\0${JSON.stringify(buildExit({ at: NOW - HOUR, waitS: 60 }))}\n`,
		);
		const out = dryRun();
		expect(out).toContain("1 log record(s) zeroed by a crash are not counted.");
		expect(out).toContain("2 log line(s) would not parse");
	});

	it("names the map's deferred fog as candidate questions", () => {
		expect(body()).toContain("suite growth budget");
		expect(body()).toContain("Hub fan-out");
		expect(body()).toContain("per-session run cap");
		expect(body()).toContain("deferred (#1152)");
	});

	it("gives the replay command over its own window (#3060)", () => {
		expect(body()).toContain(
			`node scripts/lib/resolve-core.js scripts/replay-suite-queue-wait.js --since ${iso(NOW - DAY)} --until ${iso(NOW)}`,
		);
	});
});

describe("filing (#1157 Q8)", () => {
	it("files and touches nothing under 2 h, and makes no gh call", () => {
		waited(1.9);
		const gh = stubGh({ open: [{ number: 5, title: TITLE }] });
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("1.9 h of session wall-clock queue wait");
		expect(gh.calls()).toBe("");
	});

	it("files one takes:wayfinder issue at 2 h with none open", () => {
		waited(2);
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(gh.creates()).toHaveLength(1);
		expect(gh.creates()[0]).toContain(`--title ${TITLE}`);
		expect(gh.creates()[0]).toContain("--label takes:wayfinder");
		expect(gh.calls()).toContain("## Killed waits");
		expect(r.stdout).toContain("Filed https://github.com/o/r/issues/999");
	});

	it("refreshes the open issue's body and files nothing new", () => {
		waited(3);
		const gh = stubGh({ open: [{ number: 5, title: TITLE }] });
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Refreshed #5.");
		expect(gh.creates()).toHaveLength(0);
		expect(gh.bodyCalls()).toMatch(/^replace 5 --file /);
	});

	it("finds the open issue by title, whatever the taking session relabelled it", () => {
		waited(3);
		const gh = stubGh({ open: [{ number: 5, title: TITLE }] });
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Refreshed #5.");
		expect(gh.calls()).not.toMatch(/issue list .*--label/);
	});

	it("does not re-file on a window that started before the close", () => {
		waited(3);
		const gh = stubGh({ closed: [{ title: TITLE, closedAt: NOW - 2 * HOUR }] });
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(gh.creates()).toHaveLength(0);
		expect(r.stdout).toContain("inside this window");
	});

	it("re-files on a window that starts after the close", () => {
		waited(3);
		const gh = stubGh({
			closed: [
				{ title: TITLE, closedAt: NOW - DAY - 1 },
				{ title: `${TITLE} (not this one)`, closedAt: NOW - HOUR },
			],
		});
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Filed https://github.com/o/r/issues/999");
		expect(gh.creates()).toHaveLength(1);
	});

	it("prints the reading and files nothing on --dry-run", () => {
		waited(3);
		const gh = stubGh();
		const r = run(gh, NOW, ["--dry-run"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Dry run: 3.0 h");
		expect(gh.calls()).toBe("");
		expect(fs.existsSync(path.join(markers, STAMP))).toBe(false);
	});
});

describe("at most hourly", () => {
	it("reads nothing within the hour of the last reading, and reads again past it", () => {
		waited(3);
		const gh = stubGh({ open: [{ number: 5, title: TITLE }] });
		run(gh);
		const after = gh.bodyCalls();
		const r = run(gh, NOW + 59 * 60_000);
		expect(r.stdout).toContain("under an hour ago");
		expect(gh.bodyCalls()).toBe(after);
		run(gh, NOW + HOUR);
		expect(gh.bodyCalls().split("\n").filter(Boolean)).toHaveLength(2);
	});

	it("reads nothing while another run holds a live lock", async () => {
		waited(3);
		await plantLiveLock(path.join(markers, LOCK), "report-suite-queue-wait.js");
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Another run is reading");
		expect(gh.calls()).toBe("");
	});

	it("takes over a lock a dead run left, and releases its own", () => {
		waited(3);
		const lock = path.join(markers, LOCK);
		plantDeadLock(lock);
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("Filed https://github.com/o/r/issues/999");
		expect(gh.creates()).toHaveLength(1);
		expect(fs.existsSync(lock)).toBe(false);
	});
});

describe("fails open, recorded", () => {
	it("records an unreadable log and exits 0", () => {
		fs.mkdirSync(exitLog);
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/FAILED OPEN: .*will not read — EISDIR/);
		expect(readErrorLog()).toContain("report-suite-queue-wait");
		expect(gh.calls()).toBe("");
	});

	it("records an unreadable stamp and exits 0, rather than reading unseen", () => {
		waited(3);
		fs.mkdirSync(path.join(markers, STAMP));
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/FAILED OPEN: EISDIR/);
		expect(readErrorLog()).toContain("report-suite-queue-wait");
		expect(gh.calls()).toBe("");
	});

	it("records a gh failure and exits 0", () => {
		waited(3);
		const gh = stubGh({}, { failing: true });
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(
			/FAILED OPEN: Command failed: .*gh issue list[\s\S]*gh auth login/,
		);
		expect(readErrorLog()).toContain("report-suite-queue-wait");
	});

	it("reads no log as no wait, not a failure", () => {
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("0.0 h of session wall-clock queue wait");
		expect(readErrorLog()).toBe("");
	});
});

describe("in an adopter (#1454)", () => {
	beforeEach(() =>
		fs.writeFileSync(
			path.join(repo, ".claude-plugin", "plugin.json"),
			JSON.stringify({ name: "mantahostels" }),
		),
	);

	it("files one issue in the host's tracker whatever its declared runner", () => {
		declareTest("bash test/all.sh");
		waited(3);
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(gh.creates()).toHaveLength(1);
		expect(gh.calls()).not.toContain("--repo");
		expect(r.stdout).toContain("Filed https://github.com/o/r/issues/999");
	});

	it("qualifies every core citation and routes to the host's own /wayfinder", () => {
		waited(3);
		const body = dryRun();
		expect(body).not.toMatch(/(?<![\w$&{#])#\d+/);
		expect(body).toContain("(workflow-core#1152)");
		expect(body).toContain("this repo's own `/wayfinder`");
		expect(body).toContain("a ruling filed in workflow-core");
		expect(body).not.toContain("scripts/session-arbiter.js");
		expect(body).not.toContain("replay-suite-queue-wait");
	});

	it("prints a SKIP and makes no gh call where no commands.test is declared", () => {
		declareTest(null);
		waited(3);
		const gh = stubGh();
		const r = run(gh);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("SKIP: commands.test is undeclared");
		expect(gh.calls()).toBe("");
	});
});
