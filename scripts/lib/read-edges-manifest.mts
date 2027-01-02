import path from "node:path";
import { byCodeUnit } from "./by-code-unit.js";
import type {
	Lists,
	Parse,
	ParseStores,
	ReadLedger,
	TrackedPaths,
} from "./derive-ledger.mts";
import {
	type ListFilter,
	newLedger,
	TracedPaths,
	traced,
	tracedParse,
	tracedRead,
} from "./derive-ledger.mts";
import { DISPATCH_ENTRY, MANIFEST_REL, modulePath } from "./guard-cores.js";
import { parseEdges } from "./guard-reach.js";
import { isUnder } from "./is-under.mts";
import { asObject, objectsIn } from "./json-shape.mts";
import { entryAt } from "./list-entry.mts";
import { oncePer } from "./once.mts";
import { programLibs } from "./program-libs.js";
import { pythonUnseenSites } from "./python-test-reads.js";
import { escapeRe, requiredGroup } from "./regex-group.mts";
import { blankComments } from "./strip-comments.js";
import {
	isJsTestFile,
	JS_EXT_SUFFIXES,
	JS_TEST_FILE,
	PY_TEST_FILE,
} from "./test-kind.mts";
import type { HelperSite, Site, StepKind } from "./test-read-edges.js";
import {
	buildSteps,
	directImports,
	edgesFor,
	helperSites,
	isFullSweepOnly,
	isScript,
	isTestSupport,
	PROGRAM_LIBS_HOME,
	resolveDirPath,
	ruleEdgesFor,
	unseenSitesFor,
} from "./test-read-edges.js";

type LaunchKind = "launches" | "names";

export interface ParseCache {
	steps: ParseStores<StepKind>;
	launches: ParseStores<LaunchKind>;
}

type Sites = (Site | HelperSite)[];

interface Manifest {
	edges: Record<string, string[]>;
	anchored: number;
	tests: number;
	warnings: string[];
	unseen: Record<string, Sites>;
	parsed: string[];
	files: number;
}

const GLOB_CHARS: Record<string, string> = { "*": ".*", "?": "." };

/**
 * Git's pathspec without magic: a glob's `*` crosses `/`, and a plain spec
 * matches itself or anything under it. https://git-scm.com/docs/gitglossary
 */
