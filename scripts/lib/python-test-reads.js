const path = require("node:path");
const {
	isCloser,
	isOpener,
	logicalLines,
	openAt,
	tokenize,
	topLevelItems,
} = require("./python-lex.js");
const { relativeUnder } = require("./is-under.js");
const { heldInShape } = require("./read-site-shapes.js");

/** @typedef {import("./python-lex.js").Token} Token */
/** @typedef {import("./python-lex.js").Comment} Comment */
/** @typedef {{ line: number, shape: string }} Site */
/**
 * @typedef {{ tokens: Token[], scope: number }} Line
 * @typedef {{ start: number, end: number, params: Set<string> }} Scope
 * @typedef {{ scope: number, rhs: Token[] }} Assign
 * @typedef {{ assigns: Map<string, Assign[]>, structural: Set<string>, scopes: Scope[] }} World
 * @typedef {{ anchor: number | null, free: string[], fstring: boolean, lits: string[] }} Reading
 * @typedef {{ out: Reading, head: number | null, climb: number, headSeen: boolean,
 *  expr: Token[], scope: number }} ExprState
 * @typedef {"children" | "all" | { glob: string } | { rglob: string }} Listing
 * @typedef {{ expr: Token[], listing: Listing | null }} CallSite
 * @typedef {{ tracked: Set<string>, reads: Set<string>, bases: string[] }} JudgeContext
 */

const ROOT = Number.POSITIVE_INFINITY;

const KEYWORDS = new Set([
	"and",
	"as",
	"assert",
	"async",
	"await",
	"case",
	"del",
	"elif",
	"else",
	"except",
	"False",
	"for",
	"if",
	"in",
	"is",
	"lambda",
	"None",
	"not",
	"or",
	"raise",
	"return",
	"True",
	"while",
	"with",
	"yield",
]);

const ANCHOR_CALLS = new Set(["Path.cwd", "pathlib.Path.cwd", "os.getcwd"]);

const CLIMB_CALLS = new Set(["os.path.dirname"]);

const PATH_CALLS = new Set([
	"Path",
	"PurePath",
	"pathlib.Path",
	"pathlib.PurePath",
	"str",
	"os.fspath",
	"os.path.join",
	"os.path.abspath",
	"os.path.realpath",
	"os.path.normpath",
	...CLIMB_CALLS,
]);

const READ_METHODS = new Set(["read_text", "read_bytes", "open"]);

/** @type {Map<string, Listing>} */
const LIST_METHODS = new Map([
	["iterdir", "children"],
	["walk", "all"],
]);

const PATTERN_METHODS = new Set(["glob", "rglob"]);

const READ_FUNCTIONS = new Set(["open", "io.open"]);

/** @type {[string, Listing][]} */
const LIST_FUNCTION_ROWS = [
	["os.listdir", "children"],
	["os.scandir", "children"],
	["os.walk", "all"],
	["glob.glob", { glob: "" }],
	["glob.iglob", { glob: "" }],
];

const LIST_FUNCTIONS = new Map(LIST_FUNCTION_ROWS);

