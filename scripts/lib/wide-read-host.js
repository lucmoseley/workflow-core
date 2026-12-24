const fs = require("node:fs");
const path = require("node:path");
const { escapeRe } = require("./regex-group.mts");
const { parseGlobChars, hasGlob, unescapeGlob } = require("./shell-words.js");

// guess, #2787
const CHUNK = 64 * 1024;

/**
 * @param {string} p
 * @returns {number | null}
 */
function fileBytes(p) {
	try {
		const st = fs.statSync(p);
		if (!st.isFile()) return null;
		fs.accessSync(p, fs.constants.R_OK);
		return st.size;
	} catch {
		return null;
	}
}

/** @param {number} byte */
const startsUtf8Char = (byte) => (byte & 0xc0) !== 0x80;

/**
 * @param {string[]} files
 * @returns {Generator<Buffer>}
 */
function* chunksOf(files) {
	const buf = Buffer.alloc(CHUNK);
	for (const file of files) {
		const fd = fs.openSync(file, "r");
		try {
			let n = fs.readSync(fd, buf, 0, CHUNK, null);
			for (; n > 0; n = fs.readSync(fd, buf, 0, CHUNK, null))
				yield buf.subarray(0, n);
		} finally {
			fs.closeSync(fd);
		}
	}
}

/**
 * @param {string[]} files
 * @param {number} first
 * @param {number} last
 * @returns {number | null}
 */
function windowChars(files, first, last) {
	let line = 1;
	let chars = 0;
	try {
		for (const chunk of chunksOf(files))
			for (const byte of chunk) {
				if (line >= first && startsUtf8Char(byte)) chars++;
				if (byte === 0x0a && line++ >= last) return chars;
			}
		return chars;
	} catch {
		return null;
	}
}

/**
 * @param {string} seg
 * @returns {RegExp | null}
 */
function segmentRe(seg) {
	const chars = parseGlobChars(seg);
	let re = "";
	let closed = -1;
	for (const [i, { char, escaped }] of chars.entries()) {
		if (i <= closed) continue;
		const bracket = char === "[" && !escaped ? bracketAt(chars, i) : null;
		if (bracket) {
			if (bracket.re === null) return null;
			re += bracket.re;
			closed = bracket.end;
		} else re += (!escaped && GLOB_CHARS[char]) || escapeRe(char);
	}
	return new RegExp(`^${re}$`, "u");
}

/** @type {Record<string, string>} */
const GLOB_CHARS = { "*": "[^/]*", "?": "[^/]" };

const ALNUM_SET = String.raw`\p{Alphabetic}\p{Nd}`;
const ALNUM = `[${ALNUM_SET}]`;
const NO_BREAK = String.raw`[\u00A0\u2007\u202F]`;
const SPACE = String.raw`(?!${NO_BREAK}|\uFEFF)\s`;
const PRINT = String.raw`[^\p{Cc}\p{Cs}\p{Cn}\p{Zl}\p{Zp}]`;
const GRAPH = `(?!${SPACE})${PRINT}`;

// #6542
const CLASSES = new Map([
	["alnum", ALNUM],
	["alpha", `(?![0-9])${ALNUM}`],
	["ascii", String.raw`[\0-\x7F]`],
	["blank", String.raw`(?!${NO_BREAK})[\t\p{Zs}]`],
	["cntrl", String.raw`[\p{Cc}\u2028\u2029]`],
	["digit", "[0-9]"],
	["graph", GRAPH],
	["lower", String.raw`\p{Lowercase}`],
	["print", PRINT],
	["punct", `(?!${ALNUM})${GRAPH}`],
	["space", SPACE],
	["upper", String.raw`\p{Uppercase}`],
	["word", `[${ALNUM_SET}_]`],
	["xdigit", "[0-9A-Fa-f]"],
]);

/**
 * @typedef {{ kind: "char", char: string, escaped: boolean }
 *   | { kind: "set", re: string }
 *   | { kind: "unmapped" }} Member
 */

/**
 * @param {import("./shell-words.js").GlobChar[]} chars
 * @param {number} open
 * @returns {{ re: string | null, end: number } | null}
 */
function bracketAt(chars, open) {
	const lead = chars[open + 1];
	const negate =
		lead !== undefined &&
		!lead.escaped &&
		(lead.char === "!" || lead.char === "^");
	const first = open + (negate ? 2 : 1);
	/** @type {Member[]} */
	const members = [];
	for (let k = first; ; ) {
		const c = chars[k];
		if (c === undefined) return null;
		if (c.char === "]" && !c.escaped && k > first)
			return { re: bracketRe(members, negate), end: k };
		const named = c.char === "[" && !c.escaped ? namedAt(chars, k) : null;
		if (named) {
			members.push(named.member);
			k = named.end + 1;
		} else {
			members.push({ kind: "char", ...c });
			k++;
		}
	}
}

