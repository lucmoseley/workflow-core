import { parseJsonlRow } from "./jsonl.js";
import {
	aliasOf,
	buildSessionRow,
	LEVELS,
	launchSpelling,
	loadRouting,
	relaunchFlags,
	settingsEffort,
} from "./model-table.js";
import { readTranscriptLines } from "./session-transcript.js";
import { parseContentText } from "./transcript.js";

const BUILD_PROMPT = /^\s*\/(?:[\w-]+:)?implement(?:\s|$)/;
const BUILD_COMMAND =
	/<command-name>\s*\/?(?:[\w-]+:)?implement\s*<\/command-name>/;

interface Row {
	type?: unknown;
	isMeta?: unknown;
	isCompactSummary?: unknown;
	timestamp?: unknown;
	effort?: unknown;
	message?: { id?: unknown; model?: unknown; content?: unknown };
}

interface BuildStart {
	alias: string;
	model: string;
	effort: string;
	messageId: string;
	startedAt: number;
	compacted: boolean;
}

const buildModelArgs = (alias: string, effort: string): string[] => [
	"--model",
	launchSpelling(alias),
	"--effort",
	effort,
];

export function routedBuildArgs(
	prompt: string,
	burn: boolean,
	copyDraft: boolean,
): string[] {
	if (copyDraft || !BUILD_PROMPT.test(prompt)) return []; // ruling:R8723-1 ruling:R8723-2
	const row = buildSessionRow(burn);
	return row ? buildModelArgs(row.to, row.effort) : [];
}

const promptOf = (row: Row): string =>
	row.type === "user" && row.isMeta !== true
		? parseContentText(row.message?.content).trim()
		: "";

const isBuild = (text: string): boolean =>
	BUILD_COMMAND.test(text) || BUILD_PROMPT.test(text);

function parseStart(
	{ type, effort, message }: Row,
	head: { startedAt: number; compacted: boolean },
): BuildStart | null {
	const model = message?.model;
	if (type !== "assistant" || typeof model !== "string") return null;
	const alias = aliasOf(model);
	if (!alias) return null;
	const level = String(effort);
	return {
		alias,
		model,
		effort: LEVELS.includes(level) ? level : "",
		messageId: String(message?.id),
		...head,
	};
}

export function readBuildStart(file: string): BuildStart | null {
	let head: { startedAt: number; compacted: boolean } | null = null;
	for (const line of readTranscriptLines(file)) {
		const row = parseJsonlRow(line) as Row | null | undefined;
		if (!row) continue;
		if (head !== null) {
			const start = parseStart(row, head);
			if (start) return start;
			continue;
		}
		const prompt = promptOf(row);
		if (prompt === "") continue;
		const compacted = row.isCompactSummary === true; // ruling:R8662-1
		if (!compacted && !isBuild(prompt)) return null;
		head = { startedAt: Date.parse(String(row.timestamp)), compacted };
	}
	return null;
}

export function readBuildArgs(file: string): string[] {
	const start = readBuildStart(file);
	if (!start || start.alias === loadRouting().session) return [];
	const { alias, effort } = start;
	return relaunchFlags(
		buildModelArgs(alias, effort || settingsEffort(false, alias)),
	);
}
