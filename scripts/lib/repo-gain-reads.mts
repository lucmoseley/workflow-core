import fs from "node:fs";
import path from "node:path";
import { caught } from "./caught.js";
import { isMachineWrittenPrompt } from "./founder-typing.js";
import { isUnder } from "./is-under.mts";
import { asObject } from "./json-shape.mts";
import { parseJsonl, readJsonl } from "./jsonl.js";
import { readSeatTranscripts, repoSlugMatcher } from "./project-dirs.js";
import type { SessionUse } from "./repo-gain.mts";
import { roundNumber } from "./round-marker.js";
import { fileSpend, readSessionFiles } from "./session-spend.js";
import { isFounderMessage } from "./tool-calls-since.js";
import type { TranscriptRecord } from "./transcript.js";
import { WORKTREES } from "./worktree-dirs.js";

const HOUR_MS = 3_600_000;
// guess, workflow-core#8622
const GAP_CAP_MS = 5 * 60_000;

export interface Span {
	fromMs: number;
	toMs: number;
}
export interface RepoRoot {
	repo: string;
	root: string;
}

function roundIn(rec: TranscriptRecord): string | null {
	const content = rec.message?.content;
	if (rec.type !== "assistant" || !Array.isArray(content)) return null;
	const headlines = content
		.filter((p) => p?.type === "text")
		.flatMap((p) => (p.text ?? "").split("\n"))
		.filter((line) => roundNumber(line) !== null);
	return headlines.length === 0 ? null : headlines.join("\n");
}

function measureActivity(
	records: Iterable<TranscriptRecord>,
	span: Span,
): Omit<SessionUse, "usd"> {
	let activeMs = 0;
	let last: number | null = null;
	const rounds = new Set<string>();
	for (const rec of records) {
		const at = Date.parse(rec.timestamp);
		if (!(at >= span.fromMs && at < span.toMs)) continue;
		if (last !== null && !isFounderMessage(rec))
			activeMs += Math.min(Math.max(at - last, 0), GAP_CAP_MS);
		last = Math.max(at, last ?? at);
		const round = roundIn(rec);
		if (round !== null) rounds.add(round);
	}
	return { hours: activeMs / HOUR_MS, rounds: rounds.size };
}

function* readRecords(
	file: string,
	note: (badLines: number) => void,
): Iterable<TranscriptRecord> {
	for (const line of fs.readFileSync(file, "utf8").split("\n")) {
		const { rows, bad } = parseJsonl(line);
		note(bad.length);
		for (const row of rows) yield row as TranscriptRecord;
	}
}

export interface UseByRepo {
	byRepo: Map<string, SessionUse>;
	total: SessionUse;
	unpriced: number;
	badLines: number;
	unread: string[];
}

export function readSessionUse(
	repos: RepoRoot[],
	span: Span,
	seats: string[],
): UseByRepo {
	const matchers = repos.map((r) => ({
		repo: r.repo,
		isRepo: repoSlugMatcher(r.root),
	}));
	const { files, unreadable } = readSeatTranscripts(seats);
	const none = (): SessionUse => ({ usd: 0, hours: 0, rounds: 0 });
	const byRepo = new Map(repos.map((r) => [r.repo, none()]));
	const total = none();
	const unread = [...unreadable];
	let unpriced = 0;
	let badLines = 0;
	const note = (n: number) => {
		badLines += n;
	};
	for (const main of files) {
		const live = readSessionFiles(main).filter((f) => {
			const stat = fs.statSync(f, { throwIfNoEntry: false });
			return stat !== undefined && stat.mtimeMs >= span.fromMs;
		});
		if (live.length === 0) continue;
		const slug = path.basename(path.dirname(main));
		const repo = matchers.find((m) => m.isRepo(slug))?.repo;
		const held = repo === undefined ? undefined : byRepo.get(repo);
		const add = (key: keyof SessionUse, n: number) => {
			total[key] += n;
			if (held !== undefined) held[key] += n;
		};
		for (const file of live) {
			const spend = fileSpend(file, {
				window: { fromMs: span.fromMs, toMs: span.toMs - 1 },
			});
			add("usd", spend.usd); // ruling:R8637-3
			unpriced += spend.unpriced;
		}
		if (!live.includes(main)) continue;
		try {
			const { hours, rounds } = measureActivity(readRecords(main, note), span);
			add("hours", hours);
			add("rounds", rounds);
		} catch (e) {
			unread.push(`${main} (${caught(e).message})`);
		}
	}
	return { byRepo, total, unpriced, badLines, unread };
}

interface Prompt {
	text: string;
	atMs: number;
	project: string;
	session: string;
}

function parsePrompt(v: unknown): Prompt | null {
	const o = asObject(v);
	return typeof o?.display === "string" &&
		typeof o.timestamp === "number" &&
		typeof o.project === "string" &&
		typeof o.sessionId === "string"
		? {
				text: o.display.trim(),
				atMs: o.timestamp,
				project: o.project,
				session: o.sessionId,
			}
		: null;
}

function findTypedPrompts(rows: unknown[]): Prompt[] {
	const prompts = new Map<string, Prompt>();
	for (const row of rows) {
		const p = parsePrompt(row);
		if (p !== null) prompts.set(`${p.session} ${p.atMs} ${p.text}`, p);
	}
	const ordered = [...prompts.values()].sort((a, b) => a.atMs - b.atMs);
	const openers = new Map<string, Prompt>();
	for (const p of ordered)
		if (!openers.has(p.session)) openers.set(p.session, p);
	const opened = Map.groupBy(openers.values(), (p) => p.text);
	return ordered.filter(
		(p) =>
			!p.text.startsWith("/") &&
			!isMachineWrittenPrompt(p.text) &&
			!(openers.get(p.session) === p && (opened.get(p.text)?.length ?? 0) > 1),
	);
}

export function readTypedPrompts(
	repos: RepoRoot[],
	span: Span,
	seats: string[],
): { byRepo: Map<string, number>; badLines: number } {
	const read = seats.flatMap((seat) => {
		const history = readJsonl(path.join(seat, "history.jsonl"));
		return history === null ? [] : [history];
	});
	const typed = findTypedPrompts(read.flatMap((h) => h.rows)).filter(
		(p) => p.atMs >= span.fromMs && p.atMs < span.toMs,
	);
	const isIn = (root: string, project: string) =>
		project === root || isUnder(project, [path.join(root, WORKTREES)]);
	return {
		byRepo: new Map(
			repos.map((r) => [
				r.repo,
				typed.filter((p) => isIn(r.root, p.project)).length,
			]),
		),
		badLines: read.reduce((n, h) => n + h.bad.length, 0),
	};
}
