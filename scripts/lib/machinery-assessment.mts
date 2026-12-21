import { createRequire } from "node:module";
import type { Ctx } from "./check.js";
import { namedRepo, parseCitations } from "./cited-issues.js";
import { recordedLines } from "./commit-message.js";
import { CITATION_REPO } from "./exempt-markers.js";
import { MANIFEST_REL } from "./guard-cores.js";
import { asObject, objectsIn } from "./json-shape.mts";
import { fencedLines } from "./markdown-fence.mts";
import { type Change, git } from "./staged-sides.mts";

interface Surface {
	kind: string;
	where: string;
	distinct?: boolean;
	owns: (path: string) => boolean;
	keys: (text: string, path: string) => string[];
}
interface SurfaceFile {
	path: string;
	text: string;
}
export interface Unit {
	kind: string;
	key: string;
	where: string;
}
type IssueRead =
	| { found: true; body: string; isPr: boolean }
	| { found: false };
type ReadIssue = (n: number, repo: string) => IssueRead;
export interface TicketVerdict {
	ticket: string | null;
	faults: string[];
}

const DEFAULT_TRACKER = "{owner}/{repo}";
const HOOKS = "self-plugin/hooks/hooks.json";
const ROW_FILES = [
	"scripts/lib/precommit-gates.js",
	"scripts/lib/commit-msg-rows.js",
	"scripts/lib/prepare-commit-msg-rows.js",
	"scripts/lib/post-commit-rows.js",
	"scripts/lib/after-commit-rows.mts",
];
const FILING_FILES = [
	"scripts/file-issue.js",
	"scripts/lib/file-issue-core.js",
];
const RESOLVE_FILE = "scripts/resolve-ticket.js";
const HUSKY_FILE = /^\.husky\/[^/]+$/;

const SCRIPT_PATH =
	/\bscripts\/(?!lib\/)[\w.-]+(?:\/[\w.-]+)*\.(?:[cm]?js|mts|ts|sh|py)\b/g;
