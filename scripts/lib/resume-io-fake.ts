import fs from "node:fs";
import path from "node:path";
import {
	buildRekeyedResponse,
	FAKE_COPY,
	type ResumeKind,
} from "./bg-resume-fake.ts";
import { transcriptPath } from "./project-slug.js";

type ResumeIo = import("./refill-resume.js").ResumeIo;
type ChildRun = ReturnType<ResumeIo["runClaude"]>;
type OverflowLaunch = NonNullable<
	ReturnType<ReturnType<ResumeIo["overflowLookup"]>>
>;

export const SESSION = "5e55101d-job7";
export const JOB = SESSION.slice(0, 8);
export function writeTranscript(seat: string, cwd: string): string {
	const file = transcriptPath(seat, cwd, SESSION);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, "");
	return file;
}
export function writeBuildTranscript(
	file: string,
	{
		model = "test-fable-1",
		effort = "low",
		command = "/implement",
		messageId = "msg_1",
		at = "2026-12-30T00:00:00Z",
		compacted = false,
	} = {},
): string {
	const rows = [
		{ type: "custom-title", customTitle: "Implement 7" },
		{ type: "user", isMeta: true, message: { content: "a caveat" } },
		{
			type: "user",
			timestamp: at,
			isCompactSummary: compacted,
			message: {
				content: compacted
					? "a summary"
					: `<command-message>x</command-message>\n<command-name>${command}</command-name>\n<command-args>7</command-args>`,
			},
		},
		{ type: "assistant", message: { id: "e", model: "<synthetic>" } },
		{ type: "assistant", effort, message: { id: messageId, model } },
		{
			type: "assistant",
			effort: "max",
			message: { id: "msg_2", model: "test-opus-2" },
		},
	];
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
	return file;
}
export const COPY_SESSION = "s-copy";
export const KEY_VAR = "K2";
export const HEADLESS_JOB = "0e0e0e0e";
export const ALLOWANCE_USD = 50;
export const LOST_AGENT = "a67bac2ec51a4f06a";
export const LOST_AGENT_NOTIFICATION = `<task-notification>\n<task-id>${LOST_AGENT}</task-id>\n<status>completed</status>\n</task-notification>`;
export const LOST_NOTIFICATION =
	"<task-notification>\n<task-id>bbccmivei</task-id>\n<status>completed</status>\n<summary>Background command completed (exit code 0)</summary>\n</task-notification>";
export const SAVED_FLAGS = [
	"--model",
	"opus",
	"--name",
	"Implement 7: a title",
];

const buildChildRun = (stdout: string, stderr = ""): ChildRun => ({
	status: 0,
	signal: null,
	pid: 4343,
	output: [null, stdout, stderr],
	stdout,
	stderr,
	error: undefined,
	failed: null,
	out: `${stdout}${stderr}`.trim(),
});

const launched = (kind: ResumeKind): ChildRun => {
	const r = buildRekeyedResponse(kind, JOB, FAKE_COPY);
	return buildChildRun(r.stdout, r.stderr);
};

const FIRST_LAUNCH: OverflowLaunch = {
	ts: "2026-11-05T00:00:00.000Z",
	issues: [7],
	prompt: "/implement 7",
	session: null,
	jobId: JOB,
	kind: "overflow",
	keyVar: KEY_VAR,
	allowanceUsd: ALLOWANCE_USD,
	sessionId: SESSION,
};

type AnswersByPort = {
	[P in keyof ResumeIo]?: Record<string, ReturnType<ResumeIo[P]>>;
};

