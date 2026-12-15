import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	buildSignatureLine,
	SIGNATURE_LOG,
	withSignatureSection,
} from "./fault-signature.js";
import { type GhRun, parseErrLine } from "./gh.js";
import { originLabel } from "./issue-origin.js";
import { isObject, isStrings } from "./json-shape.mts";
import { lastEntry } from "./list-entry.mts";
import { buildLineRe } from "./marker-line.js";
import { escapeRe, requiredGroup } from "./regex-group.mts";
import { readRuleText } from "./rule-text.js";
import {
	buildKeysLine,
	buildPathsLine,
	parseKeysLine,
} from "./rulings-lines.mts";
import { docPath, scriptPath } from "./script-path.js";
import { UUID_SOURCE } from "./session-uuid.js";
import { buildStandaloneLine } from "./standalone-line.js";
import { takesLabel } from "./takes-label.js";
import { normaliseCodeWord, titleFileNames } from "./title-area.mts";
import { createIssue, issueNumberOf } from "./tracking-issue.js";

const FINDING_ORIGINS = ["found-in-passing", "code-review"] as const;
const KINDS = [
	"defect",
	"parser-corner",
	"bookkeeping",
	"cost",
	"wording",
	"tidy",
	"host",
] as const;
const HOST_FILE = "host";
type Kind = (typeof KINDS)[number];
const SEVERE_CLASSES = ["reached", "fails-open", "red-main"] as const;
type SevereClass = (typeof SEVERE_CLASSES)[number];

// guess, #8101
export const WINDOW_DAYS = 28;
// guess, #8101
export const PROMOTE_AT = 3;
// guess, #8101
const CLUSTER_AT = 5;
// guess, #8101
const NEAR_CLUSTER_AT = 3;
const DAY_MS = 86_400_000;
const WINDOW_MS = WINDOW_DAYS * DAY_MS;
// guess, #8146: outlives a promotion's vet and create, each gh call bounded at 5 min
const INTENT_TTL_MS = 30 * 60_000;
// guess, #8129: the digest's top list fits one screen
const DIGEST_TOP = 10;

const PROMOTED_ORIGIN = "findings-log-script";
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
const NOT_A_CLASS_LINE = /^[ \t]{0,3}\*\*not a class:?\*\*/im;

export const isNotAClass = (comment: string) => NOT_A_CLASS_LINE.test(comment);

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