const PACKAGE_RUN = /\bnpm\s+run\s+[\w:.-]+|\bnpx\s+(?:-\S+\s+)*[\w@/.-]+/g;
const ROW_ID = /\bid:\s*["'`]([^"'`\n]+)["'`]|\brow\(\s*["'`]([^"'`\n]+)["'`]/g;
const REQUIRED_LINE = /\bhasLine\(\s*\w+\s*,\s*["'`]([^"'`\n]+)["'`]/g;
const FILING_REFUSAL = /Nothing filed\./g;

const SECTION = /^##[ \t]+Machinery assessment[ \t]*$/i;
const NEXT_HEADING = /^#{1,2}[ \t]/;
const BULLET =
	/^\s*[-*][ \t]+(?:\*\*)?([^:*\s][^:*\n]*)(?:\*\*)?:(?:\*\*)?(.*)$/;
const DATE = /\b\d{4}-\d{2}-\d{2}\b/;
const S_HIGH = /\bS-high\b/i;
const SEVERITY = /\bS-(?:high|low)\b/i;

const FIELDS = [
	{ name: "Observed faults", label: /^observed faults?$/i },
	{ name: "Overlap", label: /^overlap$/i },
	{ name: "T", label: /^T$/ },
	{ name: "c / I", label: /^c[ \t]*(?:\/|,|and)[ \t]*I$/i },
	{ name: "Verdict", label: /^verdict$/i },
	{ name: "Form", label: /^form$/i },
	{ name: "Review", label: /^review$/i },
];

const captures = (text: string, pattern: RegExp): string[] =>
	[...text.matchAll(pattern)].map((m) => m[1] ?? m[2] ?? m[0]);

const stripComments = (text: string): string =>
	text
		.split("\n")
		.filter((l) => !/^\s*(?:#|\/\/|\*)/.test(l))
		.join("\n");

function parseHookScripts(text: string): string[] {
	const out: string[] = [];
	const walk = (node: unknown): void => {
		if (Array.isArray(node)) {
			for (const n of node) walk(n);
			return;
		}
		const o = asObject(node);
		if (!o) return;
		if (typeof o.command === "string")
			out.push(...new Set(captures(o.command, SCRIPT_PATH)));
		for (const v of Object.values(o)) walk(v);
	};
	walk(JSON.parse(text));
	return out;
}

const parseCoreNames = (text: string): string[] =>
	Object.values(asObject(JSON.parse(text)) ?? {}).flatMap((rows) =>
		objectsIn(rows).flatMap((r) =>
			typeof r.name === "string" ? [r.name] : [],
		),
	);

const parseHuskySteps = (text: string): string[] => {
	const code = stripComments(text);
	return [
		...captures(code, SCRIPT_PATH),
		...captures(code, PACKAGE_RUN).map((s) => s.replace(/\s+/g, " ")),
	];
};

const SURFACES: readonly Surface[] = [
	{
		kind: "GATE-ROW",
		where: "a commit-path row in scripts/lib/*-rows or precommit-gates",
		owns: (p) => ROW_FILES.includes(p),
		keys: (text) => captures(text, ROW_ID),
	},
	{
		kind: "HOOK",
		where: `an entry in ${HOOKS} or a core in ${MANIFEST_REL}`,
		owns: (p) => p === HOOKS || p === MANIFEST_REL,
		keys: (text, p) =>
			p === HOOKS ? parseHookScripts(text) : parseCoreNames(text),
	},
	{
		kind: "HUSKY-STEP",
		where: "a step a .husky/ hook runs",
		distinct: true,
		owns: (p) => HUSKY_FILE.test(p),
		keys: parseHuskySteps,
	},
	{
		kind: "RESOLVE-LINE",
		where: `a line ${RESOLVE_FILE} requires`,
		owns: (p) => p === RESOLVE_FILE,
		keys: (text) => captures(text, REQUIRED_LINE),
	},
	{
		kind: "FILING-REFUSAL",
		where: "a refusal scripts/file-issue.js makes",
		owns: (p) => FILING_FILES.includes(p),
		keys: (text) => captures(text, FILING_REFUSAL),
	},
];

function overflow(after: string[], before: string[]): string[] {
	const left = new Map<string, number>();
	for (const k of before) left.set(k, (left.get(k) ?? 0) + 1);
	return after.filter((k) => {
		const n = left.get(k) ?? 0;
		left.set(k, n - 1);
		return n <= 0;
	});
}

function addedUnits(
	surface: Surface,
	before: SurfaceFile[],
	after: SurfaceFile[],
): Unit[] {
	const keysOf = (files: SurfaceFile[]) => {
		const keys = files.flatMap((f) => surface.keys(f.text, f.path));
		return surface.distinct ? [...new Set(keys)] : keys;
	};
	const was = keysOf(before);
	const now = keysOf(after);
	const added = overflow(now, was);
	if (added.length <= overflow(was, now).length) return [];
	return added.map((key) => ({
		kind: surface.kind,
		key,
		where: surface.where,
	}));
}

type ReadSurface = (
	owns: (path: string) => boolean,
	side: "HEAD" | "index",
) => SurfaceFile[];

export const gitSurfaceReader =
	(ctx: Ctx): ReadSurface =>
	(owns, side) =>
		(side === "HEAD"
			? git(ctx, ["ls-tree", "-r", "-z", "--name-only", "HEAD"])
			: git(ctx, ["ls-files", "-z"])
		)
			.split("\0")
			.filter((p) => p !== "" && owns(p))
			.map((path) => ({
				path,
				text: git(ctx, ["show", side === "HEAD" ? `HEAD:${path}` : `:${path}`]),
			}));

export const findAddedUnits = (
	changes: readonly Change[],
	read: ReadSurface,
): Unit[] =>
	SURFACES.flatMap((surface) =>
		changes.some(
			(c) => surface.owns(c.path) || (c.from !== null && surface.owns(c.from)),
		)
			? addedUnits(
					surface,
					read(surface.owns, "HEAD"),
					read(surface.owns, "index"),
				)
			: [],
	);

function parseSection(body: string): string[] | null {
	const lines = body.replace(/\r\n/g, "\n").split("\n");
	const fenced = fencedLines(lines);
	const start = lines.findIndex((l, i) => !fenced[i] && SECTION.test(l));
	if (start === -1) return null;
	const rest = lines.slice(start + 1);
	const end = rest.findIndex(
		(l, i) => !fenced[start + 1 + i] && NEXT_HEADING.test(l),
	);
	return end === -1 ? rest : rest.slice(0, end);
}

const parseTopBullet = (line: string): RegExpExecArray | null =>
	/^\s{2,}/.test(line) ? null : BULLET.exec(line);

function openField(
	out: Map<string, string>,
	bullet: RegExpExecArray,
): string | null {
	const field = FIELDS.find((f) => f.label.test((bullet[1] ?? "").trim()));
	if (field) out.set(field.name, (bullet[2] ?? "").trim());
	return field?.name ?? null;
}

function continueField(
	out: Map<string, string>,
	open: string | null,
	line: string,
): string | null {
	if (line.trim() === "") return null;
	if (open !== null && /^\s+\S/.test(line))
		out.set(open, `${out.get(open) ?? ""} ${line.trim()}`);
	return open;
}

function parseFields(lines: string[]): Map<string, string> {
	const out = new Map<string, string>();
	let open: string | null = null;
	for (const line of lines) {
		const bullet = parseTopBullet(line);
		open = bullet ? openField(out, bullet) : continueField(out, open, line);
	}
	return out;
}

function trackerOf(qualifier: string | null): string {
	const repo = namedRepo(qualifier) ?? qualifier;
	if (repo === null || repo === CITATION_REPO) return DEFAULT_TRACKER;
	return repo.includes("/") ? repo : `{owner}/${repo}`;
}

function findSectionFaults(lines: string[], readIssue: ReadIssue): string[] {
	const values = parseFields(lines);
	const faults = FIELDS.filter((f) => !values.get(f.name)).map(
		(f) => `no \`${f.name}:\` bullet, or an empty one`,
	);
	if (!SEVERITY.test(lines.join("\n")))
		faults.push("no severity class (S-high or S-low)");
	const review = values.get("Review") ?? "";
	if (review && !(DATE.test(review) && /success test/i.test(review)))
		faults.push(
			"the `Review:` bullet carries no YYYY-MM-DD review date and success test",
		);
	const observed = values.get("Observed faults") ?? "";
	const cited = parseCitations(observed);
	if (observed && cited.length === 0 && !S_HIGH.test(observed))
		faults.push(
			"the `Observed faults:` bullet cites no issue — an imagined fault class stands only where the unit is S-high",
		);
	for (const c of cited) {
		const read = readIssue(c.n, trackerOf(c.qualifier));
		if (!read.found || read.isPr)
			faults.push(
				`\`Observed faults:\` cites ${c.qualifier ?? ""}${c.written}, which is no issue on the tracker`,
			);
	}
	return faults;
}

export function judgeTickets(
	message: string,
	readIssue: ReadIssue,
): TicketVerdict {
	const seen = new Set<number>();
	const cited = parseCitations(recordedLines(message).join("\n")).filter(
		(c) =>
			trackerOf(c.qualifier) === DEFAULT_TRACKER &&
			!seen.has(c.n) &&
			Boolean(seen.add(c.n)),
	);
	if (cited.length === 0)
		return {
			ticket: null,
			faults: [
				"the message cites no ticket (`#<n>`) to read the assessment from",
			],
		};
	let first: TicketVerdict | null = null;
	for (const c of cited) {
		const read = readIssue(c.n, DEFAULT_TRACKER);
		if (!read.found || read.isPr) continue;
		const lines = parseSection(read.body);
		if (lines === null) continue;
		const verdict = {
			ticket: `#${c.n}`,
			faults: findSectionFaults(lines, readIssue),
		};
		if (verdict.faults.length === 0) return verdict;
		first ??= verdict;
	}
	return (
		first ?? {
			ticket: null,
			faults: [
				`no ticket the message cites (${cited.map((c) => c.written).join(", ")}) carries a \`## Machinery assessment\` section`,
			],
		}
	);
}

const require = createRequire(import.meta.url);
// workflow-core#5564
const ghLib = (): typeof import("./gh.js") => require("./gh.js");

export function readIssueGh(n: number, repo: string): IssueRead {
	const { gh, isGone, parseErrLine } = ghLib();
	let out: string;
	try {
		out = String(gh(["api", `repos/${repo}/issues/${n}`]));
	} catch (e) {
		if (isGone(e)) return { found: false };
		throw new Error(`gh could not read ${repo}#${n} — ${parseErrLine(e)}`, {
			cause: e,
		});
	}
	const issue = asObject(JSON.parse(out)) ?? {};
	return {
		found: true,
		body: typeof issue.body === "string" ? issue.body : "",
		isPr: "pull_request" in issue,
	};
}
