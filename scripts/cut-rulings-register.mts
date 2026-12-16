#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./lib/atomic-write.js";
import { parseOrExit } from "./lib/cli-args.js";
import { spawnJudge } from "./lib/gate-judge-mode.js";
import { ghJson } from "./lib/gh.js";
import { hostRoot } from "./lib/host-root.js";
import { readIssueComments } from "./lib/issue-comments.mts";
import { readJsonl } from "./lib/jsonl.js";
import { readTracker } from "./lib/repo-tracker.js";
import {
	agreement,
	asPair,
	asThread,
	asVerdict,
	BATCH_ENTRIES,
	batches,
	batchPrompt,
	groupPrompt,
	JUDGE_PROMPT,
	PAIRS_SCHEMA,
	parseVerdicts,
	promptDigest,
	READER_PROMPT,
	READER_SCHEMA,
	REMOVAL_TOLERANCE,
	resolvePairs,
	SAMPLE_EACH,
	sample,
	sourceRef,
	sourceRound,
	subjectGroups,
	type Thread,
	VERDICT_SCHEMA,
	type Verdict,
} from "./lib/rulings-cut-judge.mts";
import {
	applyCut,
	type CutRow,
	runScriptStage,
} from "./lib/rulings-cut-run.mts";
import { REGISTER_REL } from "./lib/rulings-paths.mts";
import { parseJudgeReply } from "./lib/rulings-reread.mts";
import { scriptPath } from "./lib/script-path.js";
import { writeFd } from "./lib/write-fd.js";

const SELF = scriptPath("cut-rulings-register.mts");
const USAGE = `usage:
  node ${SELF} script
  node ${SELF} judge --out <verdicts.jsonl> [--cache <dir>] [--shard <i>/<n>]
  node ${SELF} contradictions --verdicts <f>[,<f>…] --out <pairs.jsonl>
  node ${SELF} validate --verdicts <f>[,<f>…] --out <reader.jsonl> [--cache <dir>] [--load-bearing <ids.json>]
  node ${SELF} apply --verdicts <f>[,<f>…] [--pairs <pairs.jsonl>]

Cuts this repo's rulings register to binding founder rulings (#8173).
  script          remove every delegated, superseded or reversed entry, merge exact duplicates of his own words, drop the removed schema fields, repair governed paths and rewrite tracked citations of removed ids
  judge           judge each accepted-option entry against its source round under the frozen prompt, appending verdicts
  contradictions  read the kept set grouped by key and governed file and list contradicting pairs
  validate        re-judge ${SAMPLE_EACH} removals and ${SAMPLE_EACH} keeps with a fresh reader, and check the load-bearing floor
  apply           delete the removals and overturned entries, rewrite tracked citations, and print any pair owed to the founder`;

// guess, #8176: a ten-entry batch of rounds took under two minutes in the trial run
const JUDGE_BOUND_MS = 300_000;
const MODEL = "sonnet"; // ruling:R8176-2
const SEED = 8176; // guess, #8176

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

function readJsonFile(file: string): unknown {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw e;
	}
}

function runJudge(flags: Record<string, string | true>) {
	const at = hostRoot();
	const out = required(flags, "--out");
	const cache = typeof flags["--cache"] === "string" ? flags["--cache"] : null;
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
	for (const batch of batches(roundsFor(mine, at, cache))) {
		const ids = batch.map((b) => String(b.entry.id));
		const reply = judge(batchPrompt(JUDGE_PROMPT, batch), VERDICT_SCHEMA);
		if ("why" in reply) {
			say(2, `${ids.join(", ")}: ${reply.why}`);
			failed++;
			continue;
		}
		const { verdicts, missing } = parseVerdicts(reply.output, ids);
		for (const v of verdicts)
			fs.appendFileSync(
				out,
				`${JSON.stringify({ ...v, prompt: promptDigest(JUDGE_PROMPT), model: MODEL })}\n`,
			);
		if (missing.length > 0)
			say(2, `no verdict for ${missing.join(", ")}; rerun to retry them`);
		say(
			1,
			`${ids.length} judged: ${verdicts.filter((v) => !v.keep).length} removed`,
		);
	}
	return failed > 0 ? 1 : 0;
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
		.map((r) => {
			const v = verdicts.get(String(r.id));
			return r.wordsKind === "accepted-option" && r.pick === undefined && v
				? { ...r, pick: v.pick }
				: r;
		});
}

