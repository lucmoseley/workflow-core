import fs from "node:fs";
import path from "node:path";
import { canonicalJson } from "./canonical-json.js";
import { caught } from "./caught.js";
import { parseCauseShas } from "./cause-line.js";
import { compareVersions, parseTag } from "./compare-versions.js";
import {
	checkSignature,
	parseSignatureSection,
	type Registry,
	type Row,
	readDeclared,
	requiredLiterals,
	SIGNATURE_LOG,
	type Signature,
	signatureHits,
} from "./fault-signature.js";
import { readJson, readText } from "./file-read.js";
import {
	buildGhReaders,
	type GhRun,
	isNotFound,
	retryingOnceSync,
	SEARCH_CAP,
} from "./gh.js";
import { SHA_SHAPE, spawnGitSync } from "./git.js";
import { readNeedles, readSubagentFiles } from "./guard-fires.js";
import { isScriptOrigin, originOfLabels } from "./issue-origin.js";
import { parseQualifiedRef } from "./issue-ref.mts";
import {
	asObject,
	namedLabels,
	objectsIn,
	objectsOrThrow,
	stringMembers,
	stringOrUndefined,
} from "./json-shape.mts";
import { parseJsonl, parseJsonlRow, readJsonl } from "./jsonl.js";
import { readSeatTranscripts } from "./project-dirs.js";
import { escapeRe } from "./regex-group.mts";
import { RENDERED_FROM, sortedReleaseTags } from "./release-tag-shape.mts";
import { RUN_RECORD } from "./retro-record.js";
import { readSessionHead, repoRootOf } from "./session-head.js";
import { SIGNATURE_LABEL } from "./signature-label.js";
import { isTestKind } from "./test-kind.mts";
import { subagentDirOf } from "./transcript.js";
import { hasConfig, requireKey, resolveKey } from "./workflow-core-config.js";

const DAY_MS = 86_400_000;
// guess, #4796
const TRIGGER_DAYS = 7;
// guess, #5045
const BASELINE_WEEKS = 1;
// guess, #4796
const INTERVAL_DAYS = 7;
// guess, #4796
const EXPECTED_FLOOR = 3;
// guess: the conventional 5% level, #4796
const KEEP_P = 0.05;
// guess, #4796
const UNWIND_CAP = 5;
// guess, #4796
const MISS_DAYS = 7;
// guess, #5031
const CONFIRM_CAP = 6;
const FAULT_SHAPE =
	/\b(?:fix(?:es|ed|ing)?|stop(?:s|ped|ping)?|prevent(?:s|ed|ing)?|fail(?:s|ed|ing|ure|ures)?|broke|broken|crash(?:es|ed|ing)?|stall(?:s|ed|ing)?|drop(?:s|ped|ping)?|leak(?:s|ed|ing)?|wrong(?:ly)?|regress(?:es|ed|ion|ions)?|bug(?:s|gy)?|hang(?:s|ing)?|stuck|misses|missed|race)\b/i;
// guess, #4796
const FLIP_RUNS = 4;
// guess, #4796
const FLIP_BACKLOG = 10;
// guess, #4796
const TOKEN_BUDGET = 30_000;
// guess, #4796
const FLIP_OVER_BUDGET_RUNS = 2;
const DROP_BARS = [
	"fewer than half of the closed unwind tickets landed a revert that held 14 days",
	"any unwound change was landed again",
	"fewer than 5 verdicts were reached",
];
// guess, #4796
const START_PROBE_BYTES = 65_536;
const GITHUB_PAGE_MAX = 100;

interface Baseline {
	count: number;
	sessions: number;
}
interface Finding {
	ref: string;
	repo: string;
	number: number;
	filedAt: number;
	signature: Signature;
	baseline: Baseline | null;
	late: boolean;
	resignedAt: number | null;
}
interface Commit {
	sha: string;
	at: number;
	subject: string;
	message: string;
}
interface IssueRow {
	number: number;
	title: string;
	body?: string;
	createdAt?: string;
	closedAt?: string;
	labels: Array<{ name: string }>;
	comments?: Array<{ body: string }>;
}
interface Guardrails {
	followOns: string[];
	reverts: string[];
}
type Verdict = "waiting" | "keep" | "extend" | "unwind";
interface Release {
	tag: string;
	at: number;
}
interface Shipping {
	tracker: string;
	plugin: string;
	release: Release;
}
interface Outcome {
	finding: string;
	fixSha: string | null;
	fixAt: string | null;
	release: { tag: string; at: string } | null;
	window: { start: string; end: string } | null;
	sessions: number | null;
	observed: number | null;
	expected: number | null;
	guardrails: Guardrails | null;
	verdict: Verdict;
	unwindIssue: null;
	late: boolean;
	baseline: Baseline | null;
	why: string;
}
interface Session {
	file: string;
	start: number;
	tracker: string | null;
}
interface Ref {
	repo: string;
	number: number;
}
interface Tracker {
	tracker: string;
	codeRepo: string;
	root: string;
	sigRows: Row[] | string;
	dirs: string[];
}
type PathsKind = "record" | "test" | "code";
type PathsRead = PathsKind | { unread: string };
type ReadPathsKind = (c: Commit) => PathsRead;
interface FileChange {
	filename: string;
	patch: string;
}
type ReadFiles = (c: Commit) => FileChange[] | string;
type SourceHolds = (
	sha: string,
	lit: string,
	fold: boolean,
) => boolean | { unread: string };
type TipAt = (sha: string, ms: number) => string | null | { unread: string };
interface FixFound {
	fix: Commit;
	testOnly: boolean;
	inTrailer: boolean;
}
interface Repo extends Tracker {
	main: string | null;
	commits: Commit[] | string;
	readFiles: ReadFiles;
	readPathsKind: ReadPathsKind;
	sourceHolds: SourceHolds;
	tipAt: TipAt;
}
interface MainRead {
	commits: Commit[];
	tracker: string;
	readPathsKind: ReadPathsKind;
}
type Reader = ReturnType<typeof buildGhReaders> & { run: GhRun };

const iso = (ms: number) => new Date(ms).toISOString();
const day = (ms: number) => iso(ms).slice(0, 10);
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const rateOf = (b: Baseline) => (b.sessions > 0 ? b.count / b.sessions : 0);

const numberOf = (v: unknown): number | null =>
	typeof v === "number" && Number.isFinite(v) ? v : null;
const isCount = (v: unknown) => Number.isInteger(v) && Number(v) >= 0;

function parseBaseline(v: unknown): Baseline | null {
	const b = asObject(v);
	return b && isCount(b.count) && isCount(b.sessions)
		? { count: Number(b.count), sessions: Number(b.sessions) }
		: null;
}

function poissonCdf(k: number, lambda: number) {
	let term = Math.exp(-lambda);
	let sum = term;
	for (let i = 1; i <= k; i++) {
		term *= lambda / i;
		sum += term;
	}
	return Math.min(1, sum);
}

const qualifiedRef = (repo: string, n: number) =>
	`(?<![\\w.-])${escapeRe(repo)}#${n}(?!\\w)`;
const bareRef = (n: number) => `(?<![\\w/.#-])#${n}(?!\\w)`;

function cites(text: string, { repo, number: n }: Ref, tracker: string) {
	if (new RegExp(qualifiedRef(repo, n)).test(text)) return true;
	return repo === tracker && new RegExp(bareRef(n)).test(text);
}

// #5777
function buildFindingSkip({ repo, number: n }: Ref, tracker: string | null) {
	const own =
		repo === tracker
			? `|${bareRef(n)}|(?:\\bgh issue [a-z-]+|\\bscripts/[\\w-]+\\.js)\\s+${n}(?!\\w)`
			: "";
	return new RegExp(`${qualifiedRef(repo, n)}${own}`);
}

function asCommit(row: unknown): Commit | null {
	const c = asObject(row);
	const commit = asObject(c?.commit);
	const at = Date.parse(String(asObject(commit?.committer)?.date ?? ""));
	if (typeof c?.sha !== "string" || Number.isNaN(at)) return null;
	const message = String(commit?.message ?? "");
	return { sha: c.sha, at, subject: message.split("\n")[0] ?? "", message };
}

function readOrWhy<T>(
	label: string,
	once: () => T,
	failures: string[],
): T | string {
	const r = retryingOnceSync(once);
	if (r.ok) return r.out;
	const why = `${label}: ${r.error}`;
	failures.push(why);
	return why;
}

