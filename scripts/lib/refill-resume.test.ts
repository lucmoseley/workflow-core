// @vitest-environment node
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_COPY } from "./bg-resume-fake.ts";
import { buildCarriedNote } from "./carry-job-files.js";
import { MOVED_NOTE, parkedPromptOf } from "./loop-prompts.js";
import { buildLostNote } from "./lost-notifications.mts";
import { transcriptPath } from "./project-slug.js";
import { resumeSteps } from "./refill-resume.js";
import {
	ANSWERS,
	COPY_SESSION,
	FAULTS,
	fakeResumeIo,
	HEADLESS_JOB,
	JOB,
	KEY_VAR,
	type Picks,
	SAVED_FLAGS,
	SESSION,
} from "./resume-io-fake.ts";

type JobLaunch = import("./refill-blocks.js").JobLaunch;

const SEAT = "/home/u/.claude3";
const TARGET = "/home/u/.claude4";
const ROOT = "/home/u/repo";
const PROMPT = "carry on";
const LAUNCH = { root: ROOT, issues: [7], seat: SEAT };
const IDS = { sessionId: SESSION, cwd: ROOT };

function fakeIo(picks: Picks = {}, env?: NodeJS.ProcessEnv) {
	const fake = fakeResumeIo(picks, env);
	return { ...fake, steps: resumeSteps(fake.io) };
}

describe("readResumeTarget", () => {
	it("takes the listing's session id over its job record's", () => {
		const { steps } = fakeIo({ readJobRecord: "otherSession" });
		expect(
			steps.readResumeTarget({
				...LAUNCH,
				jobId: JOB,
				sessionId: SESSION,
			} as unknown as JobLaunch),
		).toEqual(IDS);
	});

	it("falls back to the checkout where the job record names no cwd", () => {
		const { steps } = fakeIo({ readJobRecord: "working" });
		expect(
			steps.readResumeTarget({ ...LAUNCH, jobId: JOB } as unknown as JobLaunch),
		).toEqual(IDS);
	});

	it("carries the launch flags its job record saved (#4098)", () => {
		const { steps } = fakeIo({ readJobRecord: "saved" });
		expect(
			steps.readResumeTarget({ ...LAUNCH, jobId: JOB } as unknown as JobLaunch),
		).toEqual({ ...IDS, flags: SAVED_FLAGS });
	});

	it("reads no job record for a launch naming no job, its target the checkout", () => {
		const { steps, callsTo } = fakeIo({ readJobRecord: "working" });
		expect(
			steps.readResumeTarget({
				...LAUNCH,
				sessionId: SESSION,
			} as unknown as JobLaunch),
		).toEqual(IDS);
		expect(callsTo("readJobRecord")).toEqual([]);
	});
});

const FIXTURE = path.resolve(
	__dirname,
	"../fixtures/model-routing/fixture.json",
);
beforeEach(() => {
	vi.stubEnv("WFC_MODEL_ROUTING", FIXTURE);
});

