#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { parseOrExit } from "./lib/cli-args.js";
import { spawnJudge } from "./lib/gate-judge-mode.js";
import { ghJson } from "./lib/gh.js";
import { gitleaksRefusal } from "./lib/gitleaks-sweep.mts";
import { hostRoot } from "./lib/host-root.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { isObject } from "./lib/json-shape.mts";
import { readJsonl } from "./lib/jsonl.js";
import { readTracker } from "./lib/repo-tracker.mts";
import {
	agreement,
	asPair,
	asThread,
	asVerdict,
	BATCH_ENTRIES,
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
	parseVerdicts,
	promptDigest,
	READER_PROMPT,
	READER_SCHEMA,
	resolvePairs,
	SAMPLE_EACH,
	sample,
	sourceRef,
	sourceRound,
	subjectGroups,
	TIE_SCHEMA,
	type Thread,
	tiePrompt,
	VERDICT_SCHEMA,
	type Verdict,
	validationPasses,
} from "./lib/rulings-cut-judge.mts";
import {
	type CallPorts,
	cloudflareSend,
	fileMeter,
	gateLabel,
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
	withPick,
} from "./lib/rulings-cut-run.mts";
import { REGISTER_REL } from "./lib/rulings-paths.mts";
import { parseJudgeReply } from "./lib/rulings-reread.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const SELF = scriptPath("cut-rulings-register.mts");
const USAGE = `usage:
  node ${SELF} script
  node ${SELF} judge --out <verdicts.jsonl> [--cache <dir>] [--shard <i>/<n>]
  node ${SELF} read --verdicts <f>[,<f>…] --out <reader.jsonl> --meter <dir> [--cache <dir>]
  node ${SELF} validate --verdicts <f>[,<f>…] --reader <reader.jsonl> [--load-bearing <ids.json>]
  node ${SELF} settle --verdicts <f>[,<f>…] --reader <reader.jsonl> --out <ties.jsonl> --meter <dir> [--cache <dir>]
  node ${SELF} contradictions --verdicts <f>[,<f>…] --reader <reader.jsonl> --ties <ties.jsonl> --out <pairs.jsonl>
  node ${SELF} apply --verdicts <f>[,<f>…] --reader <reader.jsonl> --ties <ties.jsonl> [--pairs <pairs.jsonl>]

Cuts this repo's rulings register to binding founder rulings (#8173, #8275).
  script          remove every delegated, superseded or reversed entry, merge exact duplicates of his own words, drop the removed schema fields, repair governed paths and rewrite tracked citations of removed ids
  judge           judge each accepted-option entry against its source round under the frozen prompt, appending verdicts
  read            send each judged entry, after gitleaks passes it, to ${READER_MODEL} in two evidence orders, within today's free neuron allocation; exit 3 when it is spent
  validate        gate judge-reader kappa over ${SAMPLE_EACH} removals and ${SAMPLE_EACH} keeps, and check the load-bearing floor
  settle          send each split to ${TIE_MODEL} for a third reading, within today's free allocation; exit 3 when it is spent
  contradictions  read the kept set grouped by key and governed file and list contradicting pairs
  apply           delete the removals and overturned entries, reword trade-off entries as their point, rewrite tracked citations, and report splits, disputes and pairs owed to the founder`;

// guess, #8176: a ten-entry batch of rounds took under two minutes in the trial run
const JUDGE_BOUND_MS = 300_000;
const MODEL = "sonnet"; // ruling:R8176-2
// guess, #8176
const SEED = 8176;
// guess, #8275: gitleaks over a 60k-character batch, generous
const SWEEP_MS = 20_000;
const BUDGET_SPENT = 3;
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

function readVerdicts(files: readonly string[]): Map<string, Verdict> {
	const out = new Map<string, Verdict>();
	for (const f of files)
		for (const row of readJsonl(f)?.rows ?? []) {
			const v = asVerdict(row);
			if (v) out.set(v.id, v);
		}
	return out;
}

function readReader(file: string): ReaderRow[] {
	return (readJsonl(file)?.rows ?? []).flatMap((r) =>
		typeof r.id === "string"
			? [
					{
						id: r.id,
						order: typeof r.order === "string" ? r.order : undefined,
						keep: typeof r.keep === "boolean" ? r.keep : undefined,
						reason: typeof r.reason === "string" ? r.reason : undefined,
						claudeOnly:
							typeof r.claudeOnly === "string" ? r.claudeOnly : undefined,
					},
				]
			: [],
	);
}

function readTies(file: string): Map<string, Tie> {
	const out = new Map<string, Tie>();
	for (const r of readJsonl(file)?.rows ?? [])
		if (
			typeof r.id === "string" &&
			(r.decision === "keep" ||
				r.decision === "remove" ||
				r.decision === "undecided")
		)
			out.set(r.id, r.decision);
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
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw e;
	}
}