function runContradictions(flags: Record<string, string | true>) {
	const at = hostRoot();
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const rows = keptRows(at, verdicts);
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
		for (const p of pairs)
			fs.appendFileSync(
				out,
				`${JSON.stringify({ ...p, subject: g.subject })}\n`,
			);
		say(
			1,
			`${g.subject}: ${g.ids.length} entries, ${pairs.length} contradicting pair(s)`,
		);
	}
	return failed > 0 ? 1 : 0;
}

function runValidate(flags: Record<string, string | true>) {
	const at = hostRoot();
	const cache = typeof flags["--cache"] === "string" ? flags["--cache"] : null;
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const judged = [...verdicts.values()];
	const removals = sample(
		judged.filter((v) => !v.keep).map((v) => v.id),
		SAMPLE_EACH,
		SEED,
	);
	const keeps = sample(
		judged.filter((v) => v.keep).map((v) => v.id),
		SAMPLE_EACH,
		SEED,
	);
	const rows = registerRows(at);
	const picked = rows.filter((r) =>
		[...removals, ...keeps].includes(String(r.id)),
	);
	const reader = new Map<string, boolean>();
	const out = required(flags, "--out");
	for (const row of readJsonl(out)?.rows ?? [])
		reader.set(String(row.id), row.keep !== false);
	const todo = picked.filter((r) => !reader.has(String(r.id)));
	for (const batch of batches(roundsFor(todo, at, cache))) {
		const ids = batch.map((b) => String(b.entry.id));
		const reply = judge(batchPrompt(READER_PROMPT, batch), READER_SCHEMA);
		if ("why" in reply) {
			say(2, `${ids.join(", ")}: ${reply.why}`);
			continue;
		}
		for (const v of parseVerdicts(reply.output, ids).verdicts) {
			reader.set(v.id, v.keep);
			fs.appendFileSync(
				out,
				`${JSON.stringify({ id: v.id, keep: v.keep, reason: v.reason, model: MODEL })}\n`,
			);
		}
	}
	const a = agreement(removals, keeps, reader);
	say(
		1,
		`Removals: ${a.removals.agreed} of ${a.removals.sampled - a.removals.unjudged.length} judged agreed; came back as keeps: ${a.removals.cameBackKeep.join(", ") || "none"}.`,
	);
	say(
		1,
		`Keeps: ${a.keeps.agreed} of ${a.keeps.sampled - a.keeps.unjudged.length} judged agreed; came back as removals: ${a.keeps.cameBackRemove.join(", ") || "none"}.`,
	);
	const unjudged = [...a.removals.unjudged, ...a.keeps.unjudged];
	if (unjudged.length > 0)
		say(
			2,
			`The reader gave no verdict on ${unjudged.join(", ")}: run validate again.`,
		);
	say(1, `Judge and reader: both ${MODEL}, one model family.`);
	const floor = loadBearingFloor(flags["--load-bearing"], verdicts);
	for (const id of floor)
		say(2, `${id} is labelled load-bearing and the judge removed it.`);
	return a.removals.cameBackKeep.length > REMOVAL_TOLERANCE ||
		floor.length > 0 ||
		unjudged.length > 0
		? 1
		: 0;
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
	const verdicts = readVerdicts(listFlag(flags["--verdicts"]));
	const pairs =
		typeof flags["--pairs"] === "string"
			? (readJsonl(flags["--pairs"])?.rows ?? []).flatMap(
					(p) => asPair(p) ?? [],
				)
			: [];
	const kept = keptRows(at, verdicts);
	const resolved = resolvePairs(kept, pairs);
	const report = applyCut(at, verdicts, resolved);
	for (const line of report) say(1, line);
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

function main() {
	const args = parseOrExit(process.argv.slice(2), {
		usage: USAGE,
		commands: {
			script: { usage: USAGE, flags: {} },
			judge: {
				usage: USAGE,
				flags: { "--out": "value", "--cache": "value", "--shard": "value" },
			},
			contradictions: {
				usage: USAGE,
				flags: { "--verdicts": "value", "--out": "value" },
			},
			validate: {
				usage: USAGE,
				flags: {
					"--verdicts": "value",
					"--out": "value",
					"--cache": "value",
					"--load-bearing": "value",
				},
			},
			apply: {
				usage: USAGE,
				flags: { "--verdicts": "value", "--pairs": "value" },
			},
		},
	});
	if (args.command === "script") return runScript();
	if (args.command === "judge") return runJudge(args.flags);
	if (args.command === "contradictions") return runContradictions(args.flags);
	if (args.command === "validate") return runValidate(args.flags);
	return runApply(args.flags);
}

try {
	process.exitCode = main();
} catch (e) {
	say(2, `cut-rulings-register: ${(e as Error).message}`);
	process.exitCode = 2;
}