function parseReach(body: string | null | undefined): Reach {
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
	parseReach(body).kind === "given";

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
	const reach = parseReach(body);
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

const isSevereClass = (v: string): v is SevereClass =>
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

const isKind = (v: string): v is Kind =>
	(KINDS as readonly string[]).includes(v);

const normaliseCheck = (check: string) =>
	check.trim() === "-"
		? "-"
		: normaliseCodeWord(check.trim().replace(/\s+/g, "-"));

const normaliseFile = (file: string) =>
	file.trim().replace(/^\.\//, "").replaceAll("\\", "/");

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
	if (file === HOST_FILE) {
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

export type SubsystemMap = [string, RegExp[]][];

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

function parseSubsystemMap(raw: unknown): SubsystemMap {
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
	return file === HOST_FILE
		? HOST_FILE
		: normaliseCodeWord(path.basename(file));
}

interface Sighted {
	fingerprint: string;
	subsystem: string;
	title: string;
	body: string;
	labels: string[];
	declared: unknown;
	session: string | null;
	time: string;
	postedOn?: number;
}

export type Sighting =
	| (Sighted & { type: "sighting"; source: number | null })
	| (Sighted & { type: "adopted"; source: number });

type Promotion =
	| { kind: "instance"; fingerprint: string }
	| { kind: "regression"; fingerprint: string; regressionOf: number }
	| { kind: "cluster"; subsystem: string; fingerprints: string[] };

type Promoted = {
	type: "promoted";
	ticket: number;
	token?: string;
	time: string;
} & Promotion;

type Promoting = { type: "promoting"; token: string; time: string } & Key;

interface Abandoned {
	type: "abandoned";
	token: string;
	why: string;
	time: string;
}

export const PROMOTION_KINDS: readonly Promotion["kind"][] = [
	"instance",
	"regression",
	"cluster",
];

type Key =
	| { on: "fingerprint"; fingerprint: string }
	| { on: "subsystem"; subsystem: string };

export const KEY_ONS: readonly Key["on"][] = ["fingerprint", "subsystem"];

const printKey = (fingerprint: string): Key => ({
	on: "fingerprint",
	fingerprint,
});
const classKey = (subsystem: string): Key => ({ on: "subsystem", subsystem });

export const keyText = (k: Key) =>
	k.on === "fingerprint" ? k.fingerprint : k.subsystem;

const CLOSE_REASONS = ["completed", "not-planned"] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

export function closeReasonOf(reason: string): CloseReason | null {
	const word = reason.trim().toLowerCase().replace(/[ _]+/g, "-");
	return CLOSE_REASONS.find((r) => r === word) ?? null;
}

type Closed = {
	type: "closed";
	ticket: number;
	reason: CloseReason;
	time: string;
} & Key;

interface Digested {
	type: "digested";
	time: string;
}

export type LogEvent =
	| Sighting
	| Promoted
	| Promoting
	| Abandoned
	| Closed
	| Digested;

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

const promotedKey = (e: Promoted): Key =>
	e.kind === "cluster" ? classKey(e.subsystem) : printKey(e.fingerprint);

const sameKey = (a: Key, b: Key) => a.on === b.on && keyText(a) === keyText(b);

function openTicketOf(events: LogEvent[], key: Key): number | null {
	const closed = closedTickets(events);
	const open = lastOf(
		events,
		(e): e is Promoted =>
			e.type === "promoted" &&
			!closed.has(e.ticket) &&
			sameKey(promotedKey(e), key),
	);
	return open?.ticket ?? null;
}

function inFlight(events: LogEvent[], key: Key, now: number): boolean {
	const resolved = new Set(
		events.flatMap((e) =>
			(e.type === "promoted" || e.type === "abandoned") && e.token
				? [e.token]
				: [],
		),
	);
	return events.some(
		(e) =>
			e.type === "promoting" &&
			sameKey(e, key) &&
			!resolved.has(e.token) &&
			now - at(e) < INTENT_TTL_MS,
	);
}

const lastCloseOf = (events: LogEvent[], key: Key) =>
	lastOf(events, (e): e is Closed => e.type === "closed" && sameKey(e, key));

const kindOf = (fingerprint: string) => fingerprint.split(" ").at(-1);
const fileOf = (fingerprint: string) =>
	fingerprint.split(" ", 1)[0] ?? fingerprint;

function countedSightings(events: LogEvent[], fingerprint: string): Sighting[] {
	const close = lastCloseOf(events, printKey(fingerprint));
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
	const close = lastCloseOf(events, printKey(fingerprint));
	if (close?.reason !== "completed") return null;
	const promotedSince = events.some(
		(e) =>
			e.type === "promoted" &&
			sameKey(promotedKey(e), printKey(fingerprint)) &&
			at(e) > at(close),
	);
	if (promotedSince) return null;
	return countedSightings(events, fingerprint).length > 0 ? close.ticket : null;
}

function clusterOf(events: LogEvent[], subsystem: string, now: number) {
	const classClose = lastCloseOf(events, classKey(subsystem));
	const from = classClose ? at(classClose) : Number.NEGATIVE_INFINITY;
	const byPrint = new Map<string, Sighting[]>();
	for (const e of events)
		if (
			isSighting(e) &&
			e.subsystem === subsystem &&
			kindOf(e.fingerprint) !== "parser-corner" &&
			at(e) > from &&
			openTicketOf(events, printKey(e.fingerprint)) === null &&
			!inFlight(events, printKey(e.fingerprint), now) &&
			countedSightings(events, e.fingerprint).includes(e)
		)
			byPrint.set(e.fingerprint, [...(byPrint.get(e.fingerprint) ?? []), e]);
	return byPrint;
}

type Action =
	| { kind: "none" }
	| { kind: "pending" }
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
		lastCloseOf(events, printKey(fingerprint))?.reason !== "completed" &&
		sightings.length >= PROMOTE_AT
	)
		return { kind: "promote", fingerprint, sightings };
	return { kind: "none" };
}

function clusterFor(
	events: LogEvent[],
	subsystem: string,
	now: number,
): Action {
	if (
		openTicketOf(events, classKey(subsystem)) !== null ||
		inFlight(events, classKey(subsystem), now)
	)
		return { kind: "none" };
	const prints = clusterOf(events, subsystem, now);
	return prints.size >= CLUSTER_AT
		? { kind: "cluster", subsystem, prints }
		: { kind: "none" };
}

function actionFor(events: LogEvent[], s: Sighting, now: number): Action {
	const own = openTicketOf(events, printKey(s.fingerprint));
	if (own !== null) return { kind: "comment", ticket: own, on: "fingerprint" };
	const cls = openTicketOf(events, classKey(s.subsystem));
	if (cls !== null) return { kind: "comment", ticket: cls, on: "subsystem" };
	if (
		inFlight(events, printKey(s.fingerprint), now) ||
		inFlight(events, classKey(s.subsystem), now)
	)
		return { kind: "pending" };
	const instance = promotionFor(events, s.fingerprint);
	return instance.kind === "none"
		? clusterFor(events, s.subsystem, now)
		: instance;
}

function missingPromotions(events: LogEvent[], now: number): Action[] {
	const prints = new Set<string>();
	const subsystems = new Set<string>();
	for (const e of events)
		if (isSighting(e)) {
			prints.add(e.fingerprint);
			subsystems.add(e.subsystem);
		}
	const out: Action[] = [];
	const classOpen = (s: string) =>
		openTicketOf(events, classKey(s)) !== null ||
		inFlight(events, classKey(s), now);
	const subsystemOfPrint = (f: string) =>
		events.findLast((e): e is Sighting => isSighting(e) && e.fingerprint === f)
			?.subsystem ?? "";
	for (const f of prints)
		if (
			openTicketOf(events, printKey(f)) === null &&
			!inFlight(events, printKey(f), now) &&
			!classOpen(subsystemOfPrint(f))
		) {
			const a = promotionFor(events, f);
			if (a.kind !== "none") out.push(a);
		}
	for (const s of subsystems) {
		const a = clusterFor(events, s, now);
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

export interface Draft {
	title: string;
	body: string;
	labels: string[];
	event: Promotion;
	what: string;
	declared: unknown;
	author: Sighting | null;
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
				event: { kind: "instance", fingerprint: action.fingerprint },
				what: `promoted \`${action.fingerprint}\` on sighting ${action.sightings.length}`,
				declared: third.declared,
				author: third,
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
					kind: "regression",
					fingerprint: action.fingerprint,
					regressionOf: action.closed,
				},
				what: `regression of #${action.closed} promoted for \`${action.fingerprint}\``,
				declared: last.declared,
				author: last,
			};
		}
		case "cluster": {
			const prints = [...action.prints];
			const sightings = prints.flatMap(([, ss]) => ss);
			const keys = new Set(sightings.flatMap((s) => parseKeysLine(s.body)));
			const files = new Set(
				prints.map(([f]) => fileOf(f)).filter((f) => f !== HOST_FILE),
			);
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
					`${prints.length} distinct findings gathered in \`${action.subsystem}\` in ${WINDOW_DAYS} days. Fix the source as a class — redesign it, guard it, or decline its findings — rather than ticket each instance. Where the findings share no source, close it with a \`**Not a class:** <why>\` line in the resolution comment, and each keeps its count. While this is open, every sighting in \`${action.subsystem}\` is posted here as a comment.`,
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
					...(keys.size > 0 ? [buildKeysLine(keys)] : []),
					...(files.size > 0 ? [buildPathsLine(files)] : []),
					"",
				].join("\n"),
				event: {
					kind: "cluster",
					subsystem: action.subsystem,
					fingerprints: prints.map(([f]) => f),
				},
				what: `class ticket for \`${action.subsystem}\` (${prints.length} fingerprints)`,
				declared: null,
				author: null,
			};
		}
		case "comment":
		case "pending":
		case "none":
			return null;
	}
}

