import { expect } from "vitest";
import { fakeTreeClassifier } from "./git-tree-fake.js";
import { noop } from "./noop.js";
import { dollarBrace } from "./sh-quote.mts";
import type {
	Command,
	GitCall,
	GitWalkOpts,
	GitWalkPorts,
	ParseEnv,
	WalkBase,
	WalkPorts,
} from "./shell-parse.js";
import {
	asWritten,
	parseCommand,
	placeSegments,
	walkCommands,
	walkGit,
} from "./shell-parse.js";
import { literal, QUOTED, SENTINEL_BYTE } from "./shell-words.js";

export const FIRST_QUOTED = `${QUOTED}0${SENTINEL_BYTE}`;
export const quotedWord = (n: number) => `${QUOTED}${n}${SENTINEL_BYTE}`;
export const placedTexts = (command: string) =>
	placeSegments(parseCommand(command, {})).map(
		(p) => p && command.slice(p.from, p.to),
	);
export const writtenSegments = (command: string) => {
	const { segments, spans } = parseCommand(command, {});
	return segments.map((s) => asWritten(s, spans));
};
export const INTEGER_WRITES = [
	"declare -i n; n=$X",
	"local -i n; n=$X",
	"declare -i n=1; n+=$X",
	"declare -i a=($X)",
	"declare -ai a=($X)",
	"declare -ia a=(1); a+=($X)",
	"typeset -i n; declare n=$X",
	"declare -i n; read n",
	"declare -i $Y; m=$X",
	"declare -i n; for n in $X; do :; done",
	"declare -i n; select n in $X; do break; done",
	`declare -i n; : ${dollarBrace("n:=$X")}`,
	`declare -i n; : ${dollarBrace("n=$X")}`,
	`declare -i n; : ${dollarBrace("n[0]:=$X")}`,
	`declare -ia a; : ${dollarBrace("a[1]:=$X")}`,
	'declare -i n; printf $Y %s "$X"',
	'declare -i n; y="-v n"; printf $y %s "$X"',
];

export const DIR = "/fx";
export const SHARED = `${DIR}/shared`;
export const WORKTREE = `${DIR}/wt`;
export const ELSEWHERE = `${DIR}/elsewhere`;

export const ENV = { CLAUDE_PROJECT_DIR: SHARED };

export const buildBase = (over: Partial<WalkBase> = {}): WalkBase => ({
	cwd: "/start",
	fallbackCwd: SHARED,
	isDir: () => false,
	...over,
});

export type WalkOver = Partial<WalkPorts> & Partial<ParseEnv>;

export const buildPorts = (over: Partial<WalkPorts> = {}): WalkPorts => ({
	...buildBase(),
	judged: null,
	...over,
});

export const replayPorts = (everyPass: boolean): Partial<WalkBase> =>
	everyPass ? { everyPass: { onSpent: noop } } : {};

export const walkMap = <T>(
	command: string,
	fn: (cmd: Command) => T,
	{ vars = {}, ...over }: WalkOver = {},
): T[] => {
	const out: T[] = [];
	walkCommands(
		parseCommand(command, vars),
		(cmd) => out.push(fn(cmd)),
		buildPorts(over),
	);
	return out;
};

interface Descended {
	inner: string[];
	unread: boolean;
}

export const descended = (
	command: string,
	{ vars = {}, ...over }: WalkOver = {},
): Descended[] => {
	const out: Descended[] = [];
	walkCommands(
		parseCommand(command, vars),
		(cmd) => {
			if (cmd.nest === null) out.push({ inner: [], unread: false });
			else out.at(-1)?.inner.push(asWritten(cmd.segment, cmd.spans).trim());
		},
		buildPorts({
			bareAssignments: true,
			...over,
			descend: {
				onUnread: (cmd) => {
					const top = out.at(-1);
					if (cmd.nest === null && top) top.unread = true;
				},
			},
		}),
	);
	return out;
};

export const scriptTexts = (command: string) =>
	descended(command).map((d) => d.inner);

