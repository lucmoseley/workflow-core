import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { readSecretKeepingIgnore } from "./env-file.js";
import { dataOrThrow, readJson } from "./file-read.js";
import { isObject } from "./json-shape.mts";
import type { EvidenceOrder, Side, Verdict } from "./rulings-cut-judge.mts";
import { scriptPath } from "./script-path.js";

export const READER_MODEL = "@cf/zai-org/glm-4.7-flash"; // ruling:R8275-1
export const TIE_MODEL = "@cf/openai/gpt-oss-120b"; // ruling:R8207-2

// workflow-core#8275
const REQUEST: Record<string, object> = {
	[READER_MODEL]: { chat_template_kwargs: { enable_thinking: false } },
};
// https://developers.cloudflare.com/workers-ai/platform/pricing/
const RATES: Record<string, { input: number; output: number }> = {
	[READER_MODEL]: { input: 5500, output: 36_400 },
	[TIE_MODEL]: { input: 31_818, output: 68_182 },
};
const DAILY_NEURONS = 10_000;
// guess, workflow-core#8275: room for other callers on the account and the estimate's error
const NEURON_MARGIN = 500;
// guess, workflow-core#8275: the tie model's reasoning plus a ten-entry answer
const MAX_OUTPUT_TOKENS = 6000;
// guess, workflow-core#8275: English prose and JSON run near three and a half characters a token
const CHARS_PER_TOKEN = 3.5;
// guess, workflow-core#8275: a 60k-character batch answered in under a minute in the pilot
const CALL_TIMEOUT_MS = 180_000;

const API = "https://api.cloudflare.com/client/v4/accounts";

type Reply =
	| { ok: true; output: unknown; neurons: number }
	| { ok: false; why: string; spent: boolean; exhausted: boolean };

type Send = (model: string, prompt: string, schema: object) => Promise<Reply>;

const secret = (name: string, env: NodeJS.ProcessEnv) =>
	env[name]?.trim() || readSecretKeepingIgnore(name)?.trim() || null;

function contentOf(body: unknown): string | null {
	if (!isObject(body) || !isObject(body.result)) return null;
	const { result } = body;
	if (typeof result.response === "string") return result.response;
	if (isObject(result.response)) return JSON.stringify(result.response);
	const choice = Array.isArray(result.choices) ? result.choices[0] : null;
	const message = isObject(choice) ? choice.message : null;
	return isObject(message) && typeof message.content === "string"
		? message.content
		: null;
}

// https://developers.cloudflare.com/workers-ai/platform/errors/
const ALLOCATION_SPENT = 4006;

const errorCodes = (body: unknown): unknown[] =>
	isObject(body) && Array.isArray(body.errors)
		? body.errors.map((e) => (isObject(e) ? e.code : null))
		: [];

function neuronsOf(body: unknown): number | null {
	if (!isObject(body) || !isObject(body.result)) return null;
	const { usage } = body.result;
	return isObject(usage) && typeof usage.neurons === "number"
		? usage.neurons
		: null;
}