export const ANSWERS = {
	authRefusal: {
		admitted: null,
		refused: "an apiKeyHelper setting is in force (#2236)",
	},
	settingsLockout: {
		admitted: null,
		lockedOut:
			"/r/.claude/settings.json's PreToolUse line `x` would refuse or stall every tool call of a session started there, as it exited 127 — restore it with `git -C /r checkout origin/main -- .claude/settings.json`, or mend that line by hand, then start the session again",
	},
	launchHeadless: {
		launched: {
			record: {
				jobId: HEADLESS_JOB,
				sessionId: SESSION,
				pid: 4242,
				procStart: "1",
				bootId: "b",
				pgid: 4242,
				seat: "/home/u/.claude3",
				keyVar: KEY_VAR,
				cwd: "/home/u/repo",
				prompt: "/implement 7",
				log: "/r/.headless-runs/0e0e0e0e/out.jsonl",
				stderr: "/r/.headless-runs/0e0e0e0e/stderr.log",
				launchedAt: 1000,
			},
		},
		unreadable: { why: `${KEY_VAR} is not set in /home/u/secrets.env` },
	},
	findHeadlessRun: {
		none: null,
		found: { jobId: HEADLESS_JOB, sessionId: SESSION },
	},
	readRunAsJob: {
		none: null,
		working: {
			state: "working",
			sessionId: SESSION,
			cwd: "/home/u/repo/.claude/worktrees/implement-7",
		},
	},
	runClaude: {
		copy: launched("copy"),
		woke: launched("woke"),
		continued: launched("continued"),
		ownId: launched("ownId"),
		removed: buildChildRun(`removed ${JOB}\n`),
		noJob: buildChildRun("no job named"),
	},
	readJobRecord: {
		copyWorking: { state: "working", sessionId: COPY_SESSION },
		working: { state: "working", sessionId: SESSION },
		saved: {
			state: "working",
			sessionId: SESSION,
			respawnFlags: SAVED_FLAGS,
		},
		stopped: { state: "stopped", sessionId: SESSION },
		savedRoutedAway: {
			state: "stopped",
			sessionId: SESSION,
			respawnFlags: ["--model", "test-sonnet-1[1m]"],
		},
		otherSession: { state: "working", sessionId: "s-other" },
		unread: null,
	},
	findResumed: { none: null },
	copyTranscript: {
		copied: null,
		uncopied:
			"copying its transcript /a to /b: EISDIR: illegal operation on a directory",
	},
	hasJobRecord: { none: false, present: true },
	carryJobFiles: {
		none: { carried: [] },
		carried: {
			carried: [
				{
					from: `/home/u/.claude3/jobs/${JOB}/tmp/pasted-1.png`,
					to: `/home/u/repo/.claude/tmp/attachments/${JOB}/tmp/pasted-1.png`,
				},
				{
					from: `/home/u/.claude3/jobs/${JOB}/tmp/pasted-2.png`,
					to: `/home/u/repo/.claude/tmp/attachments/${JOB}/tmp/pasted-2.png`,
				},
			],
		},
		uncopyable: {
			why: `carrying /home/u/.claude3/jobs/${JOB}/tmp/shots out of its job directory failed: EISDIR: illegal operation on a directory, copyfile`,
		},
	},
	lostNotifications: {
		none: { lost: [], unread: [] },
		lost: {
			lost: [
				{
					notification: LOST_NOTIFICATION,
					taskId: "bbccmivei",
					report: null,
				},
			],
			unread: [],
		},
		handedBack: {
			lost: [
				{
					notification: LOST_AGENT_NOTIFICATION,
					taskId: LOST_AGENT,
					report: "## Review\n\nBoth claims hold.",
				},
			],
			unread: [],
		},
		noTranscript: {
			lost: [],
			unread: [
				`its transcript /home/u/.claude3/projects/-home-u-repo/${SESSION}.jsonl: absent`,
			],
		},
	},
	writeJobName: {
		written: null,
		unwritable:
			"writing /a/state.json: ENOENT: no such file or directory, open '/a/state.json'",
	},
	stop: {
		stopped: { ok: true, said: "stopped" },
		noJob: {
			ok: false,
			why: `exit 1: No job matching ${JOB}`,
			said: `No job matching ${JOB}`,
			timedOut: false,
			noJob: true,
		},
		busy: {
			ok: false,
			why: "exit 1: daemon socket is busy",
			said: "daemon socket is busy",
			timedOut: false,
			noJob: false,
		},
	},
	overflowLookup: {
		none: () => null,
		launched: (q: { jobId?: string | null; sessionId?: string | null }) =>
			q.sessionId === SESSION ? FIRST_LAUNCH : null,
	},
	recordLaunch: { written: true, unwritable: false },
	copySpendUsd: { none: 0 },
	sessionSpendUsd: { none: 0 },
	sessionName: {
		unnamed: { name: null },
		named: { name: "Implement 7: a title" },
		unreadable: {
			why: "reading /a: EISDIR: illegal operation on a directory, read",
		},
	},
	readBuildArgs: {
		unreadable: [],
		none: [],
		started: ["--model", "test-fable-1[1m]", "--effort", "low"],
	},
	moveIssueClaim: {
		moved: buildChildRun(`Moved the claim on #7 to session ${COPY_SESSION}.`),
	},
	movePassMarkers: {
		moved: null,
		live: `${SESSION} is still live`,
	},
	moveParkedBy: { moved: undefined },
	launchLabels: {
		off: { design: false, copyDraft: false, unread: [] },
		on: { design: true, copyDraft: false, unread: [] },
		unread: {
			design: false,
			copyDraft: false,
			unread: [
				{
					n: 7,
					why: "To get started with GitHub CLI, please run:  gh auth login",
				},
			],
		},
	},
} satisfies AnswersByPort;

