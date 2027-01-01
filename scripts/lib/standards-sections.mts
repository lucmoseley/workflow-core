import path from "node:path";
import { CODE_EXTENSION, EXTENSIONLESS_FILE } from "./code-file-ext.mts";
import { tableRowCells } from "./markdown-table.mts";
import { LOCAL_REL } from "./review-standards.js";
import { isTestKind } from "./test-kind.mts";

const KINDS = ["test", "shell", "hook module", "program", "library"] as const;
type Kind = (typeof KINDS)[number];

interface RouteRow {
	readonly kind: Kind;
	readonly paths: string;
	readonly sections: readonly string[];
}

interface LocalRoute {
	readonly globs: readonly string[];
	readonly kind: Kind | "none";
}

interface LocalChange {
	readonly globs: readonly string[];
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
	(EXTENSIONLESS_FILE.test(rel) && text.startsWith("#!")) ||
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

const FENCE = /^\s*```/;
const HEADING = /^(#{2,3})\s+(.*)$/;

function splitBlocks(text: string): Block[] {
	const blocks: { level: number; heading: string; lines: string[] }[] = [
		{ level: 0, heading: "", lines: [] },
	];
	let fenced = false;
	for (const line of text.split("\n")) {
		if (FENCE.test(line)) fenced = !fenced;
		const m = fenced ? null : HEADING.exec(line);
		if (m)
			blocks.push({
				level: (m[1] ?? "").length,
				heading: (m[2] ?? "").trim(),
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
	[...cell.matchAll(RULE_TOKEN)].map((m) => m[1] ?? "");

function parseRoutes(base: string): RouteRow[] {
	const [, ...rows] = tableUnder(base, (t) => t === ROUTE_HEADING);
	if (rows.length === 0)
		throw new Error(`the base holds no "${ROUTE_HEADING}" table`);
	return rows.map(([kind = "", paths = "", sections = ""]) => {
		if (!isKind(kind))
			throw new Error(`the base routes a kind with no matcher: "${kind}"`);
		return { kind, paths, sections: rulesIn(sections) };
	});
}

const globsIn = (cell: string): string[] =>
	[...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? "");

const KIND_CELL = new RegExp(`^(${[...KINDS, "none"].join("|")})\\b`);

function parseLocalRoutes(local: string): LocalRoute[] {
	const [, ...rows] = tableUnder(local, (t) => t === "Route rows");
	return rows.map(([where = "", cell = ""]) => {
		const kind = KIND_CELL.exec(cell)?.[1] as Kind | "none" | undefined;
		if (!kind) throw new Error(`a local route row names no kind: "${cell}"`);
		const globs = globsIn(where);
		return { globs: globs.length > 0 ? globs : [where], kind };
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
		globs: globsIn(cells[where] ?? ""),
		where: cells[where] ?? "",
		rules: rulesIn(cells[rule] ?? ""),
		change: cells[change] ?? "",
	}));
}

const matchesAny = (rel: string, globs: readonly string[]): boolean =>
	globs.some((g) => rel === g || path.posix.matchesGlob(rel, g));

type Route = Kind | "unmatched" | null;

function routeFile(
	file: ChangedFile,
	routes: readonly RouteRow[],
	local: string | null,
): Route {
	const own = parseLocalRoutes(local ?? "").find((r) =>
		matchesAny(file.path, r.globs),
	);
	if (own) return own.kind === "none" ? null : own.kind;
	if (!isCode(file)) return null;
	return routes.find((r) => MATCHERS[r.kind](file))?.kind ?? "unmatched";
}

const joined = (lines: readonly string[]): string =>
	lines
		.join("\n")
		.replace(/\n+---\s*$/, "")
		.trimEnd();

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
	touching: readonly LocalChange[],
	{ kept, omitted }: Selection,
): { id: string; isWhole: boolean } {
	const id = sectionId(block.heading) ?? block.heading;
	const isWhole = isAlwaysKept(id) || bound.has(id);
	const singles = isWhole ? [] : singlesOf(id, bound);
	const only = `§${singles.join(", §")}`;
	if (isWhole) kept.push(annotated(block, touching));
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
	touching: readonly LocalChange[],
): Selection {
	const out: Selection = { kept: [], omitted: [] };
	let section = { id: "", isWhole: false };
	for (const block of splitBlocks(base)) {
		if (block.level === 0) out.kept.push(joined(block.lines));
		else if (block.level === 2)
			section = openSection(block, bound, touching, out);
		else if (section.id === "0" && OMITTED_SECTION_ZERO.includes(block.heading))
			out.omitted.push(`§0 ${block.heading}`);
		else if (section.isWhole || bound.has(sectionId(block.heading) ?? ""))
			out.kept.push(annotated(block, touching));
	}
	return out;
}

export function standardsSections(input: SectionsInput): string {
	const { base, baseShown, local, files } = input;
	const routes = parseRoutes(base);
	const routed = files.flatMap((file) => {
		const route = routeFile(file, routes, local);
		return route === null ? [] : [{ path: file.path, route }];
	});
	if (routed.length === 0)
		return `No code in this diff, so no section of the standards base binds it (\`${baseShown}\`).\n`;

	const bound = new Set(
		routed.flatMap(({ route }) =>
			route === "unmatched"
				? ["G"]
				: (routes.find((r) => r.kind === route)?.sections ?? []),
		),
	);
	const touching = parseLocalChanges(local ?? "").filter(
		(c) =>
			c.globs.length === 0 || routed.some((r) => matchesAny(r.path, c.globs)),
	);

	const { kept, omitted } = selectBlocks(base, bound, touching);

	const named = new Set(
		splitBlocks(base).map((b) => sectionId(b.heading) ?? ""),
	);
	const loose = touching.filter((c) => !c.rules.some((r) => named.has(r)));

	return `${[
		`# The sections of \`${baseShown}\` that bind this diff`,
		[
			"Each changed code path and the kind it routes to:",
			...routed.map(({ path: rel, route }) =>
				route === "unmatched"
					? `- \`${rel}\`: no row matches, so §G alone binds. Say so in a finding on it: the fix is a local route row.`
					: `- \`${rel}\`: ${route}`,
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
