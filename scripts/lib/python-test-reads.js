const path = require("node:path");
const {
	isCloser,
	isOpener,
	logicalLines,
	openAt,
	tokenize,
	topLevelItems,
} = require("./python-lex.js");

/** @typedef {import("./python-lex.js").Token} Token */
/** @typedef {{ line: number, shape: string }} Site */
/**
 * @typedef {{ tokens: Token[], scope: number }} Line
 * @typedef {{ start: number, end: number, params: Set<string> }} Scope
 * @typedef {{ scope: number, rhs: Token[] }} Assign
 * @typedef {{ assigns: Map<string, Assign[]>, structural: Set<string>, scopes: Scope[] }} World
 * @typedef {{ anchored: boolean, free: string[], fstring: boolean, lits: string[] }} Reading
 * @typedef {{ out: Reading, headSeen: boolean }} ExprState
 */

const KEYWORDS = new Set([
	"and",
	"as",
	"assert",
	"async",
	"await",
	"else",
	"False",
	"for",
	"if",
	"in",
	"is",
	"lambda",
	"None",
	"not",
	"or",
	"return",
	"True",
	"yield",
]);

const ANCHOR_CALLS = new Set(["Path.cwd", "pathlib.Path.cwd", "os.getcwd"]);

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
	"os.path.dirname",
]);

const READ_METHODS = new Set(["read_text", "read_bytes", "open"]);

const LIST_METHODS = new Set(["iterdir", "glob", "rglob", "walk"]);

const READ_FUNCTIONS = new Set(["open", "io.open"]);

const LIST_FUNCTIONS = new Set([
	"os.listdir",
	"os.scandir",
	"os.walk",
	"glob.glob",
	"glob.iglob",
]);

const SHAPE = {
	variable: (/** @type {string} */ name) =>
		`a path segment held in \`${name}\``,
	fstring: "an f-string with an interpolation it cannot resolve",
	listing: (/** @type {string} */ dir) =>
		`a listing of \`${dir}/\` naming none or only some of its files`,
};

/** @returns {Reading} */
const emptyReading = () => ({
	anchored: false,
	free: [],
	fstring: false,
	lits: [],
});

/** @param {string} name @returns {Reading} */
const freeReading = (name) => ({ ...emptyReading(), free: [name] });

/**
 * @param {string} source
 * @returns {boolean}
 */
function isPythonFullSweepOnly(source) {
	const { tokens, comments } = tokenize(source);
	let first = tokens.findIndex((t) => t.type !== "nl");
	/** @type {string[]} */
	const header = [];
	const doc = tokens[first];
	if (doc?.type === "str" && tokens[first + 1]?.type === "nl") {
		header.push(doc.text);
		const after = first;
		first = tokens.findIndex((t, k) => k > after && t.type !== "nl");
	}
	const until = first === -1 ? source.length : (tokens[first]?.at ?? 0);
	for (const c of comments) if (c.at < until) header.push(c.text);
	return header
		.flatMap((h) => h.split("\n"))
		.some((l) => l.trimStart().startsWith("full-sweep-only:"));
}

/**
 * @param {Token[]} tokens
 * @returns {Set<string> | null}
 */
function defParams(tokens) {
	const at = tokens[0]?.text === "async" ? 1 : 0;
	if (tokens[at]?.text !== "def" || tokens[at + 1]?.type !== "name")
		return null;
	if (tokens[at + 2]?.text !== "(") return new Set();
	return new Set(
		topLevelItems(tokens, at + 2)
			.map((item) => item.find((t) => t.type === "name")?.text ?? "")
			.filter(Boolean),
	);
}

/**
 * @param {Token[][]} raw
 * @returns {{ lines: Line[], scopes: Scope[] }}
 */
function scopeLines(raw) {
	/** @type {Scope[]} */
	const scopes = [{ start: 0, end: raw.length, params: new Set() }];
	/** @type {{ indent: number, scope: number }[]} */
	const open = [];
	/** @type {Line[]} */
	const lines = [];
	raw.forEach((tokens, n) => {
		const indent = tokens[0]?.indent ?? 0;
		for (
			let top = open.at(-1);
			top && indent <= top.indent;
			top = open.at(-1)
		) {
			open.pop();
			/** @type {Scope} */ (scopes[top.scope]).end = n;
		}
		lines.push({ tokens, scope: open.at(-1)?.scope ?? 0 });
		const params = defParams(tokens);
		if (!params) return;
		scopes.push({ start: n + 1, end: raw.length, params });
		open.push({ indent, scope: scopes.length - 1 });
	});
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
	while (tokens[k]?.type === "name" && tokens[k + 1]?.text === "=") {
		targets.push(/** @type {Token} */ (tokens[k]).text);
		k += 2;
	}
	const annotated = targets.length === 0 && tokens[0]?.type === "name";
	const eq = tokens.findIndex((t) => t.text === "=");
	if (annotated && tokens[1]?.text === ":" && eq !== -1)
		return {
			targets: [/** @type {Token} */ (tokens[0]).text],
			rhs: tokens.slice(eq + 1),
		};
	return { targets, rhs: tokens.slice(k) };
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
		for (const n of defined ?? []) structural.add(n);
		if (defined) continue;
		const { targets, rhs } = bindingOf(tokens);
		for (const n of targets)
			assigns.set(n, [...(assigns.get(n) ?? []), { scope, rhs }]);
	}
	return { assigns, structural, scopes };
}