export const walkWritten = (command: string): string[] => {
	const parsed = parseCommand(command, {});
	const out: string[] = [];
	walkCommands(
		parsed,
		(cmd) => out.push(asWritten(cmd.words.join(" "), parsed.spans)),
		buildPorts(),
	);
	return out;
};

export const walkLeadingAndWords = (command: string) => {
	const { spans } = parseCommand(command, {});
	const written = (ws: string[]) => ws.map((w) => asWritten(w, spans));
	return walkMap(command, (c) => [written(c.leading), written(c.words)]);
};

export const gitLoops = (command: string) =>
	walkMap(command, (c) => [c.words[0], c.loops()] as const).filter(
		([head]) => head === "git",
	);

export const walkedRuns = (command: string) =>
	walkMap(command, (c) => c.words.join(" "));

export const substitutionRuns = (command: string) =>
	walkedRuns(command).filter((run) => !run.startsWith(`echo ${QUOTED}`));

export const bracket = (words: string[]) =>
	words.length > 0 ? words.map((w) => `[${w}]`).join("") : "[]";

export const shown = (command: string, over: WalkOver = {}) =>
	walkMap(command, (c) => `${bracket([c.segment, ...c.words])}\n`, over).join(
		"",
	);

export const checkouts = (command: string) =>
	walkMap(command, (c) => c.words).filter(
		(w) => w[0] === "git" && w[1] === "checkout",
	);

export const seesEvil = (command: string) =>
	checkouts(command).some((w) => w.includes("evil"));

export const expectWalkPastClose = (open: string, closed: string) => {
	const last = (command: string) => walkWritten(command).at(-1);
	expect(last(open)).toMatch(/^push/);
	expect(last(open)).toBe(last(closed));
};

export const BROKEN = `${DIR}/broken-repo`;

export const treeClass: GitWalkPorts["treeClass"] = fakeTreeClassifier({
	[SHARED]: "shared",
	[WORKTREE]: "linked",
	[BROKEN]: "unknown",
});

export const FAIL_OPEN =
	"could not resolve the working tree for a git checkout — branch move allowed unchecked";

export interface GitWalkRun {
	out: string;
	calls: GitCall[];
	logged: string[];
	details: string[];
}

export const walkGitWith = (
	command: string,
	opts: Partial<GitWalkOpts>,
	{ vars = ENV, ...over }: Partial<GitWalkPorts> & Partial<ParseEnv>,
): GitWalkRun => {
	const run: GitWalkRun = { out: "", calls: [], logged: [], details: [] };
	walkGit(
		parseCommand(command, vars),
		(call) => {
			run.calls.push(call);
			run.out += `${bracket([call.segment, call.sub, call.tree, ...call.args])}\n`;
		},
		{
			...buildBase({ fallbackCwd: SHARED }),
			judged: null,
			treeClass,
			log: (what, detail) => {
				run.logged.push(what);
				run.details.push(detail ?? "");
			},
			...over,
		},
		{
			subs: ["checkout", "switch"],
			noun: "branch move",
			scope: "shared",
			...opts,
		},
	);
	return run;
};

export const walkGitRun = (
	command: string,
	opts: Partial<GitWalkOpts> = {},
	cwd = SHARED,
	vars: Record<string, string> = ENV,
) => walkGitWith(command, opts, { fallbackCwd: cwd, vars });

export const repoWalk = (command: string, cwd?: string) =>
	walkGitRun(command, { scope: "repo" }, cwd);

export const wordsOf = (command: string) => walkMap(command, (c) => c.words);

export const lastRun = (command: string, over: WalkOver = {}) =>
	walkMap(
		command,
		(c) => c.words.map((w) => literal(w, c.spans).text),
		over,
	).at(-1);

export const lastWalkedScript = (command: string) => {
	const last = descended(command).findLast(
		(d) => d.unread || d.inner.length > 0,
	);
	if (last === undefined) return;
	return last.unread ? null : last.inner.join("; ");
};

export const headCwds = (
	command: string,
	from: string | null = "/start",
	vars: Record<string, string> = {},
) =>
	walkMap(
		command,
		(c) => `${literal(c.words[0] ?? "", c.spans).text}=${c.cwd}`,
		{ cwd: from ?? undefined, vars },
	);
