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

/** @param {string} seg */
function segmentRe(seg) {
	const chars = parseGlobChars(seg);
	let re = "";
	let closed = -1;
	for (const [i, { char, escaped }] of chars.entries()) {
		if (i <= closed) continue;
		const bracket = char === "[" && !escaped ? bracketAt(chars, i) : null;
		if (bracket) {
			re += bracket.re;
			closed = bracket.end;
		} else re += (!escaped && GLOB_CHARS[char]) || escapeRe(char);
	}
	return new RegExp(`^${re}$`);
}

/** @type {Record<string, string>} */
const GLOB_CHARS = { "*": "[^/]*", "?": "[^/]" };

/**
 * @param {import("./shell-words.js").GlobChar[]} chars
 * @param {number} open
 */
function bracketAt(chars, open) {
	const lead = chars[open + 1];
	const negate =
		lead !== undefined &&
		!lead.escaped &&
		(lead.char === "!" || lead.char === "^");
	const first = open + (negate ? 2 : 1);
	const members = chars.slice(first);
	const n = members.findIndex(
		({ char, escaped }, k) => char === "]" && !escaped && k > 0,
	);
	if (n < 0) return null;
	const inside = members.slice(0, n);
	const body = inside
		.map(({ char, escaped }) =>
			char === "-" && !escaped ? char : char.replace(/[\\\]^-]/, "\\$&"),
		)
		.join("");
	return {
		re: hasReversedRange(inside) ? "(?!)" : `[${negate ? "^" : ""}${body}]`,
		end: first + n,
	};
}

/** @param {import("./shell-words.js").GlobChar[]} members */
const hasReversedRange = (members) =>
	members.some(({ char, escaped }, n) => {
		const from = members[n - 1];
		const to = members[n + 1];
		return (
			char === "-" &&
			!escaped &&
			from !== undefined &&
			to !== undefined &&
			from.char > to.char
		);
	});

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
			hasGlob(seg)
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