const VOID = "(?!)";
const EMPTY_SET = "[]";

/**
 * @param {Member[]} members
 * @param {boolean} negate
 */
function bracketRe(members, negate) {
	if (members.some((m) => m.kind === "unmapped")) return null;
	const body = bracketBody(members);
	return body === VOID || !negate ? body : `(?!${body})[^/]`;
}

/**
 * @param {import("./shell-words.js").GlobChar[]} chars
 * @param {number} k
 * @returns {{ member: Member, end: number } | null}
 */
function namedAt(chars, k) {
	const delim = chars[k + 1];
	if (delim === undefined || delim.escaped || !":=.".includes(delim.char))
		return null;
	for (let j = k + 2; ; j++) {
		const [at, close] = chars.slice(j, j + 2);
		if (at === undefined || close === undefined) return null;
		if (at.char !== delim.char || close.char !== "]" || close.escaped) continue;
		const name = chars
			.slice(k + 2, j)
			.map((c) => c.char)
			.join("");
		return { member: namedMember(delim.char, name), end: j + 1 };
	}
}

/**
 * @param {string} delim
 * @param {string} name
 * @returns {Member}
 */
function namedMember(delim, name) {
	if (delim === ":") return { kind: "set", re: CLASSES.get(name) ?? VOID };
	if ([...name].length !== 1) return { kind: "unmapped" };
	return delim === "="
		? { kind: "set", re: `[${classChar(name)}]` }
		: { kind: "char", char: name, escaped: true };
}

/** @param {string} c */
function codePoint(c) {
	const point = c.codePointAt(0);
	if (point === undefined)
		throw new Error("a bracket range end holds no character");
	return point;
}

/** @param {string} c */
const classChar = (c) => c.replace(/[\\\]^-]/, "\\$&");

/**
 * @param {Member[]} members
 * @returns {string}
 */
function bracketBody(members) {
	/** @type {string[]} */
	const sets = [];
	let chars = "";
	for (let n = 0; ; n++) {
		const from = members[n];
		if (from === undefined) break;
		if (from.kind === "set") sets.push(from.re);
		if (from.kind !== "char") continue;
		const to = rangeEnd(members, n);
		if (to === undefined) {
			chars += classChar(from.char);
			continue;
		}
		if (to.kind !== "char") return VOID;
		n += 2;
		if (codePoint(from.char) <= codePoint(to.char))
			chars += `${classChar(from.char)}-${classChar(to.char)}`;
	}
	if (chars) sets.unshift(`[${chars}]`);
	return sets.length > 0 ? `(?:${sets.join("|")})` : EMPTY_SET;
}

/**
 * @param {Member[]} members
 * @param {number} n
 */
function rangeEnd(members, n) {
	const dash = members[n + 1];
	return dash?.kind === "char" && dash.char === "-" && !dash.escaped
		? members[n + 2]
		: undefined;
}

/**
 * @param {string} word
 * @param {string} cwd
 * @returns {string[] | null}
 */
function expandWord(word, cwd) {
	let found = [word.startsWith("/") ? "/" : ""];
	for (const seg of word.split("/")) {
		if (seg === "") continue;
		if (!hasGlob(seg)) {
			found = found.map((base) => path.join(base, unescapeGlob(seg)));
			continue;
		}
		const re = segmentRe(seg);
		if (re === null) return null;
		found = found.flatMap((base) => readMatching(base, re, seg, cwd));
	}
	return found
		.filter((f) => f !== "" && fs.existsSync(path.resolve(cwd, f)))
		.map((f) => path.resolve(cwd, f));
}

/**
 * @param {string} base
 * @param {RegExp} re
 * @param {string} seg
 * @param {string} cwd
 * @returns {string[]}
 */
function readMatching(base, re, seg, cwd) {
	let names;
	try {
		names = fs.readdirSync(path.resolve(cwd, base || "."));
	} catch {
		return [];
	}
	return names
		.sort()
		.filter((n) => re.test(n) && (!n.startsWith(".") || seg.startsWith(".")))
		.map((n) => path.join(base, n));
}

/** @returns {import("./wide-read.js").WideReadPorts} */
function buildHostPorts() {
	return { fileBytes, windowChars, glob: expandWord };
}

module.exports = { buildHostPorts };