const commentBody = (s: Sighting) =>
	`**Sighting:** ${s.title}\n\n${fingerprintLine(s.fingerprint)}\n\n${sightingLine(s)}\n\n${s.body.trim()}\n`;

function fileDraft(ports: LogPorts, d: Draft): number {
	const url = createIssue({
		title: d.title,
		labels: d.labels,
		body: d.body,
		repo: ports.repo,
		run: ports.gh,
	});
	const n = issueNumberOf(url);
	if (n === null)
		throw new Error(`gh issue create printed no issue URL ("${url}")`);
	return n;
}

export interface LogPorts {
	store: Store;
	gh: GhRun;
	repo: string;
	now: () => number;
	appendSignature: (line: Record<string, unknown>) => void;
	vet: (d: Draft) => Vetted;
}

type Vetted = { refusal: string } | { refusal: null; body: string };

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

interface Claim {
	draft: Draft;
	token: string;
}

const actionKey = (a: Action): Key =>
	a.kind === "cluster"
		? classKey(a.subsystem)
		: printKey("fingerprint" in a ? a.fingerprint : "");

const promotionKey = (p: Promotion): Key =>
	p.kind === "cluster" ? classKey(p.subsystem) : printKey(p.fingerprint);

function claimPromotion(
	action: Action,
	append: (e: LogEvent) => void,
	time: string,
): Claim | null {
	const draft = draftFor(action);
	if (draft === null) return null;
	const token = randomUUID();
	append({ type: "promoting", ...promotionKey(draft.event), token, time });
	return { draft, token };
}

