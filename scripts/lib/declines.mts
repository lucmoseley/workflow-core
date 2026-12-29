import fs from "node:fs";
import path from "node:path";
import { writeFileAtomic } from "./atomic-write.js";
import { isUnder } from "./is-under.mts";
import { parseJsonlRow, readJsonl } from "./jsonl.js";

export const DECLINES_REL = ".claude/declines/register.jsonl";
const DISPOSITIONS = ["declined", "left", "ticketed"];
const ROUTE = /^[a-z][a-z0-9-]*$/;
const ID = /\bD([1-9]\d*)-([1-9]\d*)\b/g;

export interface DeclineRow {
	id: string;
	ticket: number;
	paths: string[];
	route: string;
	finding: string;
	criterion: string;
	effect: string;
	disposition: string;
	reason: string;
	owner: string;
	acceptedBy: string;
	fixedBy?: string;
	reviewPoint: string;
	workaround: string;
	link: string;
	date: string;
}

export type Closing = { acceptedBy: string } | { fixedBy: string };

type TextKey = Exclude<
	keyof DeclineRow,
	"id" | "ticket" | "paths" | "date" | "acceptedBy" | "fixedBy"
>;

export const TEXT_FIELDS: {
	key: TextKey;
	flag: string;
	hint: string;
	required: boolean;
}[] = [
	{
		key: "route",
		flag: "--route",
		hint: "critic route, e.g. code-review",
		required: true,
	},
	{
		key: "finding",
		flag: "--finding",
		hint: "what fails, and where",
		required: true,
	},
	{
		key: "disposition",
		flag: "--disposition",
		hint: DISPOSITIONS.join("|"),
		required: true,
	},
	{
		key: "reason",
		flag: "--reason",
		hint: "why it was not fixed",
		required: true,
	},
	{
		key: "criterion",
		flag: "--criterion",
		hint: "rule failed",
		required: false,
	},
	{
		key: "effect",
		flag: "--effect",
		hint: "effect on the user",
		required: false,
	},
	{ key: "owner", flag: "--owner", hint: "who owns it", required: false },
	{
		key: "workaround",
		flag: "--workaround",
		hint: "how to live with it",
		required: false,
	},
	{
		key: "reviewPoint",
		flag: "--review-point",
		hint: "when it is looked at again",
		required: false,
	},
	{ key: "link", flag: "--link", hint: "url or #n", required: false },
];

const registerFile = (root: string) => path.join(root, DECLINES_REL);

export function normalisePath(p: string): string | null {
	const trimmed = String(p).trim();
	if (!trimmed || path.isAbsolute(trimmed)) return null;
	const collapsed = path.posix.normalize(trimmed);
	const norm = collapsed.endsWith("/") ? collapsed.slice(0, -1) : collapsed;
	return !norm || norm === "." || norm.split("/").includes("..") ? null : norm;
}

function pathFaults(paths: unknown): string[] {
	const list = Array.isArray(paths) ? paths : [];
	if (list.length === 0)
		return ["paths: at least one repo-relative artefact path is required"];
	return list
		.filter((p) => typeof p !== "string" || normalisePath(p) !== p)
		.map(
			(p) =>
				`paths: '${p}' is not a normalised repo-relative path inside the repo`,
		);
}

function textFaults(row: Record<string, unknown>): string[] {
	const faults = TEXT_FIELDS.flatMap(({ key, required }) => {
		const v = row[key];
		if (v !== undefined && typeof v !== "string")
			return [`${key}: must be text`];
		return required && !String(v ?? "").trim() ? [`${key}: required`] : [];
	});
	const { route, disposition } = row;
	if (typeof route === "string" && route && !ROUTE.test(route))
		faults.push(`route: '${route}' is not a lower-case kebab name`);
	if (
		typeof disposition === "string" &&
		disposition &&
		!DISPOSITIONS.includes(disposition)
	)
		faults.push(`disposition: one of ${DISPOSITIONS.join(", ")}`);
	return faults;
}

