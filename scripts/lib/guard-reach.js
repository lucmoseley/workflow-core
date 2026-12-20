const path = require("node:path");
const { MANIFEST_REL, coresOf, hostOf } = require("./guard-cores.js");
const { parseProgramRuns, parseProgramVars } = require("./line-scan.js");
const { requiredGroup } = require("./regex-group.mts");
const { shellOperands } = require("./shell-operands.js");
const {
	directRuleCounts,
	emissionMatches,
	RULE_ARG_RE,
} = require("./rule-emission-calls.js");
const { RULES_DIR } = require("./rule-text.js");
const { isUnder } = require("./is-under.mts");
const { entryAt } = require("./list-entry.mts");
const {
	isJsPath,
	isProgramPath,
	PROGRAM_EXT_SOURCE,
} = require("./test-kind.mts");

const DISPATCH_KIT = "scripts/lib/guard-dispatch.js";

/**
 * @typedef {"source" | "require" | "import" | "run" | "launch" | "manifest-core" | "host" | "rule-file" | "dirname-path" | "root-file"} EdgeKind
 * @typedef {{ kind: EdgeKind, to: string, bindings?: string[] }} Edge
 * @typedef {object} ReadOpts
 * @property {(rel: string) => boolean} [isFile]
 * @property {() => import("./guard-cores.js").Manifest | null} [manifest]
 * @property {Iterable<EdgeKind>} [kinds]
 */

const ALL_KINDS = /** @type {EdgeKind[]} */ ([
	"source",
	"require",
	"import",
	"run",
	"launch",
	"manifest-core",
	"host",
	"rule-file",
	"dirname-path",
	"root-file",
]);

const SOURCE_RE = /(?:^|[\s;&|(])(?:source|\.)[ \t]+([^;&|\n]+)/gm;

const SOURCE_PREFIX_RE = /^.*[$})]\w*\//;

const SOURCED_TAIL_RE = /^[\w.-]+(?:\/[\w.-]+)*\.sh$/;