describe("resumeStopped", () => {
	const argvs = (calls: unknown[][]) => calls.map(([argv]) => argv);
	it("names the standard model on the wake of a job saved on a routed-away one", () => {
		const { steps, callsTo, lines } = fakeIo({
			readJobRecord: "savedRoutedAway",
		});
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			"--model",
			"test-opus-2[1m]",
			PROMPT,
		]);
		expect(lines.join("\n")).toContain("wakes on test-opus-2[1m]");
	});

	it("names no model on the wake where the saved model is not routed away", () => {
		const { steps, callsTo } = fakeIo({ readJobRecord: "saved" });
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			PROMPT,
		]);
	});

	it("wakes a build session no saved flags are read for on the model and effort it started on", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: "working",
			readBuildArgs: "started",
		});
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			...ANSWERS.readBuildArgs.started,
			PROMPT,
		]);
	});

	it("refuses the resume where its worktree's own settings would lock the session out, launching nothing (#4752)", () => {
		const { steps, callsTo } = fakeIo({ settingsLockout: "lockedOut" });
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS)).toEqual({
			failed: ANSWERS.settingsLockout.lockedOut,
		});
		expect(callsTo("settingsLockout")).toEqual([[IDS.cwd]]);
		expect(callsTo("runClaude")).toEqual([]);
		expect(callsTo("launchHeadless")).toEqual([]);
	});

	it("refuses the --bg --resume where its auth would not bill the subscription, launching nothing (#2236)", () => {
		const { steps, callsTo } = fakeIo({ authRefusal: "refused" });
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS)).toEqual({
			failed: ANSWERS.authRefusal.refused,
		});
		expect(callsTo("runClaude")).toEqual([]);
	});

	it("reads a launcher line naming no job as a failed resume (#2963)", () => {
		const { steps } = fakeIo({ runClaude: "noJob" });
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS)).toEqual({
			failed: `the launcher never said what it started: ${ANSWERS.runClaude.noJob.out}`,
		});
	});

	it("counts a job woken in place whose state.json names its session, running", () => {
		const { steps } = fakeIo({ runClaude: "woke", readJobRecord: "working" });
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS)).toEqual({
			failed: null,
			jobId: JOB,
			sessionId: SESSION,
			copy: false,
		});
	});

	it("does not count a woken job whose state.json still reads stopped", () => {
		const { steps } = fakeIo({ runClaude: "woke", readJobRecord: "stopped" });
		const r = steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(r.failed).toContain("state.json reads stopped");
	});

	it("does not count a woken job whose state.json reads another session", () => {
		const { steps } = fakeIo({
			runClaude: "woke",
			readJobRecord: "otherSession",
		});
		const r = steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(r.failed).toContain(`session s-other, not ${SESSION}`);
	});

	it("resumes an overflow session headless on its key, never --bg, the run keeping the session and its claims (#4580)", () => {
		const { steps, callsTo } = fakeIo({ overflowLookup: "launched" });
		const r = steps.resumeStopped({ ...LAUNCH, keyVar: KEY_VAR }, PROMPT, IDS);
		expect(r).toEqual({
			failed: null,
			jobId: HEADLESS_JOB,
			sessionId: SESSION,
			copy: false,
		});
		expect(callsTo("runClaude")).toEqual([]);
		expect(callsTo("authRefusal")).toEqual([]);
		expect(callsTo("launchHeadless")).toEqual([
			[{ keyVar: KEY_VAR, cwd: ROOT, prompt: PROMPT, resume: SESSION }],
		]);
		expect(callsTo("recordLaunch")).toEqual([]);
		expect(callsTo("moveIssueClaim")).toEqual([]);
		expect(callsTo("moveParkedBy")).toEqual([]);
	});

	it("names a key the headless launch refuses, launching nothing else", () => {
		const { steps, callsTo } = fakeIo({ launchHeadless: "unreadable" });
		expect(
			steps.resumeStopped({ ...LAUNCH, keyVar: KEY_VAR }, PROMPT, IDS),
		).toEqual({ failed: ANSWERS.launchHeadless.unreadable.why });
		expect(callsTo("runClaude")).toEqual([]);
	});

	it("hands a plan seat's copy its claims and pass markers, recording no ledger row (#2963, #4105)", () => {
		const { steps, callsTo } = fakeIo();
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(callsTo("moveIssueClaim")).toEqual([
			[ROOT, 7, SESSION, COPY_SESSION],
		]);
		expect(callsTo("movePassMarkers")).toEqual([[ROOT, SESSION, COPY_SESSION]]);
		expect(callsTo("recordLaunch")).toEqual([]);
	});

	it("leaves the pass markers where the past id is still live, logging it (#4105)", () => {
		const { steps, lines } = fakeIo({ movePassMarkers: "live" });
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(lines).toContain(
			`pass markers of ${SESSION} not moved: ${ANSWERS.movePassMarkers.live}`,
		);
	});
});