const append = (file: string, row: object) =>
	fs.appendFileSync(file, `${JSON.stringify(row)}\n`);

function callPorts(flags: Record<string, string | true>): CallPorts {
	return {
		sweep: (text) => gitleaksRefusal(text, SWEEP_MS),
		send: cloudflareSend(),
		meter: fileMeter(required(flags, "--meter")),
	};
}

function runJudge(flags: Record<string, string | true>) {
	const at = hostRoot();
	const out = required(flags, "--out");
	const [shard, of] = shardOf(flags["--shard"]);
	const done = readVerdicts([out]);
	const todo = registerRows(at).filter(
		(r) => r.wordsKind === "accepted-option" && !done.has(String(r.id)),
	);
	const mine = todo.filter(
		(_, i) => Math.floor(i / BATCH_ENTRIES) % of === shard,
	);
	say(
		1,
		`Judging ${mine.length} accepted-option entr(ies) under prompt ${promptDigest(JUDGE_PROMPT)}, ${MODEL}.`,
	);
	let failed = 0;
	for (const batch of batches(roundsFor(mine, at, cacheOf(flags)))) {
		const ids = batch.map((b) => String(b.entry.id));
		const reply = judge(batchPrompt(JUDGE_PROMPT, batch), VERDICT_SCHEMA);
		if ("why" in reply) {
			say(2, `${ids.join(", ")}: ${reply.why}`);
			failed++;
			continue;
		}
		const { verdicts, missing } = parseVerdicts(reply.output, ids);
		for (const v of verdicts)
			append(out, {
				...v,
				prompt: promptDigest(JUDGE_PROMPT),
				model: MODEL,
			});
		if (missing.length > 0)
			say(2, `no verdict for ${missing.join(", ")}; rerun to retry them`);
		say(
			1,
			`${ids.length} judged: ${verdicts.filter((v) => !v.keep).length} removed`,
		);
	}
	return failed > 0 ? 1 : 0;
}

function judgedRows(at: string, verdicts: ReadonlyMap<string, Verdict>) {
	return registerRows(at).filter((r) => verdicts.has(String(r.id)));
}

async function runRead(flags: Record<string, string | true>) {
	const at = hostRoot();
	const out = required(flags, "--out");
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const rows = readReader(out);
	const has = (id: string, order: EvidenceOrder) =>
		rows.some((r) => r.id === id && (r.claudeOnly || r.order === order));
	const ports = callPorts(flags);
	say(
		1,
		`Reading under prompt ${promptDigest(READER_PROMPT)}, ${READER_MODEL}.`,
	);
	let failed = 0;
	for (const order of ORDERS) {
		const todo = judgedRows(at, verdicts).filter(
			(r) => !has(String(r.id), order),
		);
		const passed = [];
		for (const item of roundsFor(todo, at, cacheOf(flags))) {
			const id = String(item.entry.id);
			const refusal = ports.sweep(entryBlock(item.entry, item.round));
			if (!refusal) {
				passed.push(item);
				continue;
			}
			const row = { id, claudeOnly: `gitleaks: ${refusal}` };
			rows.push(row);
			append(out, row);
			say(1, `${id}: gitleaks ${refusal}; read by Claude only`);
		}
		for (const batch of batches(passed)) {
			const ids = batch.map((b) => String(b.entry.id));
			const r = await guardedCall(
				ports,
				READER_MODEL,
				batchPrompt(READER_PROMPT, batch, order),
				READER_SCHEMA,
			);
			if (!r.sent) {
				say(2, `${ids.join(", ")} (${order}): ${r.why}`);
				if (r.blocked === "budget") return BUDGET_SPENT;
				failed++;
				continue;
			}
			const { verdicts: read, missing } = parseVerdicts(r.output, ids);
			for (const v of read) {
				const row = {
					id: v.id,
					order,
					keep: v.keep,
					reason: v.reason,
					model: READER_MODEL,
				};
				rows.push(row);
				append(out, row);
			}
			if (missing.length > 0)
				say(2, `no reading for ${missing.join(", ")}; rerun to retry them`);
			say(1, `${ids.length} read (${order})`);
		}
	}
	return failed > 0 ? 1 : 0;
}

const showKappa = (k: Kappa) =>
	Number.isNaN(k.kappa)
		? `not measurable over ${k.n}`
		: `${k.kappa.toFixed(3)} (95% ${k.low.toFixed(3)} to ${k.high.toFixed(3)}, n ${k.n})`;