function readMain(
	reader: Reader,
	codeRepo: string,
	sinceMs: number,
	nowMs: number,
): { main: string | null; commits: Commit[] | string } {
	const at = `repos/${codeRepo}/commits?sha=main&until=${iso(nowMs)}`;
	const unread = (why: string) => ({
		main: null,
		commits: `${codeRepo} main unread: ${why}`,
	});
	const r = retryingOnceSync(() =>
		reader.ghApiSlurp([
			`${at}&since=${iso(sinceMs)}&per_page=${GITHUB_PAGE_MAX}`,
		]),
	);
	if (!r.ok) return unread(r.error);
	const rows = r.out.map(asCommit);
	const commits = rows.flatMap((c) => (c ? [c] : []));
	if (commits.length < rows.length)
		return unread("a commit with no sha or date");
	if (commits.length > 0) return { main: commits[0]?.sha ?? null, commits };
	const tip = retryingOnceSync(() =>
		reader.ghJson(["api", `${at}&per_page=1`]),
	);
	if (!tip.ok) return unread(tip.error);
	if (!Array.isArray(tip.out)) return unread("main's tip read held no list");
	if (tip.out.length === 0) return { main: null, commits };
	const head = asCommit(tip.out[0]);
	if (!head) return unread("main's tip has no sha or date");
	return { main: head.sha, commits };
}

const RECORD_FILE = new RegExp(
	`^${escapeRe(path.posix.dirname(SIGNATURE_LOG))}/(?:[\\w-]+\\.jsonl$|[\\w-]+-\\d{4}-\\d{2}-\\d{2}(?:[/.]|$))`,
);

function kindOf(paths: string[]): PathsKind {
	const nonRecord = paths.filter((p) => !RECORD_FILE.test(p));
	if (paths.length > 0 && nonRecord.length === 0) return "record";
	if (nonRecord.length > 0 && nonRecord.every(isTestKind)) return "test";
	return "code";
}

function asFileChange(line: string): FileChange {
	const o = asObject(parseJsonlRow(line));
	if (typeof o?.filename !== "string")
		throw new Error(`no filename in ${line}`);
	return {
		filename: o.filename,
		patch: typeof o.patch === "string" ? o.patch : "",
	};
}

const gitFailed = (
	what: string,
	root: string,
	r: { stderr?: unknown; error?: unknown },
) => `${what} in ${root} failed: ${String(r.stderr ?? r.error ?? "").trim()}`;

// #7830
const buildTipAt =
	(root: string): TipAt =>
	(sha, ms) => {
		const r = spawnGitSync(
			["rev-list", "-1", "--first-parent", `--before=${iso(ms)}`, sha],
			{ cwd: root, encoding: "utf8" },
		);
		if (r.status !== 0)
			return {
				unread: gitFailed(`git rev-list from ${sha.slice(0, 9)}`, root, r),
			};
		return String(r.stdout ?? "").trim() || null;
	};

function buildReadFiles(
	reader: Reader,
	codeRepo: string,
	failures: string[],
): ReadFiles {
	const seen = new Map<string, FileChange[] | string>();
	return (c) =>
		cachedRead(seen, c.sha, () =>
			readOrWhy(
				`${codeRepo} ${c.sha.slice(0, 9)}'s paths unread`,
				() =>
					reader
						.run([
							"api",
							`repos/${codeRepo}/commits/${c.sha}`,
							"--jq",
							".files[] | {filename, patch}",
						])
						.split("\n")
						.filter(Boolean)
						.map(asFileChange),
				failures,
			),
		);
}

const pathsKindFrom =
	(readFiles: ReadFiles): ReadPathsKind =>
	(c) => {
		const files = readFiles(c);
		return typeof files === "string"
			? { unread: files }
			: kindOf(files.map((f) => f.filename));
	};

const patchLines = (patch: string, side: "-" | "+") =>
	patch.split("\n").filter((l) => l.startsWith(side));

const foldsCase = (sig: Signature) =>
	sig.kind === "regex" && (sig.flags ?? "").includes("i");

// #7812
function rewordedBy(
	sig: Signature,
	files: FileChange[],
	sourceHolds: (lit: string, fold: boolean) => boolean | { unread: string },
): string | null | { unread: string } {
	const fold = foldsCase(sig);
	const has = (text: string, lit: string) =>
		fold ? text.toLowerCase().includes(lit.toLowerCase()) : text.includes(lit);
	for (const lit of requiredLiterals(sig)) {
		const lines = (side: "-" | "+") =>
			files.flatMap((f) => patchLines(f.patch, side));
		if (!lines("-").some((l) => has(l, lit))) continue;
		if (lines("+").some((l) => has(l, lit))) continue;
		const held = sourceHolds(lit, fold);
		if (held === false) return lit;
		if (held !== true) return held;
	}
	return null;
}

// #7812
const buildSourceHolds =
	(root: string): SourceHolds =>
	(sha, lit, fold) => {
		const r = spawnGitSync(
			["grep", "-l", "-F", ...(fold ? ["-i"] : []), "-e", lit, sha, "--"],
			{ cwd: root, encoding: "utf8" },
		);
		if (r.status !== 0 && r.status !== 1)
			return {
				unread: gitFailed(`git grep at ${sha.slice(0, 9)}`, root, r),
			};
		return String(r.stdout ?? "")
			.split("\n")
			.map((l) => l.slice(sha.length + 1))
			.some((p) => p !== "" && !RECORD_FILE.test(p) && !isTestKind(p));
	};

function readSigLog(
	reader: Reader,
	codeRepo: string,
	failures: string[],
): Row[] | string {
	const at = `${codeRepo} main:${SIGNATURE_LOG}`;
	const r = retryingOnceSync(() => {
		try {
			return reader.run([
				"api",
				"-H",
				"Accept: application/vnd.github.raw",
				`repos/${codeRepo}/contents/${SIGNATURE_LOG}?ref=main`,
			]);
		} catch (e) {
			if (isNotFound(e)) return "";
			throw e;
		}
	});
	if (!r.ok) {
		const why = `${at}: ${r.error}`;
		failures.push(why);
		return why;
	}
	const { rows, bad } = parseJsonl(r.out);
	for (const b of bad) failures.push(`${at} line ${b} does not parse`);
	return rows;
}

function readDirCwd(files: string[]): {
	cwd: string | null;
	unread: string[];
} {
	const unread: string[] = [];
	for (const file of files) {
		try {
			const { cwd } = readSessionHead(file);
			if (cwd) return { cwd, unread };
		} catch (e) {
			unread.push(`${path.basename(file)} ${unreadable(e)}`);
		}
	}
	return { cwd: null, unread };
}

function findRoots(root: string, seats: string[], failures: string[]) {
	const byDir = new Map<string, string[]>();
	for (const file of readSeatTranscripts(seats).files) {
		const dir = path.dirname(file);
		const held = byDir.get(dir);
		if (held) held.push(file);
		else byDir.set(dir, [file]);
	}
	const roots = new Map<string, string[]>([[root, []]]);
	for (const [dir, files] of byDir) {
		const { cwd, unread } = readDirCwd(files);
		if (!cwd && unread.length === files.length)
			failures.push(`project directory unreadable: ${dir} (${unread[0]})`);
		const at = cwd ? repoRootOf(cwd) : null;
		if (at && (roots.has(at) || hasConfig(at)))
			roots.set(at, [...(roots.get(at) ?? []), dir]);
	}
	return roots;
}

function readTrackers({
	root,
	seats,
	failures,
	reader,
}: {
	root: string;
	seats: string[];
	failures: string[];
	reader: Reader;
}): Tracker[] {
	const first = new Map<string, string>();
	const dirsOf = new Map<string, string[]>();
	for (const [r, dirs] of findRoots(root, seats, failures)) {
		let tracker: string;
		try {
			tracker = requireKey("tracker", { root: r });
		} catch (e) {
			failures.push(caught(e).message);
			continue;
		}
		if (!first.has(tracker)) first.set(tracker, r);
		dirsOf.set(tracker, [...(dirsOf.get(tracker) ?? []), ...dirs]);
	}
	const [head, ...rest] = first;
	const ordered = head
		? [head, ...rest.sort(([a], [b]) => (a < b ? -1 : 1))]
		: [];
	return ordered.flatMap(([tracker, r]) => {
		const codeRepo = resolveKey("codeRepo", { root: r });
		if (typeof codeRepo !== "string" || !codeRepo) {
			failures.push(`${r}: no code repo resolves for ${tracker}`);
			return [];
		}
		return [
			{
				tracker,
				codeRepo,
				root: r,
				sigRows: readSigLog(reader, codeRepo, failures),
				dirs: dirsOf.get(tracker) ?? [],
			},
		];
	});
}

function joinLogs(repos: Tracker[], notes: string[]): Row[] {
	const firstIn = new Map<unknown, string>();
	return repos.flatMap((repo) =>
		(typeof repo.sigRows === "string" ? [] : repo.sigRows).filter((row) => {
			const first = firstIn.get(row.issue);
			if (first === undefined) firstIn.set(row.issue, repo.tracker);
			else if (first !== repo.tracker) {
				notes.push(
					`${row.issue} is in the signature logs of ${first} and ${repo.tracker}: read ${first}'s`,
				);
				return false;
			}
			return true;
		}),
	);
}

