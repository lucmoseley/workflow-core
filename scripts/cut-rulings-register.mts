#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { parseOrExit, usageRefusal } from "./lib/cli-args.js";
import { dataOrThrow, readJson, readText } from "./lib/file-read.js";
import { spawnJudge } from "./lib/gate-judge-mode.js";
import { ghJson } from "./lib/gh.js";
import { gitleaksRefusal } from "./lib/gitleaks-sweep.mts";
import { worktreeRoot } from "./lib/host-root.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { isObject } from "./lib/json-shape.mts";
import { readJsonl } from "./lib/jsonl.js";
import { entryAt } from "./lib/list-entry.mts";
import { requiredGroup } from "./lib/regex-group.mts";
import { readTracker } from "./lib/repo-tracker.mts";
import {
	agreement,
	asPair,
	asThread,
	asVerdict,
	batches,
	batchPrompt,
	cohenKappa,
	type EvidenceOrder,
	entryBlock,
	groupPrompt,
	JUDGE_PROMPT,
	judgePairs,
	KAPPA_FLOOR,
	type Kappa,
	PAIRS_SCHEMA,
	type Pair,
	parseVerdicts,
	promptDigest,
	quoteChecked,
	READER_PROMPT,
	READER_SCHEMA,
	RESTORE_PROMPT,
	RESTORE_SCHEMA,
	resolvePairs,
	SAMPLE_EACH,
	type Side,
	sample,
	shardEntries,
	sourceRef,
	sourceRound,
	subjectGroups,
	type Thread,
	TIE_SCHEMA,
	tiePrompt,
	VERDICT_SCHEMA,
	type Verdict,
	validationPasses,
} from "./lib/rulings-cut-judge.mts";
import {
	asReaderRow,
	asTie,
	type CallPorts,
	cloudflareSend,
	fileMeter,
	gateReadings,
	guardedCall,
	READER_MODEL,
	type ReaderRow,
	readerLabels,
	settleVerdicts,
	splitSides,
	TIE_MODEL,
	type Tie,
} from "./lib/rulings-cut-reader.mts";
import {
	applyCut,
	type CutRow,
	runScriptStage,
	seedRetired,
	withPick,
} from "./lib/rulings-cut-run.mts";
import { REGISTER_REL } from "./lib/rulings-paths.mts";
import { parseJudgeReply } from "./lib/rulings-reread.mts";
import {
	blindKey,
	bothReadersClear,
	candidatesAt,
	currentRows,
	gateBar,
	gradeRefusal,
	type KeyRow,
	pairsComplete,
	parseGrades,
	planRestore,
	readerBrief,
	readPairs,
	removedAt,
	restoreGroups,
	restoreIds,
	restoreVerdicts,
	writeRestores,
} from "./lib/rulings-restore.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