const DIGEST = `node ${scriptPath("findings-log.mts")} digest`;

interface Made {
	said: string;
	made: boolean;
	refused: boolean;
}

function promoteClaimed(ports: LogPorts, { draft, token }: Claim): Made {
	const resolve = (e: Promoted | Abandoned) =>
		ports.store.transact(ports.now(), (_events, append) => append(e));
	const abandon = (why: string, said: string, refused: boolean): Made => {
		resolve({
			type: "abandoned",
			token,
			why,
			time: new Date(ports.now()).toISOString(),
		});
		return { said, made: false, refused };
	};
	let vetted: Vetted;
	try {
		vetted = ports.vet(draft);
	} catch (e) {
		vetted = { refusal: parseErrLine(e) };
	}
	if (vetted.refusal !== null)
		return abandon(
			vetted.refusal,
			`Due: ${draft.what}, but the ticket was not created: it fails a check a filed ticket meets.\n${vetted.refusal.trim()}\nThe sighting is logged; the next sighting whose body passes promotes it.\n`,
			true,
		);
	const filedAt = new Date(ports.now()).toISOString();
	const pending =
		draft.declared === null || draft.declared === undefined
			? null
			: pendingSignature(draft.declared, filedAt);
	const { body } = vetted;
	let ticket: number;
	try {
		ticket = fileDraft(ports, {
			...draft,
			body: pending === null ? body : withSignatureSection(body, pending),
		});
	} catch (e) {
		const why = parseErrLine(e);
		return abandon(
			why,
			`Due: ${draft.what}, but the ticket was not created (${why}). The sighting is logged; ${DIGEST} makes it.\n`,
			false,
		);
	}
	resolve({ type: "promoted", ...draft.event, ticket, token, time: filedAt });
	return {
		said: `Promoted: #${ticket} — ${draft.what}.\n${pending === null ? "" : logSignature(ports, { ...pending, issue: `${ports.repo}#${ticket}` })}`,
		made: true,
		refused: false,
	};
}

function logSignature(ports: LogPorts, line: Record<string, unknown>) {
	try {
		ports.appendSignature(line);
		return `Signature logged in ${SIGNATURE_LOG} — commit it with your work: node ${scriptPath("commit-paths.js")} -m "<what>" -- ${SIGNATURE_LOG}\n`;
	} catch (e) {
		return `Its signature line was not written (${parseErrLine(e)}): append ${JSON.stringify(line)} to ${SIGNATURE_LOG} by hand.\n`;
	}
}

const tally = (
	events: LogEvent[],
	s: Sighting,
	counted: number,
	now: number,
) => {
	const file = fileOf(s.fingerprint);
	const sameFile = new Map<string, number>();
	for (const e of events)
		if (
			isSighting(e) &&
			inWindow(e, now) &&
			e.fingerprint !== s.fingerprint &&
			fileOf(e.fingerprint) === file
		)
			sameFile.set(e.fingerprint, (sameFile.get(e.fingerprint) ?? 0) + 1);
	const others = [...sameFile]
		.sort((a, b) => b[1] - a[1])
		.map(([f, n]) => `  \`${f}\` — ${n}`);
	return `Logged: \`${s.fingerprint}\` — sighting ${counted} in ${WINDOW_DAYS} days (promotes at ${PROMOTE_AT}${kindOf(s.fingerprint) === "parser-corner" ? "; a parser corner never promotes by count" : ""}); subsystem \`${s.subsystem}\`. No ticket filed.\n${others.length > 0 ? `Already logged against ${file} — reuse a check name where it is the same problem:\n${others.join("\n")}\n` : ""}`;
};

const BUSY = `The findings log's lock was busy, so promotion was not checked; ${DIGEST} checks it.\n`;

const PENDING =
	"Another session is promoting this fingerprint or its subsystem now; the sighting is logged and counted.\n";

export interface Recorded {
	said: string;
	sighting: number;
}

export function dueDraft(
	events: LogEvent[],
	s: Sighting,
	now: number,
): Draft | null {
	return draftFor(actionFor([...events, s], s, now));
}

