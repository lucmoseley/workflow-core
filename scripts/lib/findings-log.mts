import fs from "node:fs";
import path from "node:path";
import {
	appendSignatureLine,
	buildSignatureLine,
	withSignatureSection,
} from "./fault-signature.js";
import { type GhRun, parseErrLine } from "./gh.js";
import { hostRoot, worktreeRoot } from "./host-root.js";
import { originLabel } from "./issue-origin.js";
import { isObject, isStrings } from "./json-shape.mts";
import { lastEntry } from "./list-entry.mts";
import { buildLineRe } from "./marker-line.js";
import { escapeRe, requiredGroup } from "./regex-group.mts";
import { readRuleText } from "./rule-text.js";
import { docPath, scriptPath } from "./script-path.js";
import { UUID_SOURCE } from "./session-uuid.js";
import { buildStandaloneLine } from "./standalone-line.js";
import { takesLabel } from "./takes-label.js";
import { normaliseCodeWord, titleFileNames } from "./title-area.mts";
import { treeOf } from "./tree-members.js";

export const FINDING_ORIGINS = ["found-in-passing", "code-review"] as const;
export const KINDS = [
	"defect",
	"parser-corner",
	"bookkeeping",
	"cost",
	"wording",
	"tidy",
	"host",
] as const;
export type Kind = (typeof KINDS)[number];
export const SEVERE_CLASSES = ["reached", "fails-open", "red-main"] as const;
export type SevereClass = (typeof SEVERE_CLASSES)[number];

// guess, #8101
export const WINDOW_DAYS = 28;
// guess, #8101
export const PROMOTE_AT = 3;
// guess, #8101
export const CLUSTER_AT = 5;
// guess, #8101
export const NEAR_CLUSTER_AT = 3;
const DAY_MS = 86_400_000;
export const WINDOW_MS = WINDOW_DAYS * DAY_MS;
// guess, #8129: the digest's top list fits one screen
const DIGEST_TOP = 10;

export const PROMOTED_ORIGIN = "findings-log-script";
const SUBSYSTEM_MAP = path.join(
	import.meta.dirname,
	"..",
	"findings-subsystems.json",
);

const FINGERPRINT_LINE = buildLineRe(
	"Fingerprint",
	"`([^`\\n]+)`",
	"gm",
	"-?[ \\t]*",
);
const SUBSYSTEM_LINE = buildLineRe("Subsystem", "`([^`\\n]+)`");

export const isFinding = (labels: string[]) =>
	FINDING_ORIGINS.some((o) => labels.includes(originLabel(o)));

export const isFindingOrigin = (origin: string | undefined) =>
	origin !== undefined &&
	(FINDING_ORIGINS as readonly string[]).includes(origin);

const REACHED_LINE = buildLineRe("Reached by", "(.*)$");
const REACH_FORM = new RegExp(
	`^[ \\t]*\`([^\`\\n]+)\`[ \\t]+in session[ \\t]+\`?(${UUID_SOURCE})\`?`,
	"i",
);
const PLACEHOLDER = /^(?:<[^>]*>|n\/?a|none|tbd|todo|\.{3}|…|command|cmd)$/i;
const REACH_SHAPE =
	"**Reached by:** `<the command, as typed>` in session <the session id that typed it>";

export interface SessionCalls {
	commands: string[];
	edited: string[];
}

type Reach =
	| { kind: "none" }
	| { kind: "malformed" }
	| { kind: "given"; command: string; session: string };

function readReach(body: string | null | undefined): Reach {
	const line = REACHED_LINE.exec(String(body ?? ""));
	if (!line) return { kind: "none" };
	const form = REACH_FORM.exec(requiredGroup(line, 1, REACHED_LINE));
	if (!form) return { kind: "malformed" };
	const command = requiredGroup(form, 1, REACH_FORM);
	if (PLACEHOLDER.test(command.trim())) return { kind: "malformed" };
	return {
		kind: "given",
		command,
		session: requiredGroup(form, 2, REACH_FORM).toLowerCase(),
	};
}

const isReached = (body: string | null | undefined) =>
	readReach(body).kind === "given";