// ruling:R8353-1
const GATE_SAMPLE = 40;
// guess, #8353
const GATE_CLEAR = 30; // ruling:R8353-1
// measured 22, #8352
const PER_FILE = 22;
const SELF = scriptPath("cut-rulings-register.mts");
const USAGE = `usage:
  node ${SELF} script
  node ${SELF} retired
  node ${SELF} judge --out <verdicts.jsonl> [--cache <dir>] [--shard <i>/<n>]
  node ${SELF} read --verdicts <f>[,<f>…] --out <reader.jsonl> [--cache <dir>]
  node ${SELF} validate --verdicts <f>[,<f>…] --reader <reader.jsonl> [--load-bearing <ids.json>]
  node ${SELF} settle --verdicts <f>[,<f>…] --reader <reader.jsonl> --out <ties.jsonl> [--cache <dir>]
  node ${SELF} contradictions --verdicts <f>[,<f>…] --reader <reader.jsonl> --ties <ties.jsonl> --out <pairs.jsonl>
  node ${SELF} apply --verdicts <f>[,<f>…] --reader <reader.jsonl> --ties <ties.jsonl> [--pairs <pairs.jsonl>] [--load-bearing <ids.json>]
  node ${SELF} restore-judge --cut <sha> --out <verdicts.jsonl> [--cache <dir>] [--shard <i>/<n>]
  node ${SELF} restore-read --cut <sha> --verdicts <f> --out <dir> [--per <n>] [--cache <dir>] [--gate <grades.jsonl>]
  node ${SELF} restore-grades --key <key.jsonl> --reader <name>=<artefact>… --out <grades.jsonl> [--gate]
  node ${SELF} restore-contradictions --cut <sha> --verdicts <f> --grades <f> --out <pairs.jsonl> [--written]
  node ${SELF} restore --cut <sha> --verdicts <f> --grades <f> --pairs <pairs.jsonl> [--ceiling <n>]

Cuts this repo's rulings register to binding founder rulings.
  script          remove every delegated, superseded or reversed entry, merge exact duplicates of his own words, drop the removed schema fields, repair governed paths and rewrite tracked citations of removed ids
  retired         mark in .claude/rulings/retired.json every id the register's git history named and it no longer does, so no later mint reissues one
  judge           judge each accepted-option entry against its source round under the frozen prompt, appending verdicts
  read            send each judged entry, after gitleaks passes it, to ${READER_MODEL} in two evidence orders, within today's free neuron allocation; exit 3 when it is spent
  validate        gate judge-reader kappa over ${SAMPLE_EACH} removals and ${SAMPLE_EACH} keeps, and check the load-bearing floor
  settle          send each split to ${TIE_MODEL} for a third reading; exit 3 when it is spent
  contradictions  read the kept set grouped by key and governed file and list contradicting pairs
  apply           refuse unless validate passes, then delete the removals and overturned entries, reword trade-off entries as their point, rewrite tracked citations, and report splits, disputes and pairs owed to the founder
  restore-judge   judge each accepted-option entry the cut commit <sha> removed against its source round on the trade-off clause alone, keeping it only where the judge's quotes of both sides' stakes appear in the round, appending verdicts
  restore-read    write each judge keep's statement, source and source round, blind to its verdict, into reader files of --per entries, with key.jsonl and the readers' brief.md; --gate writes instead a seeded ${GATE_SAMPLE} of the keeps --gate's grades leave both-clear, as gate.md, gate-key.jsonl and gate-brief.md
  restore-grades  parse each reader's artefacts against the key into --grades rows; repeat --reader for a reader's other files; --gate takes one reader of gate-key.jsonl and exits 1 under ${GATE_CLEAR} clear, or that share of a smaller sample
  --grades        blind readers' grades, one {id, reader, grade} row each; a judge keep is restored only where at least two readers graded it "clear" and none graded it otherwise
  restore-contradictions  read each key and governed-file group holding a restore, with the in-force register, and list contradicting pairs; --written reads the register as restored
  restore         refuse unless every removed entry has a restore-prompt verdict and --pairs holds a finished restore-contradictions run, drop each restore a pair or an identical in-force statement rules out, stop past --ceiling, then append the rest as the point he took`;

// guess, #8176: a ten-entry batch of rounds took under two minutes in the trial run
const JUDGE_BOUND_MS = 300_000;
const MODEL = "sonnet"; // ruling:R8176-2
const SEED = 8176;
// guess, #8275: gitleaks over a 60k-character batch, generous
const SWEEP_MS = 20_000;
const BUDGET_SPENT = 3;
const METER_DIR = path.join(os.homedir(), ".cache", "workflow-core", "neurons");
const ORDERS: EvidenceOrder[] = ["statement-first", "round-first"];

const say = (fd: 1 | 2, line: string) => writeFd(fd, `${line}\n`);

function judge(
	prompt: string,
	schema: object,
): { output: unknown } | { why: string } {
	const r = spawnJudge(prompt, {
		boundMs: JUDGE_BOUND_MS,
		env: process.env,
		model: MODEL,
		schema,
	});
	if (r.error || r.status !== 0)
		return {
			why: `the judge exited ${r.status ?? r.signal ?? r.error?.message}: ${
				String(r.stderr ?? "")
					.trim()
					.split("\n")
					.at(-1) ?? ""
			}`,
		};
	const reply = parseJudgeReply(String(r.stdout));
	return "output" in reply ? { output: reply.output } : { why: reply.why };
}

function threadOf(repo: string, issue: number, cache: string | null): Thread {
	const file = cache
		? path.join(cache, `${repo.replace("/", "__")}-${issue}.json`)
		: null;
	const cached = file ? asThread(readJsonFile(file)) : null;
	if (cached) return cached;
	const issueRow = ghJson(["api", `repos/${repo}/issues/${issue}`]) as {
		body?: string;
	};
	const thread: Thread = {
		body: String(issueRow?.body ?? ""),
		comments: readIssueComments(repo, issue).map((c) => ({
			body: c.body,
			html_url: c.html_url,
		})),
	};
	if (file) {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		writeFileAtomic(file, JSON.stringify(thread));
	}
	return thread;
}

function registerRows(at: string): CutRow[] {
	return readJsonl(path.join(at, REGISTER_REL))?.rows ?? [];
}

const listFlag = (v: string | true | undefined) =>
	typeof v === "string"
		? v
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		: [];

function readVerdicts(
	files: readonly string[],
	prompt?: string,
): Map<string, Verdict> {
	const out = new Map<string, Verdict>();
	for (const f of files)
		for (const row of readJsonl(f)?.rows ?? []) {
			if (prompt && row.prompt !== promptDigest(prompt)) continue;
			const v = asVerdict(row);
			if (v) out.set(v.id, v);
		}
	return out;
}