function sessionStart(file: string): number | null {
	const fd = fs.openSync(file, "r");
	let head: string;
	try {
		const buf = Buffer.alloc(START_PROBE_BYTES);
		const got = fs.readSync(fd, buf, 0, START_PROBE_BYTES, 0);
		head = buf.subarray(0, got).toString("utf8");
	} finally {
		fs.closeSync(fd);
	}
	const fromText = (text: string) => {
		for (const line of text.split("\n")) {
			const t = Date.parse(String(parseJsonlRow(line)?.timestamp));
			if (!Number.isNaN(t)) return t;
		}
		return null;
	};
	const t = fromText(head);
	if (t !== null || head.length < START_PROBE_BYTES) return t;
	return fromText(fs.readFileSync(file, "utf8"));
}

interface Wanted {
	i: number;
	sig: Signature;
	skip?: RegExp | undefined;
}

function sessionHits(
	mainLog: string,
	wanted: Wanted[],
	registry: Registry,
): Map<number, number> {
	const logs = [
		{ file: mainLog, tier: "main" as const },
		...readSubagentFiles(subagentDirOf(mainLog)),
	];
	const tallies = wanted.map((w) => ({ ...w, hits: 0 }));
	for (const { file, tier } of logs) {
		const text = fs.readFileSync(file, "utf8");
		for (const t of tallies)
			t.hits += signatureHits(text, t.sig, tier, {
				registry,
				skip: t.skip,
			}).length;
	}
	return new Map(tallies.map((t) => [t.i, t.hits]));
}

const unreadable = (e: unknown) => `(${caught(e).code ?? caught(e).message})`;

function indexSessions(
	seats: string[],
	fromMs: number,
	{ failures, notes }: { failures: string[]; notes: string[] },
	trackerOfDir?: Map<string, string>,
): Session[] {
	const listing = readSeatTranscripts(seats);
	for (const a of listing.absent) notes.push(`no seat at ${a}`);
	for (const u of listing.unreadable)
		failures.push(`seat directory unreadable: ${u}`);
	const out: Session[] = [];
	for (const file of listing.files) {
		try {
			if (fs.statSync(file).mtimeMs < fromMs) continue;
			const start = sessionStart(file);
			const tracker = trackerOfDir?.get(path.dirname(file)) ?? null;
			if (start !== null) out.push({ file, start, tracker });
		} catch (e) {
			failures.push(`transcript unreadable: ${file} ${unreadable(e)}`);
		}
	}
	return out.sort((a, b) => a.start - b.start || (a.file < b.file ? -1 : 1));
}

interface HitsRequest {
	sig: Signature;
	ref?: Ref;
	sessions: Session[];
}

function hitsFor(
	requests: HitsRequest[],
	registry: Registry,
	failures: string[],
): Array<number[] | null> {
	const wanted = new Map<string, Wanted[]>();
	requests.forEach(({ sig, ref, sessions }, i) => {
		for (const s of sessions) {
			const skip = ref && buildFindingSkip(ref, s.tracker);
			wanted.set(s.file, [...(wanted.get(s.file) ?? []), { i, sig, skip }]);
		}
	});
	const got = new Map<string, Map<number, number>>();
	for (const [file, who] of wanted) {
		try {
			got.set(file, sessionHits(file, who, registry));
		} catch (e) {
			failures.push(`transcript unreadable: ${file} ${unreadable(e)}`);
		}
	}
	return requests.map((r, i) => {
		const per = r.sessions.map((s) => got.get(s.file)?.get(i));
		return per.every((n) => n !== undefined) ? per : null;
	});
}

// #7379
const SUBJECT_TICKETS = /\(([^()]*)\)\s*$/;
const REVERTS_COMMIT = `This reverts commit (${SHA_SHAPE})`;
const REVERT = new RegExp(`^Revert "|${REVERTS_COMMIT}`, "m");
const REVERTED_SHAS = new RegExp(REVERTS_COMMIT, "g");

function fixOf(
	{ commits, tracker, readPathsKind }: MainRead,
	ref: Ref,
): FixFound | string | null {
	let best: FixFound | null = null;
	for (const c of commits) {
		if (REVERT.test(c.message) || !cites(c.message, ref, tracker)) continue;
		const kind = readPathsKind(c);
		if (typeof kind === "object") return kind.unread;
		if (kind === "record") continue;
		const found = {
			fix: c,
			testOnly: kind === "test",
			inTrailer: cites(
				c.subject.match(SUBJECT_TICKETS)?.[1] ?? "",
				ref,
				tracker,
			),
		};
		if (!best || outranks(found, best)) best = found;
		if (!found.testOnly && found.inTrailer) break;
	}
	return best;
}

function revertsOf(commits: Commit[], fix: Commit) {
	return commits
		.filter((c) => c.at > fix.at && c.sha !== fix.sha)
		.filter(
			(c) =>
				[...c.message.matchAll(REVERTED_SHAS)].some(
					(m) => m[1] !== undefined && fix.sha.startsWith(m[1]),
				) || c.subject === `Revert "${fix.subject}"`,
		)
		.map((c) => c.sha);
}

function followOnsOf(
	bugs: IssueRow[],
	f: Finding,
	fix: Commit,
	{ tracker, nowMs }: { tracker: string; nowMs: number },
) {
	return bugs
		.filter((b) => {
			const created = Date.parse(b.createdAt ?? "");
			if (!(created > fix.at && created <= nowMs)) return false;
			if (tracker === f.repo && b.number === f.number) return false;
			return [b.body ?? "", ...(b.comments ?? []).map((c) => c.body)].some(
				(text) => parseCauseShas(text).some((sha) => fix.sha.startsWith(sha)),
			);
		})
		.map((b) => `${tracker}#${b.number}`);
}

const dateMs = (v: unknown) =>
	typeof v === "string" ? Date.parse(v) : Number.NaN;

function resignedOf(entry: Row, held: Finding | undefined) {
	const ms = dateMs(entry.resignedAt);
	return Number.isNaN(ms) ? (held?.resignedAt ?? null) : ms;
}

const runLineMs = (line: Row) => dateMs(asObject(line.week)?.end ?? line.date);

function collectFindings(
	sigLines: Row[],
	weekly: Row[],
	registry: Registry,
	failures: string[],
) {
	const findings = new Map<string, Finding>();
	const signed = new Set<string>();
	const rollout = new Map<string, number>();
	const logged = new Map<string, Set<string>>();
	for (const l of sigLines)
		if (typeof l?.issue === "string")
			logged.set(
				l.issue,
				(logged.get(l.issue) ?? new Set()).add(canonicalJson(l, true)),
			);
	const conflicts = [...logged]
		.filter(([, lines]) => lines.size > 1)
		.map(([issue, lines]) => ({
			issue,
			lines: [...lines].map((l) => parseJsonlRow(l)),
		}));
	const conflicted = new Set(conflicts.map((c) => c.issue));
	const noteRollout = (issue: string, filedAt: number) => {
		const tracker = parseQualifiedRef(issue)?.repo;
		if (tracker && !Number.isNaN(filedAt))
			rollout.set(tracker, Math.min(rollout.get(tracker) ?? filedAt, filedAt));
	};
	const add = (entry: Row, filedAt: number, where: string) => {
		const issue = entry.issue;
		if (typeof issue !== "string") return;
		signed.add(issue);
		noteRollout(issue, filedAt);
		if (!entry.signature || conflicted.has(issue)) return;
		const named = `${where} ${JSON.stringify(issue)}`;
		const ref = parseQualifiedRef(issue);
		if (!ref || Number.isNaN(filedAt)) {
			failures.push(`${named} has no usable issue or date`);
			return;
		}
		const checked = checkSignature(entry.signature, registry);
		if ("error" in checked) {
			failures.push(`${named}: ${checked.error}`);
			return;
		}
		const baseline = parseBaseline(entry.baseline);
		if (entry.baseline != null && !baseline)
			failures.push(
				`${named} has a baseline that is not {count, sessions}; it is counted here`,
			);
		const held = findings.get(issue);
		findings.set(issue, {
			ref: issue,
			...ref,
			filedAt: held?.filedAt ?? filedAt,
			signature: checked.signature,
			baseline,
			late: held?.late === true || entry.late === true,
			resignedAt: resignedOf(entry, held),
		});
	};
	for (const l of sigLines) add(l, dateMs(l.filedAt), "signature log line for");
	for (const line of weekly)
		for (const f of objectsIn(line.findings))
			add(f, runLineMs(line), `run line ${String(line.date)} finding`);
	return { findings, signed, conflicts, rollout };
}