describe("a copy's original retired (#4098)", () => {
	const Name = ANSWERS.sessionName.named.name;
	const CopyNote = ANSWERS.runClaude.copy.stderr.trim();

	it("names the copy after its original and stops and removes the original's job row", () => {
		const { steps, callsTo } = fakeIo({
			runClaude: ["copy", "removed"],
			readJobRecord: ["stopped", "copyWorking", "working"],
			hasJobRecord: "present",
			sessionName: "named",
		});
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS)).toEqual({
			failed: null,
			jobId: FAKE_COPY,
			sessionId: COPY_SESSION,
			copy: true,
			why: CopyNote,
		});
		expect(callsTo("writeJobName")).toEqual([[SEAT, FAKE_COPY, Name]]);
		expect(callsTo("stop")).toEqual([[SEAT, JOB]]);
		expect(callsTo("runClaude").map(([argv]) => argv)[1]).toEqual(["rm", JOB]);
	});

	it("leaves a job row naming another session where the original's would be", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: ["stopped", "copyWorking", "otherSession"],
			hasJobRecord: "present",
		});
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(callsTo("stop")).toEqual([]);
		expect(callsTo("runClaude")).toHaveLength(1);
	});

	it("keeps an original it could not stop for a later tick, and a copy it could not name, logging both (#4646)", () => {
		const { steps, callsTo, lines } = fakeIo({
			readJobRecord: ["stopped", "copyWorking", "working"],
			hasJobRecord: "present",
			stop: "busy",
			sessionName: "named",
			writeJobName: "unwritable",
		});
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS)).toMatchObject({
			failed: null,
			jobId: FAKE_COPY,
			copy: true,
			unretired: {
				seat: SEAT,
				sessionId: SESSION,
				cwd: ROOT,
				copyJobId: FAKE_COPY,
				tries: 1,
			},
		});
		expect(callsTo("runClaude")).toHaveLength(1);
		expect(lines).toContain(
			`copy ${FAKE_COPY} of ${SESSION} not named: ${ANSWERS.writeJobName.unwritable}`,
		);
		expect(lines).toContain(
			`original ${JOB} of copy ${FAKE_COPY} not retired: its job ${JOB} not confirmed stopped: ${ANSWERS.stop.busy.why}`,
		);
	});
});