export const isRankedBug = (issue: {
	labels: string[];
	body?: string | null;
}) =>
	issue.labels.includes("bug") &&
	((!isFinding(issue.labels) &&
		!issue.labels.includes(originLabel(PROMOTED_ORIGIN))) ||
		isReached(issue.body));

const firstReachLine = (body: string) =>
	REACHED_LINE.exec(body)?.[0].trim() ?? null;

export const isReachAdded = (before: string, after: string) => {
	const line = firstReachLine(after);
	return line !== null && line !== firstReachLine(before);
};

const reachFormText = () =>
	`Write it as ${REACH_SHAPE}, quoting a command a session not working on that code typed (#7140), or drop the line. ${docPath("agents/issue-tracker.md")} §Findings log.`;

export function reachRefusal(
	{ title, body }: { title: string; body: string },
	readSession: (session: string) => SessionCalls | null,
): string | null {
	const reach = readReach(body);
	if (reach.kind === "none") return null;
	if (reach.kind === "malformed")
		return `the body's **Reached by:** line is not in its form. ${reachFormText()}`;
	const calls = readSession(reach.session);
	if (calls === null)
		return `the **Reached by:** line names session ${reach.session}, and no transcript of it is on this machine. ${reachFormText()}`;
	if (!calls.commands.some((c) => c.includes(reach.command)))
		return `session ${reach.session} typed no Bash command holding \`${reach.command}\`, so the **Reached by:** line shows no reach. ${reachFormText()}`;
	const named = new Set(titleFileNames(title));
	const worked = calls.edited.find((f) => named.has(normaliseCodeWord(f)));
	if (worked !== undefined)
		return `session ${reach.session} edited ${worked}, so it was working on the code this finding names; a corner a session reaches while working on that code is no reach. ${reachFormText()}`;
	return null;
}

const EVIDENCE: Record<SevereClass, { marker: string; names: string }> = {
	reached: {
		marker: "Reached by",
		names: "the command an ordinary session typed and that session's id",
	},
	"fails-open": {
		marker: "Fails open",
		names: "the guard and the input it let through",
	},
	"red-main": {
		marker: "Red main",
		names: "the failing check and the `main` sha",
	},
};

export const isSevereClass = (v: string): v is SevereClass =>
	(SEVERE_CLASSES as readonly string[]).includes(v);

export function severeRefusal(
	severe: string | undefined,
	body: string,
): string | null {
	if (severe === undefined) return null;
	if (!isSevereClass(severe))
		return `--severe '${severe}' is not a class: one of ${SEVERE_CLASSES.join(", ")}.`;
	const { marker, names } = EVIDENCE[severe];
	if (buildLineRe(marker, "\\S").test(body)) return null;
	return `--severe ${severe} needs its evidence: a body line \`**${marker}:**\` naming ${names}. Write it, or drop --severe and log the finding with --fingerprint-file, --fingerprint-check and --fingerprint-kind.`;
}

export interface Fingerprint {
	file: string;
	check: string;
	kind: Kind;
}

export const fingerprintKey = (f: Fingerprint) =>
	`${f.file} ${f.check} ${f.kind}`;

export const isKind = (v: string): v is Kind =>
	(KINDS as readonly string[]).includes(v);

export const normaliseCheck = (check: string) =>
	check.trim() === "-"
		? "-"
		: normaliseCodeWord(check.trim().replace(/\s+/g, "-"));

