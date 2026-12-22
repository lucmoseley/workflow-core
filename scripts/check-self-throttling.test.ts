// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hookIsWired, registrationsOf } from "./lib/hook-wiring-testkit.ts";
import {
	dir,
	HOUR,
	history,
	home,
	LOUD,
	readHistoryLines,
	readState,
	run,
	setUpThrottleDir,
	stamp,
	state,
	throttled,
	waitForFile,
	writeCorpus,
} from "./lib/self-throttling-testkit.ts";

const EPISODE_HOURS = 29.8;

setUpThrottleDir();

describe("--refresh", () => {
	it("sweeps, records the episode, and reports nothing a reader would act on", () => {
		throttled();
		const r = run(["--refresh"]);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toMatch(/SELF-THROTTLING SIGNAL/);
		expect(r.stderr).not.toMatch(/SELF-THROTTLING SIGNAL/);
		const s = readState();
		expect(s.episodes).toHaveLength(1);
		expect(s.episodes[0].hours).toBeGreaterThanOrEqual(20);
		expect(s.episodes[0].beforeRatio).toBeGreaterThanOrEqual(0.65);
		expect(s.fileCount).toBe(1);
	});

	it("is BROKEN when the sweep runs but its state file cannot be written", () => {
		throttled();
		fs.mkdirSync(state(), { recursive: true });
		const r = run(["--refresh"]);
		expect(r.status).toBe(2);
		expect(`${r.stdout}${r.stderr}`).toMatch(/cached sweep/);
	});
});

describe("--notify", () => {
	it("reports a recent episode on stdout, where a SessionStart hook injects it", () => {
		throttled();
		run(["--refresh"]);
		const r = run(["--notify"], LOUD);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/SELF-THROTTLING SIGNAL \(1\)/);
		expect(r.stdout).toMatch(/Settings -> Usage/);
		expect(r.stdout).toMatch(/REPORTS ONLY/);
	});

	it("never sweeps the corpus itself — a state file it cannot see means silence", () => {
		throttled();
		run(["--refresh"]);
		const recorded = readState();
		fs.writeFileSync(state(), JSON.stringify({ ...recorded, episodes: [] }));
		expect(run(["--notify"], LOUD).stdout).not.toMatch(/SELF-THROTTLING/);
	});

	it("goes quiet once the episode is older than the reporting window", () => {
		throttled(30);
		run(["--refresh"]);
		expect(readState().episodes).toHaveLength(1);
		expect(run(["--notify"], LOUD).stdout).not.toMatch(/SELF-THROTTLING/);
	});

	it("treats a state file older than 48h as saying nothing", () => {
		throttled();
		run(["--refresh"]);
		const s = readState();
		s.sweptAt = new Date(Date.now() - 72 * HOUR).toISOString();
		fs.writeFileSync(state(), JSON.stringify(s));
		expect(run(["--notify"], LOUD).stdout).not.toMatch(/SELF-THROTTLING/);
	});

	it("prints a corrupt cache rather than dying on it", () => {
		const end = Date.now() - HOUR;
		fs.writeFileSync(
			state(),
			JSON.stringify({
				sweptAt: new Date().toISOString(),
				episodes: [
					{
						start: new Date(end - EPISODE_HOURS * HOUR).toISOString(),
						end: new Date(end).toISOString(),
						hours: EPISODE_HOURS,
						beforeRatio: null,
						afterRatio: null,
						busyRate: null,
					},
				],
			}),
		);
		const r = run(["--notify"], LOUD);
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(/at \? and \? of the/);
	});

	it("exits 0 even on a finding, so the harness does not judge the hook broken", () => {
		throttled();
		run(["--refresh"]);
		expect(run(["--notify"]).status).toBe(0);
	});

	it("prints no raw null for a busy rate a corrupt cache left out", () => {
		const end = Date.now() - HOUR;
		fs.writeFileSync(
			state(),
			JSON.stringify({
				sweptAt: new Date().toISOString(),
				episodes: [
					{
						start: new Date(end - EPISODE_HOURS * HOUR).toISOString(),
						end: new Date(end).toISOString(),
						hours: EPISODE_HOURS,
						beforeRatio: 0.82,
						afterRatio: 0.7,
						busyRate: null,
					},
				],
			}),
		);
		const out = run(["--notify"], LOUD).stdout;
		expect(out).toMatch(/SELF-THROTTLING SIGNAL/);
		expect(out).not.toMatch(/null\/h/);
		expect(out).toMatch(/\(\?\/h\)/);
	});
});

