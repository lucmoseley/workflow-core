// `vitest` selects `--changed` on the import graph alone: a file a test reaches through `readFileSync` has no edge there. https://vitest.dev/guide/cli#changed

const fs = require("node:fs");
const path = require("node:path");
const { execGit, GIT_TIMEOUT_MS } = require("./git.js");
const {
	closeOf,
	bracketCloses,
	inertSpans,
	isInsideInert,
	tokenEnd,
	topLevelArgs,
	topLevelArgsIn,
} = require("./js-lex.js");
const { blankComments } = require("./strip-comments.js");
const { parseEdges } = require("./guard-reach.js");
const { shellOperands } = require("./shell-operands.js");
const { escapeRe, requiredGroup } = require("./regex-group.mts");
const { byCodeUnit } = require("./by-code-unit.js");
const { entryAt } = require("./list-entry.mts");
const { heldInShape } = require("./read-site-shapes.js");
const { LOADS_BODY, pragmaLine } = require("./code-edges-pragmas.js");
const {
	JS_TEST_FILE,
	PY_TEST_FILE,
	isJsTestFile,
	isTestKind,
	JS_EXT_SUFFIXES,
	stripJsExt,
} = require("./test-kind.mts");
const { pythonUnseenSites } = require("./python-test-reads.js");
const { localRequires, stripTypeOnly } = require("./local-requires.js");
const { isUnder } = require("./is-under.mts");
const { asObject, objectsIn } = require("./json-shape.mts");
const { programLibs } = require("./program-libs.js");
const { spellUrlPaths } = require("./import-url-paths.mts");
const {
	TracedPaths,
	listTracked,
	newLedger,
	traced,
	tracedParse,
} = require("./derive-ledger.mts");
const {
	DISPATCH_ENTRY,
	MANIFEST_REL,
	modulePath,
} = require("./guard-cores.js");

const ROOT_NAMES =
	"ROOT|REPO|repoRoot|projectRoot|REPO_ROOT|PROJECT_ROOT|HOST_ROOT";

const ROOT_CALLS = "hostRoot\\(\\)|worktreeRoot\\(\\)|coreRoot\\(\\)";

const DIRNAME_NAMES = ["__dirname", "import.meta.dirname"];

const DIRNAMES = DIRNAME_NAMES.map(escapeRe).join("|");

const CALL_ANCHOR = `${DIRNAMES}|CORE_SCRIPTS|${ROOT_NAMES}|${ROOT_CALLS}`;

const ANCHOR = new RegExp(
	`\\b(${ROOT_NAMES})\\b|\\b(?:${ROOT_CALLS})|process\\.cwd\\(\\)|(?:${DIRNAMES})\\s*,\\s*["']\\.\\.`,
);

const DIRNAME = new RegExp(`\\b(?:${DIRNAMES}|CORE_SCRIPTS)\\b`);

const DIRNAME_ANCHORS = new Set([...DIRNAME_NAMES, "CORE_SCRIPTS"]);

