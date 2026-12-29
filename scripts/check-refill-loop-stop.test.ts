// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	buildStartEnv,
	writeJobRecord,
} from "./lib/background-start-testkit.ts";
import { defineTemplate } from "./lib/git-fixture.ts";
import { spawnLoopHolder } from "./lib/refill-loop-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";
import { writeCredentials } from "./lib/seat-credentials-testkit.ts";

const SCRIPT = path.join(__dirname, "check-refill-loop-stop.js");
const HOME = "/home/seat-owner";
const STOP_AT = Date.parse("2026-10-18T03:00:00Z");

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "refill-stop-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function writeState(reason: string, detail = "the detail", at = STOP_AT) {
	fs.writeFileSync(
		path.join(dir, ".refill-loop-state.json"),
		JSON.stringify({
			launches: [],
			lastTick: null,
			stopped: { at, reason, detail },
		}),
	);
}

const run = (
	args: string[],
	source = "startup",
	jobDir = "",
	env: Record<string, string> = {},
) =>
	runInProcess(SCRIPT, args, {
		env: {
			...process.env,
			GITHUB_ACTIONS: "",
			HOME,
			WFC_REFILL_DIR: dir,
			WFC_AWAY_LOAD_LOG: path.join(dir, "away-load.jsonl"),
			WFC_AWAY_LOAD_STATE_DIR: path.join(dir, "away-load"),
			...buildStartEnv(jobDir),
			...env,
		},
		stdin: JSON.stringify({ hook_event_name: "SessionStart", source }),
	});

describe("the first overflow launch (#3767)", () => {
	const At = Date.parse("2026-11-01T09:00:00Z");
	const home = HOME;
	const writeStart = (at = At) =>
		fs.writeFileSync(
			path.join(dir, ".refill-loop-state.json"),
			JSON.stringify({
				launches: [],
				overflowStart: {
					at,
					seat: path.join(home, ".claude2"),
					keyVar: "K2",
					planSeats: [
						{
							seat: path.join(home, ".claude2"),
							percent: 100,
							weekReadAt: at - 120_000,
							weekFull: true,
						},
						{
							seat: path.join(home, ".claude3"),
							percent: 0,
							weekReadAt: at - 7_200_000,
							weekFull: false,
						},
						{
							seat: path.join(home, ".claude4"),
							percent: null,
							weekReadAt: null,
							weekFull: false,
						},
					],
					omitted: [path.join(home, ".claude9")],
				},
			}),
		);

	it("names each plan seat's reading and the omitted dirs, once", () => {
		writeStart();
		const { status, stdout } = run(["--notify"]);
		expect(status).toBe(0);
		expect(JSON.parse(stdout).systemMessage).toContain("REFILL-LOOP-OVERFLOW");
		expect(stdout).toContain("Its status:");
		expect(stdout).toContain("2026-11-01T09:00:00.000Z");
		expect(stdout).toContain("plan-seat launch, on ~/.claude2 key=K2.");
		expect(stdout).toContain(
			"~/.claude2: 100% of the week, read 2m before it, weekly-full",
		);
		expect(stdout).toContain(
			"~/.claude3: 0% of the week, read 2h before it, not weekly-full",
		);
		expect(stdout).toContain("~/.claude4: no weekly reading, not weekly-full");
		expect(stdout).toContain("credentials outside the seat file: ~/.claude9");
		const again = run(["--notify"]);
		expect(again.status).toBe(0);
		expect(again.stdout).not.toContain("REFILL-LOOP-OVERFLOW");
	});

	it("reads a damaged plan-seat element as absent, never throwing", () => {
		fs.writeFileSync(
			path.join(dir, ".refill-loop-state.json"),
			JSON.stringify({
				overflowStart: { at: At, seat: "/s", planSeats: [null], omitted: [1] },
			}),
		);
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("REFILL-LOOP-OVERFLOW");
	});

	it("names a later overflow start past the stamp", () => {
		writeStart();
		run(["--notify"]);
		writeStart(At + 1000);
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-OVERFLOW");
	});

	it("holds back and keeps the stamp at a background start", () => {
		writeStart();
		const held = run(["--notify"], "startup", dir);
		expect(held.status).toBe(0);
		expect(held.stdout).not.toContain("REFILL-LOOP-OVERFLOW");
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-OVERFLOW");
	});

	it("names it without stamping on a plain run", () => {
		writeStart();
		const plain = run([]);
		expect(plain.status).toBe(0);
		expect(plain.stderr).toContain("REFILL-LOOP-OVERFLOW");
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-OVERFLOW");
	});
});