function pathspecMatcher(spec: string): (p: string) => boolean {
	const s = spec.replace(/^\.\//, "").replace(/\/$/, "");
	if (!/[*?]/.test(s)) return (p) => isUnder(p, [s]);
	const glob = s
		.split("")
		.map((c) => GLOB_CHARS[c] ?? escapeRe(c))
		.join("");
	const re = new RegExp(`^${glob}(?:/|$)`);
	return (p) => re.test(p);
}

const EXCLUDE = /^:(?:!|\^|\(exclude\))/;

function listingMatcher(
	specs: readonly string[],
	dir: string,
): (p: string) => boolean {
	const under = (s: string) =>
		dir ? resolveDirPath(dir.split("/"), s) : s.replace(/^\.\//, "");
	const matchers = (exclude: boolean) =>
		specs
			.filter((s) => EXCLUDE.test(s) === exclude)
			.flatMap((s) => {
				const spec = under(s.replace(EXCLUDE, ""));
				return spec === null ? [] : [pathspecMatcher(spec)];
			});
	const included = matchers(false);
	const excluded = matchers(true);
	return (p) => included.some((t) => t(p)) && !excluded.some((t) => t(p));
}

export const filterOf: ListFilter = (spec) => {
	if ("prefix" in spec) return (p) => p.startsWith(spec.prefix);
	if ("under" in spec) return (p) => isUnder(p, [spec.under]);
	return listingMatcher(spec.specs, spec.dir);
};

const OWN_MODULE_SUFFIXES = [...JS_EXT_SUFFIXES, ".sh"];

function ownModules(test: string, tracked: TrackedPaths): string[] {
	const stem = test.replace(JS_TEST_FILE, "");
	return OWN_MODULE_SUFFIXES.map((e) => stem + e).filter((p) => tracked.has(p));
}

const DISPATCHERS = [
	DISPATCH_ENTRY,
	"scripts/lib/guard-core-testkit.ts",
	"scripts/lib/pretool-guard-testkit.ts",
];

const QUOTED_NAME = /["'`]([a-z0-9][a-z0-9-]*)["'`]/g;

function readCoresByName(
	tracked: TrackedPaths,
	read: (p: string) => string,
): Map<string, string> {
	const out = new Map<string, string>();
	if (!tracked.has(MANIFEST_REL)) return out;
	const manifest: unknown = JSON.parse(read(MANIFEST_REL));
	const rows = Object.values(asObject(manifest) ?? {}).flatMap(objectsIn);
	for (const { name, core } of rows) {
		if (typeof name !== "string" || typeof core !== "string") continue;
		const p = modulePath(core);
		if (tracked.has(p)) out.set(name, p);
	}
	return out;
}

function buildCoreEdges(
	tracked: TrackedPaths,
	read: (p: string) => string,
	ledger: ReadLedger,
	parse: Parse<LaunchKind>,
): (source: string, found: Set<string>, imports: string[]) => string[] {
	const cores = traced(ledger, () => readCoresByName(tracked, read));
	if (tracked.has(MANIFEST_REL)) cores(MANIFEST_REL);
	const named = (source: string, reached: Set<string>): string[] => {
		if (!DISPATCHERS.some((d) => reached.has(d))) return [];
		const byName = cores(MANIFEST_REL);
		return [...source.matchAll(QUOTED_NAME)].flatMap((m) => {
			const p = byName.get(requiredGroup(m, 1, QUOTED_NAME));
			return p ? [p] : [];
		});
	};
	const helperNames = parse("names", (h) => {
		const code = blankComments(read(h));
		const imports = directImports(code, h, tracked);
		return [named(code, new Set([...edgesFor(code, tracked, h), ...imports]))];
	});
	return (source, found, imports) => {
		if (!tracked.has(MANIFEST_REL)) return [];
		const out = new Set(named(source, new Set([...found, ...imports])));
		for (const h of imports)
			if (isTestSupport(h) && !DISPATCHERS.includes(h))
				for (const p of helperNames(h).flat()) out.add(p);
		return [...out];
	};
}

function helpersOf(
	t: string,
	imports: string[],
	importsOf: (p: string) => string[],
): string[] {
	const seen = new Set([t]);
	const queue = [...imports];
	for (let h = queue.pop(); h !== undefined; h = queue.pop()) {
		if (seen.has(h)) continue;
		seen.add(h);
		queue.push(...importsOf(h));
	}
	seen.delete(t);
	return [...seen].sort();
}

const PROGRAM_DIR = path.posix.dirname(PROGRAM_LIBS_HOME);

type LibsOf = (program: string) => string[] | null;

function buildLibsResolver(
	tracked: TrackedPaths,
	requiresOf: (p: string) => string[],
): LibsOf {
	const dir = {
		requires: (rel: string) => requiresOf(`${PROGRAM_DIR}/${rel}`),
		exists: (rel: string) => tracked.has(`${PROGRAM_DIR}/${rel}`),
	};
	return (program) => (dir.exists(program) ? programLibs(program, dir) : null);
}

// workflow-core#5855
function programLibReads(
	calls: Lists,
	libsOf: LibsOf,
): { reads: string[]; warnings: string[] } {
	const reads = new Set<string>();
	const warnings = [];
	for (const [at, ...programs] of calls) {
		if (programs.length === 0)
			warnings.push(
				`${at} no program the selector can trace, so its libs never select this test`,
			);
		for (const program of programs) {
			const libs = libsOf(program);
			if (libs === null)
				warnings.push(`${at} ${PROGRAM_DIR}/${program}, no tracked file`);
			for (const lib of libs ?? []) reads.add(`${PROGRAM_DIR}/lib/${lib}`);
		}
	}
	return { reads: [...reads].sort(), warnings };
}

const PATCH_TARGET = /^(?:---|\+\+\+) [ab]\/([^\t\n]+)/gm;

const readPatchTargets = (
	reads: Set<string>,
	tracked: TrackedPaths,
	read: (p: string) => string,
): string[] =>
	[...reads]
		.filter((p) => p.endsWith(".patch"))
		.flatMap((p) => [...read(p).matchAll(PATCH_TARGET)])
		.map((m) => requiredGroup(m, 1, PATCH_TARGET))
		.filter((p) => tracked.has(p));

interface PathNode {
	path: string;
	isScript: boolean;
	loads: PathNode[];
	reads: PathNode[];
	isExpanded: boolean;
	walk: number;
	depth: number;
	readers: string[];
}

interface Walk {
	test: string;
	id: number;
	depth: number;
}

function markMet(node: PathNode, { id }: Walk): boolean {
	if (node.walk === id) return false;
	node.walk = id;
	return true;
}

function markReached(node: PathNode, walk: Walk): boolean {
	if (!markMet(node, walk)) return false;
	if (walk.depth < node.depth) {
		node.depth = walk.depth;
		node.readers = [];
	}
	if (walk.depth === node.depth) node.readers.push(walk.test);
	return true;
}

function buildNearestReaders(
	loadsOf: (p: string) => string[],
	readsOf: (p: string) => string[],
): {
	walk: (test: string, reads: Set<string>) => void;
	nearest: () => [string, string[]][];
} {
	const nodes = new Map<string, PathNode>();
	const nodeOf = (p: string): PathNode => {
		let node = nodes.get(p);
		if (node === undefined) {
			node = {
				path: p,
				isScript: isScript(p),
				loads: [],
				reads: [],
				isExpanded: false,
				walk: 0,
				depth: Number.POSITIVE_INFINITY,
				readers: [],
			};
			nodes.set(p, node);
		}
		return node;
	};
	const expand = (node: PathNode): void => {
		if (node.isExpanded) return;
		node.isExpanded = true;
		node.loads = loadsOf(node.path).map(nodeOf);
		node.reads = readsOf(node.path).map(nodeOf);
	};
	const step = (frontier: PathNode[], walk: Walk): PathNode[] => {
		const next: PathNode[] = [];
		for (const s of frontier) {
			expand(s);
			for (const d of s.loads)
				if (markReached(d, walk) && d.isScript) next.push(d);
			for (const d of s.reads) markReached(d, walk);
		}
		return next;
	};
	let walks = 0;
	return {
		walk: (test, reads) => {
			const walk = { test, id: ++walks, depth: 0 };
			const held = [...reads].map(nodeOf);
			for (const node of [nodeOf(test), ...held]) markMet(node, walk);
			let frontier = held.filter((n) => n.isScript);
			while (frontier.length > 0) {
				walk.depth++;
				frontier = step(frontier, walk);
			}
		},
		nearest: () =>
			[...nodes.values()]
				.filter((n) => n.readers.length > 0)
				.map((n) => [n.path, n.readers]),
	};
}

const esmReach = (
	tests: string[],
	importsOf: (p: string) => string[],
): Set<string> => {
	const reached = new Set<string>();
	const queue = [...tests];
	for (let p = queue.pop(); p !== undefined; p = queue.pop()) {
		if (!/\.(?:tsx?|[mc]?js)$/.test(p)) continue;
		for (const d of importsOf(p))
			if (!reached.has(d)) {
				reached.add(d);
				queue.push(d);
			}
	}
	return reached;
};

function buildParses(ledger: ReadLedger): {
	parseWith: <Kind extends string>(
		stores: ParseStores<Kind> | undefined,
	) => Parse<Kind>;
	parsed: Set<string>;
	files: Set<string>;
} {
	const parsed = new Set<string>();
	const files = new Set<string>();
	return {
		parseWith: (stores) => (kind, fn) => {
			const held = stores?.of(kind);
			return tracedParse(ledger, fn, {
				recall: (p) => {
					files.add(p);
					return held?.recall(p) ?? null;
				},
				keep: (p, value, frame) => {
					parsed.add(p);
					held?.keep(p, value, frame);
				},
			});
		},
		parsed,
		files,
	};
}

interface Derivation {
	found: Set<string>;
	sites: Sites;
}

function buildDeriver(
	tracked: TrackedPaths,
	given: (p: string) => string,
	ledger: ReadLedger,
	parses: { steps: Parse<StepKind>; launches: Parse<LaunchKind> },
) {
	const read = tracedRead(ledger, given);
	const steps = buildSteps(tracked, given, ledger, parses.steps);
	const { constsOf, loadsOf, readsOf, importsOf } = steps;
	const launches = parses.launches("launches", (p) => [
		parseEdges(p, read(p), {
			kinds: ["launch"],
			isFile: (c) => tracked.has(c),
		}).map((e) => e.to),
	]);
	const launchesOf = (p: string) => entryAt(launches(p), 0, "launches parse");
	const programLibsOf = oncePer(buildLibsResolver(tracked, steps.requiresOf));
	const programReadsOf = oncePer((p: string) => {
		const found = programLibReads(steps.programCallsOf(p), programLibsOf);
		ledger.warn(found.warnings);
		return found.reads;
	});
	// workflow-core#5946
	const helperOf = oncePer((h: string) => {
		const { reads, imports, loadsRules } = steps.helperOf(h);
		return { reads: [...reads, ...programReadsOf(h)], imports, loadsRules };
	});
	const coreEdges = buildCoreEdges(tracked, read, ledger, parses.launches);
	const ruleIdsOf = oncePer((p: string) => ruleEdgesFor(read(p), tracked));
	const closures = buildNearestReaders(loadsOf, readsOf);
	const ruleReads = (t: string, loadsRules: boolean, helpers: string[]) => {
		if (loadsRules) return [t, ...helpers].flatMap(ruleIdsOf);
		const loading = helpers.filter((h) => helperOf(h).loadsRules);
		return loading.length > 0 ? [t, ...loading].flatMap(ruleIdsOf) : [];
	};
	const readsLaunched = (found: Set<string>): string[] =>
		[...found]
			.filter((p) => p.endsWith(".sh"))
			.flatMap((sh) => launchesOf(sh).flatMap((to) => [to, ...loadsOf(to)]));
	const sitesOf = (
		t: string,
		source: string,
		found: Set<string>,
		helpers: string[],
	): Sites => {
		let reached: Set<string> | undefined;
		const seen = (p: string) => {
			if (found.has(p)) return true;
			reached ??= esmReach([t], importsOf);
			return reached.has(p);
		};
		const known = { seen, libsOf: programLibsOf };
		return [
			...unseenSitesFor(source, tracked, t, { ...known, consts: constsOf(t) }),
			...helperSites(t, helpers, { tracked, read, constsOf }, known),
		];
	};
	const derive = (t: string, findSites: boolean): Derivation => {
		const source = read(t);
		const test = steps.testOf(t);
		const helpers = helpersOf(
			t,
			test.helperImports,
			(h) => helperOf(h).imports,
		);
		const found = new Set([...test.reads, ...programReadsOf(t)]);
		const addOthers = (paths: string[]) => {
			for (const p of paths) if (p !== t) found.add(p);
		};
		for (const h of helpers) addOthers(helperOf(h).reads);
		for (const p of ruleReads(t, test.loadsRules, helpers)) found.add(p);
		addOthers(readPatchTargets(found, tracked, read));
		for (const p of coreEdges(source, found, test.imports)) found.add(p);
		addOthers(readsLaunched(found));
		closures.walk(t, found);
		for (const p of ownModules(t, tracked)) found.add(p);
		const sites =
			findSites && !isFullSweepOnly(source)
				? sitesOf(t, source, found, helpers)
				: [];
		return { found, sites };
	};
	return { derive, importsOf, nearest: closures.nearest };
}

function readPythonSites(
	tracked: Set<string>,
	read: (p: string) => string,
): Record<string, Sites> {
	return Object.fromEntries(
		[...tracked]
			.filter((p) => PY_TEST_FILE.test(p))
			.sort()
			.map((t): [string, Sites] => [t, pythonUnseenSites(read(t), t, tracked)])
			.filter(([, found]) => found.length > 0),
	);
}

function addReader(
	byDoc: Map<string, string[]>,
	test: string,
	found: Set<string>,
): void {
	for (const p of found) {
		const readers = byDoc.get(p);
		if (readers) readers.push(test);
		else byDoc.set(p, [test]);
	}
}

export function buildManifest(
	tracked: Set<string>,
	read: (p: string) => string,
	{
		sites = false,
		cache = null,
	}: { sites?: boolean; cache?: ParseCache | null } = {},
): Manifest {
	const tests = [...tracked].filter(isJsTestFile).sort();
	const kept = sites ? null : cache;
	const ledger = newLedger();
	const { parseWith, parsed, files } = buildParses(ledger);
	const { derive, importsOf, nearest } = buildDeriver(
		new TracedPaths(tracked, ledger, filterOf),
		read,
		ledger,
		{ steps: parseWith(kept?.steps), launches: parseWith(kept?.launches) },
	);
	const byDoc = new Map<string, string[]>();
	const anchored = new Set<string>();
	const unseen: Record<string, Sites> = {};
	for (const t of tests) {
		const d = derive(t, sites);
		addReader(byDoc, t, d.found);
		if (d.found.size > 0) anchored.add(t);
		if (d.sites.length > 0) unseen[t] = d.sites;
	}
	if (sites) Object.assign(unseen, readPythonSites(tracked, read));
	const esm = esmReach(tests, importsOf);
	for (const [p, readers] of nearest()) {
		if (byDoc.has(p) || esm.has(p) || isJsTestFile(p)) continue;
		byDoc.set(p, readers);
		for (const t of readers) anchored.add(t);
	}
	const edges: Record<string, string[]> = {};
	for (const [p, readers] of [...byDoc].sort(([a], [b]) => byCodeUnit(a, b)))
		edges[p] = readers;
	return {
		edges,
		anchored: anchored.size,
		tests: tests.length,
		warnings: ledger.warnings(),
		unseen,
		parsed: [...parsed].sort(),
		files: files.size,
	};
}