export function rowFaults(row: Record<string, unknown>): string[] {
	const ticketFault =
		Number.isInteger(row.ticket) && Number(row.ticket) >= 1
			? []
			: ["ticket: a positive issue number is required"];
	return [...ticketFault, ...pathFaults(row.paths), ...textFaults(row)];
}

const isDeclineRow = (
	row: Record<string, unknown>,
): row is Record<string, unknown> & DeclineRow =>
	typeof row.id === "string" &&
	Number.isInteger(row.ticket) &&
	Array.isArray(row.paths) &&
	row.paths.every((p) => typeof p === "string");

const CLOSING_KEYS = ["acceptedBy", "fixedBy"] as const; // ruling:R8406-1

const isFilled = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";

export const isOpen = (row: DeclineRow) =>
	!CLOSING_KEYS.some((key) => isFilled(row[key]));

function foldTwins(rows: DeclineRow[]): DeclineRow[] {
	const held = new Map<string, DeclineRow>();
	for (const row of rows) {
		const { acceptedBy, fixedBy, ...recorded } = row;
		const key = JSON.stringify(recorded);
		const twin = held.get(key) ?? { ...row };
		for (const field of CLOSING_KEYS) {
			const value = row[field];
			if (isFilled(value) && !isFilled(twin[field])) twin[field] = value;
		}
		held.set(key, twin);
	}
	return [...held.values()];
}

export function readDeclines(root: string): DeclineRow[] {
	return foldTwins(
		(readJsonl(registerFile(root))?.rows ?? []).filter(isDeclineRow),
	);
}

export function closingFaults(
	rows: readonly DeclineRow[],
	ids: readonly string[],
): string[] {
	return ids.flatMap((id) => {
		const [row, ...others] = rows.filter((r) => r.id === id);
		if (!row) return [`${id} is not a row of ${DECLINES_REL}`];
		if (others.length > 0)
			return [
				`${id} names ${others.length + 1} different rows of ${DECLINES_REL}`,
			];
		if (isOpen(row)) return [];
		return isFilled(row.acceptedBy)
			? [`${id} is accepted already, by ${row.acceptedBy}`]
			: [`${id} is fixed already, by commit ${row.fixedBy}`];
	});
}

const pathsOverlap = (a: string, b: string) =>
	isUnder(a, [b]) || isUnder(b, [a]);

export function openRowsUnder(
	rows: DeclineRow[],
	paths: string[],
): DeclineRow[] {
	const wanted = paths.flatMap((p) => normalisePath(p) ?? []);
	return rows.filter(
		(r) =>
			isOpen(r) &&
			r.paths.some((rp) => wanted.some((w) => pathsOverlap(rp, w))),
	);
}

export const citedIds = (text: string): Set<string> =>
	new Set([...String(text).matchAll(ID)].map((m) => m[0]));

function nextId(rows: DeclineRow[], ticket: number): string {
	const prefix = `D${ticket}-`;
	const top = rows
		.filter((r) => r.id.startsWith(prefix))
		.map((r) => Number(r.id.slice(prefix.length)))
		.filter(Number.isInteger)
		.reduce((a, b) => Math.max(a, b), 0);
	return `${prefix}${top + 1}`;
}

export function appendDecline(
	root: string,
	row: Omit<DeclineRow, "id">,
): DeclineRow {
	const file = registerFile(root);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const written = { id: nextId(readDeclines(root), row.ticket), ...row };
	fs.appendFileSync(file, `${JSON.stringify(written)}\n`);
	return written;
}

export function closeDeclines(
	root: string,
	closings: ReadonlyMap<string, Closing>,
): void {
	const file = registerFile(root);
	const lines = fs
		.readFileSync(file, "utf8")
		.split("\n")
		.map((line) => {
			const row = parseJsonlRow(line);
			const closing = closings.get(String(row?.id));
			return row && closing ? JSON.stringify({ ...row, ...closing }) : line;
		});
	writeFileAtomic(file, lines.join("\n"));
}