describe("a logged-out plan seat (#5940)", () => {
	const home = () => path.join(dir, "home");
	const since = Date.parse("2026-11-29T08:00:00Z");
	const NamedAt = since + 60_000;
	const notify = (at = NamedAt) =>
		run(["--notify"], "startup", "", {
			HOME: home(),
			WFC_NOW: new Date(at).toISOString(),
		});
	const writeLoggedOut = (loggedOut: Record<string, number>) =>
		fs.writeFileSync(
			path.join(dir, ".refill-loop-state.json"),
			JSON.stringify({ launches: [], loggedOut }),
		);

	it("names the seat and how to sign it in, and again 4 hours on while it is out (#8640)", () => {
		writeLoggedOut({ [path.join(home(), ".claude2")]: since });
		const r = notify();
		expect(r.status).toBe(0);
		expect(JSON.parse(r.stdout).systemMessage).toContain(
			"REFILL-LOOP-LOGGED-OUT — plan seat ~/.claude2 has been logged out since 2026-11-29T08:00:00.000Z",
		);
		expect(r.stdout).toContain(
			"claude-sign-in.mts --config-dir ~/.claude2 --account",
		);
		expect(notify().stdout).not.toContain("REFILL-LOOP-LOGGED-OUT");
		const Hour = 3_600_000;
		expect(notify(NamedAt + 4 * Hour - 1).stdout).not.toContain(
			"REFILL-LOOP-LOGGED-OUT",
		);
		expect(notify(NamedAt + 4 * Hour).stdout).toContain(
			"REFILL-LOOP-LOGGED-OUT",
		);
		expect(notify(NamedAt + 4 * Hour + 1).stdout).not.toContain(
			"REFILL-LOOP-LOGGED-OUT",
		);
	});

	it("names a seat signed out again inside the 4 hours (#8640)", () => {
		const seat = path.join(home(), ".claude2");
		writeLoggedOut({ [seat]: since });
		notify();
		writeLoggedOut({ [seat]: NamedAt + 60_000 });
		expect(notify(NamedAt + 120_000).stdout).toContain("plan seat ~/.claude2");
	});

	it("names no seat whose credentials took a login after the logout (#8551)", () => {
		const seat = path.join(dir, "seats", "three");
		writeCredentials(seat, "signed-in", since + 60_000);
		writeLoggedOut({ [seat]: since });
		expect(notify().stdout).not.toContain("REFILL-LOOP-LOGGED-OUT");
	});

	it("names a declared seat with blanked tokens the loop has not recorded (#8640)", () => {
		const seat = path.join(home(), ".claude3");
		writeCredentials(seat, "blanked", since);
		fs.mkdirSync(path.join(home(), ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(home(), ".claude", "refill-seats"),
			"~/.claude3\n",
		);
		writeLoggedOut({});
		expect(notify().stdout).toContain(
			"plan seat ~/.claude3 has been logged out since 2026-11-29T08:00:00.000Z",
		);
		writeCredentials(seat, "signed-in", since + 60_000);
		expect(notify(NamedAt + 86_400_000).stdout).not.toContain(
			"REFILL-LOOP-LOGGED-OUT",
		);
	});

	it("names a second seat that logs out later", () => {
		writeLoggedOut({ [path.join(home(), ".claude2")]: since });
		notify();
		writeLoggedOut({
			[path.join(home(), ".claude2")]: since,
			[path.join(home(), ".claude3")]: since + 1000,
		});
		const r = notify();
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("plan seat ~/.claude3");
		expect(r.stdout).not.toContain("plan seat ~/.claude2");
	});

	it("names a seat dated before one already named, and its blanking (#8187)", () => {
		const seat = path.join(dir, "seats", "three");
		const blanked = since - 60_000;
		writeLoggedOut({ [path.join(home(), ".claude2")]: since });
		notify();
		writeCredentials(seat, "blanked", blanked);
		writeLoggedOut({ [path.join(home(), ".claude2")]: since, [seat]: blanked });
		const r = notify();
		expect(r.stdout).toContain(
			"has been logged out since 2026-11-29T07:59:00.000Z: its tokens were blanked at 2026-11-29T07:59:00.000Z, the shape a rejected token refresh leaves;",
		);
		expect(r.stdout).not.toContain("plan seat ~/.claude2");
	});
});

describe("at session start (--notify)", () => {
	it("names no explicit stop", () => {
		writeState("explicit");
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).not.toContain("REFILL-LOOP-STOPPED");
	});

	it("names a damaged-control stop with its time and detail", () => {
		writeState("control-damaged");
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("stopped on a damaged control file");
		expect(r.stdout).toContain("2026-10-18T03:00:00.000Z");
		expect(r.stdout).toContain("the detail");
		expect(r.stdout).toContain("Restart it: node");
	});

	it("names a stop once", () => {
		writeState("control-damaged");
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-STOPPED");
		const again = run(["--notify"]);
		expect(again.status).toBe(0);
		expect(again.stdout).toBe("");
	});

	it("names a later stop after an earlier one was named", () => {
		writeState("control-damaged");
		run(["--notify"]);
		writeState("control-damaged", "d", STOP_AT + 1000);
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain("REFILL-LOOP-STOPPED");
	});

	it("leaves a stop to the next interactive start, unspent, at a background job's (#3707)", () => {
		writeState("control-damaged");
		const r = run(["--notify"], "startup", path.join(dir, "job"));
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-STOPPED");
		expect(run(["--notify"]).stdout).toBe("");
	});

	it("names and spends a stop at a job he launched from the agents view (#3772)", () => {
		writeState("control-damaged");
		const his = writeJobRecord(path.join(dir, "his"), "claude");
		expect(run(["--notify"], "startup", his).stdout).toContain(
			"REFILL-LOOP-STOPPED",
		);
		expect(run(["--notify"], "startup", his).stdout).toBe("");
	});

	it("puts the stop on his screen and in the session's context (#3776)", () => {
		writeState("control-damaged");
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		const { systemMessage, hookSpecificOutput } = JSON.parse(r.stdout);
		expect(systemMessage).toContain(
			"REFILL-LOOP-STOPPED — the refill loop stopped on a damaged control file",
		);
		expect(systemMessage).toContain("Restart it: node");
		expect(hookSpecificOutput.hookEventName).toBe("SessionStart");
		expect(hookSpecificOutput.additionalContext).toContain(systemMessage);
	});

	it("keeps a plain run's report plain and its stamp unspent (#3776)", () => {
		writeState("control-damaged");
		const plain = run([]);
		expect(plain.status).toBe(0);
		expect(plain.stderr).toContain("REFILL-LOOP-STOPPED");
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-STOPPED");
	});

	it("neither names nor spends a stop at a plain `claude --bg` job (#3772)", () => {
		writeState("control-damaged");
		const loops = writeJobRecord(path.join(dir, "loops"), "bg");
		expect(run(["--notify"], "startup", loops).stdout).toBe("");
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-STOPPED");
	});

	it("says nothing of a restart a stop request followed", () => {
		writeState("control-damaged");
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({ runFrom: STOP_AT + 60_000, stopRequested: true }),
		);
		expect(run(["--notify"]).stdout).toContain("nothing new launches");
	});

	it("never names an explicit stop", () => {
		writeState("explicit");
		expect(run(["--notify"]).stdout).toBe("");
	});

	it("prints nothing with no state file", () => {
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe("");
	});

	it("names a damaged state file as its own warning, and no stop (#3380)", () => {
		const state = path.join(dir, ".refill-loop-state.json");
		fs.writeFileSync(state, "{ not json");
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`REFILL-LOOP-FILE-DAMAGED — ${state} is damaged`,
		);
		expect(r.stdout).toContain("until its next write replaces it");
		expect(r.stdout).not.toContain("REFILL-LOOP-STOPPED");
	});

	it("names a damaged-control stop once, with the file, then the damage alone at a later start (#3389, #3927)", () => {
		const control = path.join(dir, ".refill-loop-control.json");
		fs.writeFileSync(control, "{ not json");
		writeState("control-damaged", `${control} is damaged (bad JSON)`);
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			`stopped on a damaged control file at 2026-10-18T03:00:00.000Z: ${control} is damaged (bad JSON)`,
		);
		expect(r.stdout).not.toContain("REFILL-LOOP-FILE-DAMAGED");
		const later = run(["--notify"]);
		expect(later.status).toBe(0);
		expect(later.stdout).toContain(
			`REFILL-LOOP-FILE-DAMAGED — ${control} is damaged`,
		);
		expect(later.stdout).toContain("until a start rewrites it");
		expect(later.stdout).not.toContain("REFILL-LOOP-STOPPED");
	});

	describe("a damaged control beside a stopped loop (#3927)", () => {
		const damageControl = () =>
			fs.writeFileSync(
				path.join(dir, ".refill-loop-control.json"),
				"{ not json",
			);
		const expectDamageNamed = (stdout: string) => {
			const control = path.join(dir, ".refill-loop-control.json");
			expect(stdout).toContain(
				`REFILL-LOOP-FILE-DAMAGED — ${control} is damaged`,
			);
			expect(stdout).toContain("until a start rewrites it");
		};

		it("names it beside an explicit stop", () => {
			writeState("explicit");
			damageControl();
			const r = run(["--notify"]);
			expect(r.status).toBe(0);
			expectDamageNamed(r.stdout);
			expect(r.stdout).not.toContain("REFILL-LOOP-STOPPED");
		});

		it("names it with no stop written", () => {
			damageControl();
			const r = run(["--notify"]);
			expect(r.status).toBe(0);
			expectDamageNamed(r.stdout);
		});

		it("names it again beside a named stop already spent", () => {
			writeState("control-damaged");
			run(["--notify"]);
			damageControl();
			const r = run(["--notify"]);
			expect(r.status).toBe(0);
			expectDamageNamed(r.stdout);
			expect(r.stdout).not.toContain("REFILL-LOOP-STOPPED");
		});

		it("leaves a running loop's to check-idle-efforts.js", () => {
			writeState("explicit");
			damageControl();
			const holder = spawnLoopHolder(dir);
			try {
				const r = run(["--notify"]);
				expect(r.status).toBe(0);
				expect(r.stdout).toBe("");
			} finally {
				holder.kill();
			}
		});

		it("names a fresh stop but not a running loop's damage beside it", () => {
			writeState("control-damaged");
			damageControl();
			const holder = spawnLoopHolder(dir);
			try {
				const r = run(["--notify"]);
				expect(r.status).toBe(0);
				expect(r.stdout).toContain("REFILL-LOOP-STOPPED");
				expect(r.stdout).not.toContain("REFILL-LOOP-FILE-DAMAGED");
			} finally {
				holder.kill();
			}
		});
	});

	describe("a restart's wait on the listing (#4145)", () => {
		const Now = Date.parse("2026-11-08T12:00:00Z");
		const writeWait = (minutes: number) =>
			fs.writeFileSync(
				path.join(dir, ".refill-loop-state.json"),
				JSON.stringify({
					launches: [],
					lastTick: null,
					stopped: null,
					bootedAt: Now - minutes * 60_000,
					sameBootRestart: true,
				}),
			);
		const runAt = (holding: boolean) => {
			const holder = holding ? spawnLoopHolder(dir) : null;
			try {
				return run(["--notify"], "startup", "", {
					WFC_NOW: new Date(Now).toISOString(),
				});
			} finally {
				holder?.kill();
			}
		};

		it("names a running loop's wait past its bound, at each start", () => {
			writeWait(20);
			for (const r of [runAt(true), runAt(true)]) {
				expect(r.status).toBe(0);
				expect(r.stdout).toContain(
					"REFILL-LOOP-RESTART-WAIT — the refill loop has waited since a restart at 2026-11-08T11:40:00.000Z",
				);
				expect(r.stdout).toContain("Its status:");
			}
		});

		it.each([
			["inside its bound", 5, true],
			["of a loop not running", 20, false],
		])("names none %s", (_name, minutes, holding) => {
			writeWait(minutes);
			const r = runAt(holding);
			expect(r.status).toBe(0);
			expect(r.stdout).not.toContain("REFILL-LOOP-RESTART-WAIT");
		});
	});

	it("says the loop was started again where a start followed the stop", () => {
		writeState("control-damaged");
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({
				runFrom: STOP_AT + 60_000,
				stopRequested: false,
			}),
		);
		expect(run(["--notify"]).stdout).toContain("started again since");
	});
});