const LITERAL = /["'`]([A-Za-z0-9_./-]+)["'`]/g;

const COMPOSED_CALL = new RegExp(
	`\\bpath\\.(?:resolve|join)\\(\\s*(${CALL_ANCHOR})\\s*,\\s*((?:["'\`][A-Za-z0-9_./-]+["'\`]\\s*,\\s*)*["'\`][A-Za-z0-9_./-]+["'\`])\\s*(?:,\\s*)?\\)`,
	"g",
);

const DIR_CLASS = new RegExp(
	`\\bpath\\.(?:resolve|join)\\(\\s*(${CALL_ANCHOR})\\s*,\\s*((?:["'][A-Za-z0-9_./-]+["']\\s*,\\s*)+)\`[A-Za-z0-9_./-]*\\$\\{[^}\`]+\\}[A-Za-z0-9_./-]*\`\\s*(?:,\\s*)?\\)`,
	"g",
);

const IMPORT = /\b(?:from|require\(|import\()\s*["'`](\.\.?\/[^"'`]+)["'`]/g;

const ESM_IMPORT =
	/(?:\b(?:from|import\()|^[ \t]*import)\s*["'`](\.\.?\/[^"'`]+)["'`]/gm;

const OWN_MODULE_SUFFIXES = [...JS_EXT_SUFFIXES, ".sh"];

const RESOLVE_ORDER = [...JS_EXT_SUFFIXES].sort(
	(a, b) => Number(b.includes("ts")) - Number(a.includes("ts")),
);

const TYPE_QUERY = /\btypeof\s+import\(\s*["'`][^"'`]+["'`]\s*\)/g;

/**
 * @typedef {{ tracked: TrackedPaths, self: string, root: boolean,
 *  sibling: boolean, imported: Set<string>, found: Set<string> }} EdgeScan
 */

/** @param {EdgeScan} scan @param {string} p */
const isCandidate = (scan, p) => p !== scan.self && !scan.imported.has(p);

/** @param {string} test @param {TrackedPaths} tracked @returns {string[]} */
function ownModules(test, tracked) {
	const stem = test.replace(JS_TEST_FILE, "");
	return OWN_MODULE_SUFFIXES.map((e) => stem + e).filter((p) => tracked.has(p));
}

/** @param {string} fromFile @param {string} spec @returns {string} */
function resolveRelative(fromFile, spec) {
	const stack = fromFile.split("/").slice(0, -1);
	for (const part of spec.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") stack.pop();
		else stack.push(part);
	}
	return stack.join("/");
}

/** @param {string[]} base @param {string} spec @returns {string | null} */
function resolveDirPath(base, spec) {
	const stack = [...base];
	for (const part of spec.split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (stack.length === 0) return null;
			stack.pop();
		} else stack.push(part);
	}
	return stack.join("/");
}

/**
 * @param {string} fromFile
 * @param {string} spec
 * @param {TrackedPaths} tracked
 * @returns {string | null}
 */
function resolveImport(fromFile, spec, tracked) {
	const base = resolveRelative(fromFile, spec);
	const stripped = stripJsExt(base);
	const candidates = [
		base,
		...RESOLVE_ORDER.map((e) => base + e),
		...RESOLVE_ORDER.map((e) => `${base}/index${e}`),
		...RESOLVE_ORDER.map((e) => stripped + e),
	];
	for (const c of candidates) if (tracked.has(c)) return c;
	return null;
}

/**
 * @param {string} source
 * @param {string} self
 * @param {TrackedPaths} tracked
 * @param {RegExp} [re]
 * @returns {Set<string>}
 */
function importedHelpers(source, self, tracked, re = IMPORT) {
	const out = new Set();
	for (const m of source.matchAll(re)) {
		const resolved = resolveImport(self, requiredGroup(m, 1, re), tracked);
		if (resolved && resolved !== self) out.add(resolved);
	}
	return out;
}

/**
 * @param {string} source
 * @param {string} self
 * @param {TrackedPaths} tracked
 * @returns {Set<string>}
 */
const vitestImports = (source, self, tracked) =>
	importedHelpers(runtimeImportText(source), self, tracked, ESM_IMPORT);

/** @param {string} source */
const runtimeImportText = (source) =>
	stripTypeOnly(source).replace(TYPE_QUERY, "");

const NAMED_IMPORT =
	/^[ \t]*import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*["'](\.\.?\/[^"']+)["']/gm;

const NAMED_REQUIRE =
	/\bconst\s*\{([^}]*)\}\s*=\s*require\(\s*["'](\.\.?\/[^"']+)["']\s*\)/g;

const BINDING = /^(?:type\s+)?([\w$]+)(?:\s*(?:\bas\b|:)\s*([\w$]+))?$/;

const EXPORT_LIST = /\b(?:export\s*|module\.exports\s*=\s*)\{([^}]*)\}/g;

const DECLARATION = /\b(?:const|let|var)\b\s*(?=[\w${[])/g;

const MODIFIERS = /^(?:(?:public|private|protected|readonly|override)\s+)+/;

const ENDS_IN_FUNCTION = /\bfunction\s*\*?$/;

const BODY_AFTER_TYPE = /[=]>|[{;]/;

const COMMENT_START = /^\/[/*]/;

const NOT_PARAMS = new Set(["if", "for", "while", "switch", "with", "return"]);

/** @param {string} list @returns {{ name: string, local: string }[]} */
const bindingsOf = (list) =>
	list.split(",").flatMap((part) => {
		const b = BINDING.exec(part.trim());
		if (!b) return [];
		const name = requiredGroup(b, 1, BINDING);
		return [{ name, local: b[2] ?? name }];
	});

/** @param {string} text @param {string} name @returns {boolean} */
function hasOwnExport(text, name) {
	const n = escapeRe(name);
	if (new RegExp(`^[ \\t]*export[ \\t]+const[ \\t]+${n}\\b`, "m").test(text))
		return true;
	if (new RegExp(`\\bexports\\.${n}\\s*=\\s*${n}\\b`).test(text)) return true;
	return [...text.matchAll(EXPORT_LIST)].some(
		(m) =>
			!/^\s*from\b/.test(text.slice((m.index ?? 0) + m[0].length)) &&
			bindingsOf(requiredGroup(m, 1, EXPORT_LIST)).some(
				(b) => b.name === name && b.local === name,
			),
	);
}

/**
 * @param {string} text
 * @param {string} name
 * @returns {string | null}
 */
function exportedLiteral(text, name) {
	const decl = new RegExp(
		`^(?:export[ \\t]+)?const[ \\t]+${escapeRe(name)}[ \\t]*(?::[^=\\n]+)?=[ \\t]*(["'\`])([^"'\`$\\n\\\\]*)\\1[ \\t]*;?[ \\t]*$`,
		"m",
	);
	const m = decl.exec(text);
	return m && hasOwnExport(text, name) ? requiredGroup(m, 2, decl) : null;
}

// workflow-core#7928
/**
 * @param {(p: string) => string} read
 * @param {import("./derive-ledger.mts").ReadLedger} ledger
 * @returns {LiteralOf}
 */
function buildLiteralOf(read, ledger) {
	/** @type {Map<string, string | null>} */
	const memo = new Map();
	return (module, name) => {
		const key = `${module}\0${name}`;
		let value = memo.get(key);
		if (value === undefined) {
			value = exportedLiteral(read(module), name);
			memo.set(key, value);
		}
		ledger.literal({ module, name, value });
		return value;
	};
}

/** @param {string} code @param {number} at @returns {{ word: string, start: number }} */
function wordBefore(code, at) {
	let end = at;
	while (end > 0 && /\s/.test(code.charAt(end - 1))) end--;
	let start = end;
	while (start > 0 && /[\w$]/.test(code.charAt(start - 1))) start--;
	return { word: code.slice(start, end), start };
}

/**
 * @param {string} code
 * @param {number} at
 * @returns {"plain" | "typed-arrow" | "typed-body" | null}
 */
function bodyAfter(code, at) {
	let i = at;
	while (/\s/.test(code.charAt(i))) i++;
	const typed = code.charAt(i) === ":";
	if (typed) {
		const stop = code.slice(i).search(BODY_AFTER_TYPE);
		if (stop === -1) return null;
		i += stop;
	}
	const arrow = code.startsWith("=>", i);
	if (!arrow && code.charAt(i) !== "{") return null;
	if (!typed) return "plain";
	return arrow ? "typed-arrow" : "typed-body";
}

/** @param {string} el @returns {string} */
function beforeDefault(el) {
	for (let i = 0; i < el.length; i++) {
		const c = el.charAt(i);
		if ("([{".includes(c)) {
			const end = closeOf(el, i);
			if (end === -1) return el;
			i = end - 1;
		} else if (c === "=" && !"=>".includes(el.charAt(i + 1))) {
			return el.slice(0, i);
		}
	}
	return el;
}

/** @param {string} el @returns {string} */
const bindingTextOf = (el) =>
	beforeDefault(el)
		.replace(/^\.\.\./, "")
		.trim();

/** @param {string} text @returns {boolean} */
const isPattern = (text) => text.startsWith("{") || text.startsWith("[");

/** @param {string} pattern @returns {string[]} */
function patternNames(pattern) {
	const p = pattern.trim();
	if (!isPattern(p)) return [p];
	const close = closeOf(p, 0);
	if (close === -1) return [];
	return topLevelArgs(p.slice(1, close - 1)).flatMap((el) => {
		const b = bindingTextOf(el);
		const colon = p.startsWith("{") ? b.indexOf(":") : -1;
		return patternNames(colon === -1 ? b : b.slice(colon + 1));
	});
}

/**
 * @param {string} el
 * @param {boolean} typedOnly
 * @returns {string[]}
 */
function elementNames(el, typedOnly) {
	const b = bindingTextOf(el).replace(MODIFIERS, "");
	if (isPattern(b)) {
		const close = closeOf(b, 0);
		if (close === -1) return [];
		if (typedOnly && !/^\s*:/.test(b.slice(close))) return [];
		return patternNames(b.slice(0, close));
	}
	const head = /^([\w$]+)\s*\??\s*(:?)/.exec(b);
	return head?.[1] !== undefined && (!typedOnly || head[2] === ":")
		? [head[1]]
		: [];
}

/** @param {string} code @param {number} i @param {Map<number, number>} closes @returns {number} */
function groupEnd(code, i, closes) {
	if ("([{".includes(code.charAt(i)))
		return closes.get(i) ?? (isInsideInert(code, i) ? i + 1 : closeOf(code, i));
	const last = tokenEnd(code, i);
	return last === i ? i : last + 1;
}

/** @param {string} code @param {number} at @param {Map<number, number>} [closes] @returns {number} */
function declarationEnd(code, at, closes = bracketCloses(code)) {
	let last = "";
	for (let i = at; i < code.length; i++) {
		const end = groupEnd(code, i, closes);
		if (end === -1) return code.length;
		if (end !== i) {
			if (!COMMENT_START.test(code.slice(i, i + 2)))
				last = code.charAt(end - 1);
			i = end - 1;
			continue;
		}
		const c = code.charAt(i);
		if (c === ";" || c === ")" || (c === "\n" && !",=".includes(last)))
			return i;
		if (!/\s/.test(c)) last = c;
	}
	return code.length;
}

/** @typedef {{ at: number[], length: number }[]} Mentions */

/** @param {string} code @param {string[]} names @returns {Mentions} */
function mentionsOf(code, names) {
	return names.map((n) => {
		const at = [];
		for (let i = code.indexOf(n); i !== -1; i = code.indexOf(n, i + 1))
			at.push(i);
		return { at, length: n.length };
	});
}

/** @param {number} from @param {number} to @param {Mentions | null} mentions */
const hasMentionIn = (from, to, mentions) =>
	mentions === null ||
	mentions.some(({ at, length }) => {
		let lo = 0;
		let hi = at.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (entryAt(at, mid, "mention") < from) lo = mid + 1;
			else hi = mid;
		}
		const first = at[lo];
		return first !== undefined && first + length <= to;
	});

/**
 * @param {string} code
 * @param {Map<number, number>} [closes]
 * @param {Mentions | null} [only]
 * @returns {string[]}
 */
const declaredNames = (code, closes = bracketCloses(code), only = null) =>
	[...code.matchAll(DECLARATION)].flatMap((m) => {
		const at = (m.index ?? 0) + m[0].length;
		const end = declarationEnd(code, at, closes);
		if (!hasMentionIn(at, end, only)) return [];
		return topLevelArgsIn(code, at, end, closes).flatMap((el) =>
			elementNames(el, false),
		);
	});

/** @param {string} code @param {number} start @returns {boolean} */
const isFunctionHead = (code, start) =>
	ENDS_IN_FUNCTION.test(code.slice(Math.max(0, start - 16), start).trimEnd());

/**
 * @typedef {{ open: number, close: number, word: string, start: number,
 *  names: string[] }} ParamGroup
 */

/**
 * @param {string} code
 * @param {Map<number, number>} [closes]
 * @param {Mentions | null} [only]
 * @returns {Generator<ParamGroup>}
 */
function* paramGroups(code, closes = bracketCloses(code), only = null) {
	for (let i = code.indexOf("("); i !== -1; i = code.indexOf("(", i + 1)) {
		const { word, start } = wordBefore(code, i);
		if (NOT_PARAMS.has(word)) continue;
		const close = closes.get(i);
		if (close === undefined) continue;
		const kind = bodyAfter(code, close);
		if (!kind) continue;
		const callLike =
			kind === "typed-body" &&
			word !== "function" &&
			!isFunctionHead(code, start);
		const names = hasMentionIn(i + 1, close - 1, only)
			? topLevelArgsIn(code, i + 1, close - 1, closes).flatMap((el) =>
					elementNames(el, callLike),
				)
			: [];
		yield { open: i, close, word, start, names };
	}
}

/** @param {string} name */
const buildAssignedName = (name) => `(?:^|[^\\w$.])${escapeRe(name)}\\s*`;

// workflow-core#7239
/** @param {string} code @param {string[]} names @returns {Set<string>} */
const boundNames = (code, names) => {
	const closes = bracketCloses(code);
	const only = mentionsOf(code, names);
	return new Set([
		...declaredNames(code, closes, only),
		...[...paramGroups(code, closes, only)].flatMap((g) => g.names),
	]);
};

/** @param {string} code @param {string} name @param {Set<string>} bound @returns {boolean} */
function isRebound(code, name, bound) {
	const assigned = new RegExp(
		`${buildAssignedName(name)}(?:=>|=(?![=>]))|\\b(?:function\\s*\\*?|class)\\s*${escapeRe(name)}(?![\\w$])`,
	);
	return assigned.test(code) || bound.has(name);
}

/** @param {string} code @returns {{ at: number, end: number, list: string, spec: string }[]} */
const namedLoads = (code) =>
	[NAMED_IMPORT, NAMED_REQUIRE].flatMap((re) =>
		[...code.matchAll(re)].map((m) => ({
			at: m.index ?? 0,
			end: (m.index ?? 0) + m[0].length,
			list: requiredGroup(m, 1, re),
			spec: requiredGroup(m, 2, re),
		})),
	);

/**
 * @typedef {(module: string, name: string) => string | null} LiteralOf
 * @param {string} code
 * @param {string} self
 * @param {TrackedPaths} tracked
 * @param {LiteralOf} literalOf
 * @returns {Map<string, string>}
 */
function readImportedConstants(code, self, tracked, literalOf) {
	/** @type {Map<string, string>} */
	const out = new Map();
	const loads = namedLoads(code);
	for (const { list, spec } of loads) {
		const module = resolveImport(self, spec, tracked);
		if (module === null) continue;
		for (const { name, local } of bindingsOf(list)) {
			const lit = literalOf(module, name);
			if (lit !== null) out.set(local, lit);
		}
	}
	if (out.size === 0) return out;
	let rest = code;
	for (const { at, end } of loads)
		rest = rest.slice(0, at) + " ".repeat(end - at) + rest.slice(end);
	const bound = boundNames(rest, [...out.keys()]);
	for (const local of out.keys())
		if (isRebound(rest, local, bound)) out.delete(local);
	return out;
}

/** @param {string} args @returns {string[]} */
const literalsIn = (args) =>
	[...args.matchAll(LITERAL)].map((x) => requiredGroup(x, 1, LITERAL));

/** @param {EdgeScan} scan @param {string} raw @returns {void} */
function addSiblingEdge(scan, raw) {
	const q = resolveRelative(scan.self, raw);
	if (isCandidate(scan, q) && scan.tracked.has(q)) scan.found.add(q);
}

/** @param {EdgeScan} scan @param {string} raw @returns {void} */
function addLiteralEdges(scan, raw) {
	const p = raw.replace(/^\.\//, "");
	if (scan.root && p !== scan.self && scan.tracked.has(p)) scan.found.add(p);
	if (scan.sibling) addSiblingEdge(scan, p);
}

/** @param {EdgeScan} scan @param {string} source @returns {void} */
function addComposedEdges(scan, source) {
	for (const m of source.matchAll(COMPOSED_CALL)) {
		const pieces = literalsIn(requiredGroup(m, 2, COMPOSED_CALL));
		const joined = pieces.join("/").replace(/^\.\//, "");
		if (DIRNAME_ANCHORS.has(requiredGroup(m, 1, COMPOSED_CALL))) {
			if (scan.sibling) addSiblingEdge(scan, joined);
		} else if (scan.root && joined !== scan.self && scan.tracked.has(joined)) {
			scan.found.add(joined);
		}
	}
}

/** @param {EdgeScan} scan @param {RegExpMatchArray} m @returns {string | null} */
function dirClassPath(scan, m) {
	const dirAnchor = DIRNAME_ANCHORS.has(requiredGroup(m, 1, DIR_CLASS));
	if (dirAnchor && !scan.sibling) return null;
	if (!dirAnchor && !scan.root) return null;
	const pieces = literalsIn(requiredGroup(m, 2, DIR_CLASS));
	const joined = pieces.join("/").replace(/^\.\//, "");
	const base = dirAnchor ? scan.self.split("/").slice(0, -1) : [];
	return resolveDirPath(base, joined);
}

/** @param {EdgeScan} scan @param {string} source @returns {void} */
function addDirClassEdges(scan, source) {
	for (const m of source.matchAll(DIR_CLASS)) {
		const dirPath = dirClassPath(scan, m);
		if (!dirPath) continue;
		for (const p of listTracked(scan.tracked, { under: dirPath }, filterOf))
			if (isCandidate(scan, p)) scan.found.add(p);
	}
}

const QUOTED = /^(["'])([^"'`\n\\]+)\1$/;

const IDENT_SRC = "[A-Za-z_$][\\w$]*";
const IDENT = new RegExp(`^${IDENT_SRC}$`);
const IDENT_HEAD = new RegExp(`^${IDENT_SRC}`);

// workflow-core#1770 guess: the deepest `dirsOf` chain the tests held on 16 Oct 2026 was two
const TRACE_HOPS = 4;

const ROOT_NAME = new RegExp(
	`^(?:${ROOT_NAMES}|${ROOT_CALLS}|process\\.cwd\\(\\))$`,
);

const ROOT_CALL = new RegExp(`^(?:${ROOT_CALLS}|process\\.cwd\\(\\))$`);

const literalArg = (/** @type {string} */ arg) =>
	/^["'`]([A-Za-z0-9_./-]+)["'`]$/.exec(arg)?.[1] ?? null;

/**
 * @param {EdgeScan} scan
 * @param {string} source
 * @param {string} expr
 * @param {number} [hops]
 * @returns {string[]}
 */
function dirsOf(scan, source, expr, hops = TRACE_HOPS) {
	const e = expr.trim();
	if (/^path\.(?:resolve|join)\(/.test(e))
		return joinedDirs(scan, source, e, hops);
	if (DIRNAME_ANCHORS.has(e))
		return scan.sibling ? [scan.self.split("/").slice(0, -1).join("/")] : [];
	if (!IDENT.test(e) && !ROOT_NAME.test(e)) return [];
	const found = hops > 0 ? declaredDirs(scan, source, e, hops - 1) : [];
	if (found.length > 0) return found;
	return ROOT_NAME.test(e) && scan.root ? [""] : [];
}

/**
 * @param {EdgeScan} scan
 * @param {string} source
 * @param {string} call
 * @param {number} hops
 * @returns {string[]}
 */
function joinedDirs(scan, source, call, hops) {
	const open = call.indexOf("(");
	if (closeOf(call, open) !== call.length) return [];
	const [base, ...rest] = topLevelArgs(call.slice(open + 1, -1));
	const pieces = rest.map(literalArg);
	if (base === undefined || pieces.includes(null)) return [];
	return dirsOf(scan, source, base, hops).flatMap((d) => {
		const r = resolveDirPath(d ? d.split("/") : [], pieces.join("/"));
		return r === null ? [] : [r];
	});
}

const INITIALISER = new RegExp(
	`^path\\.(?:resolve|join)\\(|^(?:${DIRNAMES}|${IDENT_SRC})(?=\\s*[;,)\\n])`,
);

/**
 * @param {EdgeScan} scan
 * @param {string} source
 * @param {string} name
 * @param {number} hops
 * @returns {string[]}
 */
function declaredDirs(scan, source, name, hops) {
	const decl = new RegExp(
		`\\b(?:const|let|var)\\s+${escapeRe(name)}\\s*(?::[^=]+)?=\\s*`,
		"g",
	);
	const found = [];
	for (const m of source.matchAll(decl)) {
		const at = (m.index ?? 0) + m[0].length;
		const head = INITIALISER.exec(source.slice(at));
		if (!head) continue;
		const end = head[0].endsWith("(")
			? closeOf(source, at + head[0].length - 1)
			: at + head[0].length;
		if (end > at)
			found.push(...dirsOf(scan, source, source.slice(at, end), hops));
	}
	return found;
}

const FILTER_TAIL = /([dgimsuy]*)\.test\(\s*([\w$.]+)\s*\)/y;

const LINE_BREAKS = "\n\r\u2028\u2029";

/** @param {string} body */
function classCloses(body) {
	const n = body.length;
	const close = new Int32Array(n + 2).fill(-1);
	for (let i = n - 1; i >= 0; i--) {
		const ch = body.charAt(i);
		if (ch === "]") close[i] = i;
		else if (ch !== "\\") close[i] = close[i + 1] ?? -1;
		else if (escapes(body, i)) close[i] = close[i + 2] ?? -1;
	}
	return close;
}

const escapes = (/** @type {string} */ body, /** @type {number} */ i) =>
	i + 1 < body.length && !LINE_BREAKS.includes(body.charAt(i + 1));

/** @param {string} body */
function sourceStops(body) {
	const n = body.length;
	const classClose = classCloses(body);
	const pieceEnd = (/** @type {number} */ i) => {
		const ch = body.charAt(i);
		if (ch === "\\") return escapes(body, i) ? i + 2 : -1;
		if (ch !== "[") return ch === "/" || ch === "\n" ? -1 : i + 1;
		const close = classClose[i + 1] ?? -1;
		return close >= 0 ? close + 1 : -1;
	};
	const stop = new Int32Array(n + 1).fill(n);
	for (let i = n - 1; i >= 0; i--) {
		const end = pieceEnd(i);
		stop[i] = end < 0 ? i : (stop[end] ?? n);
	}
	return stop;
}

/**
 * @param {string} body
 * @returns {{negated: boolean, source: string, flags: string, name: string}[]}
 */
function regexFilters(body) {
	const n = body.length;
	const stop = sourceStops(body);
	/** @type {Map<number, RegExpExecArray | null>} */
	const tails = new Map();
	const tailAt = (/** @type {number} */ close) => {
		if (!tails.has(close)) {
			FILTER_TAIL.lastIndex = close + 1;
			tails.set(close, FILTER_TAIL.exec(body));
		}
		return tails.get(close) ?? null;
	};
	/** @param {number} from @param {boolean} negated */
	const literalAt = (from, negated) => {
		let open = from;
		while (open < n && /\s/.test(body.charAt(open))) open++;
		if (body.charAt(open) !== "/") return null;
		const close = stop[open + 1] ?? n;
		if (close === open + 1 || body.charAt(close) !== "/") return null;
		const tail = tailAt(close);
		if (!tail) return null;
		const end = close + 1 + tail[0].length;
		const source = body.slice(open + 1, close);
		const flags = requiredGroup(tail, 1, FILTER_TAIL);
		const name = requiredGroup(tail, 2, FILTER_TAIL);
		return { end, filter: { negated, source, flags, name } };
	};
	const found = [];
	for (let at = 0; at < n; ) {
		const hit =
			(body.charAt(at) === "!" ? literalAt(at + 1, true) : null) ??
			(at === 0 || !/\s/.test(body.charAt(at - 1))
				? literalAt(at, false)
				: null);
		if (hit) {
			found.push(hit.filter);
			at = hit.end;
		} else at++;
	}
	return found;
}

const FILTER_STR =
	/(!?)(?:(?<!\s)\s+|(?<![\s\w$.]))([\w$.]+)\.(endsWith|startsWith|includes)\(\s*["']([^"'\n]*)["']\s*\)/g;

const UNREAD_FILTER =
	/\|\||\?(?![.?])|!\s*\(|[!=]==?\s*(?:true|false)\b|\b(?:true|false)\s*[!=]==?|\breturn\b|\{/;

/** @type {Record<string, (n: string, lit: string) => boolean>} */
const STRING_TESTS = {
	endsWith: (n, lit) => n.endsWith(lit),
	startsWith: (n, lit) => n.startsWith(lit),
	includes: (n, lit) => n.includes(lit),
};

/** @param {string} body @param {string} v @returns {((name: string) => boolean)[] | null} */
function nameChecks(body, v) {
	const onName = (/** @type {string} */ r) => r === v || r === `${v}.name`;
	const checks = [];
	for (const f of regexFilters(body)) {
		if (f.negated || !onName(f.name)) continue;
		try {
			const re = new RegExp(f.source, f.flags.replace(/[gy]/g, ""));
			checks.push((/** @type {string} */ n) => re.test(n));
		} catch {
			return null;
		}
	}
	for (const m of body.matchAll(FILTER_STR)) {
		const test = STRING_TESTS[requiredGroup(m, 3, FILTER_STR)];
		const lit = requiredGroup(m, 4, FILTER_STR);
		if (!m[1] && test && onName(requiredGroup(m, 2, FILTER_STR)))
			checks.push((/** @type {string} */ n) => test(n, lit));
	}
	return checks;
}

/** @param {string} body @param {string} v @returns {((name: string) => boolean) | null} */
function filterPredicate(body, v) {
	if (UNREAD_FILTER.test(body)) return null;
	const checks = nameChecks(body, v);
	if (!checks || checks.length === 0) return null;
	return (n) => checks.every((c) => c(n));
}

const ARROW = new RegExp(
	`^(?:\\(\\s*(${IDENT_SRC})\\s*(?::[^)]*)?\\)|(${IDENT_SRC}))\\s*=>([\\s\\S]*)$`,
);

/**
 * @param {string} source
 * @param {number} end
 * @param {string | undefined} loopVar
 * @returns {((name: string) => boolean) | null}
 */
function listingFilter(source, end, loopVar) {
	const chain = /^(?:\s*\.sort\(\))?\s*\.filter\(|^\s*\)\s*\{\s*if\s*\(/.exec(
		source.slice(end),
	);
	if (!chain) return null;
	const open = end + chain[0].length - 1;
	const close = closeOf(source, open);
	if (close === -1) return null;
	const body = source.slice(open + 1, close - 1).trim();
	if (chain[0].endsWith(".filter(")) {
		const arrow = ARROW.exec(body);
		const v = arrow?.[1] ?? arrow?.[2];
		return v ? filterPredicate(arrow?.[3] ?? "", v) : null;
	}
	const skips = /^\s*continue\b/.test(source.slice(close));
	return loopVar && skips && /^!(?!.*(?:&&|\|\||!))/.test(body)
		? filterPredicate(body.slice(1), loopVar)
		: null;
}

/**
 * @param {EdgeScan} scan
 * @param {string} dir
 * @param {boolean} recursive
 * @param {((name: string) => boolean) | null} keep
 * @returns {void}
 */
function addListedEdges(scan, dir, recursive, keep) {
	const prefix = dir ? `${dir}/` : "";
	for (const p of listTracked(scan.tracked, { prefix }, filterOf)) {
		if (!isCandidate(scan, p)) continue;
		const rel = p.slice(prefix.length);
		if (!recursive && rel.includes("/")) continue;
		if (!keep || keep(rel)) scan.found.add(p);
	}
}

const LOOP_HEAD = new RegExp(
	`for\\s*\\(\\s*(?:const|let|var)\\s+(${IDENT_SRC})\\s+of\\s+[\\w$.]*$`,
);

/** @param {EdgeScan} scan @param {string} source @returns {void} */
function addReaddirEdges(scan, source) {
	for (const m of source.matchAll(/\breaddirSync\(/g)) {
		const open = (m.index ?? 0) + m[0].length - 1;
		const close = closeOf(source, open);
		if (close === -1) continue;
		const [dirArg, opts = ""] = topLevelArgs(source.slice(open + 1, close - 1));
		if (!dirArg) continue;
		const recursive = /\brecursive\s*:\s*true\b/.test(opts);
		const loopVar = LOOP_HEAD.exec(source.slice(0, m.index))?.[1];
		const keep = listingFilter(source, close, loopVar);
		for (const dir of new Set(dirsOf(scan, source, dirArg)))
			addListedEdges(scan, dir, recursive, keep);
	}
}

/** @type {Record<string, string>} */
const GLOB_CHARS = { "*": ".*", "?": "." };

/**
 * Git's pathspec without magic: a glob's `*` crosses `/`, and a plain spec
 * matches itself or anything under it. https://git-scm.com/docs/gitglossary
 * @param {string} spec
 * @returns {(p: string) => boolean}
 */
function pathspecMatcher(spec) {
	const s = spec.replace(/^\.\//, "").replace(/\/$/, "");
	if (!/[*?]/.test(s)) return (p) => isUnder(p, [s]);
	const glob = s
		.split("")
		.map((c) => GLOB_CHARS[c] ?? escapeRe(c))
		.join("");
	const re = new RegExp(`^${glob}(?:/|$)`);
	return (p) => re.test(p);
}

/**
 * @param {string} source
 * @param {string[]} elements
 * @returns {{ specs: string[], unreadable: boolean }}
 */
function parsePathspecs(source, elements) {
	const specs = [];
	let unreadable = false;
	for (const el of splitListing(elements).pathspecs) {
		const lit = PATHSPEC.exec(el)?.[1];
		const filled =
			lit === undefined && IDENT.test(el) ? argsFor(source, el) : [];
		if (lit !== undefined) {
			if (!lit.startsWith("-")) specs.push(lit);
		} else if (filled.length > 0) specs.push(...filled);
		else unreadable = true;
	}
	return { specs, unreadable };
}

const GREP_PATTERN_FILE = /^["'`]-[A-Za-z]*f/;

/** @param {string[]} elements @returns {boolean} */
function isGrepReadingFlagFile(elements) {
	return splitListing(elements).flags.some(
		(el) => GREP_PATTERN_FILE.test(el) || !QUOTED_ELEMENT.test(el),
	);
}

const GREP_UNTRACKED = /^["'](?:--untracked|--no-index)["']$/;

const QUOTED_ELEMENT = /^(["'`])[^"'`]*\1$/;

const GIT_LISTER = /^["'](?:ls-files|grep)["']$/;

const GIT_LISTING = /\[\s*["'](?:ls-files|grep|-[^"']*)["']/g;

const OPTION_ELEMENT = /^["']-/;

const GIT_CONFIG_OPTION = /^["']-c["']$/;

/**
 * @param {string} source
 * @param {number} open
 * @returns {{ dirArgs: string[], unread: boolean, elements: string[], close: number } | null}
 */
function parseGitListing(source, open) {
	const close = closeOf(source, open);
	if (close === -1) return null;
	const elements = topLevelArgs(source.slice(open + 1, close - 1));
	const { dirArgs, at, unread } = parseGlobalOptions(elements);
	const sub = elements[at];
	return sub !== undefined && GIT_LISTER.test(sub)
		? { dirArgs, unread, elements: elements.slice(at), close }
		: null;
}

/** @param {string[]} elements @returns {{ dirArgs: string[], at: number, unread: boolean }} */
function parseGlobalOptions(elements) {
	const dirArgs = [];
	let at = 0;
	for (let el = elements[at]; el !== undefined; el = elements[at]) {
		const value = elements[at + 1];
		if (el === '"-C"' || el === "'-C'") {
			if (value !== undefined) dirArgs.push(value);
		} else if (!GIT_CONFIG_OPTION.test(el)) break;
		at += 2;
	}
	const el = elements[at];
	if (el === undefined || !OPTION_ELEMENT.test(el))
		return { dirArgs, at, unread: false };
	const from = at;
	const sub = elements.findIndex((e, i) => i > from && GIT_LISTER.test(e));
	return { dirArgs, at: sub, unread: true };
}

/**
 * @param {string[]} start
 * @param {string[]} dirArgs
 * @param {(expr: string) => string[] | null} trace
 * @returns {string[] | null}
 */
function foldDirArgs(start, dirArgs, trace) {
	/** @type {string[] | null} */
	let dirs = start;
	for (const v of dirArgs) {
		const lit = literalArg(v);
		dirs =
			lit === null ? trace(v) : dirs.flatMap((d) => literalDir(d, lit) ?? []);
		if (dirs === null) return null;
	}
	return dirs;
}

/** @param {string} base @param {string} lit @returns {string | null} */
const literalDir = (base, lit) =>
	lit.startsWith("/") ? null : resolveDirPath(base ? base.split("/") : [], lit);

/** @param {string[]} specs @param {string} dir @returns {(p: string) => boolean} */
function listingMatcher(specs, dir) {
	const under = (/** @type {string} */ s) =>
		dir ? resolveDirPath(dir.split("/"), s) : s.replace(/^\.\//, "");
	const matchers = (/** @type {boolean} */ exclude) =>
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

/** @typedef {import("./derive-ledger.mts").TrackedPaths} TrackedPaths */

/** @type {import("./derive-ledger.mts").ListFilter} */
const filterOf = (spec) => {
	if ("prefix" in spec) return (p) => p.startsWith(spec.prefix);
	if ("under" in spec) return (p) => isUnder(p, [spec.under]);
	return listingMatcher(spec.specs, spec.dir);
};

/** @param {string[]} elements @returns {{ pathspecs: string[], flags: string[] }} */
function splitListing(elements) {
	const [subcommand, ...rest] = elements;
	if (!/^["']grep["']$/.test(subcommand ?? ""))
		return { pathspecs: rest, flags: [] };
	const dashes = rest.findIndex((el) => /^["']--["']$/.test(el));
	return dashes === -1
		? { pathspecs: [], flags: rest }
		: { pathspecs: rest.slice(dashes + 1), flags: rest.slice(0, dashes) };
}

const PATHSPEC = /^["'`]((?::!|:\^|:\(exclude\))?[A-Za-z0-9_./*?-]+)["'`]$/;

const EXCLUDE = /^:(?:!|\^|\(exclude\))/;

const FUNCTION_HEAD = new RegExp(
	`\\b(?:function\\s+(${IDENT_SRC})\\s*|(?:const|let)\\s+(${IDENT_SRC})\\s*=\\s*(?:async\\s*)?)\\(`,
	"g",
);

/** @param {string} source @param {number} open @param {string} param @returns {number} */
function paramIndex(source, open, param) {
	return paramsOf(source, open).findIndex(
		(p) => IDENT_HEAD.exec(p.replace(/^\.\.\.\s*/, ""))?.[0] === param,
	);
}

/** @param {string} source @param {number} open @returns {string[]} */
function paramsOf(source, open) {
	const close = closeOf(source, open);
	return close === -1 ? [] : topLevelArgs(source.slice(open + 1, close - 1));
}

/**
 * @param {string} source
 * @param {string} name
 * @param {number} declared
 * @returns {{ at: number, args: string[] }[]}
 */
function callArgs(source, name, declared) {
	const out = [];
	const call = new RegExp(`(?<![\\w$.])${escapeRe(name)}\\(`, "g");
	for (const c of source.matchAll(call)) {
		const open = (c.index ?? 0) + c[0].length - 1;
		const close = open === declared ? -1 : closeOf(source, open);
		if (close !== -1)
			out.push({
				at: open,
				args: topLevelArgs(source.slice(open + 1, close - 1)),
			});
	}
	return out;
}

/**
 * @param {string} source
 * @param {string} name
 * @param {number} at
 * @param {number} declared
 * @returns {string[]}
 */
const callLiterals = (source, name, at, declared) =>
	callArgs(source, name, declared).flatMap(({ args }) => {
		const lit = PATHSPEC.exec(args[at] ?? "")?.[1];
		return lit === undefined ? [] : [lit];
	});

/** @param {string} source @param {string} param @returns {string[]} */
function argsFor(source, param) {
	const out = [];
	for (const h of source.matchAll(FUNCTION_HEAD)) {
		const name = h[1] ?? h[2];
		const open = (h.index ?? 0) + h[0].length - 1;
		const at = name ? paramIndex(source, open, param) : -1;
		if (name && at !== -1) out.push(...callLiterals(source, name, at, open));
	}
	return out;
}

/** @param {EdgeScan} scan @param {string} source @returns {void} */
function addListingEdges(scan, source) {
	for (const m of source.matchAll(GIT_LISTING)) {
		const listing = parseGitListing(source, m.index ?? 0);
		if (!listing) continue;
		const { specs } = parsePathspecs(source, listing.elements);
		const dirs = foldDirArgs(scan.root ? [""] : [], listing.dirArgs, (v) =>
			dirsOf(scan, source, v),
		);
		for (const dir of dirs ?? []) addPathspecEdges(scan, specs, dir);
	}
}

/** @param {EdgeScan} scan @param {string[]} specs @param {string} dir @returns {void} */
function addPathspecEdges(scan, specs, dir) {
	for (const p of listTracked(scan.tracked, { specs, dir }, filterOf))
		if (isCandidate(scan, p)) scan.found.add(p);
}

/**
 * @param {string} text
 * @param {TrackedPaths} tracked
 * @param {string} self
 * @param {Iterable<string>} [importedLiterals]
 * @returns {string[]}
 */
function edgesFor(text, tracked, self, importedLiterals = []) {
	const source = spellUrlPaths(text);
	const declared = declaredReads(source, tracked, self);
	const root = ANCHOR.test(source);
	const sibling = DIRNAME.test(source);
	if (!root && !sibling) return declared;
	const imported = sibling ? vitestImports(source, self, tracked) : new Set();
	/** @type {EdgeScan} */
	const scan = { tracked, self, root, sibling, imported, found: new Set() };
	for (const p of [...literalsIn(source), ...importedLiterals])
		addLiteralEdges(scan, p);
	addComposedEdges(scan, source);
	addDirClassEdges(scan, source);
	addReaddirEdges(scan, source);
	addListingEdges(scan, source);
	for (const p of declared) scan.found.add(p);
	return [...scan.found].sort();
}

const LOADS_PRAGMA = pragmaLine(String.raw`\/\/|\/?\*`, LOADS_BODY);

/**
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @param {string} self
 * @returns {string[]}
 */
function declaredReads(source, tracked, self) {
	return declaredPaths(source, self).filter((p) => tracked.has(p));
}

/** @param {string} source @param {TrackedPaths} tracked @param {string} self @returns {string[]} */
function untrackedLoads(source, tracked, self) {
	return declaredPaths(source, self)
		.filter((p) => !tracked.has(p))
		.map((p) => `${self}: code-edges loads: ${p} names no tracked file`);
}

/** @param {string} source @param {string} self @returns {string[]} */
function declaredPaths(source, self) {
	return [...source.matchAll(LOADS_PRAGMA)]
		.map((m) => resolveRelative(self, requiredGroup(m, 1, LOADS_PRAGMA)))
		.filter((p) => p !== self);
}

const RULE_TEXT_MODULE = "scripts/lib/rule-text.js";

const RULES_DIR = "docs/agents/rules/";

const SPECIFIER = /["'`](\.\.?\/[^"'`]+)["'`]/g;

const RULE_ID = /["'`](?:rule:)?([a-z0-9][a-z0-9-]*)["'`]/g;

/**
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @param {string} self
 * @returns {boolean}
 */
const loadsRuleText = (source, tracked, self) =>
	[...source.matchAll(SPECIFIER)].some(
		(m) =>
			resolveImport(self, requiredGroup(m, 1, SPECIFIER), tracked) ===
			RULE_TEXT_MODULE,
	);

/**
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @returns {string[]}
 */
function ruleEdgesFor(source, tracked) {
	const found = new Set();
	for (const m of source.matchAll(RULE_ID)) {
		const p = `${RULES_DIR}${m[1]}.txt`;
		if (tracked.has(p)) found.add(p);
	}
	return [...found].sort();
}

const DISPATCHERS = [
	DISPATCH_ENTRY,
	"scripts/lib/guard-core-testkit.ts",
	"scripts/lib/pretool-guard-testkit.ts",
];

const QUOTED_NAME = /["'`]([a-z0-9][a-z0-9-]*)["'`]/g;

/**
 * @param {TrackedPaths} tracked
 * @param {(p: string) => string} read
 * @returns {Map<string, string>}
 */
function readCoresByName(tracked, read) {
	/** @type {Map<string, string>} */
	const out = new Map();
	if (!tracked.has(MANIFEST_REL)) return out;
	/** @type {unknown} */
	const manifest = JSON.parse(read(MANIFEST_REL));
	const rows = Object.values(asObject(manifest) ?? {}).flatMap(objectsIn);
	for (const { name, core } of rows) {
		if (typeof name !== "string" || typeof core !== "string") continue;
		const p = modulePath(core);
		if (tracked.has(p)) out.set(name, p);
	}
	return out;
}

/**
 * @param {TrackedPaths} tracked
 * @param {(p: string) => string} read
 * @param {{ once: <T>(fn: (p: string) => T) => (p: string) => T, parse: Parse }} by
 * @returns {(source: string, found: Set<string>, imports: string[]) => string[]}
 */
function buildCoreEdges(tracked, read, { once, parse }) {
	const cores = once(() => readCoresByName(tracked, read));
	if (tracked.has(MANIFEST_REL)) cores(MANIFEST_REL);
	/** @param {string} source @param {Set<string>} reached */
	const named = (source, reached) => {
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

const NODE_SCRIPT = /\.[mc]?js$/;

const isScript = (/** @type {string} */ p) =>
	NODE_SCRIPT.test(p) || /\.sh$/.test(p) || /^\.husky\/[^/.]+$/.test(p);

const SOURCE_LINE = /(?<=^|\|\||&&|;)[ \t]*(?:source|\.)[ \t]+(\S.*)$/gm;

// guess: the hooks' deepest chain, lib through here, is two hops; four leaves slack (workflow-core#5817)
const MAX_ASSIGN_HOPS = 4;

const TOPLEVEL = /^"?\$\(git rev-parse --show-toplevel\b[^)]*\)"?(?:\s|$)/;

const SOURCE_ARG =
	/^["']?(?<dirVar>\$\(dirname\s+"?\$(?:\{BASH_SOURCE\[0\]\}|BASH_SOURCE|0)"?\)|\$\{BASH_SOURCE\[0\]%\/\*\}|\$\{?[A-Za-z_](?:(?=(?<whole>[A-Za-z0-9_]*))\k<whole>\}?|(?=(?<lessLast>[A-Za-z0-9_]*)[A-Za-z0-9_])\k<lessLast>))?(?<tail>\/?[A-Za-z0-9_./-]+)["']?(?:\s|;|$)/;

/**
 * @param {string} s
 * @returns {string}
 */
function expandDefaults(s) {
	let out = s;
	while (true) {
		const m = /\$\{[A-Za-z_][A-Za-z0-9_]*:?-/.exec(out);
		if (!m) return out;
		let depth = 1;
		let i = m.index + m[0].length;
		for (; i < out.length && depth > 0; i++)
			if (out[i] === "{") depth++;
			else if (out[i] === "}") depth--;
		if (depth > 0) return out;
		out =
			out.slice(0, m.index) +
			out.slice(m.index + m[0].length, i - 1) +
			out.slice(i);
	}
}

/**
 * @param {string} s
 * @returns {string}
 */
function unquotedDefaults(s) {
	return expandDefaults(s).replace(/["']/g, "");
}

/**
 * @param {string} prefix
 * @returns {boolean}
 */
function opensCommand(prefix) {
	/** @type {string | null} */
	let quote = null;
	for (let i = 0; i < prefix.length; i++) {
		const c = prefix[i];
		if (quote) {
			if (c === quote) quote = null;
		} else if (c === '"' || c === "'") quote = c;
		else if (c === "#" && (i === 0 || /\s/.test(prefix[i - 1] ?? "")))
			return false;
	}
	return quote === null;
}

/**
 * @param {string} sourced
 * @param {string} source
 * @returns {string}
 */
function expandSourced(sourced, source) {
	let arg = unquotedDefaults(sourced);
	for (let hop = 0; hop < MAX_ASSIGN_HOPS; hop++) {
		const lead =
			/^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/.exec(arg);
		const name = lead?.[1] ?? lead?.[2];
		if (!lead || !name) break;
		const bare = escapeRe(name);
		const assign = new RegExp(
			`^[ \\t]*(?:(?:export|local|readonly|declare)[ \\t]+)?${bare}=(\\S.*)$`,
			"gm",
		);
		const [only, ...more] = source.matchAll(assign);
		if (!only || more.length > 0) break;
		const elsewhere = new RegExp(
			`\\b${bare}=|\\b(?:for|read)\\b[^\\n]*\\b${bare}\\b`,
			"g",
		);
		if ([...source.matchAll(elsewhere)].length > 1) break;
		const raw = requiredGroup(only, 1, assign);
		const value = TOPLEVEL.test(raw) ? "." : unquotedDefaults(raw);
		arg = value + arg.slice(lead[0].length);
	}
	return arg;
}

/**
 * @param {string} sourced
 * @param {string[]} dir
 * @returns {{ tail: string, candidates: (string | null)[] }}
 */
function sourceCandidates(sourced, dir) {
	const arg = SOURCE_ARG.exec(sourced);
	const argTail = arg?.groups?.tail;
	if (arg && argTail === undefined)
		throw new Error(`SOURCE_ARG matched ${sourced} with no tail group`);
	const tail = argTail === undefined ? "" : argTail.replace(/^\//, "");
	/** @type {(string | null)[]} */
	const candidates = [];
	if (arg) {
		candidates.push(resolveDirPath(dir, tail));
		if (!/^\$(?:\(|\{BASH_SOURCE)/.test(arg.groups?.dirVar ?? ""))
			candidates.push(resolveDirPath([], tail));
	}
	return { tail, candidates };
}

/**
 * @param {string} source
 * @param {number | undefined} at
 * @param {string} tail
 * @returns {boolean}
 */
function isExcusedSource(source, at, tail) {
	if (/[\\(]$/.test(source.slice(0, at).trimEnd())) return true;
	const bare = escapeRe(tail.replace(/^\.\//, ""));
	const guard = `(?:\\[|\\btest)\\s+-f\\s+["']?(?:\\./)?${bare}["']?\\s`;
	return !!tail && new RegExp(guard).test(source);
}

/**
 * @param {string} file
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @returns {{ deps: string[], warnings: string[] }}
 */
function scriptDeps(file, source, tracked) {
	if (NODE_SCRIPT.test(file))
		return { deps: [...importedHelpers(source, file, tracked)], warnings: [] };
	const deps = [];
	const warnings = [];
	const dir = file.split("/").slice(0, -1);
	for (const m of source.matchAll(SOURCE_LINE)) {
		const lineStart = source.lastIndexOf("\n", m.index - 1) + 1;
		if (!opensCommand(source.slice(lineStart, m.index))) continue;
		const sourced = requiredGroup(m, 1, SOURCE_LINE);
		const { tail, candidates } = sourceCandidates(sourced, dir);
		const expanded = sourceCandidates(expandSourced(sourced, source), dir);
		const hit = [...expanded.candidates, ...candidates].find(
			(c) => c && tracked.has(c),
		);
		if (hit) {
			deps.push(hit);
			continue;
		}
		if (isExcusedSource(source, m.index, tail)) continue;
		warnings.push(
			`${file}: source ${sourced.trim()} resolves to no tracked file`,
		);
	}
	return { deps, warnings };
}

const SHAPE = {
	variable: heldInShape,
	template: "a template literal with an interpolation it cannot resolve",
	spread: "a spread argument",
	computed: "a computed path argument",
	otherCall: "a path run spread across an array `join` or `+`",
	composed: "a path composed through a declared name",
	listing: "a listing whose directory it cannot trace",
	pathspec: "a `git ls-files` or `git grep` pathspec that is not a literal",
	grepFlags:
		"a `git grep` flag reading a pattern file, or one that is not a literal",
	wholeTree:
		"a `git ls-files` naming no pathspec, or a `git grep` none after `--` or reading untracked files, the whole tree",
	gitDir:
		"a `git -C` directory it cannot trace, or whose listing mints no edge",
	gitOption:
		"a git global option it does not read: `--git-dir`, `--work-tree`, or one but `-C` and `-c`",
};

/**
 * @typedef {{ line: number, shape: string }} Site
 * @typedef {Site & { in: string }} HelperSite
 */

/**
 * @typedef {{ isRedirected: (root: string) => boolean }} ProductionScan
 * @typedef {{ seen: (p: string) => boolean,
 *  libsOf: (program: string) => string[] | null }} SharedResolvers
 * @typedef {SharedResolvers & { consts: Map<string, string>,
 *  production?: ProductionScan }} ScanResolvers
 * @typedef {Partial<ScanResolvers>} SiteResolvers
 */

/**
 * @param {string} file
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @param {SiteResolvers} [known]
 * @returns {SiteScan}
 */
const buildSiteScan = (
	file,
	source,
	tracked,
	{
		seen = () => true,
		consts = new Map(),
		libsOf = () => null,
		production,
	} = {},
) => {
	/** @type {ParamGroup[] | undefined} */
	let groups;
	/** @type {Set<string> | undefined} */
	let declared;
	return {
		source,
		spans: inertSpans(source),
		dir: file.split("/").slice(0, -1).join("/"),
		tracked,
		seen,
		site: 0,
		decls: new Map(),
		params: () => {
			groups ??= [...paramGroups(source)];
			return groups;
		},
		// workflow-core#7946
		declared: () => {
			declared ??= new Set(declaredNames(blankComments(source)));
			return declared;
		},
		consts,
		libsOf,
		...(production ? { production } : {}),
	};
};

/** @typedef {{ path: string } | { unseen: string }} Resolution */

/**
 * @typedef {{ source: string, spans: [number, number][], dir: string,
 *  tracked: TrackedPaths, seen: (p: string) => boolean, site: number,
 *  decls: Map<string, string[]>, params: () => ParamGroup[],
 *  declared: () => Set<string>, consts: Map<string, string>,
 *  libsOf: (program: string) => string[] | null,
 *  production?: ProductionScan }} SiteScan
 */

const PATH_CALL = /^path\.(?:resolve|join)\(/;

const FILE_READS = "readFileSync|readFile|readJsonl";

const FILE_READ = new RegExp(`\\b(?:${FILE_READS})\\(`);

const READ_CALL = new RegExp(`\\b(${FILE_READS}|readdirSync|readdir)\\(`, "g");

const READ_OR_LIST = new RegExp(
	`${READ_CALL.source}|["'](?:ls-files|grep)["']`,
);

const FULL_SWEEP_ONLY = /^(?:[^\S\n\r\u2028\u2029]|[/*])*full-sweep-only:/m;

// workflow-core#1881 guess: the most any test held on 17 Oct 2026 was a handful
const MAX_ALTERNATIVES = 256;

const DIR_CLASS_CALL = new RegExp(`^${DIR_CLASS.source}$`);

/** @param {[number, number][]} spans @param {number} i */
function isCode(spans, i) {
	let lo = 0;
	let hi = spans.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		const [first, last] = /** @type {[number, number]} */ (spans[mid]);
		if (i < first) hi = mid - 1;
		else if (i > last) lo = mid + 1;
		else return false;
	}
	return true;
}

/**
 * @param {string} source
 * @param {[number, number][]} spans
 */
function headerOf(source, spans) {
	let i = 0;
	for (const [first, last] of spans) {
		while (/\s/.test(source.charAt(i))) i++;
		if (first !== i || source.charAt(i) !== "/") break;
		i = last + 1;
	}
	return source.slice(0, i);
}

/** @param {SiteScan} scan @param {string} name @returns {string[]} */
function declInits(scan, name) {
	const known = scan.decls.get(name);
	if (known) return known;
	const decl = new RegExp(
		`\\b(?:const|let|var)\\s+${escapeRe(name)}\\s*(?::[^=;\\n]+)?=\\s*`,
		"g",
	);
	const out = [];
	for (const m of scan.source.matchAll(decl)) {
		if (!isCode(scan.spans, m.index ?? 0)) continue;
		const at = (m.index ?? 0) + m[0].length;
		const rest = scan.source.slice(at);
		const head = PATH_CALL.exec(rest) ?? /^\[/.exec(rest);
		const quoted = /^(["'`])[^"'`\n]*\1/.exec(rest);
		const bare = new RegExp(
			`^(?:${DIRNAMES}|${IDENT_SRC}|${ROOT_CALLS}|process\\.cwd\\(\\))(?=\\s*[;,)\\n])`,
		).exec(rest);
		if (head) {
			const end = closeOf(scan.source, at + head[0].length - 1);
			out.push(end === -1 ? "" : scan.source.slice(at, end));
		} else out.push(quoted?.[0] ?? bare?.[0] ?? "");
	}
	scan.decls.set(name, out);
	return out;
}

/** @typedef {{ lits: string[] } | { listed: string[] }} Elements */

const KEEPS_ELEMENTS = /^\.\s*(?:filter|sort|toSorted|slice|reverse)\(/;

const DIRENT_NAMES =
	/^\.\s*map\(\s*(?:\(\s*)?([\w$]+)\s*(?:\)\s*)?=>\s*\1\.name\s*\)/;

const LS_FILES_CALL =
	/^(?:execFileSync|spawnSync)\(\s*["']git["']\s*,\s*\[\s*["']ls-files["']/;

const WALKS = "filter|map|flatMap|find|findIndex|some|every|forEach";

/** @param {SiteScan} scan @param {number} close */
function openOf(scan, close) {
	let depth = 0;
	for (let i = close; i >= 0; i--) {
		if (!isCode(scan.spans, i)) continue;
		const c = scan.source.charAt(i);
		if (")]}".includes(c)) depth++;
		else if ("([{".includes(c) && --depth === 0) return i;
	}
	return -1;
}

/** @param {SiteScan} scan @param {number} dot */
function receiverOf(scan, dot) {
	const src = scan.source;
	let at = dot;
	while (true) {
		const head = linkStart(scan, lastNonSpace(src, at - 1));
		if (head === -1) return null;
		const k = lastNonSpace(src, head - 1);
		if (src.charAt(k) !== "." || src.slice(k - 2, k + 1) === "...")
			return src.slice(head, dot).trim();
		at = k;
	}
}

/**
 * @param {string} src
 * @param {number} i
 */
function lastNonSpace(src, i) {
	let j = i;
	while (j >= 0 && /\s/.test(src.charAt(j))) j--;
	return j;
}

/** @param {SiteScan} scan @param {number} end */
function linkStart(scan, end) {
	let j = end;
	let head = -1;
	if (")]".includes(scan.source.charAt(j))) {
		head = openOf(scan, j);
		if (head === -1) return -1;
		j = head - 1;
	}
	const ident = /(?<![\w$])[\w$]+$/.exec(scan.source.slice(0, j + 1));
	return ident ? ident.index : head;
}

/** @param {SiteScan} scan @param {string} name @returns {string[]} */
function declExprs(scan, name) {
	const decl = new RegExp(
		`\\b(?:const|let|var)\\s+${escapeRe(name)}\\s*(?::[^=;\\n]+)?=\\s*`,
		"g",
	);
	const out = [];
	for (const m of scan.source.matchAll(decl)) {
		if (!isCode(scan.spans, m.index ?? 0)) continue;
		const at = (m.index ?? 0) + m[0].length;
		out.push(scan.source.slice(at, statementEnd(scan, at)).trim());
	}
	return out;
}

/** @param {SiteScan} scan @param {string} name */
function isChangedAfter(scan, name) {
	const n = escapeRe(name);
	const member = "(?:\\s*(?:\\.\\s*[\\w$]+|\\[[^\\]]*\\]))*";
	const change = new RegExp(
		`(?<![\\w$.]|(?:const|let|var)\\s+)${n}${member}\\s*(?:[-+*/|&?]{0,3}=(?![=>])|\\.\\s*(?:push|unshift|splice|fill|copyWithin|add)\\()|Object\\s*\\.\\s*assign\\(\\s*${n}\\b`,
		"g",
	);
	for (const m of scan.source.matchAll(change))
		if (isCode(scan.spans, m.index ?? 0)) return true;
	return false;
}

/** @param {SiteScan} scan @param {number} at */
function statementEnd(scan, at) {
	let end = at;
	while (end < scan.source.length) {
		const c = scan.source.charAt(end);
		if (!isCode(scan.spans, end)) end++;
		else if ("([{".includes(c)) {
			const close = closeOf(scan.source, end);
			if (close === -1) break;
			end = close;
		} else if (c === ";") break;
		else end++;
	}
	return end;
}

/**
 * @param {SiteScan} scan
 * @param {string} expr
 * @param {number} hops
 * @returns {Elements | null}
 */
function elementsOfExpr(scan, expr, hops) {
	const e = expr.trim();
	const head = /^(?:fs\s*\.\s*)?readdirSync\(/.exec(e) ?? LS_FILES_CALL.exec(e);
	let found = null;
	const wrap = WRAPS_ELEMENTS.exec(e);
	if (head) found = listingHead(scan, e, head[0].includes("ls-files"));
	else if (e.startsWith(PROGRAM_LIBS)) found = programLibsHead(scan, e, hops);
	else if (e.startsWith("[")) found = arrayHead(scan, e, hops);
	else if (wrap) found = wrappedHead(scan, e, wrap, hops);
	else found = declaredHead(scan, e, hops);
	if (!found) return null;
	return isElementKeeping(found.rest, found.held) ? found.held : null;
}

/**
 * @param {SiteScan} scan
 * @param {string} e
 * @param {boolean} listsFiles
 * @returns {{ held: Elements, rest: string } | null}
 */
function listingHead(scan, e, listsFiles) {
	const open = e.indexOf("(");
	const close = closeOf(e, open);
	if (close === -1) return null;
	const args = topLevelArgs(e.slice(open + 1, close - 1));
	const cwd = listsFiles ? optionCwd(args[2] ?? "") : (args[0] ?? "");
	const reached = cwd === null ? [{ path: "" }] : resolveExpr(scan, cwd);
	const dirs = reached.flatMap((r) => ("path" in r ? [r.path] : []));
	if (dirs.length === 0) return null;
	if (!listsFiles) return { held: { listed: dirs }, rest: e.slice(close) };
	const out = e
		.slice(close)
		.replace(/^\s*\.\s*stdout\b/, "")
		.replace(/^\s*\.\s*trim\(\)/, "");
	const split = /^\s*\.\s*split\(/.exec(out);
	if (!split) return null;
	const end = closeOf(out, split[0].length - 1);
	return end === -1 ? null : { held: { listed: [""] }, rest: out.slice(end) };
}

/**
 * @param {SiteScan} scan
 * @param {string} e
 * @param {number} hops
 * @returns {{ held: Elements, rest: string } | null}
 */
function programLibsHead(scan, e, hops) {
	const open = PROGRAM_LIBS.length - 1;
	const programs = programsNamed(scan, e, open, hops);
	if (programs.length === 0) return null;
	const lits = [];
	for (const program of programs) {
		const libs = scan.libsOf(program);
		if (libs === null) return null;
		lits.push(...libs);
	}
	return { held: { lits }, rest: e.slice(closeOf(e, open)) };
}

/**
 * @param {SiteScan} scan
 * @param {string} e
 * @param {number} hops
 * @returns {{ held: Elements, rest: string } | null}
 */
function arrayHead(scan, e, hops) {
	const close = closeOf(e, 0);
	const lits =
		close === -1 ? null : arrayElements(scan, e.slice(0, close), hops);
	return lits && { held: { lits }, rest: e.slice(close) };
}

/**
 * @param {SiteScan} scan
 * @param {string} text
 * @param {number} hops
 * @returns {string[] | null}
 */
function arrayElements(scan, text, hops) {
	const body = bracketBody(text);
	if (body === null) return null;
	const lits = [];
	for (const el of topLevelArgs(body)) {
		const lit = literalArg(el) ?? namedLiteral(scan, el, hops);
		const spread = el.startsWith("...")
			? elementsOfExpr(scan, el.slice(3), hops)
			: null;
		if (lit !== null) lits.push(lit);
		else if (spread && "lits" in spread) lits.push(...spread.lits);
		else return null;
	}
	return lits;
}

/**
 * @param {SiteScan} scan
 * @param {string} el
 * @param {number} hops
 * @returns {string | null}
 */
function namedLiteral(scan, el, hops) {
	if (!IDENT.test(el)) return null;
	return soleInit(declaredAs(scan, el, hops, (_, init) => literalArg(init)));
}

/** @template T @param {T[] | null} inits @returns {T | null} */
function soleInit(inits) {
	return inits?.length === 1 ? (inits[0] ?? null) : null;
}

/** @param {string} text @returns {string | null} */
function bracketBody(text) {
	return text.startsWith("[") && closeOf(text, 0) === text.length
		? text.slice(1, -1)
		: null;
}

const WRAPS_ELEMENTS =
	/^(?:(?<copy>new\s+Set|Array\s*\.\s*from)|Object\s*\.\s*values)\(/;

/**
 * @param {SiteScan} scan
 * @param {string} e
 * @param {RegExpExecArray} call
 * @param {number} hops
 * @returns {{ held: Elements, rest: string } | null}
 */
function wrappedHead(scan, e, call, hops) {
	const close = closeOf(e, call[0].length - 1);
	if (close === -1) return null;
	const arg = e.slice(call[0].length, close - 1).trim();
	const rest = e.slice(close);
	if (call.groups?.copy) {
		const held = elementsOfExpr(scan, arg, hops);
		return held && { held, rest };
	}
	const vals = objectValues(scan, arg, hops);
	if (!vals) return null;
	if (!vals.nested) return { held: { lits: vals.lits }, rest };
	const flat = /^\s*\.\s*flat\(\s*\)/.exec(rest);
	return (
		flat && { held: { lits: vals.lits }, rest: rest.slice(flat[0].length) }
	);
}

/** @typedef {{ lits: string[], nested: boolean }} ObjectValues */

/**
 * @param {SiteScan} scan
 * @param {string} expr
 * @param {number} hops
 * @returns {ObjectValues | null}
 */
function objectValues(scan, expr, hops) {
	if (!IDENT.test(expr)) return objectLiteralValues(scan, expr, hops);
	const all = everyDeclared(scan, expr, hops, objectValues);
	if (!all) return null;
	return {
		lits: all.flatMap((v) => v.lits),
		nested: all.some((v) => v.nested),
	};
}

/**
 * @param {SiteScan} scan
 * @param {string} expr
 * @param {number} hops
 * @returns {ObjectValues | null}
 */
function objectLiteralValues(scan, expr, hops) {
	const entries = objectEntries(expr);
	if (!entries) return null;
	const out = { lits: /** @type {string[]} */ ([]), nested: false };
	for (const { value } of entries) {
		const lit = literalArg(value);
		const arr = lit === null ? arrayElements(scan, value, hops) : null;
		if (lit !== null) out.lits.push(lit);
		else if (arr) {
			out.lits.push(...arr);
			out.nested = true;
		} else return null;
	}
	return out;
}

const OBJECT_KEY = /^("[^"]*"|'[^']*'|[\w$]+)\s*:\s*/;

/**
 * @param {string} expr
 * @returns {{ key: string, value: string }[] | null}
 */
function objectEntries(expr) {
	if (!expr.startsWith("{") || closeOf(expr, 0) !== expr.length) return null;
	const out = [];
	for (const entry of topLevelArgs(expr.slice(1, -1))) {
		const head = OBJECT_KEY.exec(entry);
		if (!head) return null;
		out.push({
			key: requiredGroup(head, 1, OBJECT_KEY),
			value: entry.slice(head[0].length),
		});
	}
	return out;
}

/**
 * @template T
 * @param {SiteScan} scan
 * @param {string} name
 * @param {number} hops
 * @param {(scan: SiteScan, init: string, hops: number) => T | null} read
 * @returns {T[] | null}
 */
function everyDeclared(scan, name, hops, read) {
	const inits = declaredAs(scan, name, hops, read);
	if (!inits || inits.length === 0 || inits.includes(null)) return null;
	return /** @type {T[]} */ (inits);
}

/**
 * @template T
 * @param {SiteScan} scan
 * @param {string} name
 * @param {number} hops
 * @param {(scan: SiteScan, init: string, hops: number) => T} read
 * @returns {T[] | null}
 */
function declaredAs(scan, name, hops, read) {
	if (hops <= 0 || isChangedAfter(scan, name) || isShadowed(scan, name))
		return null;
	return declExprs(scan, name).map((i) => read(scan, i, hops - 1));
}

/**
 * @param {SiteScan} scan
 * @param {string} e
 * @param {number} hops
 * @returns {{ held: Elements, rest: string } | null}
 */
function declaredHead(scan, e, hops) {
	const ident = IDENT_HEAD.exec(e)?.[0];
	if (!ident) return null;
	const inits = declaredAs(scan, ident, hops, elementsOfExpr);
	const held = inits && mergeElements(inits);
	return held && { held, rest: e.slice(ident.length) };
}

/** @param {(Elements | null)[]} parts @returns {Elements | null} */
function mergeElements(parts) {
	if (parts.length === 0 || parts.includes(null)) return null;
	const all = /** @type {Elements[]} */ (parts);
	if (all.every((p) => "lits" in p))
		return { lits: all.flatMap((p) => ("lits" in p ? p.lits : [])) };
	if (all.every((p) => "listed" in p))
		return { listed: all.flatMap((p) => ("listed" in p ? p.listed : [])) };
	return null;
}

/** @param {string} rest @param {Elements} held */
function isElementKeeping(rest, held) {
	let t = rest.trimStart();
	while (t) {
		const names = "listed" in held ? DIRENT_NAMES.exec(t) : null;
		const keep = names ? null : KEEPS_ELEMENTS.exec(t);
		if (!names && !keep) return false;
		const end = names
			? names[0].length
			: closeOf(t, /** @type {RegExpExecArray} */ (keep)[0].length - 1);
		if (end === -1) return false;
		t = t.slice(end).trimStart();
	}
	return true;
}

/** @param {SiteScan} scan @param {string} name @returns {Binding[]} */
function elementBindings(scan, name) {
	const n = escapeRe(name);
	const param = `(?:async\\s+)?(?:\\(\\s*${n}\\s*(?::[^,)=]+)?(?:,[^)]*)?\\)(?:\\s*:[^=()]*?)?|${n})\\s*=>`;
	return [
		...loopBindings(scan, n),
		...callbackBindings(scan, param),
		...eachBindings(scan, name),
		...destructuredBindings(scan, name),
	];
}

/**
 * @typedef {{ index: number, eachRow: boolean }} Cell
 * @typedef {{ collection: string, from: number, body: number, to: number,
 *  cell?: Cell }} Binding
 */

/** @param {SiteScan} scan @param {string} n @returns {Binding[]} */
function loopBindings(scan, n) {
	const loop = new RegExp(
		`\\bfor\\s*\\(\\s*(?:const|let|var)\\s+${n}\\s+of\\s+`,
		"g",
	);
	return [...scan.source.matchAll(loop)].flatMap((m) => {
		const from = m.index ?? 0;
		const loopBinding = forOfBinding(scan, from, from + m[0].length);
		return loopBinding ? [loopBinding] : [];
	});
}

/**
 * @param {SiteScan} scan
 * @param {number} from
 * @param {number} collectionStart
 * @returns {Binding | null}
 */
function forOfBinding(scan, from, collectionStart) {
	const src = scan.source;
	const close = closeOf(src, src.indexOf("(", from));
	if (close === -1 || !isCode(scan.spans, from)) return null;
	const body = close + (/^\s*/.exec(src.slice(close))?.[0].length ?? 0);
	const to =
		src.charAt(body) === "{" ? closeOf(src, body) : statementEnd(scan, body);
	return {
		collection: src.slice(collectionStart, close - 1),
		from,
		body: close,
		to,
	};
}

/** @param {SiteScan} scan @param {string} name @returns {Binding[]} */
function destructuredBindings(scan, name) {
	const src = scan.source;
	const heads = new RegExp(
		`\\bfor\\s*\\(\\s*(?:const|let|var)\\s+\\[|(?<walk>\\.\\s*(?:${WALKS})\\(\\s*(?:async\\s+)?\\(\\s*\\[)`,
		"g",
	);
	const out = [];
	for (const m of src.matchAll(heads)) {
		const at = m.index ?? 0;
		const open = at + m[0].length - 1;
		const end = isCode(scan.spans, at) ? closeOf(src, open) : -1;
		if (end === -1) continue;
		const index = topLevelArgs(src.slice(open + 1, end - 1)).findIndex(
			(p) => IDENT_HEAD.exec(p)?.[0] === name,
		);
		const walk = m.groups?.walk !== undefined;
		const bound = index === -1 ? null : patternBinding(scan, at, end, walk);
		if (bound) out.push({ ...bound, cell: { index, eachRow: false } });
	}
	return out;
}

/**
 * @param {SiteScan} scan
 * @param {number} headAt
 * @param {number} patternEnd
 * @param {boolean} walk
 * @returns {Binding | null}
 */
function patternBinding(scan, headAt, patternEnd, walk) {
	const src = scan.source;
	if (walk) {
		const call = src.indexOf("(", headAt);
		const collection = receiverOf(scan, headAt);
		const body = src.indexOf("=>", patternEnd);
		return collection
			? { collection, from: call, body, to: closeOf(src, call) }
			: null;
	}
	const of = /^\s+of\s+/.exec(src.slice(patternEnd));
	return of && forOfBinding(scan, headAt, patternEnd + of[0].length);
}

/** @param {SiteScan} scan @param {string} param @returns {Binding[]} */
function callbackBindings(scan, param) {
	const src = scan.source;
	const out = [];
	for (const m of src.matchAll(
		new RegExp(`\\.\\s*(?:${WALKS})\\(\\s*${param}`, "g"),
	)) {
		const dot = m.index ?? 0;
		const open = src.indexOf("(", dot);
		const collection = isCode(scan.spans, dot) ? receiverOf(scan, dot) : null;
		const body = dot + m[0].length;
		if (collection)
			out.push({ collection, from: open, body, to: closeOf(src, open) });
	}
	return out;
}

/** @param {SiteScan} scan @param {string} name @returns {Binding[]} */
function eachBindings(scan, name) {
	const src = scan.source;
	const out = [];
	for (const m of src.matchAll(/\b(?:it|test|describe)\.each\(/g)) {
		const open = (m.index ?? 0) + m[0].length - 1;
		const close = closeOf(src, open);
		const call = close === -1 ? null : /^\s*\(/.exec(src.slice(close));
		if (!call || !isCode(scan.spans, open)) continue;
		const from = close + call[0].length - 1;
		const to = closeOf(src, from);
		const [, cb] = topLevelArgs(src.slice(from + 1, to - 1));
		const column = cb === undefined ? -1 : eachColumn(cb, name);
		if (column !== -1)
			out.push({
				collection: src.slice(open + 1, close - 1),
				from,
				body: src.indexOf("=>", src.indexOf(/** @type {string} */ (cb), from)),
				to,
				cell: { index: column, eachRow: true },
			});
	}
	return out;
}

/** @param {string} cb @param {string} name @returns {number} */
function eachColumn(cb, name) {
	const head = /^(?:async\s+)?/.exec(cb)?.[0].length ?? 0;
	if (cb.charAt(head) === "(") return paramIndex(cb, head, name);
	const bare = new RegExp(`^${escapeRe(name)}\\s*=>`);
	return bare.test(cb.slice(head)) ? 0 : -1;
}

/**
 * Vitest spreads a row that is an array across the callback's parameters,
 * and passes any other row whole as the first. https://vitest.dev/api/#test-each
 * @param {SiteScan} scan
 * @param {string} table
 * @param {number} column
 * @param {number} hops
 * @returns {Elements | null}
 */
function columnElements(scan, table, column, hops) {
	const whole = column === 0 ? elementsOfExpr(scan, table, hops) : null;
	return whole ?? cellElements(scan, table, column, hops);
}

const OBJECT_ENTRIES = /^Object\s*\.\s*entries\(/;

/**
 * @param {SiteScan} scan
 * @param {string} table
 * @param {number} cell
 * @param {number} hops
 * @returns {Elements | null}
 */
function cellElements(scan, table, cell, hops) {
	const trimmed = table.trim();
	return OBJECT_ENTRIES.test(trimmed)
		? entryElements(scan, trimmed, cell, hops)
		: rowCells(scan, trimmed, cell, hops);
}

/**
 * @param {SiteScan} scan
 * @param {string} entriesCall
 * @param {number} cell
 * @param {number} hops
 * @returns {Elements | null}
 */
function entryElements(scan, entriesCall, cell, hops) {
	const open = entriesCall.indexOf("(") + 1;
	const close = closeOf(entriesCall, open - 1);
	if (close === -1) return null;
	const arg = entriesCall.slice(open, close - 1).trim();
	const lits = entryCell(scan, arg, cell, hops);
	const held = lits && { lits };
	return held && isElementKeeping(entriesCall.slice(close), held) ? held : null;
}

/**
 * @param {SiteScan} scan
 * @param {string} table
 * @param {number} cell
 * @param {number} hops
 * @returns {Elements | null}
 */
function rowCells(scan, table, cell, hops) {
	const rows = tableRows(scan, table, hops);
	if (!rows) return null;
	const lits = [];
	for (const row of rows) {
		const body = bracketBody(row);
		if (body === null) return null;
		const cells = topLevelArgs(body);
		if (cells.some((c) => c.startsWith("..."))) return null;
		const text = cells[cell];
		const lit =
			text === undefined
				? null
				: (literalArg(text) ?? namedLiteral(scan, text, hops));
		if (lit === null) return null;
		lits.push(lit);
	}
	return { lits };
}

/**
 * @param {SiteScan} scan
 * @param {string} expr
 * @param {number} hops
 * @returns {string[] | null}
 */
function tableRows(scan, expr, hops) {
	const e = expr.endsWith(" as const")
		? expr.slice(0, -" as const".length)
		: expr;
	const body = bracketBody(e);
	if (body !== null) return topLevelArgs(body);
	if (!IDENT.test(e)) return null;
	return soleInit(declaredAs(scan, e, hops, tableRows));
}

/**
 * @param {SiteScan} scan
 * @param {string} expr
 * @param {number} cell
 * @param {number} hops
 * @returns {string[] | null}
 */
function entryCell(scan, expr, cell, hops) {
	if (cell === 0) return objectKeys(scan, expr, hops);
	const vals = cell === 1 ? objectValues(scan, expr, hops) : null;
	return vals && !vals.nested ? vals.lits : null;
}

/**
 * @param {SiteScan} scan
 * @param {string} expr
 * @param {number} hops
 * @returns {string[] | null}
 */
function objectKeys(scan, expr, hops) {
	if (IDENT.test(expr)) {
		const all = everyDeclared(scan, expr, hops, objectKeys);
		return all ? all.flat() : null;
	}
	const keys = objectEntries(expr)?.map(({ key }) =>
		/^["']/.test(key) ? literalArg(key) : key,
	);
	return keys && !keys.includes(null) ? /** @type {string[]} */ (keys) : null;
}

/** @param {SiteScan} scan @param {string} name @returns {Elements | null} */
function boundElements(scan, name) {
	const near = elementBindings(scan, name)
		.filter((b) => b.from < scan.site && scan.site < b.to)
		.sort((a, b) => b.from - a.from)[0];
	if (
		!near ||
		isAssignedIn(scan, name, near) ||
		isShadowed(scan, name, near.body)
	)
		return null;
	const { collection, cell } = near;
	if (!cell) return elementsOfExpr(scan, collection, TRACE_HOPS);
	return cell.eachRow
		? columnElements(scan, collection, cell.index, TRACE_HOPS)
		: cellElements(scan, collection, cell.index, TRACE_HOPS);
}

/** @param {SiteScan} scan @param {string} name @param {Binding} b */
function isAssignedIn(scan, name, b) {
	const assigned = new RegExp(
		`${buildUpdated(name).source}|${buildAssignedName(name)}=(?![=>])|(?:^|[;{}(\\n])\\s*[[{][^;=\\n]*?(?<![\\w$.])${escapeRe(name)}(?![\\w$])[^;=\\n]*?[\\]}]\\s*=(?![=>])`,
		"g",
	);
	for (const m of scan.source.slice(b.body, b.to).matchAll(assigned))
		if (isCode(scan.spans, b.body + (m.index ?? 0))) return true;
	return false;
}

/** @param {SiteScan} scan @param {string} name @param {number} [openedAfter] */
function isShadowed(scan, name, openedAfter = -1) {
	return scan
		.params()
		.some(
			(g) =>
				g.open > openedAfter &&
				g.open < scan.site &&
				g.names.includes(name) &&
				bodyEnd(scan.source, g.close) > scan.site,
		);
}

/** @param {SiteScan} scan @param {string} name @returns {Elements | null} */
function paramValues(scan, name) {
	const nearest = nearestDeclaring(scan, name);
	if (!nearest) return null;
	const { fn, open, at } = nearest;
	const rest = paramsOf(scan.source, open)[at]?.startsWith("...") ?? false;
	const passed = callArgs(scan.source, fn, open).map((call) =>
		passedValue(scan, call, at, rest),
	);
	return mergeElements(passed);
}

/**
 * @param {SiteScan} scan
 * @param {{ at: number, args: string[] }} call
 * @param {number} at
 * @param {boolean} rest
 * @returns {Elements | null}
 */
function passedValue(scan, call, at, rest) {
	const passed = call.args.slice(at, rest ? undefined : at + 1);
	const run = passed.map(literalArg);
	if (run.length > 0 && !run.includes(null)) return { lits: [run.join("/")] };
	const [only] = passed;
	if (passed.length !== 1 || !only || !IDENT.test(only)) return null;
	return boundElements({ ...scan, site: call.at }, only);
}

/**
 * @param {SiteScan} scan
 * @param {string} name
 * @returns {{ fn: string, open: number, at: number } | undefined}
 */
function nearestDeclaring(scan, name) {
	let nearest;
	for (const h of scan.source.matchAll(FUNCTION_HEAD)) {
		const fn = h[1] ?? h[2];
		const open = (h.index ?? 0) + h[0].length - 1;
		if (open > scan.site) break;
		const at = fn ? paramIndex(scan.source, open, name) : -1;
		if (fn && at !== -1) nearest = { fn, open, at };
	}
	return nearest;
}

/** @param {SiteScan} scan @param {string} name @returns {Elements | null} */
function boundValues(scan, name) {
	const walked = boundElements(scan, name);
	if (walked) return walked;
	return paramValues(scan, name);
}

/** @param {string} init @returns {string | null} */
function initSegment(init) {
	const lit = literalArg(init);
	if (lit !== null || !PATH_CALL.test(init)) return lit;
	const open = init.indexOf("(");
	if (closeOf(init, open) !== init.length) return null;
	const lits = topLevelArgs(init.slice(open + 1, -1)).map(literalArg);
	return lits.length === 0 || lits.includes(null) ? null : lits.join("/");
}

/** @param {SiteScan} scan @param {string} name @param {number} hops @returns {string[] | null} */
function declaredSegments(scan, name, hops) {
	if (isShadowed(scan, name)) return null;
	const inits = hops > 0 ? declInits(scan, name).map(initSegment) : [];
	if (inits.length > 0 && !inits.includes(null))
		return /** @type {string[]} */ (inits);
	const imported = inits.length === 0 ? scan.consts.get(name) : undefined;
	return imported === undefined ? null : [imported];
}

/**
 * @param {SiteScan} scan
 * @param {string} arg
 * @param {number} hops
 * @returns {string[] | { unseen: string } | { listed: string[], name: string }}
 */
function segmentsOf(scan, arg, hops) {
	const lit = literalArg(arg) ?? QUOTED.exec(arg)?.[2] ?? null;
	if (lit !== null) return [lit];
	const spread = /^\.\.\.\s*(\S+)$/.exec(arg)?.[1];
	if (spread !== undefined) {
		const bound = IDENT.test(spread) ? boundValues(scan, spread) : null;
		return bound && "lits" in bound ? bound.lits : { unseen: SHAPE.spread };
	}
	if (arg.startsWith("`")) return { unseen: SHAPE.template };
	if (!IDENT.test(arg)) return { unseen: SHAPE.computed };
	const declared = declaredSegments(scan, arg, hops);
	if (declared) return declared;
	const bound = boundValues(scan, arg);
	if (!bound)
		return isCallerPassed(scan, arg) ? [] : { unseen: SHAPE.variable(arg) };
	return "lits" in bound ? bound.lits : { listed: bound.listed, name: arg };
}

/**
 * workflow-core#7426
 * @param {SiteScan} scan
 * @param {string} name
 */
function isCallerPassed(scan, name) {
	if (!scan.production) return false;
	const code = scan.source;
	const fn = enclosingParamOwner(code, name, scan.site);
	return (
		fn !== null &&
		!fn.isCallback &&
		!fn.isModuleFed &&
		!isRebound(code, name, scan.declared()) &&
		!buildUpdated(name).test(code)
	);
}

const COMPOUND_ASSIGN = "(?:\\*\\*|<<|>>>?|\\?\\?|&&|\\|\\||[-+*/%&|^])=";

/** @param {string} name */
const buildUpdated = (name) =>
	new RegExp(
		`${buildAssignedName(name)}(?:${COMPOUND_ASSIGN}|\\+\\+|--)|(?:\\+\\+|--)\\s*${escapeRe(name)}(?![\\w$])|\\bfor\\s*\\(\\s*${escapeRe(name)}\\s+(?:of|in)\\b`,
	);

/**
 * @param {string} code
 * @param {string} name
 * @param {number} site
 * @returns {{ isCallback: boolean, isModuleFed: boolean } | null}
 */
function enclosingParamOwner(code, name, site) {
	let inner = null;
	for (const g of paramGroups(code)) {
		if (g.open >= site) break;
		if (g.word === "catch" || !g.names.includes(name)) continue;
		if (bodyEnd(code, g.close) > site) inner = g;
	}
	if (!inner) return null;
	const head = functionHead(code, inner);
	return {
		isCallback: head.isExpression && "(,?".includes(head.lead),
		isModuleFed: isModuleFed(code, head.name),
	};
}

/**
 * @param {string} code
 * @param {ParamGroup} g
 * @returns {{ name: string, lead: string, isExpression: boolean }}
 */
function functionHead(code, { open, word, start }) {
	const keyword = wordBefore(code, start);
	const named = word !== "" && word !== "async" && word !== "function";
	const isExpression = !named || keyword.word === "function";
	let at = word === "" ? open : start;
	if (named && keyword.word === "function") at = keyword.start;
	const before = code.slice(0, at).trimEnd();
	const lead = before.slice(-1);
	const bound =
		lead === ":" || lead === "="
			? wordBefore(before, before.length - 1).word
			: "";
	return { name: named ? word : bound, lead, isExpression };
}

/** @param {string} code @param {string} name */
function isModuleFed(code, name) {
	if (!name) return false;
	const spans = inertSpans(code);
	const lists = [...code.matchAll(EXPORT_LIST)].map((m) => ({
		from: m.index ?? 0,
		to: (m.index ?? 0) + m[0].length,
	}));
	const uses = [
		...code.matchAll(
			new RegExp(`(?<![\\w$.])${escapeRe(name)}(?![\\w$])`, "g"),
		),
	]
		.map((m) => m.index ?? 0)
		.filter(
			(at) => isCode(spans, at) && !lists.some((l) => l.from < at && at < l.to),
		);
	return uses.length > 1;
}

/** @param {string} code @param {number} close @returns {number} */
function bodyEnd(code, close) {
	const arrow = code.indexOf("=>", close);
	const brace = code.indexOf("{", close);
	const isBlock =
		brace !== -1 &&
		(arrow === -1 || brace < arrow || /^\s*\{/.test(code.slice(arrow + 2)));
	if (isBlock) {
		const open =
			arrow !== -1 && arrow < brace ? code.indexOf("{", arrow) : brace;
		const end = closeOf(code, open);
		return end === -1 ? code.length : end;
	}
	return declarationEnd(code, arrow + 2);
}

/** @param {Resolution[]} bases @param {string[]} tails @returns {Resolution[]} */
function joinAll(bases, tails) {
	return bases.flatMap((b) => {
		if ("unseen" in b) return [b];
		return tails.flatMap((t) => {
			const r = resolveDirPath(b.path ? b.path.split("/") : [], t);
			return r === null ? [] : [/** @type {Resolution} */ ({ path: r })];
		});
	});
}

/** @param {SiteScan} scan @param {string} call @param {number} hops @returns {Resolution[]} */
function resolveJoin(scan, call, hops) {
	const open = call.indexOf("(");
	if (closeOf(call, open) !== call.length) return [];
	const [base, ...rest] = topLevelArgs(call.slice(open + 1, -1));
	const bases = base === undefined ? [] : resolveExpr(scan, base, hops);
	if (bases.length === 0 || DIR_CLASS_CALL.test(call)) return [];
	let tails = [""];
	for (const [i, arg] of rest.entries()) {
		const segs = segmentsOf(scan, arg, hops);
		if ("listed" in segs) {
			const unseen = { unseen: SHAPE.variable(segs.name) };
			if (i < rest.length - 1)
				return bases.map((b) => ("unseen" in b ? b : unseen));
			return joinAll(bases, tails).flatMap((p) => {
				if ("unseen" in p) return [p];
				return segs.listed.includes(p.path) ? [] : [unseen];
			});
		}
		if (!Array.isArray(segs))
			return bases.map((b) => ("unseen" in b ? b : segs));
		tails = tails
			.flatMap((t) => segs.map((s) => (t ? `${t}/${s}` : s)))
			.slice(0, MAX_ALTERNATIVES);
	}
	return joinAll(bases, tails);
}

const TEMPLATE_HEAD = /^`\$\{([^}`]+)\}([^`]*)`$/;

/** @param {SiteScan} scan @param {string} tpl @param {number} hops @returns {Resolution[]} */
function resolveTemplate(scan, tpl, hops) {
	const m = TEMPLATE_HEAD.exec(tpl);
	if (!m) return [];
	const bases = resolveExpr(scan, requiredGroup(m, 1, TEMPLATE_HEAD), hops);
	const tail = requiredGroup(m, 2, TEMPLATE_HEAD);
	if (/^[A-Za-z0-9_./-]*$/.test(tail)) return joinAll(bases, [tail]);
	return bases.length > 0 ? [{ unseen: SHAPE.template }] : [];
}

/** @param {string} e @returns {string | null} */
function spreadRunHead(e) {
	if (e.startsWith("[") && /^\]\s*\.join\(/.test(e.slice(closeOf(e, 0) - 1)))
		return topLevelArgs(e.slice(1, closeOf(e, 0) - 1))[0] ?? null;
	return (
		new RegExp(`^(${IDENT_SRC}|${ROOT_CALLS}|process\\.cwd\\(\\))\\s*\\+`).exec(
			e,
		)?.[1] ?? null
	);
}

/**
 * @param {SiteScan} scan
 * @param {string} expr
 * @param {number} [hops]
 * @returns {Resolution[]}
 */
function resolveExpr(scan, expr, hops = TRACE_HOPS) {
	const e = expr.trim();
	if (PATH_CALL.test(e)) return resolveJoin(scan, e, hops);
	if (e.startsWith("`")) return resolveTemplate(scan, e, hops);
	if (DIRNAME_ANCHORS.has(e)) return [{ path: scan.dir }];
	if (ROOT_CALL.test(e))
		return scan.production?.isRedirected(e) ? [] : [{ path: "" }];
	const run = spreadRunHead(e);
	if (run !== null)
		return resolveExpr(scan, run, hops).length > 0
			? [{ unseen: SHAPE.otherCall }]
			: [];
	return IDENT.test(e) ? resolveName(scan, e, hops) : [];
}

/** @param {SiteScan} scan @param {string} name @param {number} hops @returns {Resolution[]} */
function resolveName(scan, name, hops) {
	const inits = isShadowed(scan, name) ? [] : declInits(scan, name);
	if (inits.length === 0)
		return ROOT_NAME.test(name) && !isCallerPassed(scan, name)
			? [{ path: "" }]
			: [];
	return hops > 0 ? inits.flatMap((i) => resolveExpr(scan, i, hops - 1)) : [];
}

/**
 * @param {SiteScan} scan
 * @param {string} arg
 * @param {boolean} listing
 * @returns {string | null}
 */
function readShape(scan, arg, listing) {
	for (const r of resolveExpr(scan, arg)) {
		if ("unseen" in r) return r.unseen;
		if (!listing) {
			if (scan.tracked.has(r.path) && !scan.seen(r.path)) return SHAPE.composed;
			continue;
		}
		const prefix = r.path ? `${r.path}/` : "";
		const under = listTracked(scan.tracked, { prefix }, filterOf);
		if (under.length > 0 && !under.some(scan.seen)) return SHAPE.listing;
	}
	return null;
}

const GIT_CALL =
	/\b(?:execFileSync|execFile|spawnSync|spawn)\(\s*["']git["']\s*,\s*$/;

/** @param {SiteScan} scan @param {number} after */
function isRunInRepo(scan, after) {
	const opts = /^\s*,\s*\{/.exec(scan.source.slice(after));
	if (!opts) return true;
	const open = after + opts[0].length - 1;
	const close = closeOf(scan.source, open);
	if (close === -1) return false;
	const cwd = optionCwd(scan.source.slice(open, close));
	return cwd === null || resolveExpr(scan, cwd).length > 0;
}

/** @param {string} opts */
function optionCwd(opts) {
	if (!opts.startsWith("{")) return null;
	for (const entry of topLevelArgs(opts.slice(1, -1))) {
		const cwd = /^cwd\b\s*(?::\s*(\S[\s\S]*))?$/.exec(entry);
		if (cwd) return cwd[1] ?? "cwd";
	}
	return null;
}

/** @param {SiteScan} scan @param {string[]} elements @returns {string | null} */
function listingShape(scan, elements) {
	if (isGrepReadingFlagFile(elements)) return SHAPE.grepFlags;
	if (splitListing(elements).flags.some((el) => GREP_UNTRACKED.test(el)))
		return SHAPE.wholeTree;
	const { specs, unreadable } = parsePathspecs(scan.source, elements);
	if (unreadable) return SHAPE.pathspec;
	const isRoot = (/** @type {string} */ sp) => resolveDirPath([], sp) === "";
	return specs.length === 0 || specs.some(isRoot) ? SHAPE.wholeTree : null;
}

/**
 * @param {SiteScan} scan
 * @param {string[]} dirArgs
 * @param {string[]} specs
 * @returns {boolean}
 */
function isDirUnseen(scan, dirArgs, specs) {
	const dirs = foldDirArgs([""], dirArgs, (v) => {
		const found = resolveExpr(scan, v);
		if (found.length === 0 || found.some((r) => "unseen" in r)) return null;
		return found.flatMap((r) => ("path" in r ? [r.path] : []));
	});
	if (dirs === null) return true;
	return dirs.some((dir) => {
		const listed = listTracked(scan.tracked, { specs, dir }, filterOf);
		return listed.length > 0 && !listed.some(scan.seen);
	});
}

/** @typedef {{ at: number, shape: string }} Found */

/** @param {SiteScan} test @param {RegExpExecArray} m @returns {Found | null} */
function readCallShape(test, m) {
	const call = readCallArg(test, m);
	if (!call) return null;
	const scan = { ...test, site: call.site };
	const listing = requiredGroup(m, 1, READ_CALL).startsWith("readdir");
	const shape = readShape(scan, call.arg, listing);
	return shape ? { at: call.site, shape } : null;
}

/**
 * @param {SiteScan} scan
 * @param {RegExpExecArray} m
 * @returns {{ site: number, arg: string } | null}
 */
function readCallArg(scan, m) {
	const site = m.index ?? 0;
	if (!isCode(scan.spans, site)) return null;
	const open = site + m[0].length - 1;
	const close = closeOf(scan.source, open);
	if (close === -1) return null;
	const [arg] = topLevelArgs(scan.source.slice(open + 1, close - 1));
	return arg === undefined ? null : { site, arg };
}

/** @param {SiteScan} test @param {RegExpExecArray} m @returns {Found | null} */
function listingCallShape(test, m) {
	const scan = { ...test, site: m.index ?? 0 };
	const listing = parseGitListing(scan.source, scan.site);
	if (!isCode(scan.spans, scan.site) || !listing) return null;
	if (!GIT_CALL.test(scan.source.slice(0, scan.site))) return null;
	const { elements, dirArgs, unread } = listing;
	const rooted = dirArgs.length > 0 && literalArg(dirArgs[0] ?? "") === null;
	if (!rooted && !isRunInRepo(scan, listing.close)) return null;
	const unseenDir = () =>
		isDirUnseen(scan, dirArgs, parsePathspecs(scan.source, elements).specs);
	const shape =
		(unread ? SHAPE.gitOption : null) ??
		listingShape(scan, elements) ??
		(dirArgs.length > 0 && unseenDir() ? SHAPE.gitDir : null);
	return shape ? { at: scan.site, shape } : null;
}

/**
 * @param {string} text
 * @param {TrackedPaths} tracked
 * @param {string} self
 * @param {ScanResolvers} known
 * @returns {Site[]}
 */
function unseenSitesFor(text, tracked, self, known) {
	if (!READ_OR_LIST.test(text)) return [];
	const source = spellUrlPaths(text);
	if (!ANCHOR.test(source) && !DIRNAME.test(source)) return [];
	const scan = buildSiteScan(self, source, tracked, known);
	const found = [
		...[...source.matchAll(READ_CALL)].map((m) => readCallShape(scan, m)),
		...[...source.matchAll(GIT_LISTING)].map((m) => listingCallShape(scan, m)),
	];
	return found
		.filter((f) => f !== null)
		.map(({ at, shape }) => ({
			line: source.slice(0, at).split("\n").length,
			shape,
		}))
		.sort((a, b) => a.line - b.line);
}

/** @param {string} source */
const isFullSweepOnly = (source) =>
	FULL_SWEEP_ONLY.test(headerOf(source, inertSpans(source)));

/**
 * @param {Map<string, Set<string>>} byDoc
 * @param {string} p
 * @param {string} t
 * @returns {void}
 */
function addReader(byDoc, p, t) {
	const readers = byDoc.get(p) ?? new Set();
	readers.add(t);
	byDoc.set(p, readers);
}

/** workflow-core#5575 @param {string} p */
const isTestSupport = (p) => isTestKind(p) && !isJsTestFile(p);

/**
 * @typedef {{ reads: string[], imports: string[] }} HelperScan
 * @typedef {(p: string) => Map<string, string>} ConstsOf
 */

/**
 * @param {string} t
 * @param {string[]} imports
 * @param {(p: string) => HelperScan} helperScan
 * @returns {string[]}
 */
function helpersOf(t, imports, helperScan) {
	const seen = new Set([t]);
	const queue = [...imports];
	while (queue.length > 0) {
		const helper = /** @type {string} */ (queue.pop());
		if (seen.has(helper)) continue;
		seen.add(helper);
		queue.push(...helperScan(helper).imports);
	}
	seen.delete(t);
	return [...seen].sort();
}

const NO_FIXTURE_VALUE =
	"(?:undefined|null|string|void\\s+0|\\(\\s*undefined\\s*\\)|\"\"|''|``)(?![\\w$])";

/** @param {string} name */
const buildEnvWrite = (name) => {
	const unset = `(?!\\s*${NO_FIXTURE_VALUE})`;
	const bare = `(?<![?\\w$.]\\s*|\\b(?:const|let|var)\\s+)(?:[\\w$]+\\.)*${name}\\s*(?::|=(?!=))`;
	const quoted = `(["'\`])${name}\\1\\s*:`;
	const stub = `stubEnv\\(\\s*(["'\`])${name}\\2\\s*,`;
	return new RegExp(`(?:${bare}|${quoted}|${stub})${unset}`, "g");
};

/** @type {Map<string, RegExp>} */
const ROOT_REDIRECTS = new Map([
	["hostRoot()", buildEnvWrite("CLAUDE_PROJECT_DIR")],
	["worktreeRoot()", buildEnvWrite("CLAUDE_PROJECT_DIR")],
	["coreRoot()", buildEnvWrite("WFC_SCRIPT_ROOT")],
	["process.cwd()", /\bprocess\.chdir\(/g],
]);

/** @param {string} source @param {RegExp} redirect */
function hasRedirect(source, redirect) {
	const spans = inertSpans(source);
	return [...source.matchAll(redirect)].some(
		(m) =>
			isCode(spans, (m.index ?? 0) + m[0].length - 1) &&
			!isInPattern(source, m.index ?? 0),
	);
}

/** @param {string} source @param {number} at */
function isInPattern(source, at) {
	let depth = 0;
	for (let i = at - 1; i >= 0; i--) {
		const c = source.charAt(i);
		if (c === "}") depth++;
		else if (c === "{" && depth-- === 0) {
			const close = closeOf(source, i);
			return close !== -1 && /^\s*=(?![=>])/.test(source.slice(close));
		}
	}
	return false;
}

/**
 * workflow-core#7426
 * @param {string[]} testAndKitSources
 * @returns {ProductionScan}
 */
const buildProductionScan = (testAndKitSources) => ({
	isRedirected: (root) => {
		const redirect = ROOT_REDIRECTS.get(root);
		return (
			!!redirect && testAndKitSources.some((s) => hasRedirect(s, redirect))
		);
	},
});

/**
 * @param {string} t
 * @param {string[]} helpers
 * @param {{ tracked: TrackedPaths, read: (p: string) => string, constsOf: ConstsOf }} ctx
 * @param {SharedResolvers} known
 * @returns {HelperSite[]}
 */
function helperSites(t, helpers, { tracked, read, constsOf }, known) {
	// workflow-core#5855
	const kits = helpers.filter(
		(h) => isTestSupport(h) && h !== PROGRAM_LIBS_HOME,
	);
	const sources = new Map([t, ...kits].map((p) => [p, read(p)]));
	const loaded = new Set(
		[...sources].flatMap(([p, s]) => [
			...importedHelpers(runtimeImportText(blankComments(s)), p, tracked),
		]),
	);
	const modules = helpers.filter((h) => !isTestKind(h) && loaded.has(h));
	const moduleScan = buildProductionScan([...sources.values()]);
	/** @param {string} h @param {ProductionScan} [production] */
	const sitesIn = (h, production) =>
		unseenSitesFor(read(h), tracked, h, {
			...known,
			consts: constsOf(h),
			...(production ? { production } : {}),
		}).map((s) => ({ ...s, in: h }));
	return [
		...kits.flatMap((h) => sitesIn(h)),
		...modules.flatMap((h) => sitesIn(h, moduleScan)),
	];
}

/**
 * @param {string} helper
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @param {Map<string, string>} consts
 * @returns {HelperScan}
 */
function scanHelper(helper, source, tracked, consts) {
	const code = blankComments(source);
	const reads = edgesFor(code, tracked, helper, consts.values());
	if (!isTestSupport(helper)) return { reads, imports: [] };
	return {
		reads: [...reads, ...declaredReads(source, tracked, helper)],
		imports: [...importedHelpers(code, helper, tracked)],
	};
}

const PROGRAM_LIBS = "readProgramLibs(";

const PROGRAM_LIBS_CALL = new RegExp(`\\b${escapeRe(PROGRAM_LIBS)}`, "g");

const PROGRAM_LIBS_HOME = "scripts/lib-closure-fixture.ts";

const PROGRAM_DIR = path.posix.dirname(PROGRAM_LIBS_HOME);

/**
 * @param {TrackedPaths} tracked
 * @param {(p: string) => string[]} requiresOf
 * @returns {(program: string) => string[] | null}
 */
const buildLibsResolver = (tracked, requiresOf) => {
	/** @type {import("./program-libs.js").ScriptsDir} */
	const dir = {
		requires: (rel) => requiresOf(`${PROGRAM_DIR}/${rel}`),
		exists: (rel) => tracked.has(`${PROGRAM_DIR}/${rel}`),
	};
	return (program) => (dir.exists(program) ? programLibs(program, dir) : null);
};

/**
 * @param {SiteScan} scan
 * @param {string} text
 * @param {number} open
 * @param {number} hops
 * @returns {string[]}
 */
function programsNamed(scan, text, open, hops) {
	const close = closeOf(text, open);
	if (close === -1) return [];
	const [arg] = topLevelArgs(text.slice(open + 1, close - 1));
	if (arg === undefined) return [];
	const segs = segmentsOf(scan, arg, hops);
	return Array.isArray(segs) ? segs : [];
}

/**
 * @param {string} file
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @returns {string[][]}
 */
function programLibCalls(file, source, tracked) {
	if (!source.includes(PROGRAM_LIBS)) return [];
	const code = blankComments(source);
	const scan = buildSiteScan(file, code, tracked);
	return [...code.matchAll(PROGRAM_LIBS_CALL)]
		.map((m) => (m.index ?? 0) + m[0].length - 1)
		.filter((open) => isCode(scan.spans, open))
		.map((open) => [
			`${file}:${code.slice(0, open).split("\n").length}: readProgramLibs names`,
			...programsNamed({ ...scan, site: open }, code, open, TRACE_HOPS),
		]);
}

/**
 * workflow-core#5855
 * @param {string[][]} calls
 * @param {(program: string) => string[] | null} libsOf
 * @returns {{ reads: string[], warnings: string[] }}
 */
function programLibReads(calls, libsOf) {
	const reads = new Set();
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

/**
 * @param {Set<string>} found
 * @param {string} t
 * @param {(p: string) => string[]} launches
 * @returns {void}
 */
function addLaunches(found, t, launches) {
	for (const sh of [...found].filter((p) => p.endsWith(".sh")))
		for (const p of launches(sh)) if (p !== t) found.add(p);
}

const PATCH_TARGET = /^(?:---|\+\+\+) [ab]\/([^\t\n]+)/gm;

/**
 * @param {Set<string>} reads
 * @param {TrackedPaths} tracked
 * @param {(p: string) => string} read
 * @returns {string[]}
 */
const readPatchTargets = (reads, tracked, read) =>
	[...reads]
		.filter((p) => p.endsWith(".patch"))
		.flatMap((p) => [...read(p).matchAll(PATCH_TARGET)])
		.map((m) => requiredGroup(m, 1, PATCH_TARGET))
		.filter((p) => tracked.has(p));

const SHELL_PATH =
	/(?:^|[\s="'(:<>|;])(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?\/)?(?:\.\/)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]*[A-Za-z0-9_-]|[A-Za-z0-9_-]+\.[A-Za-z0-9]+)/g;

/** @param {string} source @param {TrackedPaths} tracked @returns {string[]} */
function shellReadsOf(source, tracked) {
	const out = new Set();
	for (const m of shellOperands(source).matchAll(SHELL_PATH)) {
		const p = requiredGroup(m, 1, SHELL_PATH);
		if (tracked.has(p)) out.add(p);
	}
	return [...out].sort();
}

/**
 * @param {string} file
 * @param {string} source
 * @param {TrackedPaths} tracked
 * @param {ConstsOf} constsOf
 * @returns {string[]}
 */
function fileReadsOf(file, source, tracked, constsOf) {
	if (!NODE_SCRIPT.test(file)) return shellReadsOf(source, tracked);
	if (!FILE_READ.test(source)) return [];
	return nodeReadsOf(file, source, tracked, constsOf(file));
}

/**
 * @param {string} file
 * @param {string} text
 * @param {TrackedPaths} tracked
 * @param {Map<string, string>} consts
 * @returns {string[]}
 */
function nodeReadsOf(file, text, tracked, consts) {
	const source = spellUrlPaths(text);
	const scan = buildSiteScan(file, source, tracked, { consts });
	const out = new Set();
	for (const m of source.matchAll(READ_CALL)) {
		if (requiredGroup(m, 1, READ_CALL).startsWith("readdir")) continue;
		const call = readCallArg(scan, m);
		if (!call) continue;
		const bare = literalArg(call.arg)?.replace(/^\.\//, "");
		if (bare !== undefined && tracked.has(bare)) out.add(bare);
		for (const r of resolveExpr({ ...scan, site: call.site }, call.arg))
			if ("path" in r && r.path !== file && tracked.has(r.path))
				out.add(r.path);
	}
	return [...out].sort();
}

/**
 * @param {Map<string, Map<string, number>>} byClosure
 * @param {string} t
 * @param {Map<string, number>} depths
 * @returns {void}
 */
function addClosure(byClosure, t, depths) {
	for (const [d, depth] of depths) {
		const readers = byClosure.get(d) ?? new Map();
		readers.set(t, depth);
		byClosure.set(d, readers);
	}
}

/**
 * @param {Map<string, Set<string>>} byDoc
 * @param {Map<string, Map<string, number>>} byClosure
 * @param {Set<string>} esm
 * @returns {void}
 */
function addNearestReaders(byDoc, byClosure, esm) {
	for (const [p, readers] of byClosure) {
		if (byDoc.has(p) || esm.has(p) || isJsTestFile(p)) continue;
		const nearest = Math.min(...readers.values());
		for (const [t, depth] of readers)
			if (depth === nearest) addReader(byDoc, p, t);
	}
}

/**
 * @typedef {"loads" | "reads" | "launches" | "requires" | "programs" | "helper" | "names" | "test" | "esm"} ParseKind
 * @typedef {(kind: ParseKind, fn: (p: string) => string[][]) => (p: string) => string[][]} Parse
 * @typedef {{ of: (kind: ParseKind) => import("./derive-ledger.mts").ParseStore }} ParseCache
 * @typedef {{ found: Set<string>, depths: Map<string, number>, sites: (Site | HelperSite)[] }} Derivation
 */

/**
 * @param {import("./derive-ledger.mts").ReadLedger} ledger
 * @param {ParseCache | null} cache
 * @returns {{ parse: Parse, parsed: Set<string>, files: Set<string> }}
 */
function buildParses(ledger, cache) {
	/** @type {Set<string>} */
	const parsed = new Set();
	/** @type {Set<string>} */
	const files = new Set();
	/** @type {Parse} */
	const parse = (kind, fn) => {
		const held = cache?.of(kind);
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
	};
	return { parse, parsed, files };
}

/**
 * @param {TrackedPaths} tracked
 * @param {(p: string) => string} given
 * @param {import("./derive-ledger.mts").ReadLedger} ledger
 * @param {Parse} parse
 * @returns {{ derive: (t: string, opts?: { sites?: boolean }) => Derivation,
 *   importsOf: (p: string) => string[] }}
 */
function buildDeriver(tracked, given, ledger, parse) {
	/** @param {string} p */
	const read = (p) => {
		ledger.file(p);
		return given(p);
	};
	/** @type {<T>(fn: (p: string) => T) => (p: string) => T} */
	const once = (fn) => traced(ledger, fn);
	/** @type {(kind: ParseKind, fn: (p: string) => string[]) => (p: string) => string[]} */
	const parseList = (kind, fn) => {
		const lists = parse(kind, (p) => [fn(p)]);
		return (p) => entryAt(lists(p), 0, `${kind} parse`);
	};
	const literalOf = buildLiteralOf(given, ledger);
	const constsOf = once((p) =>
		readImportedConstants(blankComments(read(p)), p, tracked, literalOf),
	);
	const loadsOf = parseList("loads", (p) => {
		const found = scriptDeps(p, read(p), tracked);
		ledger.warn(found.warnings);
		return found.deps;
	});
	const readsOf = parseList("reads", (p) => {
		const loaded = new Set(loadsOf(p));
		return fileReadsOf(p, read(p), tracked, constsOf).filter(
			(r) => !loaded.has(r),
		);
	});
	const launchesOf = parseList("launches", (p) =>
		parseEdges(p, read(p), {
			kinds: ["launch"],
			isFile: (c) => tracked.has(c),
		}).map((e) => e.to),
	);
	const programLibsOf = once(
		buildLibsResolver(
			tracked,
			parseList("requires", (p) => localRequires(read(p))),
		),
	);
	const programCallsOf = parse("programs", (p) =>
		programLibCalls(p, read(p), tracked),
	);
	const programReadsOf = once((p) => {
		const found = programLibReads(programCallsOf(p), programLibsOf);
		ledger.warn(found.warnings);
		return found.reads;
	});
	const helperLists = parse("helper", (h) => {
		const source = read(h);
		if (isTestSupport(h)) ledger.warn(untrackedLoads(source, tracked, h));
		const { reads, imports } = scanHelper(h, source, tracked, constsOf(h));
		return [reads, imports];
	});
	// workflow-core#5946
	const helperScan = once((h) => {
		const lists = helperLists(h);
		return {
			reads: [...entryAt(lists, 0, "helper reads"), ...programReadsOf(h)],
			imports: entryAt(lists, 1, "helper imports"),
		};
	});
	const testLists = parse("test", (t) => {
		const source = read(t);
		ledger.warn(untrackedLoads(source, tracked, t));
		return [
			[...edgesFor(source, tracked, t, constsOf(t).values())],
			[...importedHelpers(source, t, tracked)],
			[...directImports(source, t, tracked)],
		];
	});
	const importsOf = parseList("esm", (p) => [
		...vitestImports(read(p), p, tracked),
	]);
	const coreEdges = buildCoreEdges(tracked, read, { once, parse });
	const loadsRules = once((p) => loadsRuleText(read(p), tracked, p));
	const ruleIdsOf = once((p) => ruleEdgesFor(read(p), tracked));
	/** @param {string} t @param {string[]} helpers */
	const ruleEdges = (t, helpers) => {
		const loading = helpers.filter(loadsRules);
		if (loadsRules(t)) return [t, ...helpers].flatMap(ruleIdsOf);
		return loading.length > 0 ? [t, ...loading].flatMap(ruleIdsOf) : [];
	};
	/** @type {(t: string, opts?: { sites?: boolean }) => Derivation} */
	const derive = (t, { sites: findSites = false } = {}) => {
		const source = read(t);
		const lists = testLists(t);
		const own = entryAt(lists, 0, "test reads");
		const helperImports = entryAt(lists, 1, "test helper imports");
		const imports = entryAt(lists, 2, "test imports");
		const helpers = helpersOf(t, helperImports, helperScan);
		const found = new Set([
			...own,
			...programReadsOf(t),
			...helpers.flatMap((h) => helperScan(h).reads).filter((p) => p !== t),
			...ruleEdges(t, helpers),
		]);
		for (const p of readPatchTargets(found, tracked, read))
			if (p !== t) found.add(p);
		for (const p of coreEdges(source, found, imports)) found.add(p);
		addLaunches(found, t, (sh) =>
			launchesOf(sh).flatMap((to) => [to, ...loadsOf(to)]),
		);
		const depths = closureDepths(t, found, loadsOf, readsOf);
		for (const p of ownModules(t, tracked)) found.add(p);
		if (!findSites || isFullSweepOnly(source))
			return { found, depths, sites: [] };
		/** @type {Set<string> | undefined} */
		let reached;
		const seen = (/** @type {string} */ p) => {
			if (found.has(p)) return true;
			reached ??= esmReach([t], importsOf);
			return reached.has(p);
		};
		const known = { seen, libsOf: programLibsOf };
		const sites = [
			...unseenSitesFor(source, tracked, t, { ...known, consts: constsOf(t) }),
			...helperSites(t, helpers, { tracked, read, constsOf }, known),
		];
		return { found, depths, sites };
	};
	return { derive, importsOf };
}

/**
 * @param {Set<string>} tracked
 * @param {(p: string) => string} read
 * @param {{ sites?: boolean, cache?: ParseCache | null }} [opts]
 * @returns {{ edges: Record<string, string[]>, anchored: number, tests: number, warnings: string[], unseen: Record<string, (Site | HelperSite)[]>, parsed: string[], files: number }}
 */
function buildManifest(tracked, read, { sites = false, cache = null } = {}) {
	const tests = [...tracked].filter(isJsTestFile).sort();
	/** @type {Map<string, Set<string>>} */
	const byDoc = new Map();
	/** @type {Map<string, Map<string, number>>} */
	const byClosure = new Map();
	const kept = sites ? null : cache;
	const ledger = newLedger();
	const { parse, parsed, files } = buildParses(ledger, kept);
	const { derive, importsOf } = buildDeriver(
		kept ? new TracedPaths(tracked, ledger, filterOf) : tracked,
		read,
		ledger,
		parse,
	);
	/** @type {Record<string, (Site | HelperSite)[]>} */
	const unseen = {};
	for (const t of tests) {
		const d = derive(t, { sites });
		addClosure(byClosure, t, d.depths);
		for (const p of d.found) addReader(byDoc, p, t);
		if (d.sites.length > 0) unseen[t] = d.sites;
	}
	if (sites) addPythonSites(unseen, tracked, read);
	addNearestReaders(byDoc, byClosure, esmReach(tests, importsOf));
	const edges = sortedEdges(byDoc);
	const anchored = new Set([...byDoc.values()].flatMap((r) => [...r])).size;
	return {
		edges,
		anchored,
		tests: tests.length,
		warnings: ledger.warnings(),
		unseen,
		parsed: [...parsed].sort(),
		files: files.size,
	};
}

/**
 * @param {Record<string, (Site | HelperSite)[]>} unseen
 * @param {Set<string>} tracked
 * @param {(p: string) => string} read
 * @returns {void}
 */
function addPythonSites(unseen, tracked, read) {
	for (const t of [...tracked].filter((p) => PY_TEST_FILE.test(p)).sort()) {
		const found = pythonUnseenSites(read(t), t, tracked);
		if (found.length > 0) unseen[t] = found;
	}
}

/**
 * @param {Map<string, Set<string>>} byDoc
 * @returns {Record<string, string[]>}
 */
function sortedEdges(byDoc) {
	/** @type {Record<string, string[]>} */
	const edges = {};
	for (const [p, readers] of [...byDoc].sort(([a], [b]) => byCodeUnit(a, b)))
		edges[p] = [...readers].sort();
	return edges;
}

/**
 * @param {string} test
 * @param {Set<string>} reads
 * @param {(p: string) => string[]} loads
 * @param {(p: string) => string[]} scriptReads
 * @returns {Map<string, number>}
 */
function closureDepths(test, reads, loads, scriptReads) {
	/** @type {Map<string, number>} */
	const depths = new Map();
	/** @param {string} d @param {number} depth */
	const record = (d, depth) => {
		if (d === test || reads.has(d) || depths.has(d)) return false;
		depths.set(d, depth);
		return true;
	};
	let frontier = [...reads].filter(isScript);
	for (let depth = 1; frontier.length > 0; depth++) {
		/** @type {string[]} */
		const next = [];
		for (const s of frontier) {
			for (const d of loads(s))
				if (record(d, depth) && isScript(d)) next.push(d);
			for (const d of scriptReads(s)) record(d, depth);
		}
		frontier = next;
	}
	return depths;
}

/**
 * @param {string[]} tests
 * @param {(p: string) => string[]} importsOf
 * @returns {Set<string>}
 */
function esmReach(tests, importsOf) {
	const reached = new Set();
	const queue = [...tests];
	while (queue.length > 0) {
		const p = /** @type {string} */ (queue.pop());
		if (!/\.(?:tsx?|[mc]?js)$/.test(p)) continue;
		for (const d of importsOf(p))
			if (!reached.has(d)) {
				reached.add(d);
				queue.push(d);
			}
	}
	return reached;
}

/** @param {string[]} changed @param {Record<string, string[]>} edges @returns {string[]} */
function testsReading(changed, edges) {
	const out = new Set();
	for (const p of changed) for (const t of edges[p] ?? []) out.add(t);
	return [...out].sort();
}

/**
 * @param {string} source
 * @param {string} self
 * @param {TrackedPaths} tracked
 * @returns {Set<string>}
 */
const directImports = (source, self, tracked) =>
	new Set([
		...importedHelpers(source, self, tracked),
		...importedHelpers(source, self, tracked, ESM_IMPORT),
	]);

/**
 * @param {string} root
 * @param {string[]} args
 */
const gitOut = (root, args) =>
	execGit(args, {
		cwd: root,
		timeout: GIT_TIMEOUT_MS,
	});

/** @param {string} root @param {string[]} args */
const gitList = (root, args) =>
	gitOut(root, args).toString("utf8").split("\0").filter(Boolean);

/** @param {string} root */
function readWorkingTree(root) {
	const gone = new Set(gitList(root, ["ls-files", "-z", "--deleted"]));
	return {
		tracked: new Set(
			gitList(root, ["ls-files", "-z"]).filter((p) => !gone.has(p)),
		),
		read: (/** @type {string} */ p) =>
			fs.readFileSync(path.join(root, p), "utf8"),
	};
}

module.exports = {
	buildManifest,
	exportedLiteral,
	filterOf,
	directImports,
	gitList,
	testsReading,
	readWorkingTree,
};