describe("resumeOwnId (#4098)", () => {
	it("refuses before stopping the job or removing its record where its worktree's own settings would lock the session out (#4752)", () => {
		const { steps, callsTo } = fakeIo({ settingsLockout: "lockedOut" });
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS)).toEqual({
			failed: ANSWERS.settingsLockout.lockedOut,
		});
		expect(callsTo("settingsLockout")).toEqual([[IDS.cwd]]);
		expect(callsTo("stop")).toEqual([]);
		expect(callsTo("runClaude")).toEqual([]);
	});

	const argvs = (calls: unknown[][]) => calls.map(([argv]) => argv);

	it("stops and removes a killed job, then resumes it under its own id with the flags it saved", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: ["saved", "saved", "working"],
			hasJobRecord: "present",
			runClaude: ["removed", "ownId"],
		});
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS)).toEqual({
			failed: null,
			jobId: JOB,
			sessionId: SESSION,
			copy: false,
		});
		expect(callsTo("stop")).toEqual([[SEAT, JOB]]);
		expect(argvs(callsTo("runClaude"))).toEqual([
			["rm", JOB],
			["--bg", "--resume", SESSION, ...SAVED_FLAGS, PROMPT],
		]);
		expect(callsTo("writeJobName")).toEqual([]);
	});

	it("resumes with the routing file's session model and its transcript's name where its record saved no flags", () => {
		const { steps, callsTo, lines } = fakeIo({
			readJobRecord: ["working", "working", "working"],
			hasJobRecord: "present",
			runClaude: ["removed", "ownId"],
			sessionName: "named",
		});
		steps.resumeOwnId(LAUNCH, PROMPT, IDS);
		expect(argvs(callsTo("runClaude"))[1]).toEqual([
			"--bg",
			"--resume",
			SESSION,
			"--model",
			"haiku",
			"--name",
			ANSWERS.sessionName.named.name,
			PROMPT,
		]);
		expect(lines.join("\n")).toContain(
			`no saved launch flags read for ${SESSION}`,
		);
	});

	it("resumes a build session whose record saved no flags on the model and effort it started on", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: "working",
			runClaude: "ownId",
			sessionName: "named",
			readBuildArgs: "started",
		});
		steps.resumeOwnId(LAUNCH, PROMPT, IDS);
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			...ANSWERS.readBuildArgs.started,
			"--name",
			ANSWERS.sessionName.named.name,
			PROMPT,
		]);
	});

	it("keeps the saved model and effort of a build session's launch", () => {
		const flags = [...ANSWERS.readBuildArgs.started, "--name", "n"];
		const { steps, callsTo } = fakeIo({
			readJobRecord: "working",
			runClaude: "ownId",
		});
		steps.resumeOwnId(LAUNCH, PROMPT, { ...IDS, flags });
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			...flags,
			PROMPT,
		]);
	});

	it("names the copy the harness still starts, its original's row gone already", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: ["saved", "saved", "copyWorking"],
			hasJobRecord: ["present", "present", "none"],
			runClaude: ["removed", "copy"],
			sessionName: "named",
		});
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS)).toMatchObject({
			jobId: FAKE_COPY,
			copy: true,
		});
		expect(callsTo("writeJobName")).toEqual([
			[SEAT, FAKE_COPY, ANSWERS.sessionName.named.name],
		]);
		expect(callsTo("stop")).toEqual([[SEAT, JOB]]);
	});

	it("takes the flags read before an earlier try removed its record over any read now", () => {
		const flags = ["--model", "claude-opus-5-5[1m]"];
		const { steps, callsTo, lines } = fakeIo({
			readJobRecord: "working",
			runClaude: "ownId",
		});
		steps.resumeOwnId(LAUNCH, PROMPT, { ...IDS, flags });
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			...flags,
			PROMPT,
		]);
		expect(lines.join("\n")).not.toContain("no saved launch flags");
	});

	it("resumes a routed-away launch on the standard row's model", () => {
		const flags = ["--model", "test-sonnet-0", "--name", "n"];
		const { steps, callsTo, lines } = fakeIo({
			readJobRecord: "working",
			runClaude: "ownId",
		});
		steps.resumeOwnId(LAUNCH, PROMPT, { ...IDS, flags });
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			"--model",
			"test-opus-2[1m]",
			"--name",
			"n",
			PROMPT,
		]);
		expect(lines.join("\n")).toContain(
			"resumes on its standard-routed launch model",
		);
	});

	it("stops what a failed resume may still be starting under its id", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: "saved",
			hasJobRecord: ["present", "present", "none"],
			runClaude: ["removed", "noJob"],
		});
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS).failed).toContain(
			"the launcher never said what it started",
		);
		expect(callsTo("stop")).toEqual([
			[SEAT, JOB],
			[SEAT, JOB],
		]);
	});

	it("resumes nothing where the killed job is not confirmed stopped", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: "saved",
			hasJobRecord: "present",
			stop: "busy",
		});
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS)).toEqual({
			failed: `its job ${JOB} not confirmed stopped: ${ANSWERS.stop.busy.why}`,
		});
		expect(callsTo("runClaude")).toEqual([]);
	});

	it("stops and removes nothing where the resume's auth would not bill the subscription", () => {
		const { steps, callsTo } = fakeIo({
			authRefusal: "refused",
			readJobRecord: "saved",
			hasJobRecord: "present",
		});
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS)).toEqual({
			failed: ANSWERS.authRefusal.refused,
		});
		expect(callsTo("stop")).toEqual([]);
		expect(callsTo("runClaude")).toEqual([]);
	});
});