export function recordSighting(ports: LogPorts, s: Sighting): Recorded {
	const now = ports.now();
	const step = ports.store.transact(now, (events, append, held) => {
		const after = [...events, s];
		const due = held ? actionFor(after, s, now) : null;
		append(due?.kind === "comment" ? { ...s, postedOn: due.ticket } : s);
		const n = countedSightings(after, s.fingerprint).length;
		const counted = tally(after, s, n, now);
		if (due === null)
			return { said: counted + BUSY, sighting: n, due, claim: null };
		return {
			said: counted + (due.kind === "pending" ? PENDING : ""),
			sighting: n,
			due,
			claim: claimPromotion(due, append, new Date(now).toISOString()),
		};
	});
	const { said, sighting, due, claim } = step;
	if (claim !== null)
		return { said: said + promoteClaimed(ports, claim).said, sighting };
	if (due?.kind !== "comment") return { said, sighting };
	const on =
		due.on === "fingerprint"
			? "ticket for this fingerprint"
			: `class ticket for \`${s.subsystem}\``;
	return { said: said + postComment(ports, due.ticket, s, on), sighting };
}

export function makeMissing(ports: LogPorts): string[] {
	const made: string[] = [];
	const refused = new Set<string>();
	while (true) {
		const now = ports.now();
		const claim = ports.store.transact(now, (events, append, held) => {
			const due = held
				? missingPromotions(events, now).find(
						(a) => !refused.has(keyText(actionKey(a))),
					)
				: undefined;
			return due === undefined
				? null
				: claimPromotion(due, append, new Date(now).toISOString());
		});
		if (claim === null) return made;
		const step = promoteClaimed(ports, claim);
		made.push(step.said.trim());
		if (step.refused) refused.add(keyText(promotionKey(claim.draft.event)));
		else if (!step.made) return made;
	}
}

export const subsystemNamedIn = (body: string) =>
	SUBSYSTEM_LINE.exec(body)?.[1];

const classCloseKeys = (
	subsystem: string,
	prints: string[],
	notAClass: boolean,
): Key[] => [
	classKey(subsystem),
	...(notAClass ? [] : [...new Set(prints)].map(printKey)),
];

export function closeEventsOf(
	body: string,
	{
		ticket,
		reason,
		time,
		notAClass,
	}: { ticket: number; reason: CloseReason; time: string; notAClass: boolean },
): Closed[] {
	const prints = [...body.matchAll(FINGERPRINT_LINE)].map((m) =>
		requiredGroup(m, 1, FINGERPRINT_LINE),
	);
	const subsystem = subsystemNamedIn(body);
	const keys =
		subsystem === undefined
			? [...new Set(prints)].map(printKey)
			: classCloseKeys(subsystem, prints, notAClass);
	return keys.map((k) => ({ type: "closed", ...k, ticket, reason, time }));
}

export function showSightings(events: LogEvent[], fingerprint: string) {
	const rows = events.filter(
		(e): e is Sighting => isSighting(e) && e.fingerprint === fingerprint,
	);
	const open = openTicketOf(events, printKey(fingerprint));
	return `\`${fingerprint}\`: ${rows.length} sighting${rows.length === 1 ? "" : "s"} in ${WINDOW_DAYS} days, ${countedSightings(events, fingerprint).length} counted toward promotion${open === null ? "" : `; open ticket #${open}`}.\n${rows.map((s) => `${sightingLine(s)}\n`).join("")}`;
}

export interface TrackerState {
	state: "open" | "closed";
	reason: CloseReason | null;
	closedAt: string | null;
	notAClass: boolean;
}

const closeKeysOf = (e: Promoted, notAClass: boolean): Key[] =>
	e.kind === "cluster"
		? classCloseKeys(e.subsystem, e.fingerprints, notAClass)
		: [printKey(e.fingerprint)];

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
			for (const k of closeKeysOf(e, read.notAClass))
				append({ type: "closed", ...k, ticket: e.ticket, reason, time });
			found.delete(e.ticket);
			said.push(`#${e.ticket}: closed ${reason} on the tracker; recorded.`);
		}
	});
	return said;
}

function promotedWhat(e: Promoted) {
	switch (e.kind) {
		case "regression":
			return `regression of #${e.regressionOf}, \`${e.fingerprint}\``;
		case "instance":
			return `\`${e.fingerprint}\``;
		case "cluster":
			return `class ticket for \`${e.subsystem}\``;
	}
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
			const open = openTicketOf(events, printKey(f));
			return `- \`${f}\` — ${n}${open === null ? "" : ` (open #${open})`}`;
		});
	const near = [...subsystems].flatMap((s) => {
		const n = clusterOf(events, s, now).size;
		return n >= NEAR_CLUSTER_AT && openTicketOf(events, classKey(s)) === null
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
			recent.filter((e) => e.kind !== "regression").map(describe),
		),
		section(
			"Regressions since the last digest:",
			recent.filter((e) => e.kind === "regression").map(describe),
		),
	].join("\n");
}
