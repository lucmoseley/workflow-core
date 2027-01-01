import path from "node:path";
import { CODE_EXTENSION } from "./code-file-ext.mts";
import { fencedLines } from "./markdown-fence.mts";
import { tableRowCells } from "./markdown-table.mts";
import { globMatches } from "./pathspec-glob.js";
import { parseRouteRows } from "./python-routes.js";
import { requiredGroup } from "./regex-group.mts";
import { LOCAL_REL } from "./review-standards.js";
import { isTestKind } from "./test-kind.mts";

const KINDS = ["test", "shell", "hook module", "program", "library"] as const;
type Kind = (typeof KINDS)[number];

interface RouteRow {
	readonly kind: Kind;
	readonly sections: readonly string[];
}

interface LocalChange {
	readonly where: string;
	readonly rules: readonly string[];
	readonly change: string;
}

interface Block {
	readonly level: number;
	readonly heading: string;
	readonly lines: readonly string[];
}

interface ChangedFile {
	readonly path: string;
	readonly text: string;
}

interface SectionsInput {
	readonly base: string;
	readonly baseShown: string;
	readonly local: string | null;
	readonly files: readonly ChangedFile[];
}

const ROUTE_HEADING = "Route by code kind";
const OMITTED_SECTION_ZERO = [
	"How a rule enters",
	"The citations rot",
	"A rule a tool enforces is not a standard",
];

const OTHER_CODE =
	/\.(?:ps1|vbs|bat|cmd|go|rs|rb|java|kt|swift|c|h|cc|cpp|hpp|cs|php|lua|sql|css|scss|vue|svelte|astro|pl|r|scala|ex|exs|dart|m)$/;
const SHELL_SHEBANG = /^#!.*\b(?:ba|da|k|z)?sh\b/;
const INLINE_SCRIPT = /<script(?![^>]*\ssrc\s*=)[^>]*>/i;
const HOOK_MODULE =
	/^(?:\.claude\/skills\/[^/]+\/hooks\/|hooks\/register\.ts$)/;
const PROGRAM = /^(?:\.claude\/skills\/[^/]+\/)?scripts\/.+\.(?:js|ts|mts)$/;
const LIBRARY =
	/^(?:src\/)?(?:(?:lib|app|pages)\/|(?:proxy|middleware|instrumentation)\.(?:ts|js)$)/;

const isCode = ({ path: rel, text }: ChangedFile): boolean =>
	CODE_EXTENSION.test(rel) ||
	OTHER_CODE.test(rel) ||
	rel.startsWith(".husky/") ||
	text.startsWith("#!") ||
	(rel.endsWith(".html") && INLINE_SCRIPT.test(text));

const MATCHERS: Record<Kind, (file: ChangedFile) => boolean> = {
	test: (f) => isTestKind(f.path),
	shell: (f) =>
		f.path.endsWith(".sh") ||
		f.path.startsWith(".husky/") ||
		SHELL_SHEBANG.test(f.text),
	"hook module": (f) => HOOK_MODULE.test(f.path),
	program: (f) => PROGRAM.test(f.path) || f.text.startsWith("#!"),
	library: (f) => LIBRARY.test(f.path) || f.path.endsWith(".html"),
};

const isKind = (name: string): name is Kind =>
	(KINDS as readonly string[]).includes(name);