describe("moveSession (#3734, #3736)", () => {
	const job = { ...LAUNCH, jobId: JOB, prompt: "/implement 7" } as never;
	const keyTarget = { seat: TARGET, keyVar: KEY_VAR, allowanceUsd: 40 };

	it("tells a parked session carried to another seat that its earlier reasoning may be missing (#8497)", () => {
		const { steps, callsTo } = fakeIo({ lostNotifications: "none" });
		const parked = parkedPromptOf(undefined);
		steps.moveSession(job, { seat: TARGET }, parked, IDS);
		const [argv] = callsTo("runClaude").at(-1) as [string[]];
		expect(argv.at(-1)).toBe(`${parked}\n\n${MOVED_NOTE}`);
	});

	it("names a transcript it could not copy, resuming nothing", () => {
		const { steps, callsTo } = fakeIo({ copyTranscript: "uncopied" });
		expect(steps.moveSession(job, { seat: TARGET }, PROMPT, IDS)).toEqual({
			failed: ANSWERS.copyTranscript.uncopied,
		});
		expect(callsTo("runClaude")).toEqual([]);
	});

	it("stops what may be starting on the target where the resume is not confirmed", () => {
		const { steps, callsTo } = fakeIo({
			runClaude: "continued",
			readJobRecord: "unread",
			stop: "noJob",
		});
		const r = steps.moveSession(job, { seat: TARGET }, PROMPT, IDS);
		expect(r.failed).toContain("not confirmed");
		expect(callsTo("stop")).toEqual([[TARGET, JOB]]);
	});

	it("stops the job and names the fault where the dispatch ledger will not read (#3730)", () => {
		const { steps, callsTo } = fakeIo({ overflowLookup: "unreadable" });
		const r = steps.moveSession(
			job,
			{ seat: SEAT, keyVar: KEY_VAR, allowanceUsd: 40 },
			PROMPT,
			IDS,
		);
		expect(r.failed).toContain(FAULTS.overflowLookup.unreadable);
		expect(callsTo("stop")).toContainEqual([SEAT, HEADLESS_JOB]);
		expect(callsTo("moveIssueClaim")).toEqual([]);
	});

	it("resumes a build session moved to another plan on the model and effort it started on, read from the copied transcript", () => {
		const { steps, callsTo } = fakeIo({
			readJobRecord: "unread",
			readBuildArgs: "started",
		});
		steps.moveSession(job, { seat: TARGET }, PROMPT, IDS);
		const [argv] = callsTo("runClaude").at(-1) as [string[]];
		expect(argv.slice(3, 7)).toEqual(ANSWERS.readBuildArgs.started);
		expect(callsTo("readBuildArgs")).toEqual([
			[transcriptPath(TARGET, ROOT, SESSION)],
		]);
	});

	const movedName = (
		name: Picks["sessionName"],
		target: object = keyTarget,
	) => {
		const { steps, callsTo, lines } = fakeIo({ sessionName: name });
		steps.moveSession(job, target as never, PROMPT, IDS);
		const [[headless] = []] = callsTo("launchHeadless") as [
			[{ name?: string }]?,
		];
		const [[args] = [[]]] = callsTo("runClaude") as [[string[]]?];
		const at = args.indexOf("-n");
		const bgName = at < 0 ? null : args[at + 1];
		return {
			headless: headless ?? null,
			name: headless ? (headless.name ?? null) : bgName,
			read: callsTo("sessionName"),
			lines,
		};
	};

	it("resumes a plan session moved onto a key headless, named as its transcript gives, capped at the allowance it moved with (#4395, #4580)", () => {
		expect(movedName("named")).toMatchObject({
			headless: {
				keyVar: KEY_VAR,
				cwd: ROOT,
				prompt: `${PROMPT}\n\n${MOVED_NOTE}`,
				resume: SESSION,
				name: "Implement 7: a title",
				budgetUsd: 40,
			},
			name: "Implement 7: a title",
			read: [[`${SEAT}/projects/-home-u-repo/${SESSION}.jsonl`]],
			lines: expect.not.arrayContaining([
				expect.stringContaining("name not read"),
			]),
		});
	});

	it("names a session whose transcript gives no name after its prompt (#4395)", () => {
		expect(movedName("unnamed").name).toBe("/implement 7");
	});

	it("names a session whose transcript will not read after its prompt, logging why (#4395)", () => {
		const r = movedName("unreadable");
		expect(r.name).toBe("/implement 7");
		expect(r.lines).toContain(
			`${SESSION}'s name not read, so named after its prompt: ${ANSWERS.sessionName.unreadable.why}`,
		);
	});

	it("leaves a session moved onto a plan seat its own name", () => {
		expect(movedName("named", { seat: TARGET }).name).toBeNull();
	});

	it("stops the job and hands it nothing where its ledger row will not write (#3730)", () => {
		const { steps, callsTo } = fakeIo({ recordLaunch: "unwritable" });
		const r = steps.moveSession(
			job,
			{ seat: SEAT, keyVar: KEY_VAR, allowanceUsd: 40 },
			PROMPT,
			IDS,
		);
		expect(r.failed).toContain("not recorded in the dispatch ledger");
		expect(callsTo("stop")).toContainEqual([SEAT, HEADLESS_JOB]);
		expect(callsTo("moveIssueClaim")).toEqual([]);
		expect(callsTo("moveParkedBy")).toEqual([]);
	});
});