function readReader(file: string): ReaderRow[] {
	return (readJsonl(file)?.rows ?? []).flatMap((r) => asReaderRow(r) ?? []);
}

function readTies(file: string): Map<string, Tie> {
	const out = new Map<string, Tie>();
	for (const r of readJsonl(file)?.rows ?? []) {
		const tie = asTie(r);
		if (typeof r.id === "string" && tie) out.set(r.id, tie);
	}
	return out;
}

function owner(at: string): string {
	const { tracker } = readTracker(at);
	return String(tracker ?? "").split("/")[0] ?? "";
}

function roundsFor(rows: readonly CutRow[], at: string, cache: string | null) {
	const own = owner(at);
	return rows.map((entry) => {
		const ref = sourceRef(String(entry.source), own);
		let round = "No source round could be read.";
		if (ref)
			try {
				round = sourceRound(threadOf(ref.repo, ref.issue, cache), ref);
			} catch (e) {
				round = `The source round could not be read: ${String(e)}`;
			}
		return { entry, round };
	});
}

function shardOf(flag: string | true | undefined): [number, number] {
	if (typeof flag !== "string") return [0, 1];
	const m = /^(\d+)\/([1-9]\d*)$/.exec(flag);
	const [i, n] = [Number(m?.[1]), Number(m?.[2])];
	if (!m || i >= n)
		throw new Error(`--shard takes <i>/<n> with 0 <= i < n, not ${flag}`);
	return [i, n];
}

function required(flags: Record<string, string | true>, flag: string): string {
	const v = flags[flag];
	if (typeof v !== "string") throw new Error(`${flag} <file> is required`);
	return v;
}

const cacheOf = (flags: Record<string, string | true>) =>
	typeof flags["--cache"] === "string" ? flags["--cache"] : null;

function readJsonFile(file: string): unknown {
	return dataOrThrow(readJson(file));
}

function append(file: string, row: object) {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
}

function callPorts(): CallPorts {
	return {
		sweep: (text) => gitleaksRefusal(text, SWEEP_MS),
		send: cloudflareSend(),
		meter: fileMeter(METER_DIR),
	};
}

interface Judging {
	prompt: string;
	tally: (verdicts: readonly Verdict[]) => string;
	schema: object;
	check: (
		verdicts: readonly Verdict[],
		rounds: ReadonlyMap<string, string>,
	) => readonly Verdict[];
}

function judgeInto(
	flags: Record<string, string | true>,
	accepted: readonly CutRow[],
	{ prompt, tally, schema, check }: Judging,
) {
	const at = worktreeRoot();
	const out = required(flags, "--out");
	const [shard, of] = shardOf(flags["--shard"]);
	const done = readVerdicts([out], prompt);
	const mine = shardEntries(accepted, new Set(done.keys()), shard, of);
	say(1, `Judging ${mine.length} accepted-option entr(ies).`);
	let failed = 0;
	for (const batch of batches(roundsFor(mine, at, cacheOf(flags)))) {
		const ids = batch.map((b) => String(b.entry.id));
		const reply = judge(batchPrompt(prompt, batch), schema);
		if ("why" in reply) {
			say(2, `${ids.join(", ")}: ${reply.why}`);
			failed++;
			continue;
		}
		const parsed = parseVerdicts(reply.output, ids);
		const { missing } = parsed;
		const verdicts = check(
			parsed.verdicts,
			new Map(batch.map((b) => [String(b.entry.id), b.round])),
		);
		for (const v of verdicts)
			append(out, {
				...v,
				prompt: promptDigest(prompt),
				model: MODEL,
			});
		if (missing.length > 0)
			say(2, `no verdict for ${missing.join(", ")}; rerun to retry them`);
		say(1, `${ids.length} judged: ${tally(verdicts)}`);
	}
	return failed > 0 ? 1 : 0;
}

const runJudge = (flags: Record<string, string | true>) =>
	judgeInto(
		flags,
		registerRows(worktreeRoot()).filter(
			(r) => r.wordsKind === "accepted-option",
		),
		{
			prompt: JUDGE_PROMPT,
			tally: (vs) => `${vs.filter((v) => !v.keep).length} removed`,
			schema: VERDICT_SCHEMA,
			check: (vs) => vs,
		},
	);

const runRestoreJudge = (flags: Record<string, string | true>) =>
	judgeInto(flags, removedAt(worktreeRoot(), required(flags, "--cut")), {
		prompt: RESTORE_PROMPT,
		tally: (vs) =>
			`${vs.filter((v) => v.keep).length} take a stated trade-off point, both sides quoted from the round; ${vs.filter((v) => "judgeKeep" in v && v.judgeKeep && !v.keep).length} judge keep(s) failed the quote check`,
		schema: RESTORE_SCHEMA,
		check: quoteChecked,
	});

