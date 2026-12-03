const fs = require("node:fs");
const path = require("node:path");
const { escapeRe } = require("./regex-group.mts");
const { globChars, holdsGlob, unescapeGlob } = require("./shell-words.js");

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

/** @param {string} seg */
function segmentRe(seg) {
	const chars = globChars(seg);
	let re = "";
	for (let i = 0; i < chars.length; i++) {
		const { c, escaped } = chars[i] ?? { c: "", escaped: true };
		const bracket = c === "[" && !escaped ? bracketAt(chars, i) : null;
		if (bracket) {
			re += bracket.re;
			i = bracket.end;
		} else re += (!escaped && GLOB_CHARS[c]) || escapeRe(c);
	}
	return new RegExp(`^${re}$`);
}

/** @type {Record<string, string>} */
const GLOB_CHARS = { "*": "[^/]*", "?": "[^/]" };

/**
 * @param {{ c: string, escaped: boolean }[]} chars
 * @param {number} open
 */
function bracketAt(chars, open) {
	const lead = chars[open + 1];
	const negate =
		lead !== undefined && !lead.escaped && (lead.c === "!" || lead.c === "^");
	const first = open + (negate ? 2 : 1);
	let body = "";
	for (let k = first; k < chars.length; k++) {
		const { c, escaped } = chars[k] ?? { c: "", escaped: true };
		if (c === "]" && !escaped && k > first)
			return { re: `[${negate ? "^" : ""}${body}]`, end: k };
		body += c === "-" && !escaped ? c : c.replace(/[\\\]^-]/, "\\$&");
	}
	return null;
}

/**
 * @param {string} word
 * @param {string} cwd
 * @returns {string[]}
 */
function expandWord(word, cwd) {
	let found = [word.startsWith("/") ? "/" : ""];
	for (const seg of word.split("/")) {
		if (seg === "") continue;
		found = found.flatMap((base) =>
			holdsGlob(seg)
				? readMatching(base, seg, cwd)
				: [path.join(base, unescapeGlob(seg))],
		);
	}
	return found
		.filter((f) => f !== "" && fs.existsSync(path.resolve(cwd, f)))
		.map((f) => path.resolve(cwd, f));
}

/**
 * @param {string} base
 * @param {string} seg
 * @param {string} cwd
 * @returns {string[]}
 */
function readMatching(base, seg, cwd) {
	let names;
	try {
		names = fs.readdirSync(path.resolve(cwd, base || "."));
	} catch {
		return [];
	}
	const re = segmentRe(seg);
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