const REQUIRE_RE = /\brequire\(\s*["'](\.\.?\/[\w./-]+)["']\s*\)/g;

const IMPORT_RE =
	/^[ \t]*(?:import|export)\b([\w$*{},\s]*)["'](\.\.?\/[\w./-]+)["']/gm;

/**
 * @param {string} pathRe
 */
const buildVarAssignRe = (pathRe) =>
	new RegExp(
		`^[ \\t]*(?:local\\s+|readonly\\s+)?(\\w+)="?\\$([^\\n]*?)\\/(${pathRe})"?[ \\t]*(?:#[^\\n]*)?$`,
		"gm",
	);

const VAR_PATH_RE = buildVarAssignRe(
	`(?:\\.\\.\\/)*[\\w-][\\w./-]*${PROGRAM_EXT_SOURCE}`,
);

const VAR_DIR_RE = buildVarAssignRe(
	"(?:\\.\\.|[\\w-][\\w.-]*)(?:\\/(?:\\.\\.|[\\w-][\\w.-]*))*",
);

const DIRNAME_PATH_RE = /\bpath\.(?:join|resolve)\(\s*__dirname\b/g;

const ROOT_ID = String.raw`(?:[\w$]+\.)*(?:root|[\w$]*Root|[\w$]*ROOT)\b`;

// workflow-core#7479, workflow-core#7592
const ROOT_PATH_RE = new RegExp(
	String.raw`\bpath\.(?:join|resolve)\(\s*(?:${ROOT_ID}|process\.cwd\(\s*\))|\breadAt\(\s*${ROOT_ID}`,
	"g",
);

const QUOTED_BODY = String.raw`(?:"[^"\n]*"|'[^'\n]*')`;

const QUOTED = `(${QUOTED_BODY})`;

// workflow-core#7883
const UPPER_CONST_DECL = String.raw`\bconst\s+[A-Z][A-Z\d_]*`;
const REL_CONST = String.raw`${UPPER_CONST_DECL}_REL\s*=\s*`;
const REL_CONST_RE = new RegExp(`${REL_CONST}${QUOTED}`, "g");
const SLASHED = String.raw`[\w.-]+(?:\/[\w.-]+)+`;
const PATH_CONST_RE = new RegExp(
	String.raw`${UPPER_CONST_DECL}\s*=\s*("${SLASHED}"|'${SLASHED}')`,
	"g",
);
const REL_CONST_JOIN_RE = new RegExp(
	String.raw`${REL_CONST}path(?:\.posix)?\.join\(\s*(?<lead>${QUOTED_BODY})`,
	"g",
);

// workflow-core#7592
const TREE_READ_RE = new RegExp(String.raw`\.read\(\s*${QUOTED}\s*\)`, "g");

const LITERAL_ARG_RE = new RegExp(String.raw`\s*,\s*${QUOTED}`, "y");

const CALL_CLOSE_RE = /\s*(?:,\s*)?\)/y;

const LEAD_VAR_RE = /^\{?(\w+)\}?"?$/;

const LEAD_PARENT_RE = /^\{(?!BASH_SOURCE%)([A-Za-z_]\w*)%\/\*\}"?$/;

const LAUNCH_RE = new RegExp(
	String.raw`(?:(?:^|[\s;|&(\`])(?:node|bash|sh|exec)[ \t]+|(?:^|[;|&(\`]|\$\()[ \t]*)["']?(?<dirVar>(?:\$\{[A-Za-z_][A-Za-z0-9_]*(?:[:%#][^}"'\s]*)?\}|\$[A-Za-z_][A-Za-z0-9_]*|\$\(dirname\s+"?\$(?:0|\{?BASH_SOURCE(?:\[0\])?\}?)"?\))\/)?(?<tail>(?:\.\/)?[A-Za-z0-9_./-]+${PROGRAM_EXT_SOURCE})["']?(?=[\s;|&)\`]|$)`,
	"gm",
);

/**
 * @param {string} rel
 * @param {string} text
 * @param {ReadOpts} opts
 * @returns {Edge[]}
 */
function parseEdges(rel, text, opts) {
	const ctx = {
		rel,
		dir: path.posix.dirname(rel),
		text,
		isFile: opts.isFile ?? (() => false),
		manifest: opts.manifest ?? (() => null),
	};
	/** @param {EdgeKind} kind */
	const isTextOnly = (kind) =>
		TEXT_ONLY.has(kind) || (kind === "source" && !opts.isFile);
	return [...new Set(opts.kinds ?? ALL_KINDS)].flatMap((kind) =>
		(isTextOnly(kind) ? readOnce(kind, ctx) : READERS[kind](ctx)).map((to) =>
			typeof to === "string" ? { kind, to } : { kind, ...to },
		),
	);
}

/** @type {Set<EdgeKind>} */
const TEXT_ONLY = new Set([
	"require",
	"import",
	"rule-file",
	"dirname-path",
	"root-file",
]);

/** @type {Map<string, Map<string, EdgeTarget[]>>} */
const targetsByText = new Map();

/**
 * @param {EdgeKind} kind
 * @param {ReadCtx} ctx
 * @returns {EdgeTarget[]}
 */
function readOnce(kind, ctx) {
	let targets = targetsByText.get(ctx.text);
	if (!targets) {
		targets = new Map();
		targetsByText.set(ctx.text, targets);
	}
	const key = `${kind}\0${ctx.dir}`;
	let read = targets.get(key);
	if (!read) {
		read = READERS[kind](ctx);
		targets.set(key, read);
	}
	return read;
}

/**
 * @typedef {string | { to: string, bindings?: string[] }} EdgeTarget
 * @typedef {{ rel: string, dir: string, text: string,
 *   isFile: (rel: string) => boolean,
 *   manifest: () => import("./guard-cores.js").Manifest | null }} ReadCtx
 * @type {Record<EdgeKind, (ctx: ReadCtx) => EdgeTarget[]>}
 */
const READERS = {
	source: ({ dir, text, isFile }) => parseSourced(dir, text, isFile),
	require: ({ dir, text }) => parseRequires(dir, text),
	import: ({ dir, text }) => parseImports(dir, text),
	run: ({ dir, text, isFile }) => parseRuns(dir, text, isFile),
	launch: ({ rel, dir, text, isFile }) => parseLaunches(rel, dir, text, isFile),
	"manifest-core": ({ rel, manifest }) => {
		const read = rel === DISPATCH_KIT ? manifest() : null;
		return read ? [MANIFEST_REL, ...coresOf(read)] : [];
	},
	host: ({ rel, manifest }) => {
		const read = isJsPath(rel) ? manifest() : null;
		const host = read && hostOf(read, rel);
		return host ? [host] : [];
	},
	"rule-file": ({ text }) => parseRuleFiles(text),
	"dirname-path": ({ dir, text }) =>
		parseLiteralJoins(DIRNAME_PATH_RE, dir, text),
	"root-file": ({ text }) =>
		[
			...new Set([
				...parseLiteralJoins(ROOT_PATH_RE, "", text),
				...parseQuotedPaths(TREE_READ_RE, text),
				...parseLiteralJoins(REL_CONST_JOIN_RE, "", text),
				...parseQuotedPaths(REL_CONST_RE, text),
				...parseQuotedPaths(PATH_CONST_RE, text),
			]),
		].sort(),
};

/**
 * @param {string} dir
 * @param {string} text
 * @param {(rel: string) => boolean} isFile
 * @returns {string[]}
 */
function parseSourced(dir, text, isFile) {
	/** @type {string[]} */
	const out = [];
	for (const line of shellCodeLines(text))
		for (const m of line.matchAll(SOURCE_RE)) {
			const tail = sourcedTail(requiredGroup(m, 1, SOURCE_RE));
			if (tail === null) continue;
			const to = pick(sourceCandidates(dir, tail), isFile);
			if (!isUnder(to, [".."]) && !out.includes(to)) out.push(to);
		}
	return out;
}

/**
 * @param {string} arg
 * @returns {string | null}
 */
function sourcedTail(arg) {
	const [tail = ""] = arg
		.replace(/["']/g, "")
		.replace(SOURCE_PREFIX_RE, "")
		.split(/\s/, 1);
	return SOURCED_TAIL_RE.test(tail) ? tail : null;
}

/**
 * @param {string} dir
 * @param {string} tail
 */
function sourceCandidates(dir, tail) {
	const candidates = [path.posix.join(dir, tail)];
	if (tail.startsWith("scripts/")) candidates.push(tail);
	if (tail.startsWith("lib/"))
		candidates.push(path.posix.join("scripts", tail));
	return candidates;
}

/**
 * @param {string} text
 */
function shellCodeLines(text) {
	return text.split("\n").map((line) => {
		const at = line.search(/(?:^|\s)#/);
		return at < 0 ? line : line.slice(0, at);
	});
}

/**
 * @param {string} dir
 * @param {string} text
 * @returns {{ to: string, bindings?: string[] }[]}
 */
function parseRequires(dir, text) {
	return liveRequires(text).map(({ spec, at }) => {
		const to = moduleAt(dir, spec);
		const bindings = destructuredBefore(text, at);
		return bindings ? { to, bindings } : { to };
	});
}

/**
 * @param {string} dir
 * @param {string} spec
 */
function moduleAt(dir, spec) {
	const joined = path.posix.join(dir, spec);
	return path.posix.extname(joined) ? joined : `${joined}.js`;
}

/**
 * @param {string} dir
 * @param {string} text
 * @returns {{ to: string, bindings?: string[] }[]}
 */
function parseImports(dir, text) {
	const { stripTypeOnly } = require("./local-requires.js");
	/** @type {{ to: string, bindings?: string[] }[]} */
	const out = [];
	for (const m of stripTypeOnly(text).matchAll(IMPORT_RE)) {
		const to = moduleAt(dir, requiredGroup(m, 2, IMPORT_RE));
		const words = requiredGroup(m, 1, IMPORT_RE).match(/[A-Za-z_$][\w$]*/g);
		if (words === null) out.push({ to });
		else if (words.at(-1) === "from")
			out.push({
				to,
				bindings: words.filter(
					(w) => w !== "as" && w !== "type" && w !== "from",
				),
			});
	}
	return out;
}

/**
 * @param {string} text
 * @returns {{ spec: string, at: number }[]}
 */
function liveRequires(text) {
	const out = [];
	let offset = 0;
	for (const line of text.split("\n")) {
		const lineAt = offset;
		offset += line.length + 1;
		if (!line.includes("require(")) continue;
		const comment = /^\s*(?:\/\*|\*)/.test(line) ? 0 : line.indexOf("//");
		for (const m of line.matchAll(REQUIRE_RE)) {
			const at = m.index ?? 0;
			if (comment < 0 || comment > at)
				out.push({ spec: requiredGroup(m, 1, REQUIRE_RE), at: lineAt + at });
		}
	}
	return out;
}

/**
 * @param {string} text
 * @param {number} at
 * @returns {string[] | null}
 */
function destructuredBefore(text, at) {
	let i = at - 1;
	while (i >= 0 && /\s/.test(text[i] ?? "")) i--;
	if (text[i] !== "=") return null;
	i--;
	while (i >= 0 && /\s/.test(text[i] ?? "")) i--;
	if (text[i] !== "}") return null;
	let open = i - 1;
	while (open >= 0 && text[open] !== "{" && text[open] !== "}") open--;
	if (text[open] !== "{") return null;
	return text.slice(open + 1, i).match(/[A-Za-z_$][\w$]*/g) ?? [];
}

/**
 * @param {string} dir
 * @param {string} text
 * @param {(rel: string) => boolean} isFile
 * @returns {string[]}
 */
function parseRuns(dir, text, isFile) {
	/** @template {{prefix: string}} M @param {M[]} matches */
	const live = (matches) => matches.filter((m) => !m.prefix.includes("//"));
	const dirs = parseAssignments(
		text,
		VAR_DIR_RE,
		null,
		(p) => !isProgramPath(p),
	);
	const assigned = parseAssignments(text, VAR_PATH_RE, dirs);
	const tails = [
		...live(parseProgramRuns(text)).flatMap((m) =>
			underLead(m.lead, m.value, dirs),
		),
		...live(parseProgramVars(text)).flatMap((m) => assigned.get(m.value) ?? []),
	];
	// workflow-core#3144
	return [
		...new Set(
			tails.map((tail) => {
				const root = path.posix.normalize(tail);
				const sibling = path.posix.join(dir, tail);
				return pick(
					root.startsWith("scripts/") ? [sibling, root] : [sibling],
					isFile,
				);
			}),
		),
	];
}

/**
 * @param {string} lead
 * @param {string} value
 * @param {Map<string, string[]>} dirs
 * @returns {string[]}
 */
function underLead(lead, value, dirs) {
	const strippedVar = LEAD_PARENT_RE.exec(lead)?.[1];
	const name = strippedVar ?? LEAD_VAR_RE.exec(lead)?.[1];
	const up = strippedVar === undefined ? "." : "..";
	return ((name === undefined ? undefined : dirs.get(name)) ?? ["."]).map((d) =>
		path.posix.join(d, up, value),
	);
}

/**
 * @param {string} text
 * @param {RegExp} re
 * @param {Map<string, string[]> | null} dirs
 * @param {(path: string) => boolean} [keep]
 * @returns {Map<string, string[]>}
 */
function parseAssignments(text, re, dirs, keep = () => true) {
	/** @type {Map<string, string[]>} */
	const out = new Map();
	const under = dirs ?? out;
	for (const m of text.matchAll(re)) {
		const value = requiredGroup(m, 3, re);
		if (!keep(value)) continue;
		const name = requiredGroup(m, 1, re);
		const lead = requiredGroup(m, 2, re);
		out.set(name, [...(out.get(name) ?? []), ...underLead(lead, value, under)]);
	}
	return out;
}

/**
 * @param {string} rel
 * @param {string} dir
 * @param {string} text
 * @param {(rel: string) => boolean} isFile
 * @returns {string[]}
 */
function parseLaunches(rel, dir, text, isFile) {
	/** @type {Set<string>} */
	const out = new Set();
	for (const m of shellOperands(text, { keepQuoted: true }).matchAll(
		LAUNCH_RE,
	)) {
		const tail = requiredGroup(m, 2, LAUNCH_RE);
		const root = path.posix.join(".", tail);
		const candidates = m.groups?.dirVar
			? [path.posix.join(dir, tail), root]
			: [root];
		const hit = candidates.find(
			(c) => !isUnder(c, [".."]) && c !== rel && isFile(c),
		);
		if (hit) out.add(hit);
	}
	return [...out].sort();
}

/**
 * @param {string} text
 * @returns {string[]}
 */
function parseRuleFiles(text) {
	const ids = new Set(directRuleCounts(text).keys());
	for (const m of emissionMatches(text))
		for (const a of (m[1] ?? "").matchAll(RULE_ARG_RE)) if (a[1]) ids.add(a[1]);
	return [...ids].sort().map((id) => `${RULES_DIR}/${id}.txt`);
}

/**
 * @param {RegExp} callRe
 * @param {string} base
 * @param {string} text
 * @returns {string[]}
 */
function parseLiteralJoins(callRe, base, text) {
	/** @type {Set<string>} */
	const out = new Set();
	for (const m of text.matchAll(callRe)) {
		const lead = m.groups?.lead;
		const parts = lead === undefined ? [] : [lead.slice(1, -1)];
		let end = m.index + m[0].length;
		LITERAL_ARG_RE.lastIndex = end;
		for (let a = LITERAL_ARG_RE.exec(text); a; a = LITERAL_ARG_RE.exec(text)) {
			parts.push(requiredGroup(a, 1, LITERAL_ARG_RE).slice(1, -1));
			end = LITERAL_ARG_RE.lastIndex;
		}
		CALL_CLOSE_RE.lastIndex = end;
		if (parts.length === 0 || !CALL_CLOSE_RE.test(text)) continue;
		const to = path.posix.join(base, ...parts);
		if (!isUnder(to, [".."])) out.add(to);
	}
	return [...out].sort();
}

/**
 * @param {RegExp} re
 * @param {string} text
 * @returns {string[]}
 */
function parseQuotedPaths(re, text) {
	return [...text.matchAll(re)]
		.map((m) => path.posix.join(requiredGroup(m, 1, re).slice(1, -1)))
		.filter((to) => !isUnder(to, [".."]));
}

/**
 * @param {string[]} candidates
 * @param {(rel: string) => boolean} isFile
 * @returns {string}
 */
function pick(candidates, isFile) {
	return candidates.find(isFile) ?? /** @type {string} */ (candidates[0]);
}

/**
 * @typedef {object} WalkPolicy
 * @property {readonly EdgeKind[]} follow
 * @property {(edge: Edge, from: string) => boolean} [keep]
 * @property {Omit<ReadOpts, "kinds">} [read]
 */

/**
 * @param {string[][]} walks
 * @param {(levels: string[][]) => (string | null)[][]} read
 * @param {WalkPolicy} policy
 * @returns {Map<string, string | null>[]}
 */
function walkReachAll(walks, read, policy) {
	const reached = walks.map(
		() => /** @type {Map<string, string | null>} */ (new Map()),
	);
	let levels = walks.map((starts) => [...new Set(starts)]);
	while (levels.some((l) => l.length > 0)) {
		const texts = read(levels);
		levels = levels.map((level, w) => {
			const seen = entryAt(reached, w, "walk");
			const answers = entryAt(texts, w, "walk's answers");
			for (const [i, rel] of level.entries())
				seen.set(rel, entryAt(answers, i, `answer for ${rel}`));
			return nextLevel(level, seen, policy);
		});
	}
	return reached;
}

/**
 * @param {string[]} level
 * @param {Map<string, string | null>} seen
 * @param {WalkPolicy} policy
 * @returns {string[]}
 */
function nextLevel(level, seen, policy) {
	const keep = policy.keep ?? (() => true);
	/** @type {Set<string>} */
	const next = new Set();
	for (const rel of level) {
		const text = seen.get(rel);
		if (text == null) continue;
		const edges = parseEdges(rel, text, {
			...policy.read,
			kinds: policy.follow,
		});
		for (const edge of edges)
			if (!seen.has(edge.to) && keep(edge, rel)) next.add(edge.to);
	}
	return [...next];
}

/**
 * @param {string[]} starts
 * @param {(paths: string[]) => (string | null)[]} read
 * @param {WalkPolicy} policy
 * @returns {Map<string, string | null>}
 */
function walkReach(starts, read, policy) {
	return entryAt(
		walkReachAll(
			[starts],
			(levels) => levels.map((paths) => read(paths)),
			policy,
		),
		0,
		"walk",
	);
}

module.exports = {
	parseEdges,
	walkReach,
	walkReachAll,
};