// #7812
function readPrior(weekly: Row[], findings: Map<string, Finding>) {
	const prior = new Map<string, Row>();
	const extended = new Set<string>();
	for (const line of weekly)
		for (const o of objectsIn(line.outcomes)) {
			if (typeof o.finding !== "string") continue;
			const resignedAt = findings.get(o.finding)?.resignedAt ?? null;
			if (resignedAt !== null && !(runLineMs(line) >= resignedAt)) continue;
			prior.set(o.finding, o);
			if (o.verdict === "extend") extended.add(o.finding);
		}
	const backlog = stringMembers(asObject(weekly.at(-1)?.outcomeStep)?.backlog);
	return { prior, extended, backlog };
}

const waiting = (
	f: Pick<Finding, "ref" | "late" | "baseline">,
	why: string,
	more: Partial<Outcome> = {},
): Outcome => ({
	finding: f.ref,
	fixSha: null,
	fixAt: null,
	release: null,
	window: null,
	sessions: null,
	observed: null,
	expected: null,
	guardrails: null,
	verdict: "waiting",
	unwindIssue: null,
	late: f.late,
	baseline: f.baseline,
	why,
	...more,
});

const inconclusive = (
	why: string,
	extendedBefore: boolean,
): { verdict: Verdict; why: string } =>
	extendedBefore
		? { verdict: "unwind", why: `${why}, inconclusive a second time` }
		: { verdict: "extend", why };

function judge({
	observed,
	expected,
	harm,
	extendedBefore,
}: {
	observed: number;
	expected: number;
	harm: boolean;
	extendedBefore: boolean;
}): { verdict: Verdict; why: string } {
	if (harm) return { verdict: "unwind", why: "guardrail harm" };
	if (expected < EXPECTED_FLOOR)
		return inconclusive(
			`window ran out at ${round3(expected)} expected, under ${EXPECTED_FLOOR}`,
			extendedBefore,
		);
	const p = poissonCdf(observed, expected);
	if (p <= KEEP_P)
		return { verdict: "keep", why: `fell: P(X ≤ ${observed}) = ${round3(p)}` };
	if (observed >= expected) return { verdict: "unwind", why: "did not fall" };
	return inconclusive(
		`fell short of the ${KEEP_P} bar: P(X ≤ ${observed}) = ${round3(p)}`,
		extendedBefore,
	);
}

interface Reading {
	f: Finding;
	fix: Commit;
	repo: Repo;
	shipping: Shipping | null;
	guardrails: Guardrails;
}
interface Reads {
	issues: Map<string, ReturnType<typeof readFindingIssue>>;
	repos: Map<string, Repo>;
	bugs: Map<string, IssueRow[] | string>;
	readRelease: ReturnType<typeof buildReadRelease>;
	nowMs: number;
	failures: string[];
}

function outranks(a: FixFound, b: FixFound) {
	if (a.testOnly !== b.testOnly) return b.testOnly;
	if (a.inTrailer !== b.inTrailer) return a.inTrailer;
	return a.fix.at > b.fix.at;
}

function latestFix(
	repos: Map<string, Repo>,
	ref: Ref,
): { fix: Commit; commits: Commit[]; repo: Repo } | string | null {
	let best: (FixFound & { commits: Commit[]; repo: Repo }) | null = null;
	for (const repo of repos.values()) {
		const { commits } = repo;
		if (typeof commits === "string") continue;
		const found = fixOf({ ...repo, commits }, ref);
		if (typeof found === "string") return found;
		if (found && (!best || outranks(found, best)))
			best = { ...found, commits, repo };
	}
	return best && { fix: best.fix, commits: best.commits, repo: best.repo };
}

function readPluginName(
	root: string,
): { plugin: string | null } | { unread: string } {
	const file = path.join(root, ".claude-plugin", "plugin.json");
	const got = readJson(file);
	if (got.state === "absent") return { plugin: null };
	if (got.state === "unreadable")
		return { unread: `${file} will not read (${got.message})` };
	const name = asObject(got.data)?.name;
	return typeof name === "string" && name
		? { plugin: name }
		: { unread: `${file} names no plugin` };
}

function cachedRead<T>(cache: Map<string, T>, key: string, read: () => T): T {
	const held = cache.get(key);
	if (held !== undefined) return held;
	const value = read();
	cache.set(key, value);
	return value;
}

// #7721
function buildReadRelease(
	reader: Reader,
	failures: string[],
): (codeRepo: string, fix: Commit) => Release | null | string {
	const tagsOf = new Map<string, string[] | string>();
	const tagCommits = new Map<string, Commit | string>();
	const carries = new Map<string, boolean | string>();
	const readTags = (codeRepo: string) =>
		cachedRead(tagsOf, codeRepo, () =>
			readOrWhy(
				`${codeRepo} release tags unread`,
				() =>
					sortedReleaseTags(
						reader
							.ghApiSlurp([
								`repos/${codeRepo}/tags?per_page=${GITHUB_PAGE_MAX}`,
							])
							.map((t) => String(asObject(t)?.name ?? "")),
					),
				failures,
			),
		);
	const readTagCommit = (codeRepo: string, tag: string) =>
		cachedRead(tagCommits, `${codeRepo} ${tag}`, () =>
			readOrWhy(
				`${codeRepo} ${tag}'s commit unread`,
				() => {
					const row = asCommit(
						reader.ghJson(["api", `repos/${codeRepo}/commits/${tag}`]),
					);
					if (!row) throw new Error("no sha or date");
					return row;
				},
				failures,
			),
		);
	const readCarries = (codeRepo: string, fix: Commit, c: Commit) => {
		const tree = RENDERED_FROM.exec(c.message)?.[1] ?? c.sha;
		return cachedRead(carries, `${codeRepo} ${fix.sha} ${tree}`, () =>
			readOrWhy(
				`${codeRepo} ${tree.slice(0, 9)}: whether it carries ${fix.sha.slice(0, 9)} unread`,
				() =>
					["ahead", "identical"].includes(
						reader
							.run([
								"api",
								`repos/${codeRepo}/compare/${fix.sha}...${tree}`,
								"--jq",
								".status",
							])
							.trim(),
					),
				failures,
			),
		);
	};
	const carrying = (
		codeRepo: string,
		fix: Commit,
		tag: string,
	): Release | null | string => {
		const c = readTagCommit(codeRepo, tag);
		if (typeof c === "string") return c;
		if (c.at < fix.at) return null;
		const carried = readCarries(codeRepo, fix, c);
		if (typeof carried === "string") return carried;
		return carried ? { tag, at: c.at } : null;
	};
	return (codeRepo, fix) => {
		const tags = readTags(codeRepo);
		if (typeof tags === "string") return tags;
		let first: Release | null = null;
		for (const tag of [...tags].reverse()) {
			const release = carrying(codeRepo, fix, tag);
			if (typeof release === "string") return release;
			if (!release) break;
			first = release;
		}
		return first;
	};
}

function buildReadInstalledRelease(
	failures: string[],
): (file: string, plugin: string) => number[] | null {
	const seen = new Map<string, number[] | null>();
	return (file, plugin) =>
		cachedRead(seen, `${plugin} ${file}`, () => {
			const got = readText(file);
			if (got.state !== "read") {
				failures.push(
					`transcript unreadable: ${file} (${got.state === "absent" ? "absent" : got.message})`,
				);
				return null;
			}
			const m = new RegExp(
				`plugins/cache/[^/\\s"'\\\\]+/${escapeRe(plugin)}/(\\d+\\.\\d+\\.\\d+)/`,
			).exec(got.data);
			return m?.[1] ? parseTag(m[1]) : null;
		});
}

function hasRunFix(
	shipping: Shipping | null,
	s: Session,
	readInstalledRelease: ReturnType<typeof buildReadInstalledRelease>,
) {
	if (!shipping || s.tracker === null || s.tracker === shipping.tracker)
		return true;
	const ran = readInstalledRelease(s.file, shipping.plugin);
	const shipped = parseTag(shipping.release.tag);
	if (ran === null || shipped === null) return s.start >= shipping.release.at;
	return compareVersions(ran, shipped) >= 0;
}

function earliestFix(
	findings: Finding[],
	repos: Map<string, Repo>,
): number | null {
	const ats = findings.flatMap((f) => {
		const found = latestFix(repos, f);
		return typeof found === "object" && found ? found.fix.at : [];
	});
	return ats.length > 0 ? Math.min(...ats) : null;
}