const normaliseFile = (file: string) =>
	file.trim().replace(/^\.\//, "").replaceAll("\\", "/");

export function readTrackedFiles(root = hostRoot()): ReadonlySet<string> {
	const { index, failure } = treeOf(root);
	if (failure !== null)
		throw new Error(`cannot read the files ${root} tracks: ${failure}`);
	return index ?? new Set();
}

export const FINGERPRINT_FLAGS = [
	"--fingerprint-file",
	"--fingerprint-check",
	"--fingerprint-kind",
] as const;

const FIX_NAMES = `log it with ${FINGERPRINT_FLAGS.map((f) => `${f} <${f.slice("--fingerprint-".length)}>`).join(" ")} (kind one of ${KINDS.join(", ")}), or ticket it with --severe ${SEVERE_CLASSES.join("|")} and its evidence line`;

export const UNROUTED_REFUSAL = `a finding (--origin ${FINDING_ORIGINS.join(" or ")}) is logged or ticketed, never filed bare: ${FIX_NAMES}. ${docPath("agents/issue-tracker.md")} §Findings log. Nothing filed.`;

export function readFingerprint(
	given: { file?: string; check?: string; kind?: string },
	tracked: () => ReadonlySet<string>,
): Fingerprint | { refusal: string } {
	const missing = FINGERPRINT_FLAGS.filter(
		(f) =>
			!given[
				f.slice("--fingerprint-".length) as "file" | "check" | "kind"
			]?.trim(),
	);
	if (missing.length > 0)
		return {
			refusal: `a fingerprint takes all three flags; ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} missing. Write \`-\` for a check where there is none.`,
		};
	const kind = String(given.kind).trim();
	if (!isKind(kind))
		return {
			refusal: `--fingerprint-kind '${kind}' is not a kind: one of ${KINDS.join(", ")}.`,
		};
	const file = normaliseFile(String(given.file));
	if (file === "host") {
		if (kind !== "host")
			return {
				refusal:
					"--fingerprint-file host is for kind host only: name the tracked file the problem lives in.",
			};
	} else if (!tracked().has(file))
		return {
			refusal: `--fingerprint-file '${file}' is not a file this checkout tracks: give its repo-relative path${kind === "host" ? ", or host" : ""}.`,
		};
	return { file, check: normaliseCheck(String(given.check)), kind };
}

export function parseFingerprintKey(key: string): Fingerprint | null {
	const [file, check, kind, ...rest] = key.trim().split(/\s+/);
	if (!file || !check || !kind || rest.length > 0 || !isKind(kind)) return null;
	return { file: normaliseFile(file), check: normaliseCheck(check), kind };
}

type SubsystemMap = [string, RegExp[]][];

const globRe = (glob: string) =>
	new RegExp(
		`^${glob
			.split(/(\*\*\/?|\*)/)
			.map(globPartRe)
			.join("")}$`,
	);

function globPartRe(part: string) {
	if (part === "**") return "(?:.*/)?.*";
	if (part.startsWith("**")) return "(?:.*/)?";
	if (part === "*") return "[^/]*";
	return escapeRe(part);
}

export function parseSubsystemMap(raw: unknown): SubsystemMap {
	if (!isObject(raw))
		throw new Error("the subsystem map is not an object of name to patterns");
	return Object.entries(raw).map(([name, patterns]) => {
		if (!isStrings(patterns))
			throw new Error(`subsystem ${name}'s patterns are not a list of globs`);
		return [name, patterns.map(globRe)];
	});
}

let committedMap: SubsystemMap | null = null;
export const readSubsystemMap = () => {
	committedMap ??= parseSubsystemMap(
		JSON.parse(fs.readFileSync(SUBSYSTEM_MAP, "utf8")),
	);
	return committedMap;
};

export function subsystemOf(file: string, map: SubsystemMap): string {
	for (const [name, patterns] of map)
		if (patterns.some((re) => re.test(file))) return name;
	return file === "host" ? "host" : normaliseCodeWord(path.basename(file));
}

export interface Sighting {
	type: "sighting" | "adopted";
	fingerprint: string;
	subsystem: string;
	title: string;
	body: string;
	labels: string[];
	declared: unknown;
	session: string | null;
	source: number | null;
	time: string;
	postedOn?: number;
}

export interface Promoted {
	type: "promoted";
	fingerprint?: string;
	subsystem?: string;
	fingerprints?: string[];
	regressionOf?: number;
	ticket: number;
	time: string;
}

export type CloseReason = "completed" | "not-planned";

export interface Closed {
	type: "closed";
	fingerprint?: string;
	subsystem?: string;
	ticket: number;
	reason: CloseReason;
	time: string;
}

export interface Digested {
	type: "digested";
	time: string;
}

export type LogEvent = Sighting | Promoted | Closed | Digested;

const isSighting = (e: LogEvent): e is Sighting =>
	e.type === "sighting" || e.type === "adopted";

export const inWindow = (e: LogEvent, now: number) =>
	!isSighting(e) || Date.parse(e.time) > now - WINDOW_MS;

export interface Store {
	read: (now: number) => LogEvent[];
	transact: <T>(
		now: number,
		fn: (events: LogEvent[], append: (e: LogEvent) => void, held: boolean) => T,
	) => T;
}

const at = (e: { time: string }) => Date.parse(e.time);

const closedTickets = (events: LogEvent[]) =>
	new Set(events.flatMap((e) => (e.type === "closed" ? [e.ticket] : [])));

function lastOf<T extends LogEvent>(
	events: LogEvent[],
	keep: (e: LogEvent) => e is T,
): T | null {
	let last: T | null = null;
	for (const e of events) if (keep(e) && (!last || at(e) >= at(last))) last = e;
	return last;
}

export function openTicketOf(
	events: LogEvent[],
	key: { fingerprint: string } | { subsystem: string },
): number | null {
	const closed = closedTickets(events);
	const open = lastOf(
		events,
		(e): e is Promoted =>
			e.type === "promoted" &&
			!closed.has(e.ticket) &&
			("fingerprint" in key
				? e.fingerprint === key.fingerprint
				: e.subsystem === key.subsystem && e.fingerprint === undefined),
	);
	return open?.ticket ?? null;
}

const lastCloseOf = (
	events: LogEvent[],
	key: { fingerprint: string } | { subsystem: string },
) =>
	lastOf(
		events,
		(e): e is Closed =>
			e.type === "closed" &&
			("fingerprint" in key
				? e.fingerprint === key.fingerprint
				: e.subsystem === key.subsystem),
	);

const kindOf = (fingerprint: string) => fingerprint.split(" ").at(-1);

export function countedSightings(
	events: LogEvent[],
	fingerprint: string,
): Sighting[] {
	const close = lastCloseOf(events, { fingerprint });
	const from = close ? at(close) : Number.NEGATIVE_INFINITY;
	return events.filter(
		(e): e is Sighting =>
			isSighting(e) &&
			e.fingerprint === fingerprint &&
			e.postedOn === undefined &&
			at(e) > from,
	);
}

function regressionDue(events: LogEvent[], fingerprint: string): number | null {
	const close = lastCloseOf(events, { fingerprint });
	if (close?.reason !== "completed") return null;
	const promotedSince = events.some(
		(e) =>
			e.type === "promoted" &&
			e.fingerprint === fingerprint &&
			at(e) > at(close),
	);
	if (promotedSince) return null;
	return countedSightings(events, fingerprint).length > 0 ? close.ticket : null;
}

export function clusterOf(events: LogEvent[], subsystem: string) {
	const classClose = lastCloseOf(events, { subsystem });
	const from = classClose ? at(classClose) : Number.NEGATIVE_INFINITY;
	const byPrint = new Map<string, Sighting[]>();
	for (const e of events)
		if (
			isSighting(e) &&
			e.subsystem === subsystem &&
			kindOf(e.fingerprint) !== "parser-corner" &&
			at(e) > from &&
			openTicketOf(events, { fingerprint: e.fingerprint }) === null &&
			countedSightings(events, e.fingerprint).includes(e)
		)
			byPrint.set(e.fingerprint, [...(byPrint.get(e.fingerprint) ?? []), e]);
	return byPrint;
}

export type Action =
	| { kind: "none" }
	| { kind: "comment"; ticket: number; on: "fingerprint" | "subsystem" }
	| { kind: "promote"; fingerprint: string; sightings: Sighting[] }
	| {
			kind: "regress";
			fingerprint: string;
			closed: number;
			sightings: Sighting[];
	  }
	| {
			kind: "cluster";
			subsystem: string;
			prints: Map<string, Sighting[]>;
	  };

function promotionFor(events: LogEvent[], fingerprint: string): Action {
	if (kindOf(fingerprint) === "parser-corner") return { kind: "none" };
	const closed = regressionDue(events, fingerprint);
	const sightings = countedSightings(events, fingerprint);
	if (closed !== null)
		return { kind: "regress", fingerprint, closed, sightings };
	if (
		lastCloseOf(events, { fingerprint })?.reason !== "completed" &&
		sightings.length >= PROMOTE_AT
	)
		return { kind: "promote", fingerprint, sightings };
	return { kind: "none" };
}

function clusterFor(events: LogEvent[], subsystem: string): Action {
	if (openTicketOf(events, { subsystem }) !== null) return { kind: "none" };
	const prints = clusterOf(events, subsystem);
	return prints.size >= CLUSTER_AT
		? { kind: "cluster", subsystem, prints }
		: { kind: "none" };
}

export function actionFor(events: LogEvent[], s: Sighting): Action {
	const own = openTicketOf(events, { fingerprint: s.fingerprint });
	if (own !== null) return { kind: "comment", ticket: own, on: "fingerprint" };
	const cls = openTicketOf(events, { subsystem: s.subsystem });
	if (cls !== null) return { kind: "comment", ticket: cls, on: "subsystem" };
	const instance = promotionFor(events, s.fingerprint);
	return instance.kind === "none" ? clusterFor(events, s.subsystem) : instance;
}

export function missingPromotions(events: LogEvent[]): Action[] {
	const prints = new Set<string>();
	const subsystems = new Set<string>();
	for (const e of events)
		if (isSighting(e)) {
			prints.add(e.fingerprint);
			subsystems.add(e.subsystem);
		}
	const out: Action[] = [];
	const classOpen = (s: string) =>
		openTicketOf(events, { subsystem: s }) !== null;
	const subsystemOfPrint = (f: string) =>
		events.find((e): e is Sighting => isSighting(e) && e.fingerprint === f)
			?.subsystem ?? "";
	for (const f of prints)
		if (
			openTicketOf(events, { fingerprint: f }) === null &&
			!classOpen(subsystemOfPrint(f))
		) {
			const a = promotionFor(events, f);
			if (a.kind !== "none") out.push(a);
		}
	for (const s of subsystems) {
		const a = clusterFor(events, s);
		if (a.kind !== "none") out.push(a);
	}
	return out;
}

const sightingLine = (s: Sighting) =>
	`- ${s.time} — ${s.type === "adopted" ? `adopted from #${s.source}` : `session ${s.session ?? "unknown"}${s.source === null ? "" : `, under #${s.source}`}`} — ${s.title}`;

const fingerprintLine = (f: string) => `**Fingerprint:** \`${f}\``;

const promotedLabels = (labels: string[]) => [
	...new Set([
		...labels.filter((l) => !l.startsWith("origin:")),
		originLabel(PROMOTED_ORIGIN),
	]),
];

const standalone = (why: string) =>
	buildStandaloneLine(`${why}; its sightings came from several tickets`);

interface Draft {
	title: string;
	body: string;
	labels: string[];
	event: Omit<Promoted, "ticket" | "time">;
	what: string;
	declared: unknown;
}

type Declared = Parameters<typeof buildSignatureLine>[0]["declared"];

const pendingSignature = (declared: unknown, filedAt: string) =>
	buildSignatureLine({ issue: "", filedAt, declared: declared as Declared });

function draftFor(action: Action): Draft | null {
	switch (action.kind) {
		case "promote": {
			const third = lastEntry(action.sightings, "promoted sighting");
			return {
				title: third.title,
				labels: promotedLabels(third.labels),
				body: [
					third.body.trim(),
					"",
					"## Sightings",
					"",
					fingerprintLine(action.fingerprint),
					"",
					...action.sightings.map(sightingLine),
					"",
					standalone(
						`promoted by the findings log on sighting ${action.sightings.length} in ${WINDOW_DAYS} days (#8101)`,
					),
					"",
				].join("\n"),
				event: { type: "promoted", fingerprint: action.fingerprint },
				what: `promoted \`${action.fingerprint}\` on sighting ${action.sightings.length}`,
				declared: third.declared,
			};
		}
		case "regress": {
			const last = lastEntry(action.sightings, "regressed sighting");
			return {
				title: `Regression of #${action.closed}: ${last.title}`,
				labels: promotedLabels(last.labels),
				body: [
					`#${action.closed} closed this fingerprint as completed, and it was sighted again.`,
					"",
					last.body.trim(),
					"",
					"## Recurrence checks",
					"",
					readRuleText("recurrence-checks").trim(),
					"",
					"## Sightings",
					"",
					fingerprintLine(action.fingerprint),
					"",
					...action.sightings.map(sightingLine),
					"",
					standalone(
						`promoted by the findings log as a regression of #${action.closed} (#8101)`,
					),
					"",
				].join("\n"),
				event: {
					type: "promoted",
					fingerprint: action.fingerprint,
					regressionOf: action.closed,
				},
				what: `regression of #${action.closed} promoted for \`${action.fingerprint}\``,
				declared: last.declared,
			};
		}
		case "cluster": {
			const prints = [...action.prints];
			return {
				title: `Redesign or guard \`${action.subsystem}\`: ${prints.length} distinct findings in ${WINDOW_DAYS} days`,
				labels: [
					takesLabel("wayfinder"),
					"kind:ticket",
					originLabel(PROMOTED_ORIGIN),
				],
				body: [
					`**Subsystem:** \`${action.subsystem}\``,
					"",
					"## Question",
					"",
					`${prints.length} distinct findings gathered in \`${action.subsystem}\` in ${WINDOW_DAYS} days. Fix the source as a class — redesign it, guard it, or decline its findings — rather than ticket each instance. While this is open, every sighting in \`${action.subsystem}\` is posted here as a comment.`,
					"",
					"## Fingerprints",
					"",
					...prints.flatMap(([f, ss]) => [
						`- ${fingerprintLine(f)}`,
						...ss.map((s) => `  ${sightingLine(s)}`),
					]),
					"",
					standalone(`promoted by the findings log's cluster count (#8101)`),
					"",
				].join("\n"),
				event: {
					type: "promoted",
					subsystem: action.subsystem,
					fingerprints: prints.map(([f]) => f),
				},
				what: `class ticket for \`${action.subsystem}\` (${prints.length} fingerprints)`,
				declared: null,
			};
		}
		case "comment":
		case "none":
			return null;
	}
}

const commentBody = (s: Sighting) =>
	`**Sighting:** ${s.title}\n\n${fingerprintLine(s.fingerprint)}\n\n${sightingLine(s)}\n\n${s.body.trim()}\n`;

const ISSUE_URL = /\/issues\/(\d+)/;

function createIssue(gh: GhRun, repo: string, d: Draft): number {
	const created = gh(
		[
			"issue",
			"create",
			"--repo",
			repo,
			"--title",
			d.title,
			"--body-file",
			"-",
			...d.labels.flatMap((l) => ["--label", l]),
		],
		{ input: d.body, stdio: ["pipe", "pipe", "pipe"] },
	);
	const m = ISSUE_URL.exec(created);
	if (!m)
		throw new Error(
			`gh issue create printed no issue URL ("${created.trim()}")`,
		);
	return Number(requiredGroup(m, 1, ISSUE_URL));
}

export interface LogPorts {
	store: Store;
	gh: GhRun;
	repo: string;
	now: () => number;
}

function postComment(ports: LogPorts, ticket: number, s: Sighting, on: string) {
	try {
		ports.gh(
			[
				"issue",
				"comment",
				String(ticket),
				"--repo",
				ports.repo,
				"--body-file",
				"-",
			],
			{ input: commentBody(s), stdio: ["pipe", "pipe", "pipe"] },
		);
		return `Posted on #${ticket}, the open ${on}, as a comment.\n`;
	} catch (e) {
		return `Could not post on #${ticket} (${parseErrLine(e)}); the sighting is logged.\n`;
	}
}

function promoteUnderLock(
	ports: LogPorts,
	action: Action,
	append: (e: LogEvent) => void,
): { said: string; made: boolean } {
	const draft = draftFor(action);
	if (draft === null) return { said: "", made: false };
	const filedAt = new Date(ports.now()).toISOString();
	const pending =
		draft.declared === null || draft.declared === undefined
			? null
			: pendingSignature(draft.declared, filedAt);
	let ticket: number;
	try {
		ticket = createIssue(ports.gh, ports.repo, {
			...draft,
			body:
				pending === null
					? draft.body
					: withSignatureSection(draft.body, pending),
		});
	} catch (e) {
		return {
			said: `Due: ${draft.what}, but the ticket was not created (${parseErrLine(e)}). The sighting is logged; node ${scriptPath("findings-log.mts")} digest makes it.\n`,
			made: false,
		};
	}
	append({ ...draft.event, ticket, time: filedAt });
	return {
		said: `Promoted: #${ticket} — ${draft.what}.\n${pending === null ? "" : logSignature({ ...pending, issue: `${ports.repo}#${ticket}` })}`,
		made: true,
	};
}

function logSignature(line: Record<string, unknown>) {
	try {
		const root = worktreeRoot();
		const file = appendSignatureLine(root, line);
		return `Signature logged in ${file} — commit it with your work: node ${scriptPath("commit-paths.js")} -m "<what>" -- ${path.relative(root, file)}\n`;
	} catch (e) {
		return `Its signature line was not written (${parseErrLine(e)}): append ${JSON.stringify(line)} to docs/data/outcome-signatures.jsonl by hand.\n`;
	}
}

const tally = (events: LogEvent[], s: Sighting, now: number) => {
	const counted = countedSightings(events, s.fingerprint).length;
	const file = s.fingerprint.split(" ")[0];
	const sameFile = new Map<string, number>();
	for (const e of events)
		if (
			isSighting(e) &&
			inWindow(e, now) &&
			e.fingerprint !== s.fingerprint &&
			e.fingerprint.split(" ")[0] === file
		)
			sameFile.set(e.fingerprint, (sameFile.get(e.fingerprint) ?? 0) + 1);
	const others = [...sameFile]
		.sort((a, b) => b[1] - a[1])
		.map(([f, n]) => `  \`${f}\` — ${n}`);
	return `Logged: \`${s.fingerprint}\` — sighting ${counted} in ${WINDOW_DAYS} days (promotes at ${PROMOTE_AT}${kindOf(s.fingerprint) === "parser-corner" ? "; a parser corner never promotes by count" : ""}); subsystem \`${s.subsystem}\`. No ticket filed.\n${others.length > 0 ? `Already logged against ${file} — reuse a check name where it is the same problem:\n${others.join("\n")}\n` : ""}`;
};

const BUSY = `The findings log's lock was busy, so promotion was not checked; node ${scriptPath("findings-log.mts")} digest checks it.\n`;

export function recordSighting(ports: LogPorts, s: Sighting): string {
	const { said, action } = ports.store.transact(
		ports.now(),
		(events, append, held) => {
			const after = [...events, s];
			const due = held ? actionFor(after, s) : null;
			append(due?.kind === "comment" ? { ...s, postedOn: due.ticket } : s);
			const counted = tally(after, s, ports.now());
			if (due === null) return { said: counted + BUSY, action: null };
			if (due.kind !== "comment")
				return {
					said: counted + promoteUnderLock(ports, due, append).said,
					action: null,
				};
			return { said: counted, action: due };
		},
	);
	if (action?.kind !== "comment") return said;
	const on =
		action.on === "fingerprint"
			? "ticket for this fingerprint"
			: `class ticket for \`${s.subsystem}\``;
	return said + postComment(ports, action.ticket, s, on);
}

export function makeMissing(ports: LogPorts): string[] {
	const made: string[] = [];
	while (true) {
		const step = ports.store.transact(ports.now(), (events, append, held) => {
			const due = held ? missingPromotions(events).at(0) : undefined;
			return due === undefined ? null : promoteUnderLock(ports, due, append);
		});
		if (step === null) return made;
		made.push(step.said.trim());
		if (!step.made) return made;
	}
}

export function closeEventsOf(
	body: string,
	ticket: number,
	reason: CloseReason,
	time: string,
): Closed[] {
	const prints = [...body.matchAll(FINGERPRINT_LINE)].map((m) =>
		requiredGroup(m, 1, FINGERPRINT_LINE),
	);
	const subsystem = SUBSYSTEM_LINE.exec(body)?.[1];
	return [
		...(subsystem === undefined
			? []
			: [{ type: "closed" as const, subsystem, ticket, reason, time }]),
		...[...new Set(prints)].map((fingerprint) => ({
			type: "closed" as const,
			fingerprint,
			ticket,
			reason,
			time,
		})),
	];
}

export function showSightings(events: LogEvent[], fingerprint: string) {
	const rows = events.filter(
		(e): e is Sighting => isSighting(e) && e.fingerprint === fingerprint,
	);
	const open = openTicketOf(events, { fingerprint });
	return `\`${fingerprint}\`: ${rows.length} sighting${rows.length === 1 ? "" : "s"} in ${WINDOW_DAYS} days, ${countedSightings(events, fingerprint).length} counted toward promotion${open === null ? "" : `; open ticket #${open}`}.\n${rows.map((s) => `${sightingLine(s)}\n`).join("")}`;
}

export interface TrackerState {
	state: "open" | "closed";
	reason: CloseReason | null;
	closedAt: string | null;
}

const closeKeysOf = (e: Promoted) => [
	...(e.fingerprint ? [{ fingerprint: e.fingerprint }] : []),
	...(e.subsystem && !e.fingerprint ? [{ subsystem: e.subsystem }] : []),
	...(e.fingerprints ?? []).map((fingerprint) => ({ fingerprint })),
];

const unclosedPromotions = (events: LogEvent[]) => {
	const closed = closedTickets(events);
	return events.filter(
		(e): e is Promoted => e.type === "promoted" && !closed.has(e.ticket),
	);
};

export function reconcileCloses(
	ports: LogPorts,
	readIssue: (n: number) => TrackerState,
): string[] {
	const said: string[] = [];
	const found = new Map<number, TrackerState>();
	for (const e of unclosedPromotions(ports.store.read(ports.now()))) {
		try {
			const read = readIssue(e.ticket);
			if (read.state === "closed") found.set(e.ticket, read);
		} catch (err) {
			said.push(`#${e.ticket}: not read (${parseErrLine(err)}).`);
		}
	}
	if (found.size === 0) return said;
	ports.store.transact(ports.now(), (events, append) => {
		for (const e of unclosedPromotions(events)) {
			const read = found.get(e.ticket);
			if (read === undefined) continue;
			const reason = read.reason ?? "completed";
			const time = read.closedAt ?? new Date(ports.now()).toISOString();
			for (const k of closeKeysOf(e))
				append({ type: "closed", ...k, ticket: e.ticket, reason, time });
			found.delete(e.ticket);
			said.push(`#${e.ticket}: closed ${reason} on the tracker; recorded.`);
		}
	});
	return said;
}

function promotedWhat(e: Promoted) {
	if (e.regressionOf !== undefined)
		return `regression of #${e.regressionOf}, \`${e.fingerprint}\``;
	if (e.fingerprint) return `\`${e.fingerprint}\``;
	return `class ticket for \`${e.subsystem}\``;
}

export function buildDigest(events: LogEvent[], now: number): string {
	const since = lastOf(events, (e): e is Digested => e.type === "digested");
	const from = since ? at(since) : Number.NEGATIVE_INFINITY;
	const counts = new Map<string, number>();
	const subsystems = new Set<string>();
	for (const e of events)
		if (isSighting(e) && inWindow(e, now)) {
			counts.set(e.fingerprint, (counts.get(e.fingerprint) ?? 0) + 1);
			subsystems.add(e.subsystem);
		}
	const top = [...counts]
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, DIGEST_TOP)
		.map(([f, n]) => {
			const open = openTicketOf(events, { fingerprint: f });
			return `- \`${f}\` — ${n}${open === null ? "" : ` (open #${open})`}`;
		});
	const near = [...subsystems].flatMap((s) => {
		const n = clusterOf(events, s).size;
		return n >= NEAR_CLUSTER_AT &&
			openTicketOf(events, { subsystem: s }) === null
			? [`- \`${s}\` — ${n} of ${CLUSTER_AT} distinct fingerprints`]
			: [];
	});
	const recent = events.filter(
		(e): e is Promoted => e.type === "promoted" && at(e) > from,
	);
	const describe = (e: Promoted) => `- #${e.ticket} — ${promotedWhat(e)}`;
	const section = (head: string, rows: string[]) =>
		`${head}\n${rows.length > 0 ? rows.join("\n") : "- none"}\n`;
	return [
		section(`Top fingerprints by sightings in ${WINDOW_DAYS} days:`, top),
		section(
			`Subsystems at ${NEAR_CLUSTER_AT} or more of the ${CLUSTER_AT} distinct fingerprints that promote a class ticket:`,
			near,
		),
		section(
			`Promotions since the last digest${since ? ` (${since.time})` : ""}:`,
			recent.filter((e) => e.regressionOf === undefined).map(describe),
		),
		section(
			"Regressions since the last digest:",
			recent.filter((e) => e.regressionOf !== undefined).map(describe),
		),
	].join("\n");
}