function restoreSet(flags: Record<string, string | true>) {
	const at = worktreeRoot();
	const removed = removedAt(at, required(flags, "--cut"));
	const judged = restoreVerdicts(
		readJsonl(required(flags, "--verdicts"))?.rows ?? [],
	);
	const grades = readJsonl(required(flags, "--grades"));
	if (!grades) throw new Error(`${required(flags, "--grades")}: no such file`);
	const refusal = gradeRefusal(grades.rows);
	if (refusal) throw new Error(refusal);
	const graded = new Map<string, number>();
	for (const g of grades.rows)
		graded.set(String(g.id), (graded.get(String(g.id)) ?? 0) + 1);
	const ungraded = [...restoreIds(judged.verdicts)].filter(
		(id) => (graded.get(id) ?? 0) < 2,
	);
	if (ungraded.length > 0)
		throw new Error(
			`${ungraded.length} judge keep(s) have fewer than two reader grades (${ungraded.slice(0, 5).join(", ")}): grade them first`,
		);
	const verdicts = bothReadersClear(judged.verdicts, grades.rows);
	const { foreign } = judged;
	const unread = restoreIds(judged.verdicts).size - restoreIds(verdicts).size;
	const { rows, notes } = candidatesAt(at, removed, verdicts);
	return {
		at,
		removed,
		verdicts,
		foreign,
		rows,
		notes: [
			`${unread} judge keep(s) not graded clear by two readers; left out`,
			...notes,
		],
	};
}

function wholeFlag(
	flags: Record<string, string | true>,
	name: string,
	{ least, absent }: { least: number; absent: number },
): number {
	const flag = flags[name];
	if (flag === undefined) return absent;
	const n = Number(flag);
	if (typeof flag !== "string" || !Number.isInteger(n) || n < least)
		throw usageRefusal(
			USAGE,
			`${name} takes a whole number of at least ${least}, not ${String(flag)}`,
		);
	return n;
}

const jsonLines = (rows: readonly object[]) =>
	rows.map((r) => `${JSON.stringify(r)}\n`).join("");

interface ReadKind {
	prefix: string;
	stem: string;
	side: string;
}

const MAIN_READ: ReadKind = { prefix: "T", stem: "read", side: "" };
const GATE_READ: ReadKind = { prefix: "G", stem: "gate", side: "gate-" };

function writeReaderFiles(
	out: string,
	{ prefix, stem, side }: ReadKind,
	files: string[][],
	key: KeyRow[],
) {
	fs.mkdirSync(out, { recursive: true });
	const written = files.map((blocks, i) => {
		const file = path.join(
			out,
			files.length === 1 ? `${stem}.md` : `${stem}-${i + 1}.md`,
		);
		writeFileAtomic(file, `${blocks.join("\n\n")}\n`);
		return file;
	});
	writeFileAtomic(path.join(out, `${side}key.jsonl`), jsonLines(key));
	writeFileAtomic(path.join(out, `${side}brief.md`), readerBrief(prefix));
	return written;
}

function runRestoreRead(flags: Record<string, string | true>) {
	const at = worktreeRoot();
	const out = required(flags, "--out");
	const per = wholeFlag(flags, "--per", { least: 1, absent: PER_FILE });
	const judged = restoreVerdicts(
		readJsonl(required(flags, "--verdicts"))?.rows ?? [],
	);
	const gate = flags["--gate"];
	const isGate = typeof gate === "string";
	const kind = isGate ? GATE_READ : MAIN_READ;
	let ids = [...restoreIds(judged.verdicts)].sort();
	if (isGate) {
		const set = restoreSet({ ...flags, "--grades": gate });
		ids = sample([...restoreIds(set.verdicts)].sort(), GATE_SAMPLE, SEED);
	}
	const removed = new Map(
		removedAt(at, required(flags, "--cut")).map((r) => [String(r.id), r]),
	);
	const absent = ids.filter((id) => !removed.has(id));
	if (absent.length > 0)
		throw new Error(
			`${absent.length} judge keep(s) are not among the removals of ${required(flags, "--cut")} the register still lacks (${absent.slice(0, 5).join(", ")}): judge against the same --cut, before any restore`,
		);
	const key = blindKey(ids, kind.prefix);
	const rounds = roundsFor(
		ids.map((id) => removed.get(id) as CutRow),
		at,
		cacheOf(flags),
	);
	const blocks = rounds.map(({ entry, round }, i) =>
		entryBlock({ ...entry, id: entryAt(key, i, "key row").sid }, round),
	);
	const files = isGate
		? [blocks]
		: Array.from({ length: Math.ceil(blocks.length / per) }, (_, i) =>
				blocks.slice(i * per, (i + 1) * per),
			);
	const written = writeReaderFiles(out, kind, files, key);
	say(
		1,
		`${ids.length} entr(ies) in ${written.length} reader file(s) under ${out}; give each reader the brief and every file, and keep the key from them.`,
	);
	return 0;
}

