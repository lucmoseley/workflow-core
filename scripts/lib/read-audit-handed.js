const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { relativeUnder } = require("./is-under.mts");
const { PATH_MAX, toPosix } = require("./read-audit-paths.js");

/**
 * @typedef {{by: "arg", at: number, p: string[]}
 *   | {by: "env", name: string, standing: boolean, p: string[]}
 *   | {by: "stdin", p: string[]}
 *   | {by: "repo", p: string[]}} Hand
 */

/**
 * @typedef {{tried: string, abs: string|null}} Tried
 * @typedef {{tried: Tried} | {piece: string}} Step
 * @typedef {{spelt: string[], steps: Step[]}} Parsed
 */

/** @extends {Map<string, string|null>} */
class Settled extends Map {
	version = 0;

	/**
	 * @override
	 * @param {string} abs
	 * @param {string|null} real
	 */
	set(abs, real) {
		this.version++;
		return super.set(abs, real);
	}

	/**
	 * @override
	 * @param {string} abs
	 */
	delete(abs) {
		this.version++;
		return super.delete(abs);
	}

	/** @override */
	clear() {
		this.version++;
		super.clear();
	}
}

/**
 * @typedef {{cache: Settled, value: string, parsed: Parsed,
 *   words: Set<string>, rels: Map<string, string|null>}} Settling
 */

