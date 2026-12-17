import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { readSecretKeepingIgnore } from "./env-file.js";
import { isObject } from "./json-shape.mts";
import type { Side, Verdict } from "./rulings-cut-judge.mts";

export const READER_MODEL = "@cf/zai-org/glm-4.7-flash"; // ruling:R8275-1
export const TIE_MODEL = "@cf/openai/gpt-oss-120b"; // ruling:R8207-2

// Workers AI pricing page (2026-12-14): neurons per million tokens, input then output
const RATES: Record<string, { input: number; output: number }> = {
	[READER_MODEL]: { input: 5_500, output: 36_400 },
	[TIE_MODEL]: { input: 31_818, output: 68_182 },
};
// Workers AI pricing page (2026-12-14): the free allocation, reset at 00:00 UTC
export const DAILY_NEURONS = 10_000;
// guess: room for other callers on the account and for the estimate's error
const NEURON_MARGIN = 500;
// guess: a reasoning model's thinking plus a ten-entry answer
const MAX_OUTPUT_TOKENS = 6_000;
// guess: English prose and JSON run near four characters a token
const CHARS_PER_TOKEN = 3.5;
// guess, #8275: a 60k-character batch answered in under a minute in the pilot
const CALL_TIMEOUT_MS = 180_000;

const API = "https://api.cloudflare.com/client/v4/accounts";

export type Reply =
	| { ok: true; output: unknown; neurons: number }
	| { ok: false; why: string; spent: boolean };

export type Send = (
	model: string,
	prompt: string,
	schema: object,
) => Promise<Reply>;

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
			"CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN must be set (node scripts/write-secret.js <name>)",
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
				}),
				signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
			});
		} catch (e) {
			return { ok: false, why: `${model}: ${String(e)}`, spent: false };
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
				spent: false,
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
			};
		}
	};
}

export function estimateNeurons(model: string, prompt: string): number {
	const rate = RATES[model];
	if (!rate) throw new Error(`no neuron rate for ${model}`);
	const input = prompt.length / CHARS_PER_TOKEN;
	return (input * rate.input + MAX_OUTPUT_TOKENS * rate.output) / 1e6;
}

export interface Meter {
	spent(): number;
	add(neurons: number): void;
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);

export function fileMeter(
	dir: string,
	now: () => Date = () => new Date(),
): Meter {
	const file = () => path.join(dir, `neurons-${utcDay(now())}.json`);
	const read = () => {
		try {
			const v: unknown = JSON.parse(fs.readFileSync(file(), "utf8"));
			return isObject(v) && typeof v.spent === "number" ? v.spent : 0;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0;
			throw e;
		}
	};
	return {
		spent: read,
		add: (neurons) => {
			fs.mkdirSync(dir, { recursive: true });
			writeFileAtomic(file(), JSON.stringify({ spent: read() + neurons }));
		},
	};
}

export type Outcome =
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
		return { sent: false, why: `gitleaks: ${refusal}`, blocked: "gitleaks" };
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
	if (reply.spent) ports.meter.add(estimate);
	return { sent: false, why: reply.why, blocked: "failed" };
}

export interface ReaderRow {
	id: string;
	order?: string;
	keep?: boolean;
	reason?: string;
	claudeOnly?: string;
}

export type ReaderLabel =
	| { kind: "stable"; keep: boolean; reason: string }
	| { kind: "unstable"; sides: Side[] }
	| { kind: "claude-only"; why: string }
	| { kind: "pending" };

export function readerLabel(rows: readonly ReaderRow[]): ReaderLabel {
	const only = rows.find((r) => r.claudeOnly);
	if (only?.claudeOnly) return { kind: "claude-only", why: only.claudeOnly };
	const read = (order: string) =>
		rows.find((r) => r.order === order && typeof r.keep === "boolean");
	const a = read("statement-first");
	const b = read("round-first");
	if (!a || !b) return { kind: "pending" };
	const sides = [a, b].map((r) => ({
		keep: r.keep === true,
		reason: r.reason ?? "",
	}));
	return a.keep === b.keep
		? { kind: "stable", keep: a.keep === true, reason: sides[0]?.reason ?? "" }
		: { kind: "unstable", sides };
}

export function readerLabels(
	rows: readonly ReaderRow[],
): Map<string, ReaderLabel> {
	const byId = new Map<string, ReaderRow[]>();
	for (const r of rows) byId.set(r.id, [...(byId.get(r.id) ?? []), r]);
	return new Map([...byId].map(([id, rs]) => [id, readerLabel(rs)]));
}

// The label the kappa gate counts: an unstable reading counts against the judge.
export function gateLabel(
	judge: Verdict,
	label: ReaderLabel | undefined,
): boolean | null {
	if (label?.kind === "stable") return label.keep;
	if (label?.kind === "unstable") return !judge.keep;
	return null;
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

export type Tie = "keep" | "remove" | "undecided";

export interface Settled {
	verdicts: Map<string, Verdict>;
	splits: string[];
	settled: { id: string; tie: Tie }[];
	disputed: string[];
	claudeOnly: string[];
	pending: string[];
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
		out.settled.push({ id, tie });
		if (tie === "undecided") out.disputed.push(id);
		const keep = tie !== "remove";
		out.verdicts.set(id, keep === v.keep ? v : { ...v, keep, point: "" });
	}
	return out;
}