const GLOB_CHAR = /[*?[]/;

const SHAPE = {
	fstring: "an f-string with an interpolation it cannot resolve",
	listing: (/** @type {string} */ dir) =>
		`a listing of \`${dir}/\` naming none or only some of its files`,
};

/** @returns {Reading} */
const buildEmptyReading = () => ({
	anchor: null,
	free: [],
	fstring: false,
	lits: [],
});

/** @param {string} name @returns {Reading} */
const buildFreeReading = (name) => ({ ...buildEmptyReading(), free: [name] });

/**
 * @param {Reading[]} parts
 * @returns {Reading}
 */
const buildMergedReading = (parts) => ({
	anchor: parts.find((p) => p.anchor !== null)?.anchor ?? null,
	free: [...new Set(parts.flatMap((p) => p.free))],
	fstring: parts.some((p) => p.fstring),
	lits: parts.flatMap((p) => p.lits),
});

/**
 * @param {string} source
 * @param {{ tokens: Token[], comments: Comment[] }} lexed
 * @returns {boolean}
 */
function headerIsFullSweepOnly(source, { tokens, comments }) {
	const code = tokens.filter((t) => t.type !== "nl");
	const [doc, afterDoc] = code;
	const isDoc =
		doc?.type === "str" && tokens[tokens.indexOf(doc) + 1]?.type === "nl";
	/** @type {string[]} */
	const header = isDoc ? [doc.text] : [];
	const firstCode = isDoc ? afterDoc : doc;
	const until = firstCode ? firstCode.at : source.length;
	for (const c of comments) if (c.at < until) header.push(c.text);
	return header
		.flatMap((h) => h.split("\n"))
		.some((l) => l.trimStart().startsWith("full-sweep-only:"));
}

/**
 * @param {string} source
 * @returns {boolean}
 */
const isPythonFullSweepOnly = (source) =>
	headerIsFullSweepOnly(source, tokenize(source));

/**
 * @param {Token[]} tokens
 * @returns {Set<string> | null}
 */
function defParams(tokens) {
	const at = tokens[0]?.text === "async" ? 1 : 0;
	if (tokens[at]?.text !== "def" || tokens[at + 1]?.type !== "name")
		return null;
	/** @type {Set<string>} */
	const params = new Set();
	if (tokens[at + 2]?.text !== "(") return params;
	for (const item of topLevelItems(tokens, at + 2)) {
		const named = item.find((t) => t.type === "name");
		if (named) params.add(named.text);
	}
	return params;
}

/**
 * @param {Token[][]} raw
 * @returns {{ lines: Line[], scopes: Scope[] }}
 */
function scopeLines(raw) {
	/** @type {Scope[]} */
	const scopes = [{ start: 0, end: raw.length, params: new Set() }];
	/** @type {{ indent: number, scope: Scope, index: number }[]} */
	const open = [];
	/** @type {Line[]} */
	const lines = [];
	for (const [n, tokens] of raw.entries()) {
		const indent = tokens[0]?.indent ?? 0;
		for (
			let top = open.at(-1);
			top && indent <= top.indent;
			top = open.at(-1)
		) {
			open.pop();
			top.scope.end = n;
		}
		lines.push({ tokens, scope: open.at(-1)?.index ?? 0 });
		const params = defParams(tokens);
		if (!params) continue;
		const scope = { start: n + 1, end: raw.length, params };
		scopes.push(scope);
		open.push({ indent, scope, index: scopes.length - 1 });
	}
	return { lines, scopes };
}

/**
 * @param {Token[]} tokens
 * @returns {string[]}
 */
function importedNames(tokens) {
	const names = tokens.slice(tokens.findIndex((t) => t.text === "import") + 1);
	return names
		.filter(
			(t, k) =>
				t.type === "name" &&
				names[k + 1]?.text !== "as" &&
				names[k - 1]?.text !== ".",
		)
		.map((t) => t.text);
}

/**
 * @param {Token[]} tokens
 * @returns {{ targets: string[], rhs: Token[] }}
 */
function bindingOf(tokens) {
	const head = tokens[0]?.text;
	if (head === "for") {
		const inAt = tokens.findIndex((t) => t.text === "in");
		const colon = tokens.findLastIndex((t) => t.text === ":");
		return {
			targets: tokens
				.slice(1, inAt)
				.filter((t) => t.type === "name")
				.map((t) => t.text),
			rhs: tokens.slice(inAt + 1, colon === -1 ? undefined : colon),
		};
	}
	if (head === "with")
		return {
			targets: tokens
				.filter((t, k) => tokens[k - 1]?.text === "as" && t.type === "name")
				.map((t) => t.text),
			rhs: [],
		};
	return assignment(tokens);
}

/**
 * @param {Token[]} tokens
 * @returns {{ targets: string[], rhs: Token[] }}
 */
function assignment(tokens) {
	/** @type {string[]} */
	const targets = [];
	let k = 0;
	for (
		let t = tokens[k];
		t?.type === "name" && tokens[k + 1]?.text === "=";
		t = tokens[k]
	) {
		targets.push(t.text);
		k += 2;
	}
	const [first, second] = tokens;
	const eq = tokens.findIndex((t) => t.text === "=");
	if (
		targets.length === 0 &&
		first?.type === "name" &&
		second?.text === ":" &&
		eq !== -1
	)
		return { targets: [first.text], rhs: tokens.slice(eq + 1) };
	return { targets, rhs: tokens.slice(k) };
}

/**
 * @param {Token[]} tokens
 * @returns {string[] | null}
 */
function definedNames(tokens) {
	const head = tokens[0]?.text;
	if (head === "import" || head === "from") return importedNames(tokens);
	const at = head === "async" ? 1 : 0;
	const keyword = tokens[at]?.text;
	if (keyword !== "def" && keyword !== "class") return null;
	const named = tokens[at + 1];
	return named?.type === "name" ? [named.text] : [];
}

/**
 * @param {Line[]} lines
 * @param {Scope[]} scopes
 * @returns {World}
 */
function buildWorld(lines, scopes) {
	/** @type {Map<string, Assign[]>} */
	const assigns = new Map();
	const structural = new Set();
	for (const { tokens, scope } of lines) {
		const defined = definedNames(tokens);
		if (defined) {
			for (const n of defined) structural.add(n);
			continue;
		}
		const { targets, rhs } = bindingOf(tokens);
		for (const n of targets)
			assigns.set(n, [...(assigns.get(n) ?? []), { scope, rhs }]);
	}
	return { assigns, structural, scopes };
}

/**
 * @param {Scope[]} scopes
 * @param {number} scope
 * @returns {number[]}
 */
function enclosing(scopes, scope) {
	const inner = scopes[scope];
	if (!inner || scope === 0) return [0];
	/** @type {number[]} */
	const outers = [];
	for (const [k, outer] of scopes.entries())
		if (
			k > 0 &&
			k < scope &&
			outer.start <= inner.start &&
			outer.end >= inner.end
		)
			outers.push(k);
	return [scope, ...outers.reverse(), 0];
}

/** @param {Reading} r */
const isOpaque = (r) =>
	r.free.length === 0 && r.lits.length === 0 && r.anchor === null && !r.fstring;

/**
 * @param {Token[]} expr
 * @param {number} k
 * @returns {{ text: string, end: number }}
 */
function chainAt(expr, k) {
	let end = k;
	while (expr[end + 1]?.text === "." && expr[end + 2]?.type === "name")
		end += 2;
	return {
		text: expr
			.slice(k, end + 1)
			.map((t) => t.text)
			.join(""),
		end,
	};
}

/**
 * @param {Token[]} expr
 * @returns {number}
 */
function climbOf(expr) {
	let up = 0;
	for (const [k, t] of expr.entries()) {
		if (expr[k - 1]?.text !== "." || t.type !== "name") continue;
		const index = expr[k + 2];
		if (t.text === "parent") up++;
		else if (
			t.text === "parents" &&
			expr[k + 1]?.text === "[" &&
			index?.type === "num"
		)
			up += Number(index.text) + 1;
	}
	return up;
}

/** @param {string} p */
const isRelative = (p) => p !== "" && !p.startsWith("/") && !p.startsWith("~");

/**
 * @param {ExprState} st
 * @param {Token} t
 */
function addStringToken(st, t) {
	const dynamic = Boolean(t.f) && t.text.includes("{");
	const fixed = dynamic ? t.text.slice(0, t.text.indexOf("{")) : t.text;
	if (dynamic) st.out.fstring = true;
	else st.out.lits.push(t.text);
	if (!st.headSeen && isRelative(fixed)) st.head = ROOT;
	st.headSeen = true;
}

/** @param {ExprState} st */
function addFileToken(st) {
	if (!st.headSeen) st.head = -1;
	st.headSeen = true;
}

/** @param {ExprState} st @param {string} callee */
function addCallToken(st, callee) {
	if (!st.headSeen && ANCHOR_CALLS.has(callee)) st.head = ROOT;
	if (!st.headSeen && CLIMB_CALLS.has(callee)) st.climb++;
	if (!PATH_CALLS.has(callee)) st.headSeen = true;
}

/** @param {ExprState} st @param {Reading} r */
function addVariableToken(st, r) {
	if (!st.headSeen) st.head = r.anchor;
	st.headSeen = true;
	st.out = buildMergedReading([st.out, { ...r, anchor: null }]);
}

/**
 * @param {Token[]} expr
 * @param {number} k
 * @param {Token} t
 * @returns {boolean}
 */
const isInertName = (expr, k, t) =>
	expr[k - 1]?.text === "." ||
	expr[k + 1]?.text === "=" ||
	KEYWORDS.has(t.text);

/**
 * @param {World} world
 * @returns {(expr: Token[], scope: number) => Reading}
 */
function buildExprReader(world) {
	/** @type {Set<string>} */
	const busy = new Set();

	/**
	 * @param {string} name
	 * @param {number} scope
	 * @returns {Reading}
	 */
	const nameReading = (name, scope) => {
		const key = `${scope}:${name}`;
		if (busy.has(key)) return buildEmptyReading();
		const all = world.assigns.get(name) ?? [];
		for (const s of enclosing(world.scopes, scope)) {
			const here = all.filter((a) => a.scope === s);
			if (here.length === 0 && world.scopes[s]?.params.has(name))
				return buildFreeReading(name);
			if (here.length === 0) continue;
			busy.add(key);
			const parts = here.map((a) => exprReading(a.rhs, s));
			busy.delete(key);
			return parts.some(isOpaque)
				? buildFreeReading(name)
				: buildMergedReading(parts);
		}
		return buildFreeReading(name);
	};

	/**
	 * @param {ExprState} st
	 * @param {number} k
	 * @param {Token} t
	 */
	const addNameToken = (st, k, t) => {
		if (t.text === "__file__") {
			addFileToken(st);
			return;
		}
		const chain = chainAt(st.expr, k);
		if (st.expr[chain.end + 1]?.text === "(") addCallToken(st, chain.text);
		else if (!world.structural.has(t.text))
			addVariableToken(st, nameReading(t.text, st.scope));
	};

	/**
	 * @param {ExprState} st
	 * @param {number} k
	 * @param {Token} t
	 */
	const addToken = (st, k, t) => {
		if (t.type === "str") addStringToken(st, t);
		else if (t.type === "name") {
			if (!isInertName(st.expr, k, t)) addNameToken(st, k, t);
		} else if (t.type === "num" || !(isOpener(t) || t.text === "."))
			st.headSeen = true;
	};

	/**
	 * @param {Token[]} expr
	 * @param {number} scope
	 * @returns {Reading}
	 */
	const exprReading = (expr, scope) => {
		/** @type {ExprState} */
		const st = {
			out: buildEmptyReading(),
			head: null,
			climb: 0,
			headSeen: false,
			expr,
			scope,
		};
		for (const [k, t] of expr.entries()) addToken(st, k, t);
		if (st.head !== null)
			st.out.anchor = Math.max(0, st.head + st.climb + climbOf(expr));
		return st.out;
	};

	return exprReading;
}

/**
 * @param {string} self
 * @returns {string[]}
 */
function basesOf(self) {
	const out = [];
	for (
		let dir = path.posix.dirname(self);
		dir !== ".";
		dir = path.posix.dirname(dir)
	)
		out.push(dir);
	out.push(".");
	return out;
}

/**
 * @param {string} base
 * @param {string} p
 * @returns {string | null}
 */
const restUnder = (base, p) => (base === "." ? p : relativeUnder(base, p));

/**
 * @param {Token[]} tokens
 * @param {string} self
 * @param {Set<string>} tracked
 * @returns {Set<string>}
 */
function readsFromTokens(tokens, self, tracked) {
	const named = new Set(
		tokens
			.filter((t) => t.type === "str")
			.flatMap((t) => t.text.split("/"))
			.filter(Boolean),
	);
	const bases = basesOf(self);
	const isNamed = (/** @type {string} */ p) =>
		bases.some((b) =>
			restUnder(b, p)
				?.split("/")
				.every((seg) => named.has(seg)),
		);
	return new Set([...tracked].filter((p) => p !== self && isNamed(p)));
}

/**
 * @param {string} source
 * @param {string} self
 * @param {Set<string>} tracked
 * @returns {Set<string>}
 */
const pythonReads = (source, self, tracked) =>
	readsFromTokens(tokenize(source).tokens, self, tracked);

/**
 * @param {Token} t
 * @returns {boolean}
 */
const isOperand = (t) =>
	(t.type === "name" && !KEYWORDS.has(t.text)) ||
	t.type === "str" ||
	t.type === "num";

/**
 * @param {Token[]} toks
 * @param {number} dot
 * @returns {Token[]}
 */
function receiverOf(toks, dot) {
	let k = dot - 1;
	for (let t = toks[k]; t; t = toks[k]) {
		if (isCloser(t)) k = openAt(toks, k) - 1;
		else if (isOperand(t)) k--;
		else break;
		const before = toks[k];
		const called =
			before?.type === "name" &&
			!KEYWORDS.has(before.text) &&
			isOpener(toks[k + 1]);
		if (before?.text === ".") k--;
		else if (!called) break;
	}
	return toks.slice(k + 1, dot);
}

/**
 * @param {Token[]} toks
 * @param {number} k
 * @param {Token} t
 * @returns {Listing}
 */
function patternListing(toks, k, t) {
	const [arg = []] = topLevelItems(toks, k + 1);
	const [only] = arg;
	if (arg.length !== 1 || only?.type !== "str" || only.f) return "all";
	return t.text === "rglob" ? { rglob: only.text } : { glob: only.text };
}

/**
 * @param {Token[]} toks
 * @param {number} k
 * @returns {Token[]}
 */
function firstArgOf(toks, k) {
	const [arg = []] = topLevelItems(toks, k + 1);
	return arg;
}

/**
 * @param {Token[]} toks
 * @param {number} k
 * @param {Token} t
 * @param {Set<string>} structural
 * @returns {CallSite | null}
 */
function methodCallSite(toks, k, t, structural) {
	const base = toks[k - 2];
	const dotted = base?.type === "name" ? `${base.text}.${t.text}` : "";
	const listed = LIST_FUNCTIONS.get(dotted);
	if (listed || READ_FUNCTIONS.has(dotted))
		return { expr: firstArgOf(toks, k), listing: listed ?? null };
	const listing = PATTERN_METHODS.has(t.text)
		? patternListing(toks, k, t)
		: (LIST_METHODS.get(t.text) ?? null);
	if (!listing && !READ_METHODS.has(t.text)) return null;
	const expr = receiverOf(toks, k - 1);
	const [single] = expr;
	if (expr.length === 1 && single && structural.has(single.text)) return null;
	return { expr, listing };
}

/**
 * @param {Token[]} toks
 * @param {number} k
 * @param {Token} t
 * @param {Set<string>} structural
 * @returns {CallSite | null}
 */
function callSiteAt(toks, k, t, structural) {
	if (t.type !== "name" || toks[k + 1]?.text !== "(") return null;
	if (toks[k - 1]?.text === ".") return methodCallSite(toks, k, t, structural);
	return READ_FUNCTIONS.has(t.text) && !structural.has(t.text)
		? { expr: firstArgOf(toks, k), listing: null }
		: null;
}

/**
 * @param {string} pattern
 * @returns {RegExp}
 */
function globRegex(pattern) {
	const body = pattern
		.split(/(\*\*\/?|\*|\?)/)
		.map((part) => {
			if (part.startsWith("**")) return "(?:.*/)?";
			if (part === "*") return "[^/]*";
			if (part === "?") return "[^/]";
			return part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
		})
		.join("");
	return new RegExp(`^${body}$`);
}

/**
 * @param {Listing} listing
 * @param {string} pattern
 * @returns {(rest: string) => boolean}
 */
function listingMatcher(listing, pattern) {
	if (listing === "all") return () => true;
	if (listing === "children") return (rest) => !rest.includes("/");
	if ("rglob" in listing) {
		const re = globRegex(listing.rglob);
		return (rest) => re.test(path.posix.basename(rest));
	}
	const re = globRegex(listing.glob || pattern);
	return (rest) => re.test(rest);
}

/**
 * @param {Reading} r
 * @param {Listing} listing
 * @param {JudgeContext} ctx
 * @returns {string | null}
 */
function listingShape(r, listing, { tracked, reads, bases }) {
	const segs = r.lits.flatMap((l) => l.split("/"));
	const cut = segs.findIndex((s) => GLOB_CHAR.test(s));
	const dirSegs = cut === -1 ? segs : segs.slice(0, cut);
	const pattern = cut === -1 ? "" : segs.slice(cut).join("/");
	const isGlob = typeof listing === "object" && "glob" in listing;
	if (isGlob && !listing.glob && !pattern) return null;
	const base = bases[Math.min(r.anchor ?? 0, bases.length - 1)];
	if (base === undefined) throw new Error("a test path with no base directory");
	const dir = path.posix.normalize(
		[base, ...dirSegs].filter(Boolean).join("/"),
	);
	const matches = listingMatcher(listing, pattern);
	const inside = [...tracked].filter((p) => {
		const rest = restUnder(dir, p);
		return rest !== null && matches(rest);
	});
	if (inside.length === 0 || inside.every((p) => reads.has(p))) return null;
	return SHAPE.listing(dir);
}

/**
 * @param {Reading} r
 * @param {Listing | null} listing
 * @param {JudgeContext} ctx
 * @returns {string | null}
 */
function judge(r, listing, ctx) {
	if (r.anchor === null) return null;
	const [free] = r.free;
	if (free) return heldInShape(free);
	if (r.fstring) return SHAPE.fstring;
	return listing ? listingShape(r, listing, ctx) : null;
}

/**
 * @param {string} source
 * @param {string} self
 * @param {Set<string>} tracked
 * @returns {Site[]}
 */
function pythonUnseenSites(source, self, tracked) {
	const lexed = tokenize(source);
	if (headerIsFullSweepOnly(source, lexed)) return [];
	const { lines, scopes } = scopeLines(logicalLines(lexed.tokens));
	const world = buildWorld(lines, scopes);
	const exprReading = buildExprReader(world);
	/** @type {JudgeContext} */
	const ctx = {
		tracked,
		reads: readsFromTokens(lexed.tokens, self, tracked),
		bases: basesOf(self),
	};
	/** @type {Site[]} */
	const sites = [];
	for (const { tokens, scope } of lines)
		for (const [k, t] of tokens.entries()) {
			const call = callSiteAt(tokens, k, t, world.structural);
			if (!call || call.expr.length === 0) continue;
			const shape = judge(exprReading(call.expr, scope), call.listing, ctx);
			if (shape)
				sites.push({ line: source.slice(0, t.at).split("\n").length, shape });
		}
	return sites;
}

module.exports = { isPythonFullSweepOnly, pythonReads, pythonUnseenSites };