function readFindingIssue(
	reader: Reader,
	f: Finding,
	failures: string[],
): { state?: string | undefined; createdAt?: string | undefined } | string {
	return readOrWhy(
		`could not read ${f.ref}`,
		() => {
			const issue = asObject(
				reader.ghJson([
					"issue",
					"view",
					String(f.number),
					"--repo",
					f.repo,
					"--json",
					"state,createdAt",
				]),
			);
			const state = issue?.state;
			const createdAt = issue?.createdAt;
			return {
				state: typeof state === "string" ? state : undefined,
				createdAt: typeof createdAt === "string" ? createdAt : undefined,
			};
		},
		failures,
	);
}

function readShipping(
	repo: Repo,
	fix: Commit,
	readRelease: Reads["readRelease"],
	failures: string[],
): Shipping | null | string {
	const named = readPluginName(repo.root);
	if ("unread" in named) {
		failures.push(named.unread);
		return named.unread;
	}
	const { plugin } = named;
	if (!plugin) return null;
	const release = readRelease(repo.codeRepo, fix);
	if (typeof release === "string") return release;
	if (!release) return `no ${plugin} release carries the fix yet`;
	return { tracker: repo.tracker, plugin, release };
}

function noteUnread(
	ref: string,
	{ unread }: { unread: string },
	failures: string[],
) {
	failures.push(`${ref}: ${unread}`);
	return unread;
}

function rewordingHold(
	f: Finding,
	{ repo, fix, failures }: { repo: Repo; fix: Commit; failures: string[] },
): string | null {
	if (f.resignedAt !== null && f.resignedAt > fix.at) return null;
	const files = repo.readFiles(fix);
	if (typeof files === "string") return files;
	const lost = rewordedBy(f.signature, files, (lit, fold) =>
		repo.sourceHolds(fix.sha, lit, fold),
	);
	if (lost === null) return null;
	if (typeof lost === "object") return noteUnread(f.ref, lost, failures);
	return `its fix removed ${JSON.stringify(lost)}, text the signature needs, so no window after it can match: re-sign it on wording the fix kept (log-late-signature.js --resign)`;
}

function stageFinding(
	f: Finding,
	{ issues, repos, bugs, readRelease, nowMs, failures }: Reads,
): Outcome | Reading {
	const issue = issues.get(f.ref);
	if (typeof issue !== "object") return waiting(f, issue ?? "unread");
	if (issue.state !== "CLOSED") return waiting(f, "the finding is open");
	const home = repos.get(f.repo);
	if (!home) {
		const why = `no checkout of ${f.repo} on this machine`;
		failures.push(`${f.ref}: ${why}`);
		return waiting(f, why);
	}
	if (typeof home.commits === "string") return waiting(f, home.commits);
	const found = latestFix(repos, f);
	if (typeof found === "string") return waiting(f, found);
	if (!found) return waiting(f, "no commit on main cites it");
	const { fix, commits, repo } = found;
	const fixed = { fixSha: fix.sha, fixAt: iso(fix.at) };
	const reworded = rewordingHold(f, { repo, fix, failures });
	if (reworded) return waiting(f, reworded, fixed);
	const due = fix.at + INTERVAL_DAYS * DAY_MS;
	if (nowMs < due) return waiting(f, `first reading from ${day(due)}`, fixed);
	const shipping = readShipping(repo, fix, readRelease, failures);
	if (typeof shipping === "string") return waiting(f, shipping, fixed);
	const followOns: string[] = [];
	for (const [tracker, list] of bugs) {
		if (typeof list === "string")
			return waiting(f, `follow-ons unread: ${list}`, fixed);
		followOns.push(...followOnsOf(list, f, fix, { tracker, nowMs }));
	}
	return {
		f,
		fix,
		repo,
		shipping,
		guardrails: { reverts: revertsOf(commits, fix), followOns },
	};
}

const baselineFrom = (filedAt: number) =>
	filedAt - (TRIGGER_DAYS + BASELINE_WEEKS * 7) * DAY_MS;

// #7830
function postdatedLiteral({
	f,
	fix,
	repo,
}: Reading): string | null | { unread: string } {
	const lits = requiredLiterals(f.signature);
	if (lits.length === 0) return null;
	const tip = repo.tipAt(fix.sha, baselineFrom(f.filedAt));
	if (tip !== null && typeof tip === "object") return tip;
	const fold = foldsCase(f.signature);
	const holds = (sha: string | null, lit: string) =>
		sha === null ? false : repo.sourceHolds(sha, lit, fold);
	for (const lit of lits) {
		const now = holds(fix.sha, lit);
		if (now !== true) {
			if (now === false) continue;
			return now;
		}
		const then = holds(tip, lit);
		if (then !== true) return then === false ? lit : then;
	}
	return null;
}

function unmeasurableBaseline(r: Reading, failures: string[]): string | null {
	const lit = postdatedLiteral(r);
	if (lit === null) return null;
	if (typeof lit === "object") return noteUnread(r.f.ref, lit, failures);
	return `baseline unmeasurable: ${JSON.stringify(lit)}, text the signature needs, was not on main when its window opened ${iso(baselineFrom(r.f.filedAt))}, so its 0 is by construction: read this outcome by hand`;
}

function countBaselines(
	requests: Array<{ sig: Signature; ref?: Ref; filedAt: number }>,
	sessions: Session[],
	registry: Registry,
	failures: string[],
): Array<Baseline | null> {
	const hits = hitsFor(
		requests.map((r) => {
			const start = baselineFrom(r.filedAt);
			const end = r.filedAt - TRIGGER_DAYS * DAY_MS;
			return {
				sig: r.sig,
				ref: r.ref,
				sessions: sessions.filter((s) => s.start >= start && s.start < end),
			};
		}),
		registry,
		failures,
	);
	return hits.map((h) => {
		if (!h) return null;
		return { count: h.reduce((a, b) => a + b, 0), sessions: h.length };
	});
}

function countReadings(
	reading: Reading[],
	{
		seats,
		registry,
		nowMs,
		extended,
		failures,
		notes,
		trackerOfDir,
	}: {
		seats: string[];
		registry: Registry;
		nowMs: number;
		extended: Set<string>;
		failures: string[];
		notes: string[];
		trackerOfDir: Map<string, string>;
	},
) {
	const from = Math.min(
		...reading.map((r) =>
			r.f.baseline ? r.fix.at : baselineFrom(r.f.filedAt),
		),
	);
	const sessions = indexSessions(
		seats,
		from,
		{ failures, notes },
		trackerOfDir,
	);
	const owed = reading.filter((r) => !r.f.baseline);
	const counted = countBaselines(
		owed.map((r) => ({
			sig: r.f.signature,
			ref: r.f,
			filedAt: r.f.filedAt,
		})),
		sessions,
		registry,
		failures,
	);
	const baselines = reading.map((r) =>
		r.f.baseline ? r.f.baseline : (counted[owed.indexOf(r)] ?? null),
	);
	const readInstalledRelease = buildReadInstalledRelease(failures);
	const takes = reading.map((r, i) => {
		const base = baselines[i];
		const rate = base ? rateOf(base) : 0;
		const need =
			rate > 0 && !extended.has(r.f.ref)
				? Math.ceil(EXPECTED_FLOOR / rate - 1e-9)
				: Number.POSITIVE_INFINITY;
		return base
			? sessions
					.filter(
						(s) =>
							s.start > r.fix.at &&
							s.start <= nowMs &&
							hasRunFix(r.shipping, s, readInstalledRelease),
					)
					.slice(0, need)
			: [];
	});
	const winHits = hitsFor(
		reading.map((r, i) => ({
			sig: r.f.signature,
			ref: r.f,
			sessions: takes[i] ?? [],
		})),
		registry,
		failures,
	);
	return reading.map((_, i) => ({
		base: baselines[i] ?? null,
		take: takes[i] ?? [],
		hits: winHits[i] ?? null,
	}));
}

interface Counts {
	base: Baseline | null;
	take: Session[];
	hits: number[] | null;
}

const NO_COUNTS: Counts = { base: null, take: [], hits: null };

function buildOutcome(
	r: Reading,
	{ base, take, hits }: Counts,
	at: {
		extended: Set<string>;
		nowMs: number;
		transcriptFailures: string[];
		reviewFailures: string[];
	},
): Outcome {
	const { f, fix, shipping, guardrails } = r;
	const fixed = {
		fixSha: fix.sha,
		fixAt: iso(fix.at),
		release: shipping && {
			tag: shipping.release.tag,
			at: iso(shipping.release.at),
		},
		guardrails,
	};
	if (at.transcriptFailures.length > 0 || !base || !hits)
		return waiting(
			f,
			`withheld: transcripts unread (${at.transcriptFailures.join("; ")})`,
			{ ...fixed, baseline: base },
		);
	const unmeasurable =
		base.count === 0 ? unmeasurableBaseline(r, at.reviewFailures) : null;
	if (unmeasurable)
		return waiting(f, unmeasurable, { ...fixed, baseline: base });
	const observed = hits.reduce((a, b) => a + b, 0);
	const expected = rateOf(base) * take.length;
	const extendedBefore = at.extended.has(f.ref);
	const { verdict, why } = judge({
		observed,
		expected,
		harm: guardrails.reverts.length + guardrails.followOns.length > 0,
		extendedBefore,
	});
	const last = take.at(-1);
	return {
		finding: f.ref,
		...fixed,
		window: {
			start: iso(fix.at),
			end:
				last && expected >= EXPECTED_FLOOR && !extendedBefore
					? iso(last.start)
					: iso(at.nowMs),
		},
		sessions: take.length,
		observed,
		expected,
		verdict,
		unwindIssue: null,
		late: f.late,
		baseline: base,
		why,
	};
}