export function cloudflareSend(
	env: NodeJS.ProcessEnv = process.env,
	fetchImpl: typeof fetch = fetch,
): Send {
	const account = secret("CLOUDFLARE_ACCOUNT_ID", env);
	const token = secret("CLOUDFLARE_API_TOKEN", env);
	if (!account || !token)
		throw new Error(
			`CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set (node ${scriptPath("write-secret.js")} <name>)`,
		);
	return async (model, prompt, schema) => {
		let res: Response;
		try {
			res = await fetchImpl(`${API}/${account}/ai/run/${model}`, {
				method: "POST",
				headers: {
					Authorization: `Bearer ${token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({
					messages: [{ role: "user", content: prompt }],
					response_format: { type: "json_schema", json_schema: schema },
					max_tokens: MAX_OUTPUT_TOKENS,
					...REQUEST[model],
				}),
				signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
			});
		} catch (e) {
			return {
				ok: false,
				why: `${model}: ${String(e)}`,
				spent: true,
				exhausted: false,
			};
		}
		const body: unknown = await res.json().catch(() => null);
		if (!res.ok) {
			const errors =
				isObject(body) && Array.isArray(body.errors)
					? JSON.stringify(body.errors)
					: "";
			return {
				ok: false,
				why: `${model}: HTTP ${res.status} ${errors}`.trim(),
				spent: res.status >= 500,
				exhausted: errorCodes(body).includes(ALLOCATION_SPENT),
			};
		}
		const neurons = neuronsOf(body) ?? estimateNeurons(model, prompt);
		const text = contentOf(body);
		try {
			return { ok: true, output: JSON.parse(text ?? ""), neurons };
		} catch {
			return {
				ok: false,
				why: `${model}: the reply is not JSON: ${String(text).slice(0, 200)}`,
				spent: true,
				exhausted: false,
			};
		}
	};
}

function estimateNeurons(model: string, prompt: string): number {
	const rate = RATES[model];
	if (!rate) throw new Error(`no neuron rate for ${model}`);
	const input = prompt.length / CHARS_PER_TOKEN;
	return (input * rate.input + MAX_OUTPUT_TOKENS * rate.output) / 1e6;
}

interface Meter {
	spent: () => number;
	add: (neurons: number) => void;
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

export function fileMeter(
	dir: string,
	now: () => Date = () => new Date(),
): Meter {
	const file = () => path.join(dir, `neurons-${utcDay(now())}.json`);
	const read = () => {
		const v = dataOrThrow(readJson(file()));
		return isObject(v) && typeof v.spent === "number" ? v.spent : 0;
	};
	return {
		spent: read,
		add: (neurons) => {
			fs.mkdirSync(dir, { recursive: true });
			writeFileAtomic(file(), JSON.stringify({ spent: read() + neurons }));
		},
	};
}

type Outcome =
	| { sent: true; output: unknown }
	| { sent: false; why: string; blocked: "gitleaks" | "budget" | "failed" };

export interface CallPorts {
	sweep: (text: string) => "finding" | "unswept" | null;
	send: Send;
	meter: Meter;
}

export async function guardedCall(
	ports: CallPorts,
	model: string,
	prompt: string,
	schema: object,
): Promise<Outcome> {
	const refusal = ports.sweep(prompt); // ruling:R7738-31
	if (refusal)
		return {
			sent: false,
			why: `gitleaks: ${refusal}`,
			blocked: refusal === "finding" ? "gitleaks" : "failed",
		};
	const estimate = estimateNeurons(model, prompt);
	if (ports.meter.spent() + estimate > DAILY_NEURONS - NEURON_MARGIN)
		return {
			sent: false,
			why: `today's free allocation would be passed (${Math.round(ports.meter.spent())} of ${DAILY_NEURONS} neurons spent): resume after 00:00 UTC`,
			blocked: "budget",
		};
	const reply = await ports.send(model, prompt, schema);
	if (reply.ok) {
		ports.meter.add(reply.neurons);
		return { sent: true, output: reply.output };
	}
	if (reply.exhausted) {
		ports.meter.add(DAILY_NEURONS - ports.meter.spent());
		return {
			sent: false,
			why: `Cloudflare reports today's free allocation spent: resume after 00:00 UTC`,
			blocked: "budget",
		};
	}
	if (reply.spent) ports.meter.add(estimate);
	return { sent: false, why: reply.why, blocked: "failed" };
}

interface Reading {
	id: string;
	order: EvidenceOrder;
	keep: boolean;
	reason: string;
}

interface ClaudeOnlyRow {
	id: string;
	claudeOnly: string;
}

export type ReaderRow = Reading | ClaudeOnlyRow;

export function asReaderRow(row: unknown): ReaderRow | null {
	if (!isObject(row) || typeof row.id !== "string") return null;
	if (typeof row.claudeOnly === "string")
		return { id: row.id, claudeOnly: row.claudeOnly };
	const { order, keep, reason } = row;
	if (order !== "statement-first" && order !== "round-first") return null;
	if (typeof keep !== "boolean") return null;
	return {
		id: row.id,
		order,
		keep,
		reason: typeof reason === "string" ? reason : "",
	};
}

type ReaderLabel =
	| { kind: "stable"; keep: boolean; reason: string }
	| { kind: "unstable"; sides: Side[] }
	| { kind: "claude-only"; why: string }
	| { kind: "pending" };

function readerLabel(rows: readonly ReaderRow[]): ReaderLabel {
	const only = rows.find((r): r is ClaudeOnlyRow => "claudeOnly" in r);
	if (only) return { kind: "claude-only", why: only.claudeOnly };
	const readings = rows.filter((r): r is Reading => "order" in r);
	const a = readings.find((r) => r.order === "statement-first");
	const b = readings.find((r) => r.order === "round-first");
	if (!a || !b) return { kind: "pending" };
	return a.keep === b.keep
		? { kind: "stable", keep: a.keep, reason: a.reason }
		: {
				kind: "unstable",
				sides: [
					{ keep: a.keep, reason: a.reason },
					{ keep: b.keep, reason: b.reason },
				],
			};
}

export function readerLabels(
	rows: readonly ReaderRow[],
): Map<string, ReaderLabel> {
	const byId = new Map<string, ReaderRow[]>();
	for (const r of rows) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
	return new Map([...byId].map(([id, rs]) => [id, readerLabel(rs)]));
}

function gateLabel(
	judge: Verdict,
	label: ReaderLabel | undefined,
): boolean | null {
	if (label?.kind === "stable") return label.keep;
	if (label?.kind === "unstable") return !judge.keep;
	return null;
}

export function gateReadings(
	judge: ReadonlyMap<string, Verdict>,
	labels: ReadonlyMap<string, ReaderLabel>,
): { reader: Map<string, boolean>; pending: string[] } {
	const reader = new Map<string, boolean>();
	const pending: string[] = [];
	for (const [id, v] of judge) {
		const label = labels.get(id);
		const counted = gateLabel(v, label);
		if (counted !== null) reader.set(id, counted);
		else if (label?.kind !== "claude-only") pending.push(id);
	}
	return { reader, pending };
}

export function splitSides(
	judge: Verdict,
	label: ReaderLabel | undefined,
): Side[] | null {
	const own = { keep: judge.keep, reason: judge.reason };
	if (label?.kind === "unstable") return [own, ...label.sides];
	if (label?.kind === "stable" && label.keep !== judge.keep)
		return [own, { keep: label.keep, reason: label.reason }];
	return null;
}

export interface Tie {
	decision: "keep" | "remove" | "undecided" | "claude-only";
	point: string;
}

const isDecision = (d: unknown): d is Tie["decision"] =>
	d === "keep" || d === "remove" || d === "undecided" || d === "claude-only";

export function asTie(row: unknown): Tie | null {
	if (!isObject(row) || !isDecision(row.decision)) return null;
	const point = typeof row.point === "string" ? row.point : "";
	return { decision: row.decision, point };
}

interface Settled {
	verdicts: Map<string, Verdict>;
	splits: string[];
	settled: { id: string; decision: Tie["decision"] }[];
	disputed: string[];
	claudeOnly: string[];
	pending: string[];
}

function settledVerdict(v: Verdict, tie: Tie): Verdict {
	if (tie.decision === "claude-only") return v;
	const keep = tie.decision !== "remove";
	if (keep === v.keep) return v;
	return { ...v, keep, point: tie.decision === "keep" ? tie.point : "" };
}

export function settleVerdicts(
	judge: ReadonlyMap<string, Verdict>,
	labels: ReadonlyMap<string, ReaderLabel>,
	ties: ReadonlyMap<string, Tie>,
): Settled {
	const out: Settled = {
		verdicts: new Map(),
		splits: [],
		settled: [],
		disputed: [],
		claudeOnly: [],
		pending: [],
	};
	for (const [id, v] of judge) {
		const label = labels.get(id);
		if (!label || label.kind === "pending") {
			out.pending.push(id);
			continue;
		}
		if (label.kind === "claude-only") out.claudeOnly.push(id);
		if (!splitSides(v, label)) {
			out.verdicts.set(id, v);
			continue;
		}
		out.splits.push(id);
		const tie = ties.get(id);
		if (!tie) {
			out.pending.push(id);
			continue;
		}
		out.settled.push({ id, decision: tie.decision });
		out.verdicts.set(id, settledVerdict(v, tie));
		if (tie.decision === "undecided") out.disputed.push(id);
		if (tie.decision === "claude-only") out.claudeOnly.push(id);
	}
	return out;
}