describe("one sweep per machine, not per repo root (#2098)", () => {
	const fromRoot = (root: string, env: Record<string, string> = {}) =>
		run(["--notify"], {
			CLAUDE_PROJECT_DIR: root,
			WFC_THROTTLE_STATE: "",
			WFC_THROTTLE_REFRESH_STAMP: "",
			WFC_THROTTLE_HISTORY: "",
			...env,
		});
	const machineState = () =>
		path.join(home(), ".claude", ".self-throttling-state.json");

	it("lets a second repo root read the first's sweep and kick none of its own", async () => {
		throttled();
		const [a, b] = ["a", "b"].map((n) => {
			const root = path.join(dir, n);
			fs.mkdirSync(root);
			return root;
		});
		fromRoot(a);
		await waitForFile(machineState());
		const stampFile = `${machineState()}.refresh`;
		const kicked = fs.readFileSync(stampFile, "utf8");

		const r = fromRoot(b, LOUD);
		expect(r.stdout).toMatch(/SELF-THROTTLING/);
		expect(fs.readFileSync(stampFile, "utf8")).toBe(kicked);
		for (const root of [a, b]) {
			const markers = path.join(root, ".claude", "tmp", "markers");
			if (fs.existsSync(markers))
				expect(fs.readdirSync(markers)).not.toContainEqual(
					expect.stringMatching(/self-throttling/),
				);
		}
	});
});

describe("the session-start notice, off by default (mantahostels#1404)", () => {
	it("says nothing at a session start even with a fired episode cached", () => {
		throttled();
		run(["--refresh"]);
		expect(readState().episodes).toHaveLength(1);
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(r.stdout).not.toMatch(/SELF-THROTTLING/);
	});

	it("still sweeps on the silenced path — silencing the notice must not stop the collecting", async () => {
		throttled();
		const r = run(["--notify"]);
		expect(r.stdout).toBe("");
		await waitForFile(state());
		expect(readState().episodes).toHaveLength(1);
		expect(readHistoryLines()).toHaveLength(1);
	});

	it("answers in full when asked directly, whatever the session start does", () => {
		throttled();
		const r = run([], { WFC_THROTTLE_NOTICE: "0" });
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/CANDIDATE GAPS/);
		expect(`${r.stdout}${r.stderr}`).toMatch(/SELF-THROTTLING SIGNAL/);
	});

	it("does not claim all-clear in --json while it is holding its tongue", () => {
		throttled();
		run(["--refresh"]);
		const data = JSON.parse(run(["--notify", "--json"]).stdout);
		expect(data.episodes).toHaveLength(1);
		expect(data.summary).not.toMatch(/no self-throttling/);
	});
});

describe("the reading history", () => {
	it("appends one line per sweep rather than overwriting", () => {
		throttled();
		run(["--refresh"]);
		run(["--refresh"]);
		expect(readHistoryLines()).toHaveLength(2);
		expect(readHistoryLines()[0].episodes).toHaveLength(1);
	});

	it("keeps an episode after the transcripts behind it have aged out", () => {
		throttled();
		run(["--refresh"]);
		writeCorpus({ gapAtHour: 0, gapHours: 0 });
		run(["--refresh"]);

		expect(readState().episodes).toEqual([]);
		const lines = readHistoryLines();
		expect(lines).toHaveLength(2);
		expect(lines[0].episodes).toHaveLength(1);
		expect(lines[1].episodes).toEqual([]);
		expect(lines[0].episodes[0].hours).toBeGreaterThanOrEqual(20);
	});

	it("records the sweep's own timestamp and corpus size, not just its findings", () => {
		throttled();
		run(["--refresh"]);
		const [line] = readHistoryLines();
		expect(Date.parse(line.sweptAt)).toBeGreaterThan(0);
		expect(line.fileCount).toBe(1);
		expect(line.turnCount).toBeGreaterThan(0);
	});

	it("records the busy rate and every candidate gap, not only what fired", () => {
		throttled();
		run(["--refresh"]);
		const [line] = readHistoryLines();
		expect(line.busyRate).toBeGreaterThan(0);
		expect(line.candidates.length).toBeGreaterThan(line.episodes.length);
		expect(line.candidates[0]).toHaveProperty("beforeRatio");
	});

	it("still carries a busy rate on a day that fired nothing", () => {
		writeCorpus({ gapAtHour: 0, gapHours: 0 });
		run(["--refresh"]);
		const [line] = readHistoryLines();
		expect(line.episodes).toEqual([]);
		expect(line.busyRate).toBeGreaterThan(0);
	});

	it("names BOTH lost writes when the disk takes neither", () => {
		throttled();
		fs.mkdirSync(state(), { recursive: true });
		fs.mkdirSync(history(), { recursive: true });
		const r = run(["--refresh"]);
		expect(r.status).toBe(2);
		const out = `${r.stdout}${r.stderr}`;
		expect(out).toMatch(/cached sweep/);
		expect(out).toMatch(/reading history/);
	});

	it("is BROKEN when the sweep runs but the history cannot be appended", () => {
		throttled();
		fs.mkdirSync(history(), { recursive: true });
		const r = run(["--refresh"]);
		expect(r.status).toBe(2);
		expect(`${r.stdout}${r.stderr}`).toMatch(/reading history/);
	});

	it("says so on the live path when the history cannot be appended", () => {
		throttled();
		fs.mkdirSync(history(), { recursive: true });
		const r = run([]);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toMatch(/could not append/);
	});
});