function runValidate(flags: Record<string, string | true>) {
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const labels = readerLabels(readReader(required(flags, "--reader")));
	const reader = new Map<string, boolean>();
	const pending: string[] = [];
	for (const [id, v] of verdicts) {
		const label = labels.get(id);
		const counted = gateLabel(v, label);
		if (counted !== null) reader.set(id, counted);
		else if (label?.kind !== "claude-only") pending.push(id);
	}
	if (pending.length > 0) {
		say(2, `${pending.length} judged entr(ies) are not read yet: run read.`);
		return 1;
	}
	const pool = [...verdicts.values()].filter((v) => reader.has(v.id));
	const removals = sample(
		pool.filter((v) => !v.keep).map((v) => v.id),
		SAMPLE_EACH,
		SEED,
	);
	const keeps = sample(
		pool.filter((v) => v.keep).map((v) => v.id),
		SAMPLE_EACH,
		SEED,
	);
	const a = agreement(removals, keeps, reader);
	say(
		1,
		`Removals: ${a.removals.agreed} of ${a.removals.sampled} agreed; came back as keeps: ${a.removals.cameBackKeep.join(", ") || "none"}.`,
	);
	say(
		1,
		`Keeps: ${a.keeps.agreed} of ${a.keeps.sampled} agreed; came back as removals: ${a.keeps.cameBackRemove.join(", ") || "none"}.`,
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
	const floor = loadBearingFloor(flags["--load-bearing"], verdicts);
	for (const id of floor)
		say(2, `${id} is labelled load-bearing and the judge removed it.`);
	return validationPasses(a, floor) ? 0 : 1;
}

async function runSettle(flags: Record<string, string | true>) {
	const at = hostRoot();
	const out = required(flags, "--out");
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const labels = readerLabels(readReader(required(flags, "--reader")));
	const ties = readTies(out);
	const splits = judgedRows(at, verdicts).filter((r) => {
		const id = String(r.id);
		const v = verdicts.get(id);
		return !ties.has(id) && v && splitSides(v, labels.get(id));
	});
	const ports = callPorts(flags);
	say(1, `Settling ${splits.length} split(s) with ${TIE_MODEL}.`);
	let failed = 0;
	for (const { entry, round } of roundsFor(splits, at, cacheOf(flags))) {
		const id = String(entry.id);
		const v = verdicts.get(id);
		const sides = v ? splitSides(v, labels.get(id)) : null;
		if (!sides) continue;
		const r = await guardedCall(
			ports,
			TIE_MODEL,
			tiePrompt(entry, round, sides),
			TIE_SCHEMA,
		);
		if (!r.sent && r.blocked === "budget") {
			say(2, r.why);
			return BUDGET_SPENT;
		}
		if (!r.sent && r.blocked === "failed") {
			say(2, `${id}: ${r.why}`);
			failed++;
			continue;
		}
		const output = r.sent && isObject(r.output) ? r.output : {};
		const decision =
			output.decision === "keep" || output.decision === "remove"
				? output.decision
				: "undecided";
		const reason = r.sent ? String(output.reason ?? "") : r.why;
		append(out, { id, decision, reason, model: TIE_MODEL });
		say(1, `${id}: ${decision}`);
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
	const at = hostRoot();
	const rows = keptRows(at, settled(flags).verdicts);
	const byId = new Map(rows.map((r) => [String(r.id), r]));
	const out = required(flags, "--out");
	let failed = 0;
	for (const g of subjectGroups(rows)) {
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
		const pairs = Array.isArray(output.pairs)
			? output.pairs.flatMap((p) => asPair(p) ?? [])
			: [];
		for (const p of pairs) append(out, { ...p, subject: g.subject });
		say(
			1,
			`${g.subject}: ${g.ids.length} entries, ${pairs.length} contradicting pair(s)`,
		);
	}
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
	const at = hostRoot();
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
	const count = (t: Tie) => s.settled.filter((x) => x.tie === t).length;
	say(
		1,
		`Splits: ${s.splits.length}; the third reading kept ${count("keep")}, removed ${count("remove")}, could not decide ${count("undecided")}.`,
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

function runScript() {
	const at = hostRoot();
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
			judge: {
				usage: USAGE,
				flags: { "--out": "value", "--cache": "value", "--shard": "value" },
			},
			read: {
				usage: USAGE,
				flags: {
					"--verdicts": "value",
					"--out": "value",
					"--meter": "value",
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
					"--meter": "value",
					"--cache": "value",
				},
			},
			contradictions: {
				usage: USAGE,
				flags: { ...read, "--out": "value" },
			},
			apply: {
				usage: USAGE,
				flags: { ...read, "--pairs": "value" },
			},
		},
	});
	if (args.command === "script") return runScript();
	if (args.command === "judge") return runJudge(args.flags);
	if (args.command === "read") return runRead(args.flags);
	if (args.command === "validate") return runValidate(args.flags);
	if (args.command === "settle") return runSettle(args.flags);
	if (args.command === "contradictions") return runContradictions(args.flags);
	return runApply(args.flags);
}

try {
	process.exitCode = await main();
} catch (e) {
	say(2, `cut-rulings-register: ${(e as Error).message}`);
	process.exitCode = 2;
}