const STOPS = /[\s"';:]/;

const PARTS = /[\s"';:=,]+/;

const realpath = fs.realpathSync;
const lstat = fs.lstatSync;
const NO_THROW = { throwIfNoEntry: false };

const NAME_MAX = 255;

/** @param {string} root */
function buildHanded(root) {
	/** @param {string} abs */
	const relOf = (abs) => {
		const r = relativeUnder(root, abs);
		return r === null ? null : toPosix(r) || ".";
	};
	/**
	 * @param {string} abs
	 * @param {boolean} mustStand
	 */
	const realOf = (abs, mustStand) => {
		const got = tryRealpath(abs);
		if (typeof got === "string") return got;
		if (mustStand) return null;
		return got === UNREADABLE ? abs : (realOfDeepest(abs) ?? abs);
	};
	/**
	 * @param {string} word
	 * @returns {string[]}
	 */
	const spelt = (word) => {
		/** @type {Set<string>} */
		const out = new Set();
		for (
			let at = word.indexOf(root);
			at >= 0;
			at = word.indexOf(root, at + 1)
		) {
			const rest = word.slice(at + root.length).split(STOPS)[0] ?? "";
			out.add(rest.replace(/^\/+/, "") || ".");
		}
		return [...out];
	};
	/** @param {string} word @returns {Parsed} */
	const parse = (word) => ({ spelt: spelt(word), steps: parseSteps(word) });
	/**
	 * @param {Settled} cache
	 * @param {string} value
	 * @returns {Settling}
	 */
	const settle = (cache, value) => {
		const parsed = parse(value);
		const words = parsed.steps.flatMap((step) =>
			"tried" in step && step.tried.abs !== null ? [step.tried.tried] : [],
		);
		return { cache, value, parsed, words: new Set(words), rels: new Map() };
	};
	/**
	 * @param {string} abs
	 * @param {Settling} settling
	 */
	const relOfSettled = (abs, { cache, rels }) => {
		let real = cache.get(abs);
		if (real === undefined) {
			real = realOf(abs, false);
			cache.set(abs, real);
		}
		if (real === null) return null;
		let r = rels.get(real);
		if (r === undefined) {
			r = relOf(real);
			rels.set(real, r);
		}
		return r;
	};
	/**
	 * @param {string} cwd
	 * @param {{text?: boolean}} [kind]
	 */
	const from = (cwd, { text = false } = {}) => {
		/** @type {Map<string, Standing>} */
		const known = new Map();
		const lookKept = (/** @type {string} */ name) => {
			let found = known.get(name);
			if (found === undefined) {
				found = lookFor(cwd, name);
				known.set(name, found);
			}
			return found;
		};
		const look = text
			? (/** @type {string} */ name) => lookFor(cwd, name)
			: lookKept;
		/** @type {string|null|undefined} */
		let realCwd;
		/**
		 * @param {string} abs
		 * @returns {string|null}
		 */
		const realBelow = (abs) => {
			const base = path.resolve(cwd);
			const under = base === path.sep ? base : base + path.sep;
			if (text || !abs.startsWith(under)) return realOf(abs, false);
			const rest = abs.slice(under.length);
			if (look(rest.split(path.sep, 1)[0] ?? "") !== "absent")
				return realOf(abs, false);
			realCwd ??= realOf(base, false);
			return realCwd === null ? null : path.join(realCwd, rest);
		};
		/**
		 * @param {Tried} tried
		 * @param {Settling} [settling]
		 */
		const relOfTried = ({ tried, abs }, settling) => {
			if (abs !== null && settling?.words.has(tried))
				return relOfSettled(abs, settling);
			const isBare = isBareName(tried);
			if (isBare && look(tried) !== "held") return null;
			const at = abs ?? path.resolve(cwd, tried);
			const real = isBare ? realOf(at, true) : realBelow(at);
			return real === null ? null : relOf(real);
		};
		const isHeld = (/** @type {string} */ name) => look(name) === "held";
		/**
		 * @param {Step} step
		 * @returns {Tried[]}
		 */
		const triedIn = (step) => {
			if ("tried" in step) return [step.tried];
			if (text) return [];
			return glued(step.piece, isHeld).map((tried) => ({ tried, abs: null }));
		};
		/**
		 * @param {string} word
		 * @param {Settling} [settling]
		 * @returns {string[]}
		 */
		return (word, settling) => {
			const parsed = settling?.value === word ? settling.parsed : parse(word);
			const out = new Set(parsed.spelt);
			for (const step of parsed.steps) {
				for (const tried of triedIn(step)) {
					const r = relOfTried(tried, settling);
					if (r !== null) out.add(r);
				}
			}
			return [...out];
		};
	};
	return { spelt, from, settle };
}

/** @param {string} tried */
const isBareName = (tried) =>
	!tried.includes("/") && tried !== "." && tried !== "..";

/** @typedef {"held"|"absent"|"unreadable"} Standing */

/**
 * @param {string} cwd
 * @param {string} name
 * @returns {Standing}
 */
function lookFor(cwd, name) {
	try {
		return lstat(path.join(cwd, name), NO_THROW) ? "held" : "absent";
	} catch {
		return "unreadable";
	}
}

const UNREADABLE = Symbol("unreadable");

/**
 * @param {string} abs
 * @returns {string|null|typeof UNREADABLE}
 */
function tryRealpath(abs) {
	try {
		return realpath(abs);
	} catch (e) {
		const { code } = caught(e);
		return code === "ENOENT" || code === "ENOTDIR" ? null : UNREADABLE;
	}
}

/** @param {string} abs */
function realOfDeepest(abs) {
	const parts = abs.split(path.sep).slice(1);
	let real = tryRealpath(path.sep);
	let stands = 0;
	let fails = parts.length;
	while (typeof real === "string" && fails - stands > 1) {
		const mid = (stands + fails) >> 1;
		const got = tryRealpath(path.sep + parts.slice(0, mid).join(path.sep));
		if (got === UNREADABLE) return null;
		if (got === null) fails = mid;
		else {
			real = got;
			stands = mid;
		}
	}
	return typeof real === "string"
		? path.join(real, ...parts.slice(stands))
		: null;
}

/**
 * @param {string} word
 * @returns {Step[]}
 */
function parseSteps(word) {
	/** @type {Set<string>} */
	const seen = new Set();
	/** @type {Step[]} */
	const steps = [];
	for (const piece of [word, ...word.split(PARTS)]) {
		for (const from of [0, piece.indexOf("/"), piece.search(/\.\.?\//)]) {
			const tried = from < 0 ? "" : piece.slice(from);
			if (!tried || tried.length > PATH_MAX || seen.has(tried)) continue;
			seen.add(tried);
			const abs = path.isAbsolute(tried) ? path.resolve(tried) : null;
			steps.push({ tried: { tried, abs } });
		}
		if (canGlue(piece)) steps.push({ piece });
	}
	return steps;
}

/** @param {string} piece */
const isShort = (piece) => piece[0] === "-" && piece[1] !== "-";

/** @param {string} piece */
const canGlue = (piece) =>
	piece.length <= PATH_MAX && (isShort(piece) || piece[0] === "@");

/**
 * @param {string} piece
 * @param {(name: string) => boolean} isHeld
 * @returns {string[]}
 */
function glued(piece, isHeld) {
	const canCluster = isShort(piece);
	const slash = piece.indexOf("/");
	const end = slash < 0 ? piece.length : slash;
	/** @type {string[]} */
	const out = [];
	for (let at = Math.max(1, end - NAME_MAX); at < end; at++) {
		const name = piece.slice(at, end);
		const isDots = name === "." || name === "..";
		const isCluster = canCluster && at >= 2;
		if (isDots ? isCluster : isHeld(name)) out.push(piece.slice(at));
	}
	return out;
}

module.exports = { buildHanded, Settled };