/**
 * @param {Token[]} tokens
 * @returns {string[] | null}
 */
function definedNames(tokens) {
	const head = tokens[0]?.text ?? "";
	if (head === "import" || head === "from") return importedNames(tokens);
	const at = head === "async" ? 1 : 0;
	if (!["def", "class"].includes(tokens[at]?.text ?? "")) return null;
	const named = tokens[at + 1];
	return named?.type === "name" ? [named.text] : [];
}

/**
 * @param {Scope[]} scopes
 * @param {number} scope
 * @returns {number[]}
 */
function enclosing(scopes, scope) {
	const inner = scopes[scope];
	if (!inner) return [0];
	const out = [scope];
	for (let k = scope - 1; k > 0; k--) {
		const outer = /** @type {Scope} */ (scopes[k]);
		if (outer.start <= inner.start && outer.end >= inner.end) out.push(k);
	}
	if (scope !== 0) out.push(0);
	return out;
}

/** @param {Reading} r */
const isOpaque = (r) =>
	r.free.length === 0 && r.lits.length === 0 && !r.anchored && !r.fstring;

/**
 * @param {Reading[]} parts
 * @returns {Reading}
 */
const merged = (parts) => ({
	anchored: parts.some((p) => p.anchored),
	free: [...new Set(parts.flatMap((p) => p.free))],
	fstring: parts.some((p) => p.fstring),
	lits: parts.flatMap((p) => p.lits),
});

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

/** @param {string} p */
const isRelative = (p) => p !== "" && !p.startsWith("/") && !p.startsWith("~");

/**
 * @param {ExprState} st
 * @param {Token} t
 * @param {boolean} isHead
 */
function readString(st, t, isHead) {
	st.headSeen = true;
	const dynamic = Boolean(t.f) && t.text.includes("{");
	const fixed = dynamic ? (t.text.split("{")[0] ?? "") : t.text;
	if (dynamic) st.out.fstring = true;
	else st.out.lits.push(t.text);
	if (isHead && isRelative(fixed)) st.out.anchored = true;
}

/**
 * @param {Token[]} expr
 * @param {number} k
 * @returns {boolean}
 */
function isInertName(expr, k) {
	const t = /** @type {Token} */ (expr[k]);
	return (
		expr[k - 1]?.text === "." ||
		expr[k + 1]?.text === "=" ||
		KEYWORDS.has(t.text)
	);
}

/**
 * @param {World} world
 */
function buildReader(world) {
	/** @type {Set<string>} */
	const busy = new Set();

	/**
	 * @param {string} name
	 * @param {number} scope
	 * @returns {Reading}
	 */
	const readName = (name, scope) => {
		const key = `${scope}:${name}`;
		if (busy.has(key)) return emptyReading();
		const all = world.assigns.get(name) ?? [];
		for (const s of enclosing(world.scopes, scope)) {
			const here = all.filter((a) => a.scope === s);
			if (here.length === 0 && world.scopes[s]?.params.has(name))
				return freeReading(name);
			if (here.length === 0) continue;
			busy.add(key);
			const parts = here.map((a) => readExpr(a.rhs, s));
			busy.delete(key);
			return parts.some(isOpaque) ? freeReading(name) : merged(parts);
		}
		return freeReading(name);
	};

	/**
	 * @param {ExprState} st
	 * @param {Token[]} expr
	 * @param {number} k
	 * @param {number} scope
	 */
	const readNameToken = (st, expr, k, scope) => {
		const t = /** @type {Token} */ (expr[k]);
		const isHead = !st.headSeen;
		if (t.text === "__file__") {
			st.out.anchored ||= isHead;
			st.headSeen = true;
			return;
		}
		const chain = chainAt(expr, k);
		if (expr[chain.end + 1]?.text === "(") {
			st.out.anchored ||= isHead && ANCHOR_CALLS.has(chain.text);
			st.headSeen ||= !PATH_CALLS.has(chain.text);
			return;
		}
		if (world.structural.has(t.text)) return;
		st.headSeen = true;
		const r = readName(t.text, scope);
		st.out.anchored ||= isHead && r.anchored;
		st.out = merged([st.out, { ...r, anchored: false }]);
	};

	/**
	 * @param {Token[]} expr
	 * @param {number} scope
	 * @returns {Reading}
	 */
	const readExpr = (expr, scope) => {
		/** @type {ExprState} */
		const st = { out: emptyReading(), headSeen: false };
		expr.forEach((t, k) => {
			if (t.type === "str") readString(st, t, !st.headSeen);
			else if (t.type === "name") {
				if (!isInertName(expr, k)) readNameToken(st, expr, k, scope);
			} else if (t.type === "num" || !(isOpener(t) || t.text === "."))
				st.headSeen = true;
		});
		return st.out;
	};

	return readExpr;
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
		out.push(`${dir}/`);
	out.push("");
	return out;
}

