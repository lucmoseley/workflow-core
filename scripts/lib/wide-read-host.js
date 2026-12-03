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

/**
 * @param {string} p
 * @param {number} first
 * @param {number} last
 * @returns {number | null}
 */
function windowBytes(p, first, last) {
	let fd;
	try {
		fd = fs.openSync(p, "r");
		const buf = Buffer.alloc(CHUNK);
		let line = 1;
		let bytes = 0;
		while (true) {
			const n = fs.readSync(fd, buf, 0, CHUNK, null);
			if (n === 0) return bytes;
			for (let i = 0; i < n; i++) {
				if (line >= first) bytes++;
				if (buf[i] === 0x0a && line++ >= last) return bytes;
			}
		}
	} catch {
		return null;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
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

const ALNUM = String.raw`[\p{Alphabetic}\p{Nd}]`;

// bash 5's glibc C.UTF-8 classes, measured on #6542; past ASCII the Unicode properties approximate glibc's tables
const CLASSES = new Map([
	["alnum", ALNUM],
	["alpha", `(?![0-9])${ALNUM}`],
	["ascii", String.raw`[\0-\x7F]`],
	["blank", String.raw`[\t\p{Zs}]`],
	["cntrl", String.raw`\p{Cc}`],
	["digit", "[0-9]"],
	["graph", String.raw`[^\p{C}\p{Z}]`],
	["lower", String.raw`\p{Lowercase}`],
	["print", String.raw`[^\p{C}\p{Zl}\p{Zp}]`],
	["punct", String.raw`(?!${ALNUM})[^\p{C}\p{Z}]`],
	["space", String.raw`\s`],
	["upper", String.raw`\p{Uppercase}`],
	["word", String.raw`[\p{Alphabetic}\p{Nd}_]`],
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
	for (let k = first; k < chars.length; ) {
		const c = chars[k];
		if (c === undefined) break;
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
	return null;
}

const NOTHING = "(?!)";

/**
 * @param {Member[]} members
 * @param {boolean} negate
 */
function bracketRe(members, negate) {
	const body = bracketBody(members);
	return body === null || body === NOTHING || !negate
		? body
		: `(?!${body})[^/]`;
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
	for (let j = k + 2; j + 1 < chars.length; j++) {
		const close = chars[j + 1];
		if (chars[j]?.char !== delim.char || close?.char !== "]" || close.escaped)
			continue;
		const name = chars
			.slice(k + 2, j)
			.map((c) => c.char)
			.join("");
		return { member: namedMember(delim.char, name), end: j + 1 };
	}
	return null;
}

/**
 * @param {string} delim
 * @param {string} name
 * @returns {Member}
 */
function namedMember(delim, name) {
	if (delim === ":") return { kind: "set", re: CLASSES.get(name) ?? NOTHING };
	if ([...name].length !== 1) return { kind: "unmapped" };
	return delim === "="
		? { kind: "set", re: `[${classChar(name)}]` }
		: { kind: "char", char: name, escaped: true };
}

/** @param {string} c */
const classChar = (c) => c.replace(/[\\\]^-]/, "\\$&");

/**
 * @param {Member[]} members
 * @returns {string | null}
 */
function bracketBody(members) {
	if (members.some((m) => m.kind === "unmapped")) return null;
	/** @type {string[]} */
	const sets = [];
	let chars = "";
	for (let n = 0; n < members.length; n++) {
		const from = members[n];
		if (from?.kind === "set") sets.push(from.re);
		if (from?.kind !== "char") continue;
		const dash = members[n + 1];
		const to = members[n + 2];
		if (
			dash?.kind !== "char" ||
			dash.char !== "-" ||
			dash.escaped ||
			to === undefined
		) {
			chars += classChar(from.char);
			continue;
		}
		if (to.kind !== "char") return NOTHING;
		n += 2;
		if (Number(from.char.codePointAt(0)) <= Number(to.char.codePointAt(0)))
			chars += `${classChar(from.char)}-${classChar(to.char)}`;
	}
	if (chars) sets.unshift(`[${chars}]`);
	return sets.length > 0 ? `(?:${sets.join("|")})` : "[]";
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
	return { fileBytes, windowBytes, glob: expandWord };
}

module.exports = { buildHostPorts };