describe("the collector's own health", () => {
	it("reports a stalled collector on a hand run even with the notice off", () => {
		throttled();
		run(["--refresh"]);
		const old = Date.now() - 96 * HOUR;
		fs.utimesSync(history(), old / 1000, old / 1000);
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/COLLECTOR STALLED/);
		expect(r.stderr).toMatch(/96h/);
		expect(r.stderr.trim().split("\n").pop()).toMatch(/^WARN:/);
	});

	it("leaves a stalled collector off the session start, for npm run status (#2038)", () => {
		throttled();
		run(["--refresh"]);
		const old = Date.now() - 96 * HOUR;
		fs.utimesSync(history(), old / 1000, old / 1000);
		expect(run(["--notify"]).stdout).toBe("");
	});

	it("says nothing while the collector is keeping up", () => {
		throttled();
		run(["--refresh"]);
		expect(run(["--notify"]).stdout).toBe("");
	});

	it("does not cry stalled on a fresh checkout that has swept nothing yet", () => {
		throttled();
		expect(run([]).stderr).not.toMatch(/COLLECTOR STALLED/);
	});

	it("does cry stalled when a sweep was kicked days ago and never landed", () => {
		throttled();
		fs.writeFileSync(stamp(), new Date(Date.now() - 96 * HOUR).toISOString());
		expect(run([]).stderr).toMatch(/COLLECTOR STALLED/);
	});

	it("announces an ambient override rather than reversing the ruling in silence", () => {
		throttled();
		run(["--refresh"]);
		const r = run(["--notify"], LOUD);
		expect(r.stdout).toMatch(/WFC_THROTTLE_NOTICE=1 is overriding/);
	});

	it("says nothing about an override that matches the built-in setting", () => {
		throttled();
		run(["--refresh"]);
		expect(run(["--notify"], { WFC_THROTTLE_NOTICE: "0" }).stdout).not.toMatch(
			/overriding/,
		);
	});

	it("is not itself fooled by an ambient WFC_THROTTLE_NOTICE (mantahostels#2120)", () => {
		vi.stubEnv("WFC_THROTTLE_NOTICE", "1");
		throttled();
		run(["--refresh"]);
		expect(run(["--notify"]).stdout).not.toMatch(/overriding/);
	});
});

describe("the live sweep", () => {
	it("WARNs on a corpus carrying an episode and stays green", () => {
		throttled();
		const r = run(["--json"]);
		expect(r.status).toBe(0);
		const data = JSON.parse(r.stdout);
		expect(data.episodes).toHaveLength(1);
		expect(data.candidates.length).toBeGreaterThan(data.episodes.length);
	});

	it("prints every candidate gap with the test it was rejected on", () => {
		throttled();
		const out = run([]).stderr;
		expect(out).toMatch(/CANDIDATE GAPS \(\d+\) of 10h or more/);
		expect(out.match(/^ {2}20\d\d-/gm)?.length).toBeGreaterThan(1);
	});

	it("finds nothing in a fortnight of ordinary nights", () => {
		writeCorpus({ gapAtHour: 0, gapHours: 0 });
		const data = JSON.parse(run(["--json"]).stdout);
		expect(data.episodes).toEqual([]);
	});

	it("SKIPs rather than reporting all-clear when there is no corpus at all", () => {
		fs.mkdirSync(home(), { recursive: true });
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stderr).toMatch(/SKIP/);
		expect(r.stderr).toMatch(/no Claude Code transcripts/);
	});

	it("says so when it sweeps but cannot warm the cache the hook reads", () => {
		throttled();
		fs.mkdirSync(state(), { recursive: true });
		const r = run([]);
		expect(r.status).toBe(0);
		expect(`${r.stdout}${r.stderr}`).toMatch(/could not .*cach/i);
	});

	it("is BROKEN on a bad --days, rather than silently using the default", () => {
		throttled();
		const r = run(["--days", "-3"]);
		expect(r.status).toBe(2);
	});
});