describe("readResumeTarget on a key (#4580)", () => {
	const keyed = { ...LAUNCH, keyVar: KEY_VAR, jobId: "0e0e0e0e" };

	it("takes the cwd from the headless run's record, not a --bg job's", () => {
		const { steps, callsTo } = fakeIo({ readRunAsJob: "working" });
		expect(steps.readResumeTarget(keyed as unknown as JobLaunch)).toEqual({
			sessionId: SESSION,
			cwd: ANSWERS.readRunAsJob.working.cwd,
		});
		expect(callsTo("readJobRecord")).toEqual([]);
	});

	it("falls back to the checkout where the record will not read", () => {
		const { steps } = fakeIo({ readRunAsJob: "unreadable" });
		expect(steps.readResumeTarget(keyed as unknown as JobLaunch)).toEqual({
			sessionId: null,
			cwd: ROOT,
		});
	});
});

describe("adoptResumed on a key (#4580)", () => {
	const keyed = { ...LAUNCH, keyVar: KEY_VAR };

	it("adopts the headless run of the session launched since, from the run store", () => {
		const { steps, callsTo } = fakeIo({ findHeadlessRun: "found" });
		expect(steps.adoptResumed(keyed, IDS, 1000)).toEqual({
			failed: null,
			jobId: HEADLESS_JOB,
			sessionId: SESSION,
			copy: false,
		});
		expect(callsTo("findHeadlessRun")).toEqual([[SESSION, 1000]]);
		expect(callsTo("findResumed")).toEqual([]);
	});

	it("finds no job where the store holds no run of it since", () => {
		const { steps } = fakeIo({ findHeadlessRun: "none" });
		expect(steps.adoptResumed(keyed, IDS, 1000)).toBeNull();
	});
});