const HEADING = /^(#{2,3}) (.*)$/;

function splitBlocks(text: string): Block[] {
	const blocks: { level: number; heading: string; lines: string[] }[] = [
		{ level: 0, heading: "", lines: [] },
	];
	const lines = text.split("\n");
	const fenced = fencedLines(lines);
	for (const [n, line] of lines.entries()) {
		const m = fenced[n] ? null : HEADING.exec(line);
		if (m)
			blocks.push({
				level: requiredGroup(m, 1, HEADING).length,
				heading: requiredGroup(m, 2, HEADING).trim(),
				lines: [line],
			});
		else blocks.at(-1)?.lines.push(line);
	}
	return blocks;
}

const SECTION = /^§([A-Z0-9]+)/;
const sectionId = (heading: string): string | null =>
	SECTION.exec(heading)?.[1] ?? null;

function tableUnder(
	text: string,
	heading: (title: string) => boolean,
): string[][] {
	const block = splitBlocks(text).find((b) => heading(b.heading));
	if (!block) return [];
	return block.lines
		.filter((l) => l.trim().startsWith("|"))
		.map((l) => tableRowCells(l))
		.filter((cells) => !cells.every((c) => /^:?-+:?$/.test(c)));
}

const RULE_TOKEN = /§([A-Z]+\d*)/g;
const rulesIn = (cell: string): string[] =>
	[...cell.matchAll(RULE_TOKEN)].map((m) => requiredGroup(m, 1, RULE_TOKEN));

function parseRoutes(base: string): RouteRow[] {
	const [, ...rows] = tableUnder(base, (t) => t === ROUTE_HEADING);
	if (rows.length === 0)
		throw new Error(`the base holds no "${ROUTE_HEADING}" table`);
	return rows.map(([kind = "", , sections = ""]) => {
		if (!isKind(kind))
			throw new Error(`the base routes a kind with no matcher: "${kind}"`);
		return { kind, sections: rulesIn(sections) };
	});
}

function parseLocalChanges(local: string): LocalChange[] {
	const [header = [], ...rows] = tableUnder(local, (t) =>
		t.startsWith("Changes"),
	);
	const column = (names: RegExp) => header.findIndex((c) => names.test(c));
	const where = column(/^(?:paths?|scope)$/i);
	const rule = column(/^(?:base rule|rule|base id)$/i);
	const change = column(/^(?:change|operation)$/i);
	return rows.map((cells) => ({
		where: cells[where] ?? "",
		rules: rulesIn(cells[rule] ?? ""),
		change: cells[change] ?? "",
	}));
}

const matchesRow = (rel: string, glob: string): boolean =>
	globMatches(glob, rel) ||
	(!glob.includes("/") && globMatches(glob, path.posix.basename(rel)));

type Route = Kind | "local" | "unmatched" | null;
type LocalRows = ReturnType<typeof parseRouteRows>["rows"];

function routeFile(
	file: ChangedFile,
	routes: readonly RouteRow[],
	localRows: LocalRows,
): Route {
	if (!isCode(file)) return null;
	const own = localRows.find((r) => matchesRow(file.path, r.glob))?.kind;
	if (own === "none") return null;
	if (MATCHERS.test(file)) return "test";
	if (own !== undefined) return isKind(own) ? own : "local";
	return routes.find((r) => MATCHERS[r.kind](file))?.kind ?? "unmatched";
}

const routeLine = (rel: string, route: Exclude<Route, null>): string => {
	if (route === "unmatched")
		return `- \`${rel}\`: no row matches, so §G alone binds. Say so in a finding on it: the fix is a local route row.`;
	if (route === "local")
		return `- \`${rel}\`: a local route row names no base kind, so §G alone binds.`;
	return `- \`${rel}\`: ${route}`;
};

const joined = (lines: readonly string[]): string => {
	const body = lines.join("\n").trimEnd();
	return body.endsWith("\n---") ? body.slice(0, -3).trimEnd() : body;
};

function localNotes(id: string, changes: readonly LocalChange[]): string[] {
	return changes
		.filter((c) => c.rules.includes(id))
		.map(
			(c) =>
				`> **Local change** (\`${LOCAL_REL}\`) for ${c.where || "the whole repo"}: ${c.change}`,
		);
}

function annotated(block: Block, changes: readonly LocalChange[]): string {
	const id = sectionId(block.heading);
	const notes = id === null ? [] : localNotes(id, changes);
	const [head = "", ...rest] = block.lines;
	return notes.length === 0
		? joined(block.lines)
		: joined([head, "", ...notes, ...rest]);
}

const SINGLE = /^\d+$/;
const singlesOf = (section: string, bound: ReadonlySet<string>): string[] =>
	[...bound].filter(
		(id) => id.startsWith(section) && SINGLE.test(id.slice(section.length)),
	);

const isAlwaysKept = (section: string): boolean =>
	section === "0" || section === "Primitives";

interface Selection {
	readonly kept: string[];
	readonly omitted: string[];
}

function openSection(
	block: Block,
	bound: ReadonlySet<string>,
	changes: readonly LocalChange[],
	{ kept, omitted }: Selection,
): { id: string; isWhole: boolean } {
	const id = sectionId(block.heading) ?? block.heading;
	const isWhole = isAlwaysKept(id) || bound.has(id);
	const singles = isWhole ? [] : singlesOf(id, bound);
	const only = `§${singles.join(", §")}`;
	if (isWhole) kept.push(annotated(block, changes));
	else if (singles.length === 0) omitted.push(block.heading);
	else {
		kept.push(`## ${block.heading} (${only} only)`);
		omitted.push(`${block.heading}, bar ${only}`);
	}
	return { id, isWhole };
}

function selectBlocks(
	base: string,
	bound: ReadonlySet<string>,
	changes: readonly LocalChange[],
): Selection {
	const out: Selection = { kept: [], omitted: [] };
	let section = { id: "", isWhole: false };
	for (const block of splitBlocks(base)) {
		if (block.level === 0) out.kept.push(joined(block.lines));
		else if (block.level === 2)
			section = openSection(block, bound, changes, out);
		else if (section.id === "0" && OMITTED_SECTION_ZERO.includes(block.heading))
			out.omitted.push(`§0 ${block.heading}`);
		else if (section.isWhole || bound.has(sectionId(block.heading) ?? ""))
			out.kept.push(annotated(block, changes));
	}
	return out;
}

export function buildStandardsSections(input: SectionsInput): string {
	const { base, baseShown, local, files } = input;
	const routes = parseRoutes(base);
	const { rows: localRows, unread } = parseRouteRows(local ?? "");
	const routed = files.flatMap((file) => {
		const route = routeFile(file, routes, localRows);
		return route === null ? [] : [{ path: file.path, route }];
	});
	if (routed.length === 0)
		return `No code in this diff, so no section of the standards base binds it (\`${baseShown}\`).\n`;

	const bound = new Set(
		routed.flatMap(({ route }) =>
			route === "unmatched" || route === "local"
				? ["G"]
				: (routes.find((r) => r.kind === route)?.sections ?? []),
		),
	);
	const changes = parseLocalChanges(local ?? "");

	const { kept, omitted } = selectBlocks(base, bound, changes);

	const named = new Set(
		splitBlocks(base).map((b) => sectionId(b.heading) ?? ""),
	);
	const loose = changes.filter((c) => !c.rules.some((r) => named.has(r)));

	return `${[
		`# The sections of \`${baseShown}\` that bind this diff`,
		[
			"Each changed code path and the kind it routes to:",
			...routed.map(({ path: rel, route }) => routeLine(rel, route)),
			...unread.map(
				(line) =>
					`- \`${LOCAL_REL}:${line}\`: a local route row that will not read, so what it routes is unknown.`,
			),
			...loose.map(
				(c) =>
					`- Local change naming no rule id, for ${c.where || "the whole repo"}: ${c.change}`,
			),
		].join("\n"),
		...kept,
		[
			`## Left out of \`${baseShown}\``,
			"",
			"Open one there when a finding turns on it. A breach a tool already refuses is a duplicate finding, and the table of those is under §0.",
			"",
			...omitted.map((h) => `- ${h}`),
		].join("\n"),
	].join("\n\n")}\n`;
}