const READER_SPEC = /^([^=]+)=(.+)$/;

function runRestoreGrades(
	flags: Record<string, string | true>,
	lists: Record<string, string[]>,
) {
	const keyFile = required(flags, "--key");
	const key = readJsonl(keyFile);
	if (!key) throw new Error(`${keyFile}: no such file`);
	const rows = key.rows.map((r) => ({ sid: String(r.sid), id: String(r.id) }));
	const artefacts = (lists["--reader"] ?? []).map((spec) => {
		const m = READER_SPEC.exec(spec);
		if (!m)
			throw usageRefusal(
				USAGE,
				`--reader takes <name>=<artefact>, not ${spec}`,
			);
		const file = requiredGroup(m, 2, READER_SPEC);
		const text = dataOrThrow(readText(file));
		if (text === null) throw new Error(`${file}: no such file`);
		return { reader: requiredGroup(m, 1, READER_SPEC), file, text };
	});
	const gate = flags["--gate"] === true;
	const grades = parseGrades(rows, artefacts, gate ? 1 : 2);
	const out = required(flags, "--out");
	writeFileAtomic(out, jsonLines(grades));
	const clear = rows.filter((k) =>
		grades.every((g) => g.id !== k.id || g.grade === "clear"),
	).length;
	say(
		1,
		`${grades.length} grade(s) for ${rows.length} entr(ies) written to ${out}; ${clear} graded clear by every reader.`,
	);
	if (!gate) return 0;
	const bar = gateBar(rows.length, GATE_CLEAR, GATE_SAMPLE);
	say(1, `Gate: ${clear} of ${rows.length} clear; it passes at ${bar}.`);
	return clear >= bar ? 0 : 1;
}

function pairGroups(
	rows: readonly CutRow[],
	groups: readonly { subject: string; ids: string[] }[],
	out: string,
	keep: (p: Pair) => boolean = () => true,
): { failed: number; found: number } {
	const byId = new Map(rows.map((r) => [String(r.id), r]));
	let failed = 0;
	let found = 0;
	for (const g of groups) {
		const group = g.ids
			.map((id) => byId.get(id))
			.filter((r): r is CutRow => !!r);
		const reply = judge(groupPrompt(group, g.subject), PAIRS_SCHEMA);
		if ("why" in reply) {
			say(2, `${g.subject}: ${reply.why}`);
			failed++;
			continue;
		}
		const output = reply.output as { pairs?: unknown };
		const pairs = (Array.isArray(output.pairs) ? output.pairs : [])
			.flatMap((p) => asPair(p) ?? [])
			.filter(keep);
		for (const p of pairs) append(out, { ...p, subject: g.subject });
		found += pairs.length;
		say(
			1,
			`${g.subject}: ${g.ids.length} entries, ${pairs.length} contradicting pair(s)`,
		);
	}
	return { failed, found };
}

function runRestoreContradictions(flags: Record<string, string | true>) {
	const { at, verdicts, rows: candidates } = restoreSet(flags);
	const current = currentRows(at);
	const held = new Set(current.map((r) => String(r.id)));
	const rows = flags["--written"]
		? current
		: [...current, ...candidates.filter((r) => !held.has(String(r.id)))];
	const focus = restoreIds(verdicts);
	const out = required(flags, "--out");
	const groups = restoreGroups(rows, focus);
	const { failed, found } = pairGroups(
		rows,
		groups,
		out,
		(p) => focus.has(p.a) || focus.has(p.b),
	);
	say(1, `${found} contradicting pair(s) with a restore.`);
	if (failed > 0) return 1;
	append(out, pairsComplete(focus, groups.length));
	return 0;
}

function runRestore(flags: Record<string, string | true>) {
	const set = restoreSet(flags);
	const pairsFile = readJsonl(required(flags, "--pairs"));
	const plan = planRestore({
		...set,
		candidates: set.rows,
		current: currentRows(set.at),
		pairs: pairsFile
			? readPairs(pairsFile.rows, restoreIds(set.verdicts))
			: null,
		ceiling: wholeFlag(flags, "--ceiling", {
			least: 0,
			absent: Number.POSITIVE_INFINITY,
		}),
	});
	for (const line of plan.lines) say(1, line);
	if (plan.refusal) say(2, plan.refusal);
	if (!plan.write) return 1;
	writeRestores(set.at, plan.write);
	return 0;
}

function judgedRows(at: string, verdicts: ReadonlyMap<string, Verdict>) {
	return registerRows(at).filter((r) => verdicts.has(String(r.id)));
}