describe("the restart it names", () => {
	function writeControl(scope: object, runFrom = STOP_AT - 60_000) {
		fs.writeFileSync(
			path.join(dir, ".refill-loop-control.json"),
			JSON.stringify({ runFrom, stopRequested: false, scope }),
		);
	}

	it("names `start`, its script absolute, whatever the mode", () => {
		for (const mode of ["normal", "away"]) {
			writeState("control-damaged");
			writeControl({ mode, repos: ["/h/workflow-core"], goal: null });
			const r = run(["--notify"]);
			expect(r.status).toBe(0);
			const { systemMessage } = JSON.parse(r.stdout);
			expect(systemMessage).toContain(
				`  Restart it: node ${path.join(__dirname, "refill-loop.js")} start\n`,
			);
			expect(systemMessage).not.toContain("/pick-next");
			fs.rmSync(path.join(dir, ".refill-loop-stop-seen"), { force: true });
		}
	});

	it("names no restart where the loop was started again since", () => {
		writeState("control-damaged");
		writeControl({ mode: "away" }, STOP_AT + 60_000);
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		const out = r.stdout;
		expect(out).not.toContain("Restart");
		expect(out).toContain("Its status:");
	});
});

describe("a plain run", () => {
	it("names the stop and spends nothing", () => {
		writeState("control-damaged");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("REFILL-LOOP-STOPPED");
		expect(run(["--notify"]).stdout).toContain("REFILL-LOOP-STOPPED");
	});
});