describe("wiring", () => {
	it("is reached at SessionStart through the existing detached launcher", () => {
		expect(hookIsWired("SessionStart", "session-start-sweeps.sh", "")).toBe(
			true,
		);
		const launcher = fs.readFileSync(
			path.resolve(__dirname, "session-start-sweeps.sh"),
			"utf8",
		);
		expect(launcher).toMatch(/check-self-throttling\.js" --notify/);
	});

	it("adds no SessionStart entry of its own", () => {
		expect(registrationsOf("SessionStart", "check-self-throttling.js")).toEqual(
			[],
		);
	});
});

describe("the trial window as an input to the notice (mantahostels#2857)", () => {
	const ladder = (start: string, end: string, over: string | null = null) => {
		const p = path.join(dir, "ladder.md");
		fs.writeFileSync(
			p,
			[
				"#### Gate 2 trial declaration",
				"",
				"- **seat:** `.claude3`",
				"- **account:** `acct-3`",
				over ??
					`- **start basis:** \`.claude\` resets \`${start}\` read 1.0h ago`,
				`- **measured window:** \`${start}\` → \`${end}\``,
				"- **seat 3 at declaration:** 7d 62% · resets `2030-01-01T00:00:00Z` · fetched `2020-01-01T00:00:00Z`",
				"",
				"### Next",
			].join("\n"),
		);
		return p;
	};

	const iso = (offsetDays: number) =>
		new Date(Date.now() + offsetDays * 24 * HOUR).toISOString();

	const liveLadder = () => ladder(iso(-3), iso(11));
	const expiredLadder = () => ladder(iso(-30), iso(-16));

	it("turns the notice ON while a window is live, with the constant still off", () => {
		throttled();
		run(["--refresh"]);
		const r = run(["--notify"], { WFC_LADDER: liveLadder() });
		expect(r.stdout).toMatch(/SELF-THROTTLING SIGNAL/);
	});

	it("names the host's declared capacityLadderPath in the notice, not the default (#404)", () => {
		fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			'{"capacityLadderPath": "docs/machinery/ladder.md"}',
		);
		throttled();
		run(["--refresh"]);
		const r = run(["--notify"], { WFC_LADDER: liveLadder() });
		expect(r.stdout).toContain("see docs/machinery/ladder.md before acting");
		expect(r.stdout).not.toContain("docs/capacity-procurement-ladder.md");
	});

	it("stays off before the window opens and after it closes", () => {
		throttled();
		run(["--refresh"]);
		expect(
			run(["--notify"], { WFC_LADDER: ladder(iso(3), iso(17)) }).stdout,
		).toBe("");
		expect(run(["--notify"], { WFC_LADDER: expiredLadder() }).stdout).toBe("");
	});

	it("lets the environment override beat a live window, in both directions", () => {
		throttled();
		run(["--refresh"]);
		expect(
			run(["--notify"], { WFC_LADDER: liveLadder(), WFC_THROTTLE_NOTICE: "0" })
				.stdout,
		).not.toMatch(/SELF-THROTTLING SIGNAL/);
		expect(
			run(["--notify"], {
				WFC_LADDER: expiredLadder(),
				WFC_THROTTLE_NOTICE: "1",
			}).stdout,
		).toMatch(/SELF-THROTTLING SIGNAL/);
	});

	it("warns when an export REVERSES a live window, not just the constant, naming the export", () => {
		throttled();
		run(["--refresh"]);
		const r = run(["--notify"], {
			WFC_LADDER: liveLadder(),
			WFC_THROTTLE_NOTICE: "0",
		});
		expect(r.stdout).toMatch(/WFC_THROTTLE_NOTICE=0 is overriding/);
		expect(r.stdout).toMatch(/while a gate 2 trial window is live/);
	});

	it("says nothing extra about a declaration it cannot honour", () => {
		throttled();
		run(["--refresh"]);
		const r = run(["--notify"], {
			WFC_LADDER: ladder(iso(-3), iso(11), "- **start basis:** rubbish"),
		});
		expect(r.stdout).toBe("");
	});

	it("names the input that decided, in the OK line and in --json", () => {
		throttled();
		run(["--refresh"]);
		const live = JSON.parse(
			run(["--notify", "--json"], { WFC_LADDER: liveLadder() }).stdout,
		);
		expect(live.notice.by).toBe("window");
		const off = JSON.parse(run(["--notify", "--json"]).stdout);
		expect(off.notice.by).toBe("constant");
		expect(off.summary).toMatch(
			/NOTICE_ON_SESSION_START is off; mantahostels#1404/,
		);
		const forced = JSON.parse(
			run(["--notify", "--json"], { WFC_THROTTLE_NOTICE: "0" }).stdout,
		);
		expect(forced.notice.by).toBe("override");
		expect(forced.summary).toMatch(/WFC_THROTTLE_NOTICE=0/);
	});
});