type Item = ReturnType<typeof roundsFor>[number];

function sweptItems(
	items: readonly Item[],
	ports: CallPorts,
	note: (row: ReaderRow) => void,
): { swept: Item[]; unswept: number } {
	let unswept = 0;
	const swept = items.filter((item) => {
		const refusal = ports.sweep(entryBlock(item.entry, item.round));
		if (!refusal) return true;
		const id = String(item.entry.id);
		if (refusal === "unswept") {
			say(2, `${id}: gitleaks could not sweep it; rerun to retry it`);
			unswept++;
			return false;
		}
		note({ id, claudeOnly: `gitleaks: ${refusal}` });
		say(1, `${id}: gitleaks ${refusal}; read by Claude only`);
		return false;
	});
	return { swept, unswept };
}

async function readBatch(
	batch: readonly Item[],
	order: EvidenceOrder,
	ports: CallPorts,
	note: (row: ReaderRow) => void,
): Promise<"read" | "failed" | "spent"> {
	const ids = batch.map((b) => String(b.entry.id));
	const r = await guardedCall(
		ports,
		READER_MODEL,
		batchPrompt(READER_PROMPT, batch, order),
		READER_SCHEMA,
	);
	if (!r.sent && r.blocked === "gitleaks") {
		for (const id of ids) note({ id, claudeOnly: r.why });
		say(1, `${ids.join(", ")}: ${r.why}; read by Claude only`);
		return "read";
	}
	if (!r.sent) {
		say(2, `${ids.join(", ")} (${order}): ${r.why}`);
		return r.blocked === "budget" ? "spent" : "failed";
	}
	const { verdicts, missing } = parseVerdicts(r.output, ids);
	for (const v of verdicts)
		note({ id: v.id, order, keep: v.keep, reason: v.reason });
	if (missing.length > 0)
		say(2, `no reading for ${missing.join(", ")}; rerun to retry them`);
	say(1, `${ids.length} read (${order})`);
	return "read";
}

async function runRead(flags: Record<string, string | true>) {
	const at = worktreeRoot();
	const out = required(flags, "--out");
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const rows = readReader(out);
	const note = (row: ReaderRow) => {
		rows.push(row);
		append(out, "claudeOnly" in row ? row : { ...row, model: READER_MODEL });
	};
	const has = (id: string, order: EvidenceOrder) =>
		rows.some((r) => r.id === id && ("claudeOnly" in r || r.order === order));
	const ports = callPorts();
	say(
		1,
		`Reading under prompt ${promptDigest(READER_PROMPT)}, ${READER_MODEL}.`,
	);
	let failed = 0;
	for (const order of ORDERS) {
		const todo = judgedRows(at, verdicts).filter(
			(r) => !has(String(r.id), order),
		);
		const items = roundsFor(todo, at, cacheOf(flags));
		const { swept, unswept } = sweptItems(items, ports, note);
		failed += unswept;
		for (const batch of batches(swept)) {
			const outcome = await readBatch(batch, order, ports, note);
			if (outcome === "spent") return BUDGET_SPENT;
			if (outcome === "failed") failed++;
		}
	}
	return failed > 0 ? 1 : 0;
}

const showKappa = (k: Kappa) =>
	Number.isNaN(k.kappa)
		? `not measurable over ${k.n}`
		: `${k.kappa.toFixed(3)} (95% ${k.low.toFixed(3)} to ${k.high.toFixed(3)}, n ${k.n})`;

function measureGate(flags: Record<string, string | true>) {
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const { reader, pending } = gateReadings(
		verdicts,
		readerLabels(readReader(required(flags, "--reader"))),
	);
	if (pending.length > 0)
		throw new Error(
			`${pending.length} judged entr(ies) are not read yet: run read`,
		);
	const pool = [...verdicts.values()].filter((v) => reader.has(v.id));
	const pick = (keep: boolean) =>
		sample(
			pool.filter((v) => v.keep === keep).map((v) => v.id),
			SAMPLE_EACH,
			SEED,
		);
	const removals = pick(false);
	const keeps = pick(true);
	return {
		verdicts,
		reader,
		removals,
		keeps,
		agreed: agreement(removals, keeps, reader),
		floor: loadBearingFloor(flags["--load-bearing"], verdicts),
	};
}