describe("a job's named files carried before its record is removed (#4750)", () => {
	const Carried = ANSWERS.carryJobFiles.carried.carried[0];
	const Why = ANSWERS.carryJobFiles.uncopyable.why;
	const argvs = (calls: unknown[][]) => calls.map(([argv]) => argv);
	const told = (argv: unknown) => String((argv as string[]).at(-1));

	it("tells a resumed copy where its job's files went, and carries them again before removing its original", () => {
		const { steps, callsTo } = fakeIo({
			carryJobFiles: "carried",
			runClaude: ["copy", "removed"],
			readJobRecord: ["stopped", "copyWorking", "working"],
			hasJobRecord: "present",
		});
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS).failed).toBeNull();
		const [resume, rm] = argvs(callsTo("runClaude"));
		expect(told(resume)).toBe(
			`${PROMPT}\n\n${buildCarriedNote(ANSWERS.carryJobFiles.carried.carried)}`,
		);
		expect(rm).toEqual(["rm", JOB]);
		expect(callsTo("carryJobFiles")).toEqual([
			[SEAT, JOB, ROOT],
			[SEAT, JOB, ROOT],
		]);
	});

	it("still wakes a job in place whose files will not carry, unnoted and logged, since a wake removes nothing", () => {
		const { steps, callsTo, lines } = fakeIo({
			carryJobFiles: "uncopyable",
			runClaude: "woke",
			readJobRecord: "working",
		});
		expect(steps.resumeStopped(LAUNCH, PROMPT, IDS).failed).toBeNull();
		expect(told(argvs(callsTo("runClaude"))[0])).toBe(PROMPT);
		expect(lines).toContain(
			`${SESSION}'s job files not carried before its resume: ${Why}`,
		);
	});

	it("never removes a record whose job's files will not carry", () => {
		const { steps, callsTo } = fakeIo({
			carryJobFiles: "uncopyable",
			hasJobRecord: "present",
		});
		expect(steps.removeJobRecord(SEAT, SESSION, ROOT)).toBe(
			`keeping its job's files on ${SEAT}: ${Why}`,
		);
		expect(callsTo("runClaude")).toEqual([]);
	});

	it("carries a killed job's files before retiring it, and tells its resume under its own id where", () => {
		const { steps, callsTo } = fakeIo({
			carryJobFiles: "carried",
			readJobRecord: ["saved", "saved", "working"],
			hasJobRecord: "present",
			runClaude: ["removed", "ownId"],
		});
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS).failed).toBeNull();
		const [rm, resume] = argvs(callsTo("runClaude"));
		expect(rm).toEqual(["rm", JOB]);
		expect(told(resume)).toContain(`${Carried?.from} is now ${Carried?.to}`);
	});

	it("stops and removes nothing of a killed job whose files will not carry", () => {
		const { steps, callsTo } = fakeIo({
			carryJobFiles: "uncopyable",
			hasJobRecord: "present",
		});
		expect(steps.resumeOwnId(LAUNCH, PROMPT, IDS)).toEqual({ failed: Why });
		expect(callsTo("stop")).toEqual([]);
		expect(callsTo("runClaude")).toEqual([]);
	});

	it("carries a moved session's files from the seat it left, telling its resume on the target where", () => {
		const { steps, callsTo } = fakeIo({
			carryJobFiles: "carried",
			runClaude: "woke",
			readJobRecord: "working",
		});
		const job = { ...LAUNCH, jobId: JOB, prompt: "/implement 7" } as never;
		expect(steps.moveSession(job, { seat: TARGET }, PROMPT, IDS).failed).toBe(
			null,
		);
		expect(callsTo("carryJobFiles")[0]).toEqual([SEAT, JOB, ROOT]);
		expect(told(argvs(callsTo("runClaude")).at(-1))).toContain(
			`${Carried?.from} is now ${Carried?.to}`,
		);
	});

	it("tells a session moved onto a key, resumed headless, where its job's files went", () => {
		const { steps, callsTo } = fakeIo({ carryJobFiles: "carried" });
		const job = { ...LAUNCH, jobId: JOB, prompt: "/implement 7" } as never;
		const keyTarget = { seat: TARGET, keyVar: KEY_VAR, allowanceUsd: 40 };
		steps.moveSession(job, keyTarget as never, PROMPT, IDS);
		const [[headless]] = callsTo("launchHeadless") as [[{ prompt: string }]];
		expect(headless.prompt).toContain(`${Carried?.from} is now ${Carried?.to}`);
	});
});

describe("a resume hands back the task notifications its stop lost (#7441)", () => {
	const Parked = parkedPromptOf("PERMISSION");
	const told = (calls: unknown[][]) =>
		String((calls.at(-1) as [string[]])[0].at(-1));

	it("appends the lost notifications to the permission-park prompt, read from the session's own transcript", () => {
		const { steps, callsTo } = fakeIo({ lostNotifications: "lost" });
		expect(steps.resumeStopped(LAUNCH, Parked, IDS).failed).toBeNull();
		expect(told(callsTo("runClaude"))).toBe(
			`${Parked}\n\n${buildLostNote(ANSWERS.lostNotifications.lost.lost)}`,
		);
		expect(callsTo("lostNotifications")).toEqual([
			[transcriptPath(SEAT, ROOT, SESSION)],
		]);
	});

	it("leaves the permission-park prompt byte-identical where nothing was lost", () => {
		const { steps, callsTo } = fakeIo({ lostNotifications: "none" });
		expect(steps.resumeStopped(LAUNCH, Parked, IDS).failed).toBeNull();
		expect(told(callsTo("runClaude"))).toBe(Parked);
	});

	it("reads a moved session's lost notifications on the seat it leaves, where its subagent logs stay", () => {
		const { steps, callsTo } = fakeIo({ lostNotifications: "handedBack" });
		steps.moveSession(
			{ ...LAUNCH, jobId: JOB, prompt: "/implement 7" } as never,
			{ seat: TARGET },
			Parked,
			IDS,
		);
		expect(callsTo("lostNotifications")).toEqual([
			[transcriptPath(SEAT, ROOT, SESSION)],
		]);
		expect(told(callsTo("runClaude"))).toContain(
			buildLostNote(ANSWERS.lostNotifications.handedBack.lost),
		);
	});

	it("logs a transcript it could not read and resumes on the prompt unchanged", () => {
		const { steps, callsTo, lines } = fakeIo({
			lostNotifications: "noTranscript",
		});
		expect(steps.resumeStopped(LAUNCH, Parked, IDS).failed).toBeNull();
		expect(told(callsTo("runClaude"))).toBe(Parked);
		expect(lines).toContain(
			`${SESSION}'s lost task notifications not read from ${ANSWERS.lostNotifications.noTranscript.unread[0]}`,
		);
	});

	it("puts the lost notifications after the carried-files note", () => {
		const { steps, callsTo } = fakeIo({
			lostNotifications: "lost",
			carryJobFiles: "carried",
			runClaude: "woke",
			readJobRecord: "working",
		});
		steps.resumeStopped(LAUNCH, Parked, IDS);
		expect(told(callsTo("runClaude"))).toBe(
			[
				Parked,
				buildCarriedNote(ANSWERS.carryJobFiles.carried.carried),
				buildLostNote(ANSWERS.lostNotifications.lost.lost),
			].join("\n\n"),
		);
	});
});