/**
 * @param {string} p
 * @param {string[]} bases
 * @param {Set<string>} named
 */
const isNamedFrom = (p, bases, named) =>
	bases.some(
		(b) =>
			p.startsWith(b) &&
			p
				.slice(b.length)
				.split("/")
				.every((seg) => named.has(seg)),
	);

/**
 * @param {string} source
 * @param {string} self
 * @param {Set<string>} tracked
 * @returns {Set<string>}
 */
function pythonReads(source, self, tracked) {
	const named = new Set(
		tokenize(source)
			.tokens.filter((t) => t.type === "str")
			.flatMap((t) => t.text.split("/"))
			.filter(Boolean),
	);
	const bases = basesOf(self);
	return new Set(
		[...tracked].filter((p) => p !== self && isNamedFrom(p, bases, named)),
	);
}

/**
 * @param {Token[]} toks
 * @param {number} dot
 * @returns {Token[]}
 */
function receiverOf(toks, dot) {
	let k = dot - 1;
	while (k >= 0) {
		const t = /** @type {Token} */ (toks[k]);
		if (isCloser(t)) k = openAt(toks, k) - 1;
		else if (t.type === "name" || t.type === "str" || t.type === "num") k--;
		else break;
		const before = toks[k];
		const called = before?.type === "name" && isOpener(toks[k + 1]);
		if (before?.text === ".") k--;
		else if (!called) break;
	}
	return toks.slice(k + 1, dot);
}

/**
 * @param {Token[]} toks
 * @param {number} k
 * @param {Set<string>} structural
 * @returns {{ expr: Token[], listing: boolean } | null}
 */
function readCallAt(toks, k, structural) {
	const t = /** @type {Token} */ (toks[k]);
	if (t.type !== "name" || toks[k + 1]?.text !== "(") return null;
	const firstArg = () => topLevelItems(toks, k + 1)[0] ?? [];
	if (toks[k - 1]?.text !== ".")
		return READ_FUNCTIONS.has(t.text) && !structural.has(t.text)
			? { expr: firstArg(), listing: false }
			: null;
	const base = toks[k - 2];
	const dotted = base?.type === "name" ? `${base.text}.${t.text}` : "";
	if (READ_FUNCTIONS.has(dotted) || LIST_FUNCTIONS.has(dotted))
		return { expr: firstArg(), listing: LIST_FUNCTIONS.has(dotted) };
	if (!READ_METHODS.has(t.text) && !LIST_METHODS.has(t.text)) return null;
	const expr = receiverOf(toks, k - 1);
	if (expr.length === 1 && structural.has(expr[0]?.text ?? "")) return null;
	return { expr, listing: LIST_METHODS.has(t.text) };
}

/**
 * @param {Reading} r
 * @returns {string}
 */
function listedDir(r) {
	const segs = r.lits.flatMap((l) => l.split("/"));
	const cut = segs.findIndex((s) => /[*?[]/.test(s));
	return path.posix
		.normalize(
			(cut === -1 ? segs : segs.slice(0, cut)).filter(Boolean).join("/"),
		)
		.replace(/^\.\/?/, "")
		.replace(/\/$/, "");
}

/**
 * @param {Reading} r
 * @param {boolean} listing
 * @param {{ tracked: Set<string>, reads: Set<string>, bases: string[] }} ctx
 * @returns {string | null}
 */
function judge(r, listing, { tracked, reads, bases }) {
	if (!r.anchored) return null;
	const [free] = r.free;
	if (free) return SHAPE.variable(free);
	if (r.fstring) return SHAPE.fstring;
	if (!listing) return null;
	const dir = listedDir(r);
	for (const b of bases) {
		const prefix = dir ? `${b}${dir}/` : b;
		const inside = [...tracked].filter((p) => p.startsWith(prefix));
		if (inside.length === 0) continue;
		if (inside.every((p) => reads.has(p))) return null;
		return SHAPE.listing(prefix.replace(/\/$/, "") || ".");
	}
	return null;
}

/**
 * @param {string} source
 * @param {string} self
 * @param {Set<string>} tracked
 * @returns {Site[]}
 */
function pythonUnseenSites(source, self, tracked) {
	const { lines, scopes } = scopeLines(logicalLines(tokenize(source).tokens));
	const world = buildWorld(lines, scopes);
	const readExpr = buildReader(world);
	const ctx = {
		tracked,
		reads: pythonReads(source, self, tracked),
		bases: basesOf(self),
	};
	/** @type {Site[]} */
	const sites = [];
	for (const { tokens, scope } of lines)
		tokens.forEach((t, k) => {
			const call = readCallAt(tokens, k, world.structural);
			if (!call || call.expr.length === 0) return;
			const shape = judge(readExpr(call.expr, scope), call.listing, ctx);
			if (shape)
				sites.push({ line: source.slice(0, t.at).split("\n").length, shape });
		});
	return sites;
}

module.exports = { isPythonFullSweepOnly, pythonReads, pythonUnseenSites };