function runValidate(flags: Record<string, string | true>) {
	const {
		verdicts,
		reader,
		removals,
		keeps,
		agreed: a,
		floor,
	} = measureGate(flags);
	say(
		1,
		`Removals: ${a.removals.agreed} of ${a.removals.sampled} agreed; came back as keeps: ${a.removals.cameBackKeep.join(", ") || "none"}.`,
	);
	say(
		1,
		`Keeps: ${a.keeps.agreed} of ${a.keeps.sampled} agreed; came back as removals: ${a.keeps.cameBackRemove.join(", ") || "none"}.`,
	);
	for (const [side, n] of [
		["removals", a.removals.sampled],
		["keeps", a.keeps.sampled],
	] as const)
		if (n < SAMPLE_EACH)
			say(
				1,
				`Only ${n} ${side} to sample, under the ruled ${SAMPLE_EACH}: all are counted.`,
			);
	say(
		1,
		`Kappa: ${showKappa(a.kappa)}; the gate needs the low end at ${KAPPA_FLOOR} or more.`,
	);
	for (const pick of ["recommended", "deliberate"] as const)
		say(
			1,
			`Kappa, ${pick} picks: ${showKappa(cohenKappa(judgePairs(removals, keeps, reader, (id) => verdicts.get(id)?.pick === pick)))}.`,
		);
	say(
		1,
		`Judge ${MODEL}; reader ${READER_MODEL}, a verdict counted only where both evidence orders agree.`,
	);
	for (const id of floor)
		say(2, `${id} is labelled load-bearing and the judge removed it.`);
	return validationPasses(a, floor) ? 0 : 1;
}

async function settleOne(
	{ entry, round }: Item,
	sides: readonly Side[],
	ports: CallPorts,
): Promise<(Tie & { reason: string }) | "failed" | "spent"> {
	const id = String(entry.id);
	const r = await guardedCall(
		ports,
		TIE_MODEL,
		tiePrompt(entry, round, sides),
		TIE_SCHEMA,
	);
	if (r.sent) {
		const tie = asTie(r.output);
		if (!tie) {
			say(2, `${id}: the third reading gave no decision; rerun to retry it`);
			return "failed";
		}
		const reason = isObject(r.output) ? String(r.output.reason ?? "") : "";
		return { ...tie, reason };
	}
	if (r.blocked === "gitleaks")
		return { decision: "claude-only", point: "", reason: r.why };
	say(2, `${id}: ${r.why}`);
	return r.blocked === "budget" ? "spent" : "failed";
}

async function runSettle(flags: Record<string, string | true>) {
	const at = worktreeRoot();
	const out = required(flags, "--out");
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const labels = readerLabels(readReader(required(flags, "--reader")));
	const ties = readTies(out);
	const open = new Map<string, Side[]>();
	for (const [id, v] of verdicts) {
		const sides = ties.has(id) ? null : splitSides(v, labels.get(id));
		if (sides) open.set(id, sides);
	}
	const splits = judgedRows(at, verdicts).filter((r) => open.has(String(r.id)));
	const ports = callPorts();
	say(1, `Settling ${splits.length} split(s) with ${TIE_MODEL}.`);
	let failed = 0;
	for (const item of roundsFor(splits, at, cacheOf(flags))) {
		const id = String(item.entry.id);
		const sides = open.get(id);
		if (!sides) continue;
		const outcome = await settleOne(item, sides, ports);
		if (outcome === "spent") return BUDGET_SPENT;
		if (outcome === "failed") {
			failed++;
			continue;
		}
		append(out, { id, ...outcome, model: TIE_MODEL });
		say(1, `${id}: ${outcome.decision}`);
	}
	return failed > 0 ? 1 : 0;
}

function settled(flags: Record<string, string | true>) {
	const s = settleVerdicts(
		readVerdicts(listFlag(flags["--verdicts"])),
		readerLabels(readReader(required(flags, "--reader"))),
		readTies(required(flags, "--ties")),
	);
	if (s.pending.length > 0)
		throw new Error(
			`${s.pending.length} entr(ies) are not read or settled yet (${s.pending.slice(0, 10).join(", ")}…): run read and settle`,
		);
	return s;
}

function keptRows(
	at: string,
	verdicts: ReadonlyMap<string, Verdict>,
): CutRow[] {
	return registerRows(at)
		.filter((r) => typeof r.id === "string")
		.filter(
			(r) =>
				r.wordsKind !== "accepted-option" ||
				verdicts.get(String(r.id))?.keep !== false,
		)
		.map((r) => withPick(r, verdicts));
}

function runContradictions(flags: Record<string, string | true>) {
	const rows = keptRows(worktreeRoot(), settled(flags).verdicts);
	const { failed } = pairGroups(
		rows,
		subjectGroups(rows),
		required(flags, "--out"),
	);
	return failed > 0 ? 1 : 0;
}

function loadBearingFloor(
	flag: string | true | undefined,
	verdicts: ReadonlyMap<string, Verdict>,
): string[] {
	if (typeof flag !== "string") return [];
	const ids = readJsonFile(flag);
	if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string"))
		throw new Error(`${flag} is not a JSON array of ruling ids`);
	return ids.filter((id) => verdicts.get(id)?.keep === false);
}