function readOutcomes(
	findings: Finding[],
	at: Reads & {
		extended: Set<string>;
		seats: string[];
		registry: Registry;
		notes: string[];
		trackerOfDir: Map<string, string>;
	},
): Outcome[] {
	const staged = findings.map((f) => stageFinding(f, at));
	const reading = staged.filter((s): s is Reading => "fix" in s);
	if (reading.length === 0)
		return staged.filter((s): s is Outcome => !("fix" in s));
	const transcriptFailures: string[] = [];
	const counts = countReadings(reading, {
		...at,
		failures: transcriptFailures,
	});
	at.failures.push(...transcriptFailures);
	return staged.map((s) =>
		"fix" in s
			? buildOutcome(s, counts[reading.indexOf(s)] ?? NO_COUNTS, {
					extended: at.extended,
					nowMs: at.nowMs,
					transcriptFailures,
					reviewFailures: at.failures,
				})
			: s,
	);
}

function unwindRatio({
	observed,
	expected,
}: {
	observed?: number | null;
	expected?: number | null;
}) {
	const seen = observed ?? 0;
	if (typeof expected === "number" && expected > 0) return seen / expected;
	return seen > 0 ? Number.POSITIVE_INFINITY : 0;
}

function rankUnwinds(
	outcomes: Outcome[],
	backlog: string[],
	prior: Map<string, Row>,
) {
	const fresh = outcomes.filter((o) => o.verdict === "unwind");
	const seen = new Set(fresh.map((o) => o.finding));
	const carried = backlog
		.filter((ref) => !seen.has(ref) && seen.add(ref))
		.map((ref) => ({
			finding: ref,
			...(prior.get(ref) ?? {}),
			carriedIn: true,
		}));
	const ranked: Row[] = [...fresh.map((o) => ({ ...o })), ...carried];
	const rows = ranked.map((o) => {
		const guardrails = asObject(o.guardrails);
		const reverts = stringMembers(guardrails?.reverts);
		const followOns = stringMembers(guardrails?.followOns);
		const observed = numberOf(o.observed);
		const expected = numberOf(o.expected);
		const rank = unwindRatio({ observed, expected });
		return {
			finding: String(o.finding),
			fixSha: typeof o.fixSha === "string" ? o.fixSha : null,
			observed,
			expected,
			guardrails: { reverts, followOns },
			harm: reverts.length + followOns.length > 0,
			ratio: Number.isFinite(rank) ? round3(rank) : null,
			rank,
			carriedIn: "carriedIn" in o,
			late: o.late === true,
		};
	});
	rows.sort(
		(a, b) =>
			Number(b.harm) - Number(a.harm) ||
			b.rank - a.rank ||
			(a.finding < b.finding ? -1 : 1),
	);
	const strip = rows.map(({ rank, ...r }) => r);
	return { file: strip.slice(0, UNWIND_CAP), carried: strip.slice(UNWIND_CAP) };
}

const labelsOf = (i: IssueRow) => (i.labels ?? []).map((l) => l.name);

function closedThisWeek(i: IssueRow, nowMs: number) {
	const at = Date.parse(i.closedAt ?? "");
	return at >= nowMs - MISS_DAYS * DAY_MS && at <= nowMs;
}

interface UnsignedAt {
	signed: Set<string>;
	tracker: string;
	nowMs: number;
	since: number | undefined;
}

function isUnsigned(
	i: IssueRow,
	{ signed, tracker, nowMs, since }: UnsignedAt,
) {
	return (
		since !== undefined &&
		!(Date.parse(i.createdAt ?? "") < since) &&
		closedThisWeek(i, nowMs) &&
		!signed.has(`${tracker}#${i.number}`) &&
		!labelsOf(i).includes(SIGNATURE_LABEL)
	);
}

function missCandidates(closed: IssueRow[], at: UnsignedAt) {
	return closed.filter(
		(i) => isUnsigned(i, at) && !originOfLabels(labelsOf(i)),
	);
}

interface Miss {
	issue: string;
	title: string;
	fixSha: string;
	why: string[];
}

function missesOf(candidates: IssueRow[], read: MainRead): Miss[] | null {
	const { tracker } = read;
	const out: Miss[] = [];
	for (const i of candidates) {
		const ref = `${tracker}#${i.number}`;
		const found = fixOf(read, { repo: tracker, number: i.number });
		if (typeof found === "string") return null;
		if (!found) continue;
		const { fix } = found;
		const why = [
			labelsOf(i).includes("bug") && "bug",
			FAULT_SHAPE.test(i.title) && "fault-shaped title",
			FAULT_SHAPE.test(fix.subject) && "fault-shaped commit subject",
		].filter((w) => typeof w === "string");
		if (why.length > 0)
			out.push({ issue: ref, title: i.title, fixSha: fix.sha, why });
	}
	return out;
}

function noFaultBugsOf(closed: IssueRow[], at: UnsignedAt) {
	return closed.flatMap((i) => {
		const origin = originOfLabels(labelsOf(i));
		return origin &&
			!isScriptOrigin(origin) &&
			labelsOf(i).includes("bug") &&
			isUnsigned(i, at)
			? [{ issue: `${at.tracker}#${i.number}`, title: i.title, origin }]
			: [];
	});
}

function lostLinesOf(
	owing: IssueRow[],
	{ signed, tracker }: { signed: Set<string>; tracker: string },
) {
	return owing.flatMap((i) => {
		const ref = `${tracker}#${i.number}`;
		return signed.has(ref)
			? []
			: [
					{
						issue: ref,
						title: i.title,
						line: parseSignatureSection(ref, i.body ?? ""),
					},
				];
	});
}

function flipCheck(weekly: Row[], outcomes: Outcome[], backlog: number) {
	const reached = (os: ReadonlyArray<{ verdict?: unknown }>) =>
		os.some((o) => o.verdict && o.verdict !== "waiting");
	const runs =
		weekly.filter((l) => reached(objectsIn(l.outcomes))).length +
		(reached(outcomes) ? 1 : 0);
	const over = weekly.filter(
		(l) => Number(asObject(l.outcomeStep)?.tokens) > TOKEN_BUDGET,
	).length;
	const why = [];
	if (runs >= FLIP_RUNS)
		why.push(`${runs} runs reached a verdict (due at ${FLIP_RUNS})`);
	if (backlog > FLIP_BACKLOG)
		why.push(`carried backlog ${backlog} is over ${FLIP_BACKLOG}`);
	if (over >= FLIP_OVER_BUDGET_RUNS)
		why.push(`${over} runs spent over the ${TOKEN_BUDGET}-token budget`);
	return {
		due: why.length > 0,
		bars: DROP_BARS,
		why:
			why.length > 0
				? why.join("; ")
				: `${runs} of ${FLIP_RUNS} verdict runs, backlog ${backlog}, ${over} over budget`,
	};
}