export const FAULTS = {
	overflowLookup: { unreadable: "dispatched.jsonl would not read: EISDIR" },
	readRunAsJob: {
		unreadable: "EISDIR: illegal operation on a directory, read",
		logUnreadable:
			"its log /r/.headless-runs/0e0e0e0e/out.jsonl: EISDIR: illegal operation on a directory, read",
		stderrUnreadable:
			"its stderr /r/.headless-runs/0e0e0e0e/err.log: EISDIR: illegal operation on a directory, read",
	},
};

type Answers = typeof ANSWERS;
type Faults = typeof FAULTS;
type AnswerPick<P extends keyof Answers> =
	| keyof Answers[P]
	| (P extends keyof Faults ? keyof Faults[P] : never);
export type Picks = {
	[P in keyof Answers]?: AnswerPick<P> | AnswerPick<P>[];
};

export function fakeResumeIo(picks: Picks, env?: NodeJS.ProcessEnv) {
	const processEnv = env ?? { PATH: "/bin" };
	const calls: { port: string; args: unknown[] }[] = [];
	const lines: string[] = [];
	const served = <P extends keyof typeof ANSWERS>(name: P) =>
		((...args: unknown[]) => {
			const nth = calls.filter((c) => c.port === name).length;
			calls.push({ port: name, args });
			const named: Record<string, unknown> = ANSWERS[name];
			const picked = picks[name] ?? Object.keys(named)[0];
			const pick = String(
				Array.isArray(picked)
					? picked[Math.min(nth, picked.length - 1)]
					: picked,
			);
			const fault = (FAULTS as Record<string, Record<string, string>>)[name]?.[
				pick
			];
			if (fault) throw new Error(fault);
			return named[pick];
		}) as ResumeIo[P];
	const io: ResumeIo = {
		log: (line) => lines.push(line),
		env: () => processEnv,
		authRefusal: served("authRefusal"),
		settingsLockout: served("settingsLockout"),
		launchHeadless: served("launchHeadless"),
		findHeadlessRun: served("findHeadlessRun"),
		readRunAsJob: served("readRunAsJob"),
		runClaude: served("runClaude"),
		readJobRecord: served("readJobRecord"),
		findResumed: served("findResumed"),
		copyTranscript: served("copyTranscript"),
		hasJobRecord: served("hasJobRecord"),
		carryJobFiles: served("carryJobFiles"),
		lostNotifications: served("lostNotifications"),
		writeJobName: served("writeJobName"),
		stop: served("stop"),
		overflowLookup: served("overflowLookup"),
		recordLaunch: served("recordLaunch"),
		copySpendUsd: served("copySpendUsd"),
		sessionSpendUsd: served("sessionSpendUsd"),
		sessionName: served("sessionName"),
		readBuildArgs: served("readBuildArgs"),
		moveIssueClaim: served("moveIssueClaim"),
		movePassMarkers: served("movePassMarkers"),
		moveParkedBy: served("moveParkedBy"),
		launchLabels: served("launchLabels"),
	};
	const callsTo = (name: string) =>
		calls.filter((c) => c.port === name).map((c) => c.args);
	return { io, lines, callsTo };
}