describe("a design-pass session's resume keeps impeccable on (#8191)", () => {
	const Impeccable = '{"enabledPlugins":{"impeccable@impeccable":true}}';
	const argvs = (calls: unknown[][]) => calls.map(([argv]) => argv);

	it("passes impeccable's settings to the --bg resume, which drops the first launch's", () => {
		const { steps, callsTo } = fakeIo({ launchLabels: "on" });
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(callsTo("launchLabels")).toEqual([[ROOT, [7]]]);
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			"--settings",
			Impeccable,
			PROMPT,
		]);
	});

	it("adds impeccable to the saved --settings rather than passing a second", () => {
		const { steps, callsTo } = fakeIo({
			launchLabels: "on",
			hasJobRecord: "present",
			runClaude: ["removed", "ownId"],
			readJobRecord: "working",
		});
		steps.resumeOwnId(LAUNCH, PROMPT, {
			...IDS,
			flags: ["--settings", '{"env":{"A":"1"}}', "--model", "opus"],
		});
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			"--settings",
			'{"env":{"A":"1"},"enabledPlugins":{"impeccable@impeccable":true}}',
			"--model",
			"opus",
			PROMPT,
		]);
	});

	it("keeps a saved --settings that is no JSON as it was, logging that impeccable stays off", () => {
		const { steps, callsTo, lines } = fakeIo({
			launchLabels: "on",
			hasJobRecord: "present",
			runClaude: ["removed", "ownId"],
			readJobRecord: "working",
		});
		steps.resumeOwnId(LAUNCH, PROMPT, {
			...IDS,
			flags: ["--settings=/home/u/s.json", "--model", "opus"],
		});
		expect(argvs(callsTo("runClaude")).at(-1)).toEqual([
			"--bg",
			"--resume",
			SESSION,
			"--settings=/home/u/s.json",
			"--model",
			"opus",
			PROMPT,
		]);
		expect(lines.join("\n")).toContain(
			`${SESSION} resumes without impeccable: its saved --settings is no JSON to add it to`,
		);
	});

	it("resumes an overflow design-pass session headless with impeccable on", () => {
		const { steps, callsTo } = fakeIo({
			launchLabels: "on",
			overflowLookup: "launched",
		});
		steps.resumeStopped({ ...LAUNCH, keyVar: KEY_VAR }, PROMPT, IDS);
		expect(callsTo("launchHeadless")).toEqual([
			[
				{
					keyVar: KEY_VAR,
					cwd: ROOT,
					prompt: PROMPT,
					resume: SESSION,
					design: true,
				},
			],
		]);
	});

	it("resumes without impeccable where the labels will not read, logging which", () => {
		const { steps, callsTo, lines } = fakeIo({ launchLabels: "unread" });
		steps.resumeStopped(LAUNCH, PROMPT, IDS);
		expect(argvs(callsTo("runClaude")).at(-1)).not.toContain("--settings");
		expect(lines.join("\n")).toContain(
			`${SESSION}: #7's labels could not be read (To get started with GitHub CLI, please run:  gh auth login), so a design-pass label on it would not start impeccable.`,
		);
	});
});