const fsckRepo = defineTemplate((repo) => {
	execFileSync("git", ["init", "-q", repo]);
	execFileSync("git", ["-C", repo, "hash-object", "-w", "--stdin"], {
		input: "an object\n",
	});
});

describe("a failed away-load fsck (#7758)", () => {
	const absentSha = "332edf702fb6a50ec37b85402942975979f5dd19";
	const presentSha = execFileSync("git", ["hash-object", "--stdin"], {
		input: "an object\n",
		encoding: "utf8",
	}).trim();
	let repo: string;
	beforeEach(() => {
		repo = path.join(dir, "repo");
		fs.mkdirSync(repo);
		fsckRepo.instantiate(repo);
	});
	const writeFsck = (
		...runs: { ok: boolean; out?: string; ts?: string; at?: string }[]
	) =>
		fs.writeFileSync(
			path.join(dir, "away-load.jsonl"),
			`${runs
				.map(({ ok, out = "", ts = "2026-12-08T01:18:59.179Z", at = repo }) =>
					JSON.stringify({
						ts,
						event: "fsck",
						repo: at,
						ok,
						status: ok ? 0 : 16,
						out,
					}),
				)
				.join("\n")}\n`,
		);
	const failing = `error: Could not read ${absentSha}\nfailed to parse commit ${absentSha} from object database for commit-graph`;

	it("names the repo, the fsck's first lines and the re-run, once", () => {
		writeFsck({ ok: false, out: failing });
		const r = run(["--notify"]);
		expect(r.status).toBe(0);
		const { systemMessage } = JSON.parse(r.stdout);
		expect(systemMessage).toContain(
			`AWAY-FSCK-FAILED — the away-load runner's fsck after a reset failed in ${repo} at 2026-12-08T01:18:59.179Z (exit 16); 1 object(s) it named as missing are missing still.`,
		);
		expect(systemMessage).toContain(`    error: Could not read ${absentSha}\n`);
		expect(systemMessage).toContain(
			`  Re-run it: git -C ${repo} fsck --no-dangling\n`,
		);
		expect(run(["--notify"]).stdout).not.toContain("AWAY-FSCK-FAILED");
	});

	it("says nothing where every object the fsck named as missing exists now", () => {
		writeFsck({
			ok: false,
			out: `missing commit ${presentSha}\nbroken link from    tree ${absentSha}\n              to    blob ${presentSha}`,
		});
		expect(run(["--notify"]).stdout).not.toContain("AWAY-FSCK-FAILED");
	});

	it("names a fault in an object that exists", () => {
		writeFsck({
			ok: false,
			out: `error in commit ${presentSha}: badDate: invalid author/committer line - bad date`,
		});
		expect(run(["--notify"]).stdout).toContain(
			"it named no missing object, and 1 line(s) name no missing object",
		);
	});

	it("names a run whose re-check will not run", () => {
		writeFsck({
			ok: false,
			out: failing,
			at: path.join(dir, "not-a-repo"),
		});
		expect(run(["--notify"]).stdout).toContain(
			"the re-check of the 1 missing object(s) it named would not run",
		);
	});

	it("names each failing fsck once, and a passing one clears the stamp", () => {
		writeFsck(
			{ ok: false, out: failing },
			{ ok: true, ts: "2026-12-09T00:00:00Z" },
		);
		expect(run(["--notify"]).stdout).not.toContain("AWAY-FSCK-FAILED");
		writeFsck({ ok: false, out: failing });
		expect(run(["--notify"]).stdout).toContain("AWAY-FSCK-FAILED");
		writeFsck({ ok: false, out: failing, ts: "2026-12-10T00:00:00Z" });
		expect(run(["--notify"]).stdout).toContain("AWAY-FSCK-FAILED");
		expect(run(["--notify"]).stdout).not.toContain("AWAY-FSCK-FAILED");
		const stamp = path.join(dir, "away-load", "fsck-seen.json");
		writeFsck({ ok: true, ts: "2026-12-11T00:00:00Z" });
		run(["--notify"]);
		expect(JSON.parse(fs.readFileSync(stamp, "utf8"))).toEqual({});
	});

	it("names an unreadable stamp and the failure it can no longer hold back", () => {
		writeFsck({ ok: false, out: failing });
		fs.mkdirSync(path.join(dir, "away-load"));
		fs.writeFileSync(path.join(dir, "away-load", "fsck-seen.json"), "{torn");
		const out = run(["--notify"]).stdout;
		expect(out).toContain("fsck-seen.json will not read as the fsck stamp");
		expect(out).toContain("AWAY-FSCK-FAILED");
	});

	it("stamps nothing on a plain run", () => {
		writeFsck({ ok: false, out: failing });
		expect(run([]).stderr).toContain("AWAY-FSCK-FAILED");
		expect(run(["--notify"]).stdout).toContain("AWAY-FSCK-FAILED");
	});
});