function runApply(flags: Record<string, string | true>) {
	const at = worktreeRoot();
	const gate = measureGate(flags);
	if (!validationPasses(gate.agreed, gate.floor)) {
		say(
			2,
			"The agreement gate fails: run validate for its figures. Nothing applied.",
		);
		return 1;
	}
	const s = settled(flags);
	const pairs =
		typeof flags["--pairs"] === "string"
			? (readJsonl(flags["--pairs"])?.rows ?? []).flatMap(
					(p) => asPair(p) ?? [],
				)
			: [];
	const kept = keptRows(at, s.verdicts);
	const resolved = resolvePairs(kept, pairs);
	const report = applyCut(at, s.verdicts, resolved);
	for (const line of report) say(1, line);
	const count = (d: Tie["decision"]) =>
		s.settled.filter((x) => x.decision === d).length;
	say(
		1,
		`Splits: ${s.splits.length}; the third reading kept ${count("keep")}, removed ${count("remove")}, could not decide ${count("undecided")}; gitleaks kept ${count("claude-only")} from it.`,
	);
	say(1, `Disputed, kept: ${s.disputed.join(", ") || "none"}.`);
	say(
		1,
		`Read by Claude only (gitleaks refused the payload): ${s.claudeOnly.join(", ") || "none"}.`,
	);
	for (const f of resolved.founder)
		say(
			1,
			`owed to the founder: ${f.later} (a recommended yes) contradicts ${f.earlier}, which binds fully — ${f.reason}`,
		);
	return 0;
}

function runRetired() {
	for (const line of seedRetired(worktreeRoot())) say(1, line);
	return 0;
}

function runScript() {
	const at = worktreeRoot();
	for (const line of runScriptStage(at)) say(1, line);
	return 0;
}

async function main(): Promise<number> {
	const read = {
		"--verdicts": "value",
		"--reader": "value",
		"--ties": "value",
	} as const;
	const args = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		commands: {
			script: { usage: USAGE, flags: {} },
			retired: { usage: USAGE, flags: {} },
			judge: {
				usage: USAGE,
				flags: { "--out": "value", "--cache": "value", "--shard": "value" },
			},
			read: {
				usage: USAGE,
				flags: {
					"--verdicts": "value",
					"--out": "value",
					"--cache": "value",
				},
			},
			validate: {
				usage: USAGE,
				flags: {
					"--verdicts": "value",
					"--reader": "value",
					"--load-bearing": "value",
				},
			},
			settle: {
				usage: USAGE,
				flags: {
					"--verdicts": "value",
					"--reader": "value",
					"--out": "value",
					"--cache": "value",
				},
			},
			contradictions: {
				usage: USAGE,
				flags: { ...read, "--out": "value" },
			},
			apply: {
				usage: USAGE,
				flags: { ...read, "--pairs": "value", "--load-bearing": "value" },
			},
			"restore-judge": {
				usage: USAGE,
				flags: {
					"--cut": "value",
					"--out": "value",
					"--cache": "value",
					"--shard": "value",
				},
			},
			"restore-read": {
				usage: USAGE,
				flags: {
					"--cut": "value",
					"--verdicts": "value",
					"--out": "value",
					"--per": "value",
					"--cache": "value",
					"--gate": "value",
				},
			},
			"restore-grades": {
				usage: USAGE,
				flags: {
					"--key": "value",
					"--reader": "list",
					"--out": "value",
					"--gate": "boolean",
				},
			},
			"restore-contradictions": {
				usage: USAGE,
				flags: {
					"--cut": "value",
					"--verdicts": "value",
					"--grades": "value",
					"--out": "value",
					"--written": "boolean",
				},
			},
			restore: {
				usage: USAGE,
				flags: {
					"--cut": "value",
					"--verdicts": "value",
					"--grades": "value",
					"--pairs": "value",
					"--ceiling": "value",
				},
			},
		},
	});
	if (args.command === "script") return runScript();
	if (args.command === "retired") return runRetired();
	if (args.command === "judge") return runJudge(args.flags);
	if (args.command === "read") return runRead(args.flags);
	if (args.command === "validate") return runValidate(args.flags);
	if (args.command === "settle") return runSettle(args.flags);
	if (args.command === "contradictions") return runContradictions(args.flags);
	if (args.command === "restore-judge") return runRestoreJudge(args.flags);
	if (args.command === "restore-read") return runRestoreRead(args.flags);
	if (args.command === "restore-grades")
		return runRestoreGrades(args.flags, args.lists);
	if (args.command === "restore-contradictions")
		return runRestoreContradictions(args.flags);
	if (args.command === "restore") return runRestore(args.flags);
	return runApply(args.flags);
}

try {
	process.exitCode = await main();
} catch (e) {
	say(2, `cut-rulings-register: ${(e as Error).message}`);
	process.exitCode = 2;
}
