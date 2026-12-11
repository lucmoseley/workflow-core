const crypto = require("node:crypto");
const fs = require("node:fs");
const cache = require("./write-set-cache");
const { requiredGroup } = require("./regex-group.mts");

/**
 * @typedef {{ok: true, files: string[]} | {ok: false, error: any}} Tracked
 * @typedef {{body?: string|null, labels?: string[], number?: number, title?: string|null}} Issue
 */

const DOC_MAP = "docs/doc-map.md";
const ROADMAP = "docs/reference-roadmap.html";
const DIGEST = "docs/roadmap-digest.md";

const DOC_MAP_HINT = /§B/;

const SKIP_LABEL = "wayfinder:map";

const SECTION_ANCHOR = /^#{1,6}\s/gm;
// lucmoseley/mantahostels#1289 measured 24 Aug 2026, 168 open issues: floors near p25/p75
const SMALL_MAX_PATHS = 2;
const SMALL_MAX_BODY_LENGTH = 2000;
const LARGE_MIN_PATHS = 7;
const LARGE_MIN_BODY_LENGTH = 12_000;
const LARGE_MIN_SECTIONS = 5;

/**
 * @param {{bodyLength: number, pathCount: number, sectionCount: number}} signals
 */
function predictedSizeOf({ bodyLength, pathCount, sectionCount }) {
	if (
		pathCount >= LARGE_MIN_PATHS ||
		bodyLength >= LARGE_MIN_BODY_LENGTH ||
		sectionCount >= LARGE_MIN_SECTIONS
	)
		return "large";
	if (
		pathCount <= SMALL_MAX_PATHS &&
		bodyLength < SMALL_MAX_BODY_LENGTH &&
		sectionCount === 0
	)
		return "small";
	return "medium";
}

// #7302
const PATH_LIKE = /[./]/;

/** @param {string} token @param {string[]} files */
const resolveToken = (token, files) => {
	if (files.includes(token)) return token;
	if (!PATH_LIKE.test(token)) return null;
	const hits = files.filter((f) => f.endsWith(`/${token}`));
	return hits.length === 1 ? hits[0] : null;
};

const BACKTICK_SPAN = /`([^`\n]+)`/g;

/** @param {string|null|undefined} body @param {string[]} files */
function pathsNamedIn(body, files) {
	const found = new Set();
	for (const span of String(body || "").matchAll(BACKTICK_SPAN))
		for (const token of requiredGroup(span, 1, BACKTICK_SPAN)
			.trim()
			.split(/\s+/)) {
			const hit = token && resolveToken(token, files);
			if (hit) found.add(hit);
		}
	return [...found].sort();
}

const MODULE_NAME = "[a-z0-9]+(?:-[a-z0-9]+)+";
const MODULE_FILE = new RegExp(
	`^(?:.*/)?(${MODULE_NAME})\\.(?:[cm]?js|[cm]?ts)$`,
);
const MODULE_WORD = new RegExp(
	`(?<![\\w./-])${MODULE_NAME}(?![\\w/-]|\\.\\w)`,
	"g",
);

// #7302
/** @param {string} text @param {string[]} files */
function modulesNamedIn(text, files) {
	/** @type {Map<string, string|null>} */
	const byName = new Map();
	for (const f of files) {
		const name = MODULE_FILE.exec(f)?.[1];
		if (name) byName.set(name, byName.has(name) ? null : f);
	}
	const found = new Set();
	for (const [word] of text.matchAll(MODULE_WORD)) {
		const hit = byName.get(word);
		if (hit) found.add(hit);
	}
	return [...found];
}

/** @param {Issue} issue @returns {string|null} */
const refusalOf = (issue) =>
	(issue?.labels ?? []).includes(SKIP_LABEL)
		? `${SKIP_LABEL} — its substrate is its own issue body`
		: null;

/** @param {Issue} issue @param {Tracked} tracked */
function predict(issue, tracked) {
	if (!tracked?.ok)
		return { ok: false, why: "git could not list the tree", writeSet: [] };
	const refused = refusalOf(issue);
	if (refused) return { ok: false, why: refused, writeSet: [] };

	const set = new Set([
		...pathsNamedIn(issue?.body, tracked.files),
		...modulesNamedIn(
			`${issue?.title ?? ""}\n${issue?.body ?? ""}`,
			tracked.files,
		),
	]);
	if (DOC_MAP_HINT.test(String(issue?.body ?? ""))) set.add(DOC_MAP);
	if (set.has(ROADMAP) || set.has(DIGEST)) {
		set.add(ROADMAP);
		set.add(DIGEST);
	}

	const writeSet = [...set].sort();
	return {
		ok: true,
		why: null,
		writeSet,
		predictedSize: predictedSizeOf({
			bodyLength: String(issue?.body ?? "").length,
			pathCount: writeSet.length,
			sectionCount: (String(issue?.body ?? "").match(SECTION_ANCHOR) || [])
				.length,
		}),
	};
}

const RULE_HASH = crypto
	.createHash("sha256")
	.update(fs.readFileSync(__filename))
	.digest("hex");

// #7501
/** @param {Issue} issue */
const predictKey = (issue) =>
	crypto
		.createHash("sha256")
		.update(`${RULE_HASH}\n${issue?.title ?? ""}`)
		.digest("hex");

/**
 * @param {string} root @param {Issue} issue @param {Tracked} tracked
 * @returns {{ok: true, entry: import("./write-set-cache.js").ProvisionalEntry}
 *   | {ok: false, why: string}}
 */
function storeProvisional(root, issue, tracked) {
	if (typeof issue?.number !== "number")
		return { ok: false, why: "issue carries no number" };
	const p = predict(issue, tracked);
	if (!p.ok) return { ok: false, why: String(p.why) };
	if (!tracked.ok) return { ok: false, why: "git could not list the tree" };

	let hash;
	try {
		hash = cache.bodyHash(issue?.body);
	} catch (e) {
		return { ok: false, why: e instanceof Error ? e.message : String(e) };
	}

	const r = cache.writeEntry(root, {
		issue: issue?.number,
		bodyHash: hash,
		writeSet: p.writeSet,
		trackedAtDerive: p.writeSet.filter((f) => tracked.files.includes(f)),
		predictedSize: p.predictedSize,
		gist: issue?.title ? String(issue.title) : null,
		provisional: true,
		predictKey: predictKey(issue),
	});
	if (!r.ok) return { ok: false, why: r.error };
	return r.entry.provisional
		? { ok: true, entry: r.entry }
		: { ok: false, why: "the store did not keep a prediction" };
}

module.exports = {
	DOC_MAP_HINT,
	pathsNamedIn,
	predict,
	predictKey,
	refusalOf,
	storeProvisional,
};