export function buildText(r: ReturnType<typeof review>["report"]): string {
	const out = [
		`Outcome review at ${r.now} (tracker ${r.tracker})`,
		"",
		"Repos read:",
		...r.repos.map(
			(p) =>
				`  ${p.tracker} ${p.root} ${p.codeRepo} main ${p.main?.slice(0, 9) ?? "?"}`,
		),
	];
	const row = (o: Outcome) => {
		const counts =
			o.observed === null
				? ""
				: ` observed ${o.observed} vs expected ${o.expected} over ${o.sessions} session(s)`;
		const fix = o.fixSha ? ` fix ${o.fixSha.slice(0, 9)} ${o.fixAt}` : "";
		const release = o.release
			? ` adopters from ${o.release.tag} ${o.release.at}`
			: "";
		return `  ${o.verdict.padEnd(7)} ${o.finding}${fix}${release}${counts} — ${o.why}`;
	};
	for (const [title, late] of [
		["Verdicts", false],
		["Late verdicts", true],
	] as const) {
		const os = r.outcomes.filter((o) => o.late === late);
		out.push("", `${title}:`, ...(os.length > 0 ? os.map(row) : ["  none"]));
	}
	if (r.settled.length > 0)
		out.push(
			"",
			"Settled (not read again):",
			...r.settled.map((s) => `  ${s.verdict} ${s.finding}`),
		);
	const unwindRow = (u: ReturnType<typeof rankUnwinds>["file"][number]) => {
		const sig = r.signatures[u.finding];
		const g = u.guardrails;
		return `  ${u.finding} fix ${u.fixSha ?? "?"}${u.late ? " (late)" : ""}${u.carriedIn ? " (carried in)" : ""} — observed ${u.observed ?? "?"} vs expected ${u.expected ?? "?"}; reverts [${g.reverts.join(", ")}]; follow-ons [${g.followOns.join(", ")}]; signature ${sig ? JSON.stringify(sig) : "?"}`;
	};
	out.push(
		"",
		`Unwinds to file (at most ${UNWIND_CAP}):`,
		...(r.unwinds.file.length > 0 ? r.unwinds.file.map(unwindRow) : ["  none"]),
	);
	out.push(
		"",
		"Carried backlog:",
		...(r.unwinds.carried.length > 0
			? r.unwinds.carried.map(unwindRow)
			: ["  none"]),
	);
	const unread = (ts: string[]) =>
		ts.length > 0 ? ` (UNREAD in ${ts.join(", ")})` : "";
	out.push(
		"",
		`To confirm: ${r.misses.length + r.noFaultBug.length} of ${r.listed} listed (at most ${CONFIRM_CAP}, misses first, oldest close first)${unread(r.missesUnread)}`,
		"",
		`Missed signatures (closed ${MISS_DAYS} days to now, landed, fault-shaped, no signature line, no origin label): ${r.misses.length}`,
		...r.misses.map(
			(m) =>
				`  ${m.issue} ${JSON.stringify(m.title)} — ${m.why.join(", ")}; fix ${m.fixSha.slice(0, 9)}`,
		),
		"",
		`Declared --no-fault yet carrying bug (closed ${MISS_DAYS} days to now): ${r.noFaultBug.length}`,
		...r.noFaultBug.map(
			(m) => `  ${m.issue} ${JSON.stringify(m.title)} — origin:${m.origin}`,
		),
		"",
		`Over the cap, not confirmed this run: ${r.overCap.length}`,
		...(r.overCap.length > 0 ? [`  ${r.overCap.join(" ")}`] : []),
		"",
		`Signature declared, line missing on main (closed, any date): ${r.lostLines.length}${unread(r.lostLinesUnread)}`,
		...r.lostLines.map(
			(m) =>
				`  ${m.issue} ${JSON.stringify(m.title)} — ${m.line ? JSON.stringify(m.line) : "UNRECOVERABLE"}`,
		),
		"",
		`Conflicting signature lines (no verdict): ${r.conflicts.length}`,
		...r.conflicts.flatMap((c) => [
			`  ${c.issue}`,
			...c.lines.map((l) => `    ${JSON.stringify(l)}`),
		]),
		"",
		`Flip check: ${r.flipDue.due ? "DUE" : "not due"} — ${r.flipDue.why}`,
		`  drops to on-demand if: ${r.flipDue.bars.join("; ")}`,
	);
	if (r.notes.length > 0)
		out.push("", "Notes:", ...r.notes.map((n) => `  ${n}`));
	if (r.failures.length > 0)
		out.push("", "FAILED READS:", ...r.failures.map((f) => `  ${f}`));
	return `${out.join("\n")}\n`;
}

const parseIssueRows = (rows: unknown): IssueRow[] =>
	objectsOrThrow(rows, "issue rows", {
		number: "number",
		title: "string",
	}).map((i) => ({
		number: i.number,
		title: i.title,
		body: stringOrUndefined(i.body),
		createdAt: stringOrUndefined(i.createdAt),
		closedAt: stringOrUndefined(i.closedAt),
		labels: namedLabels(i.labels),
		comments:
			i.comments === undefined
				? undefined
				: objectsOrThrow(i.comments, `#${i.number}'s comments`).map((c) => ({
						body: String(c.body ?? ""),
					})),
	}));

const buildIssueLister =
	(reader: Reader, tracker: string, failures: string[]) =>
	(what: string, args: string[]) =>
		readOrWhy(
			`${tracker}: ${what} unread`,
			() =>
				parseIssueRows(
					reader.ghIssueListAll(what, ["--repo", tracker, ...args]),
				),
			failures,
		);

function readBugs(
	reader: Reader,
	tracker: string,
	fixMs: number,
	failures: string[],
) {
	const read = buildIssueLister(
		reader,
		tracker,
		failures,
	)("bug issues", [
		"--state",
		"all",
		"--label",
		"bug",
		"--search",
		`created:>=${iso(fixMs).replace(/\.\d{3}Z$/, "Z")}`,
		"--json",
		"number,title,body,createdAt,labels,comments",
	]);
	if (typeof read === "string" || read.length < SEARCH_CAP) return read;
	const why = `${tracker}: bug issues unread: ${read.length} created since ${iso(fixMs)} reach search's ${SEARCH_CAP}-result cap`;
	failures.push(why);
	return why;
}

function readTracker(
	reader: Reader,
	tracker: string,
	nowMs: number,
	failures: string[],
) {
	const list = buildIssueLister(reader, tracker, failures);
	return {
		closed: list("closed issues", [
			"--state",
			"closed",
			"--search",
			`closed:>=${day(nowMs - MISS_DAYS * DAY_MS)}`,
			"--json",
			"number,title,createdAt,closedAt,labels",
		]),
		owing: list("closed fault-signature issues", [
			"--state",
			"closed",
			"--label",
			SIGNATURE_LABEL,
			"--json",
			"number,title,body,closedAt,labels",
		]),
	};
}

function windowStart(
	issues: Map<string, ReturnType<typeof readFindingIssue>>,
	lists: Array<{ tracked: Tracker; candidates: IssueRow[] | string }>,
	nowMs: number,
	failures: string[],
) {
	const read: [string, { createdAt?: string | undefined }][] = [
		...[...issues].flatMap(
			([ref, i]): [string, { createdAt?: string | undefined }][] =>
				typeof i === "object" && i.state === "CLOSED" ? [[ref, i]] : [],
		),
		...lists.flatMap(({ tracked, candidates }) =>
			typeof candidates === "string"
				? []
				: candidates.map((i): [string, { createdAt?: string | undefined }] => [
						`${tracked.tracker}#${i.number}`,
						i,
					]),
		),
	];
	let min = nowMs;
	for (const [ref, i] of read) {
		const at = Date.parse(i.createdAt ?? "");
		if (Number.isNaN(at)) failures.push(`${ref} has no usable createdAt`);
		else if (at < min) min = at;
	}
	return min;
}

function readRows(root: string, rel: string, failures: string[]): Row[] {
	let log: ReturnType<typeof readJsonl>;
	try {
		log = readJsonl(path.join(root, rel));
	} catch (e) {
		failures.push(`${rel} will not read ${unreadable(e)}`);
		return [];
	}
	for (const b of log?.bad ?? [])
		failures.push(`${rel} line ${b} does not parse`);
	for (const z of log?.zeroed ?? [])
		failures.push(`${rel} line ${z} holds a record zeroed by a crash`);
	return log?.rows ?? [];
}

function backstopsOf(
	reads: Array<{
		repo: Repo;
		closed: IssueRow[] | string;
		candidates: IssueRow[] | string;
		owing: IssueRow[] | string;
	}>,
	{
		signed,
		rollout,
		nowMs,
		notes,
	}: {
		signed: Set<string>;
		rollout: Map<string, number>;
		nowMs: number;
		notes: string[];
	},
) {
	const listedMisses: Miss[] = [];
	const listedNoFault: ReturnType<typeof noFaultBugsOf> = [];
	const closedAt = new Map<string, number>();
	const missesUnread: string[] = [];
	const noFaultBugUnread: string[] = [];
	const lostLines: ReturnType<typeof lostLinesOf> = [];
	const lostLinesUnread: string[] = [];
	for (const { repo, closed, candidates, owing } of reads) {
		const since = rollout.get(repo.tracker);
		const at = { signed, tracker: repo.tracker, nowMs, since };
		if (since === undefined)
			notes.push(
				`${repo.tracker}: no signature line in either record yet, so no ticket there is a miss or a no-fault bug`,
			);
		const logUnread = typeof repo.sigRows === "string";
		if (typeof owing === "string" || logUnread)
			lostLinesUnread.push(repo.tracker);
		else lostLines.push(...lostLinesOf(owing, at));
		if (
			typeof closed === "string" ||
			typeof candidates === "string" ||
			logUnread
		) {
			missesUnread.push(repo.tracker);
			noFaultBugUnread.push(repo.tracker);
			continue;
		}
		if (typeof repo.commits === "string") {
			missesUnread.push(repo.tracker);
			noFaultBugUnread.push(repo.tracker);
			continue;
		}
		for (const i of closed)
			closedAt.set(`${repo.tracker}#${i.number}`, Date.parse(i.closedAt ?? ""));
		const misses = missesOf(candidates, { ...repo, commits: repo.commits });
		if (misses) listedMisses.push(...misses);
		else missesUnread.push(repo.tracker);
		listedNoFault.push(...noFaultBugsOf(closed, at));
	}
	const oldestFirst = (a: { issue: string }, b: { issue: string }) =>
		Number(closedAt.get(a.issue)) - Number(closedAt.get(b.issue)) ||
		(a.issue < b.issue ? -1 : 1);
	listedMisses.sort(oldestFirst);
	listedNoFault.sort(oldestFirst);
	const misses = listedMisses.slice(0, CONFIRM_CAP);
	const noFaultBug = listedNoFault.slice(
		0,
		Math.max(0, CONFIRM_CAP - listedMisses.length),
	);
	const overCap = [
		...listedMisses.slice(misses.length),
		...listedNoFault.slice(noFaultBug.length),
	].map((m) => m.issue);
	return {
		misses,
		missesUnread,
		noFaultBug,
		noFaultBugUnread,
		listed: listedMisses.length + listedNoFault.length,
		overCap,
		lostLines,
		lostLinesUnread,
	};
}

function unreadLogFindings(
	trackers: Tracker[],
	prior: Map<string, Row>,
	findings: Map<string, Finding>,
): Outcome[] {
	const unread = new Map<string, string>();
	for (const t of trackers)
		if (typeof t.sigRows === "string") unread.set(t.tracker, t.sigRows);
	return [...prior].flatMap(([ref, o]) => {
		const why = unread.get(parseQualifiedRef(ref)?.repo ?? "");
		if (
			!why ||
			findings.has(ref) ||
			o.verdict === "keep" ||
			o.verdict === "unwind"
		)
			return [];
		return [waiting({ ref, late: o.late === true, baseline: null }, why)];
	});
}

const exitOf = (failures: string[]) => (failures.length > 0 ? 1 : 0);

export function review({
	root,
	seats,
	nowMs,
	tracker,
	run,
}: {
	root: string;
	seats: string[];
	nowMs: number;
	tracker: string;
	run: GhRun;
}) {
	const reader: Reader = { run, ...buildGhReaders(run) };
	const failures: string[] = [];
	const notes: string[] = [];
	const trackers = readTrackers({ root, seats, failures, reader });
	const sigLines = joinLogs(trackers, notes);
	const weekly = readRows(root, RUN_RECORD, failures).filter(
		(l) => l.mode === "weekly",
	);
	const registry = readNeedles(root).needles;
	const { findings, signed, conflicts, rollout } = collectFindings(
		sigLines,
		weekly,
		registry,
		failures,
	);
	const { prior, extended, backlog: carriedIn } = readPrior(weekly, findings);
	const settled: Array<{ finding: string; verdict: Verdict; late: boolean }> =
		[];
	const open: Finding[] = [];
	for (const f of findings.values()) {
		const v = prior.get(f.ref)?.verdict;
		if (v === "keep" || v === "unwind")
			settled.push({ finding: f.ref, verdict: v, late: f.late });
		else open.push(f);
	}
	const issues = new Map(
		open.map((f) => [f.ref, readFindingIssue(reader, f, failures)]),
	);
	const lists = trackers.map((tracked) => {
		const issueLists = readTracker(reader, tracked.tracker, nowMs, failures);
		const { closed } = issueLists;
		const candidates =
			typeof closed === "string"
				? closed
				: missCandidates(closed, {
						signed,
						tracker: tracked.tracker,
						nowMs,
						since: rollout.get(tracked.tracker),
					});
		return { tracked, candidates, ...issueLists };
	});
	const sinceMs = windowStart(issues, lists, nowMs, failures);
	const reads = lists.map(({ tracked, ...issueLists }) => {
		const read = readMain(reader, tracked.codeRepo, sinceMs, nowMs);
		const readFiles = buildReadFiles(reader, tracked.codeRepo, failures);
		if (typeof read.commits === "string") failures.push(read.commits);
		const repo: Repo = {
			...tracked,
			...read,
			readFiles,
			readPathsKind: pathsKindFrom(readFiles),
			sourceHolds: buildSourceHolds(tracked.root),
			tipAt: buildTipAt(tracked.root),
		};
		return { repo, ...issueLists };
	});
	const repos = reads.map((r) => r.repo);
	const byTracker = new Map(repos.map((p) => [p.tracker, p]));
	const fixFrom = earliestFix(open, byTracker);
	const bugs = new Map(
		repos.map((p) => [
			p.tracker,
			fixFrom === null ? [] : readBugs(reader, p.tracker, fixFrom, failures),
		]),
	);
	const outcomes = readOutcomes(open, {
		issues,
		repos: byTracker,
		bugs,
		readRelease: buildReadRelease(reader, failures),
		nowMs,
		failures,
		extended,
		seats,
		registry,
		notes,
		trackerOfDir: new Map(
			trackers.flatMap((t) => t.dirs.map((dir) => [dir, t.tracker])),
		),
	});
	outcomes.push(...unreadLogFindings(trackers, prior, findings));
	const unwinds = rankUnwinds(outcomes, carriedIn, prior);
	const backstop = backstopsOf(reads, { signed, rollout, nowMs, notes });
	const signatures: Record<string, Signature> = {};
	for (const f of findings.values()) signatures[f.ref] = f.signature;
	const backlog = unwinds.carried.map((u) => u.finding);
	const report = {
		now: iso(nowMs),
		tracker,
		repos: repos.map((p) => ({
			tracker: p.tracker,
			codeRepo: p.codeRepo,
			root: p.root,
			main: p.main,
		})),
		outcomes,
		unwinds,
		outcomeStep: {
			...(backstop.missesUnread.length > 0
				? { misses: null, listed: null, overCap: null }
				: {
						misses: backstop.misses.length,
						listed: backstop.listed,
						overCap: backstop.overCap.length,
					}),
			backlog,
		},
		settled,
		...backstop,
		conflicts,
		flipDue: flipCheck(weekly, outcomes, backlog.length),
		signatures,
		notes: [...new Set(notes)],
		failures: [...new Set(failures)],
	};
	return { report, code: exitOf(report.failures) };
}

interface FilingBaselineAt {
	file: string;
	filedAt: number;
	root: string;
	seats: string[];
}
interface FilingBaseline {
	filedAt: string;
	window: { start: string; end: string };
	baseline: Baseline | null;
	why: string;
	notes: string[];
	failures: string[];
}

function readFilingBaseline({
	file,
	filedAt,
	root,
	seats,
}: FilingBaselineAt): FilingBaseline | { error: string } {
	const read = readDeclared(file, { root, seats });
	if ("error" in read) return read;
	const from = baselineFrom(filedAt);
	const window = {
		start: iso(from),
		end: iso(filedAt - TRIGGER_DAYS * DAY_MS),
	};
	const { signature } = read.declared;
	if (signature === null)
		return {
			filedAt: iso(filedAt),
			window,
			baseline: null,
			why: "the signature is null",
			notes: [],
			failures: [],
		};
	const failures: string[] = [];
	const notes: string[] = [];
	const sessions = indexSessions(seats, from, { failures, notes });
	const [base] = countBaselines(
		[{ sig: signature, filedAt }],
		sessions,
		read.registry,
		failures,
	);
	return {
		filedAt: iso(filedAt),
		window,
		baseline: base ?? null,
		why: base ? "counted" : "withheld: transcripts unread",
		notes: [...new Set(notes)],
		failures: [...new Set(failures)],
	};
}

export function buildBaselineText(r: FilingBaseline): string {
	const b = r.baseline;
	const out = [
		`Baseline for a finding filed ${r.filedAt}, over ${r.window.start} to ${r.window.end}: ${b ? `${b.count} hit(s) in ${b.sessions} session(s), rate ${round3(rateOf(b))}` : `none — ${r.why}`}`,
	];
	if (r.notes.length > 0)
		out.push("", "Notes:", ...r.notes.map((n) => `  ${n}`));
	if (r.failures.length > 0)
		out.push("", "FAILED READS:", ...r.failures.map((f) => `  ${f}`));
	return `${out.join("\n")}\n`;
}

export function filingBaseline(at: FilingBaselineAt) {
	const r = readFilingBaseline(at);
	return "error" in r ? r : { report: r, code: exitOf(r.failures) };
}
