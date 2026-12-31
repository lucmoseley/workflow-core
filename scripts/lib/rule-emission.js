const fs = require("node:fs");
const path = require("node:path");
const { isJsPath, JS_EXT_SOURCE } = require("./test-kind.mts");

const { readRuleText, withRuleStore } = require("./rule-text");
const { hostRoot } = require("./host-root.js");
const { moduleOn } = require("./workflow-core-config");
const { requiredGroup } = require("./regex-group.mts");
const { caught, orFallback } = require("./caught.js");
const { limitIn } = require("./hook-limits.js");
const {
	MatcherError,
	isToolCovered,
	readOwnHooks,
} = require("./core-hooks.js");
const { AFTER_EVENTS } = require("./hook-events.js");
const { closeOf, statementEnd } = require("./js-lex.js");
const { blankComments } = require("./strip-comments.js");
const {
	expandDispatched,
	manifestAt,
	readManifest,
} = require("./guard-cores.js");
const { walkReachAll } = require("./guard-reach.js");
const { entryAt } = require("./list-entry.mts");
const { oncePer } = require("./once.mts");
const {
	RULE_ARG_RE,
	RULE_ID,
	directAccessorCalls,
	directRuleCounts,
	emissionMatches,
	namesAnEmission,
} = require("./rule-emission-calls.js");
const { stringMembers } = require("./json-shape.mts");

const CAP_FILE = path.join(__dirname, "hook-limits.js");

const EVENT = "PreToolUse";

const CAP_SOURCE = path.join("scripts", "lib", "hook-limits.js");

const LATCHED_LEAD = String.raw`\bctx\.told`;
const MARKED_LEAD = String.raw`\blatchAfter`;
const MODULE_LEAD = String.raw`\bruleModule`;
const MODULE_PREFIX = String.raw`skip:\s*`;

const QUOTED_RULE = `["'](?:rule:)?([a-z0-9-]+)["']`;

const LATCHED_RULE_RE = new RegExp(
	String.raw`${LATCHED_LEAD}\(\s*${QUOTED_RULE}\s*\)`,
	"g",
);

const MARKED_RULE_RE = new RegExp(
	String.raw`${MARKED_LEAD}:\s*${QUOTED_RULE}`,
	"g",
);

const MODULE_RULE_RE = new RegExp(
	`^[ \\t]*(?:${MODULE_PREFIX})?(?:\\.\\.\\.)?${MODULE_LEAD}\\(\\s*\\w+\\s*,\\s*["']([a-z]+)["']\\s*,\\s*\\[((?:\\s*["']${RULE_ID}["']\\s*,?)+)\\s*\\]`,
	"gm",
);

const LEAD_OF_EACH_RULE_RE = new RegExp(
	`(?:${[LATCHED_LEAD, MARKED_LEAD, MODULE_LEAD].join("|")})\\b|${MODULE_PREFIX}$`,
);

const WIRED_SCRIPT_RE = new RegExp(
	String.raw`(?:^|[\s"'/=([])((?:scripts|\.husky|\.claude)\/[\w.-]+(?:\/[\w.-]+)*(?:${JS_EXT_SOURCE}|\.sh))`,
	"g",
);

const TOOL_NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

/**
 * @typedef {{ hooks?: Record<string, Array<{ matcher?: string, hooks?: Array<{ command?: string, args?: unknown }> }>> }} Settings
 */

/**
 * @typedef {{ matcher: string | undefined, commandLine: string }} Registration
 */

/** @param {{ command?: string, args?: unknown }} entry @returns {string} */
function buildHookCommandLine(entry) {
	const args = stringMembers(entry?.args);
	return [entry?.command ?? "", ...args].join(" ");
}

/**
 * @typedef {{ file: string, bytes: number, calls: number, ids: string[] }} GuardFigure
 */

/** @param {string} rel */

class RuleEmissionError extends Error {
	/**
	 * @param {string} message
	 * @param {ErrorOptions} [options]
	 */
	constructor(message, options) {
		super(message, options);
		this.name = "RuleEmissionError";
	}
}

/** @param {string} file @param {string} name @returns {number} */
function readLimitLine(file, name) {
	let text;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (e) {
		throw new RuleEmissionError(
			`rule-emission: cannot read ${file}, where ${name} is assigned: ${caught(e).message}`,
			{ cause: e },
		);
	}
	const n = limitIn(text, name);
	if (n === null)
		throw new RuleEmissionError(
			`rule-emission: no \`const ${name} = <n>;\` line in ${file}, ` +
				"and the ceiling is read rather than restated here, so there is no fallback.",
		);
	return n;
}

/** @param {string} [file] @returns {number} */
function readRuleCap(file = CAP_FILE) {
	return readLimitLine(file, "RULE_CAP");
}

/** @returns {number} */
function readHookPersistChars() {
	return readLimitLine(CAP_FILE, "HOOK_PERSIST_CHARS");
}

/** @param {string} text @returns {string[][]} */
function ruleCalls(text) {
	/** @type {string[][]} */
	const calls = [];
	for (const m of emissionMatches(text)) {
		/** @type {string[]} */
		const ids = [];
		for (const a of (m[1] ?? "").matchAll(RULE_ARG_RE))
			if (a[1] && !ids.includes(a[1])) ids.push(a[1]);
		if (ids.length > 0) calls.push(ids);
	}
	return calls;
}

/** @param {string} text @param {string} root @returns {Set<string>} */
function gatedOffIds(text, root) {
	/** @type {Set<string>} */
	const off = new Set();
	for (const m of text.matchAll(MODULE_RULE_RE)) {
		const module = /** @type {import("./workflow-core-config").Module} */ (
			m[1]
		);
		if (moduleOn(module, { root })) continue;
		for (const a of (m[2] ?? "").matchAll(RULE_ARG_RE)) if (a[1]) off.add(a[1]);
	}
	return off;
}

const NODE_BINDING_RE =
	/\b(?:(?:const|let|var)[ \t]+([A-Za-z_$][\w$]*)[ \t]*=(?!=)|function[ \t]+([A-Za-z_$][\w$]*)[ \t]*\()/g;

const NODE_FUNCTION_VALUE_RE =
	/^\s*(?:async\s+)?(?:function\b[^(]*\([^)]*\)\s*|(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*)(?=\{|\(\s*\{)/;

/**
 * @typedef {object} NodeBinding
 * @property {string} name
 * @property {[number, number]} head
 * @property {number} from
 * @property {() => [number, number][]} values
 */

/** @param {string} text @param {number} open @returns {[number, number][]} */
function returnSpans(text, open) {
	const body = bracketed(text, open);
	return [...body.matchAll(/\breturn\b(?![ \t]*\{)/g)].map((r) => {
		const from = (r.index ?? 0) + r[0].length;
		return [open + from, open + statementEnd(body, from)];
	});
}

/** @param {string} text @param {number} at @returns {[number, number][]} */
function valueSpans(text, at) {
	const end = statementEnd(text, at);
	const fn = NODE_FUNCTION_VALUE_RE.exec(text.slice(at, end));
	if (!fn) return [[at, end]];
	const open = at + fn[0].length;
	return text[open] === "{" ? returnSpans(text, open) : [];
}

/**
 * @param {string} text
 * @returns {NodeBinding[]}
 */
function nodeBindings(text) {
	return [...text.matchAll(NODE_BINDING_RE)].map((m) => {
		const index = m.index ?? 0;
		const at = index + m[0].length;
		const from = m[1] ? at : text.indexOf("{", closeOf(text, at - 1));
		/** @type {[number, number][] | undefined} */
		let spans;
		return {
			name: m[1] ?? requiredGroup(m, 2, NODE_BINDING_RE),
			head: [index, at],
			from,
			values: () => {
				spans ??= m[1] ? valueSpans(text, at) : returnSpans(text, from);
				return spans;
			},
		};
	});
}

/** @param {string} text @param {number} open @returns {string} */
function bracketed(text, open) {
	if (open === -1) return "";
	const end = closeOf(text, open);
	return text.slice(open, end === -1 ? text.length : end);
}

/**
 * @param {string} text
 * @param {string} id
 * @param {Set<string>} carriers
 * @returns {number[]}
 */
function fetchMentions(text, id, carriers) {
	const at = directAccessorCalls(text)
		.filter((c) => c.id === id)
		.map((c) => c.index);
	for (const name of carriers)
		for (const m of text.matchAll(
			new RegExp(`(?<![\\w$.])${name.replaceAll("$", "\\$")}(?![\\w$])`, "g"),
		))
			at.push(m.index ?? 0);
	return at;
}

/**
 * @param {string} text
 * @param {NodeBinding[]} bindings
 * @param {string} id
 * @returns {Set<string>}
 */
function nodeCarriers(text, bindings, id) {
	/** @type {Set<string>} */
	const carriers = new Set();
	let lastNamed = text.lastIndexOf(id);
	for (let grew = true; grew; ) {
		grew = false;
		for (const { name, from, values } of bindings) {
			if (from > lastNamed || carriers.has(name)) continue;
			const value = values()
				.map(([a, b]) => text.slice(a, b))
				.join("\n");
			if (fetchMentions(value, id, carriers).length > 0) {
				carriers.add(name);
				lastNamed = Math.max(lastNamed, text.lastIndexOf(name));
				grew = true;
			}
		}
	}
	return carriers;
}

/** @param {string} text @param {string} id @returns {[number, number][]} */
function latchedLiterals(text, id) {
	/** @type {[number, number][]} */
	const out = [];
	for (const m of text.matchAll(MARKED_RULE_RE)) {
		if (m[1] !== id) continue;
		const at = m.index ?? 0;
		for (let open = text.lastIndexOf("{", at); open !== -1; ) {
			const end = closeOf(text, open);
			if (end === -1 || end > at) {
				out.push([open, end === -1 ? text.length : end]);
				break;
			}
			open = text.lastIndexOf("{", open - 1);
		}
	}
	return out;
}

/** @param {string} text @param {string} id @returns {number} */
function emissionSites(text, id) {
	const bindings = nodeBindings(text);
	const carriers = nodeCarriers(text, bindings, id);
	const latched = latchedLiterals(text, id);
	const covered = [
		...latched,
		...bindings.map((b) => b.head),
		...bindings.filter((b) => carriers.has(b.name)).flatMap((b) => b.values()),
	];
	const spends = fetchMentions(text, id, carriers).filter(
		(at) => !covered.some(([a, b]) => a <= at && at < b),
	);
	return latched.length + spends.length;
}

/** @typedef {"none" | "bounded" | "ambiguous"} LatchState */

/** @type {Record<LatchState, number>} */
const LATCH_RANK = { none: 0, ambiguous: 1, bounded: 2 };

/** @param {LatchState} a @param {LatchState} b @returns {LatchState} */
function weakerLatch(a, b) {
	return LATCH_RANK[a] <= LATCH_RANK[b] ? a : b;
}

/** @param {string} text @returns {string[]} */
function latchedRuleIds(text) {
	return idsMatching(text, LATCHED_RULE_RE);
}

/** @param {string} text @returns {string[]} */
function markedRuleIds(text) {
	return idsMatching(text, MARKED_RULE_RE);
}

/** @param {string} text @param {RegExp} re @returns {string[]} */
function idsMatching(text, re) {
	/** @type {string[]} */
	const ids = [];
	for (const m of text.matchAll(re)) {
		const id = m[1];
		if (id && !ids.includes(id)) ids.push(id);
	}
	return ids;
}

/** @param {Iterable<number>} ns @returns {number} */
function sum(ns) {
	let t = 0;
	for (const n of ns) t += n;
	return t;
}

/**
 * @param {string[][]} calls
 * @param {(id: string) => string} resolve
 * @param {number} cap
 * @returns {{ ids: string[], bytes: Map<string, number>, overCap: { id: string, bytes: number }[] }}
 */
function guardIds(calls, resolve, cap) {
	/** @type {string[]} */
	const ids = [];
	/** @type {Map<string, number>} */
	const bytes = new Map();
	/** @type {{ id: string, bytes: number }[]} */
	const overCap = [];
	const seen = new Set();
	for (const id of calls.flat()) {
		if (seen.has(id)) continue;
		seen.add(id);
		const n = Buffer.byteLength(resolve(id), "utf8");
		if (n > cap) {
			overCap.push({ id, bytes: n });
			continue;
		}
		ids.push(id);
		bytes.set(id, n);
	}
	return { ids, bytes, overCap };
}

/**
 * @param {Record<string, string>} sources
 * @param {string} rel
 * @returns {string}
 */
function sourceOf(sources, rel) {
	const source = sources[rel];
	if (source === undefined)
		throw new RuleEmissionError(
			`rule-emission: the wiring names ${rel}, which the supplied sources do not carry.`,
		);
	return source;
}

/**
 * @param {string} rel
 * @param {string} text
 * @param {(rel: string) => string | null} readLib
 * @returns {string[]}
 */
function readClosureTexts(rel, text, readLib) {
	const libs = entryAt(
		readSourcedClosures([rel], (paths) =>
			paths.map((p) => (p === rel ? text : readLib(p))),
		),
		0,
		`${rel}'s closure`,
	);
	return [text, ...libs.values()];
}

const blankOnce = oncePer(blankComments);

/** @param {string} text */
const hasRuleLead = (text) =>
	namesAnEmission(text) || LEAD_OF_EACH_RULE_RE.test(text);

const hasRuleLeadOnce = oncePer(hasRuleLead);

const NEVER_IN_A_CALL = [";", "{", "}"];

/**
 * @param {string} text
 * @param {boolean} isOpen
 */
function isCallLeftOpen(text, isOpen) {
	const last = Math.max(...NEVER_IN_A_CALL.map((c) => text.lastIndexOf(c)));
	return hasRuleLead(text.slice(last + 1)) || (isOpen && last === -1);
}

/**
 * @param {string[]} texts
 * @returns {string[]}
 */
function emittingTexts(texts) {
	let isOpen = false;
	return texts.filter((text) => {
		const isKept = isOpen || hasRuleLeadOnce(text);
		if (isKept)
			isOpen =
				isCallLeftOpen(text, isOpen) || isCallLeftOpen(blankOnce(text), isOpen);
		return isKept;
	});
}

/**
 * @param {Record<string, string> | undefined} sources
 * @param {string} root
 * @returns {(lib: string) => string | null}
 */
function buildLibReader(sources, root) {
	if (sources) return (lib) => sources[lib] ?? null;
	/** @type {Map<string, string | null>} */
	const texts = new Map();
	return (lib) => {
		let text = texts.get(lib);
		if (text === undefined) {
			text = orFallback(
				() => fs.readFileSync(path.join(root, lib), "utf8"),
				null,
			);
			texts.set(lib, text);
		}
		return text;
	};
}

/** @type {import("./guard-reach.js").WalkPolicy} */
const SOURCED_REACH = {
	follow: ["source", "require", "import"],
	keep: (edge, from) =>
		edge.kind === "source" ||
		(isJsPath(from) && edge.to.startsWith("scripts/lib/")),
};

/**
 * workflow-core#7917
 * @param {string[]} rels
 * @param {(paths: string[]) => (string | null)[]} read
 * @returns {Map<string, string>[]}
 */
function readSourcedClosures(rels, read) {
	/** @type {Map<string, string | null>} */
	const texts = new Map();
	const reached = walkReachAll(
		rels.map((rel) => [rel]),
		(levels) => {
			const unread = [...new Set(levels.flat())].filter((p) => !texts.has(p));
			if (unread.length > 0) {
				const answers = read(unread);
				for (const [i, p] of unread.entries())
					texts.set(p, entryAt(answers, i, `answer for ${p}`));
			}
			return levels.map((paths) =>
				paths.map((p) => {
					const text = texts.get(p);
					if (text === undefined) throw new Error(`no text of ${p}`);
					return text;
				}),
			);
		},
		SOURCED_REACH,
	);
	return rels.map((rel, i) =>
		libsOf(rel, entryAt(reached, i, `walk of ${rel}`)),
	);
}

/**
 * @param {string} rel
 * @param {Map<string, string | null>} reached
 * @returns {Map<string, string>}
 */
function libsOf(rel, reached) {
	/** @type {Map<string, string>} */
	const libs = new Map();
	for (const [lib, libText] of reached)
		if (lib !== rel && libText !== null) libs.set(lib, libText);
	return libs;
}

/** @param {string} abs @param {string} rel @returns {string} */
function readGuard(abs, rel) {
	try {
		return fs.readFileSync(abs, "utf8");
	} catch (e) {
		throw new RuleEmissionError(
			`rule-emission: cannot read ${rel}, which a registered hook runs: ${caught(e).message}`,
			{ cause: e },
		);
	}
}

/**
 * @param {Settings} settings
 * @param {string} event
 * @param {import("./guard-cores.js").Manifest} [manifest]
 * @returns {Registration[]}
 */
function registrationsOn(settings, event, manifest) {
	const entries = settings?.hooks?.[event];
	if (entries === undefined) return [];
	if (!Array.isArray(entries))
		throw new RuleEmissionError(
			`rule-emission: settings.hooks.${event} is not an array, so no group can be computed.`,
		);
	return expandDispatched(
		event,
		entries.flatMap((entry) =>
			(entry?.hooks ?? []).map((h) => ({
				matcher: entry?.matcher,
				commandLine: buildHookCommandLine(h),
			})),
		),
		manifest,
	);
}

/**
 * @param {string | undefined} matcher
 * @param {string} tool
 * @returns {boolean}
 */
function isCovered(matcher, tool) {
	try {
		return isToolCovered(matcher, tool);
	} catch (e) {
		if (!(e instanceof MatcherError)) throw e;
		throw new RuleEmissionError(
			`rule-emission: the ${EVENT} matcher ${JSON.stringify(matcher)} is not a ` +
				`valid regular expression, so the tools it covers cannot be read: ${caught(e.cause).message}`,
			{ cause: e },
		);
	}
}

/** @typedef {{ bytes: number | null, latch: LatchState }} DirectFigure */

/**
 * @typedef {{ id: string, resolves: boolean, bound: boolean, marked: boolean }} LatchFault
 */

/**
 * @typedef {{ ids: string[], bytes: Map<string, number>, overCap: { id: string, bytes: number }[], calls: number, direct: Map<string, DirectFigure>, latchFaults: LatchFault[] }} GuardReach
 */

/**
 * @param {string} rel
 * @param {string} effective
 * @param {string} root
 * @returns {string[][]}
 */
function liveRuleCalls(rel, effective, root) {
	let off;
	try {
		off = gatedOffIds(effective, root);
	} catch (e) {
		throw new RuleEmissionError(`rule-emission: ${rel}: ${caught(e).message}`, {
			cause: e,
		});
	}
	return ruleCalls(effective)
		.map((ids) => ids.filter((id) => !off.has(id)))
		.filter((ids) => ids.length);
}

/**
 * @param {string} rel
 * @param {string[][]} calls
 * @param {number} cap
 * @param {(id: string) => string} resolve
 * @returns {ReturnType<typeof guardIds>}
 */
function reachedIds(rel, calls, cap, resolve) {
	try {
		return guardIds(calls, resolve, cap);
	} catch (e) {
		const { message } = caught(e);
		throw new RuleEmissionError(
			e instanceof RuleEmissionError
				? `rule-emission: ${rel}: ${message}`
				: `rule-emission: ${rel} injects an id the store cannot ` +
						`resolve: ${message}`,
			{ cause: e },
		);
	}
}

/**
 * @typedef {{ counts: Map<string, number>, latched: Set<string>, marked: Set<string> }} GuardIds
 */

/**
 * @param {GuardIds} ids
 * @param {(id: string) => number} sitesOf
 * @param {(id: string) => string} resolve
 * @returns {Map<string, DirectFigure>}
 */
function directCensus({ counts, latched, marked }, sitesOf, resolve) {
	/** @type {Map<string, DirectFigure>} */
	const direct = new Map();
	for (const [id, sites] of counts) {
		let n = null;
		try {
			n = Buffer.byteLength(resolve(id), "utf8");
		} catch {
			n = null;
		}
		/** @type {LatchState} */
		let latch = "ambiguous";
		if (!latched.has(id) || !marked.has(id)) latch = "none";
		else if (sites === 1 && sitesOf(id) === 1) latch = "bounded";
		direct.set(id, { bytes: n, latch });
	}
	return direct;
}

/**
 * @param {GuardIds} ids
 * @param {string[][]} calls
 * @param {(id: string) => string} resolve
 * @returns {LatchFault[]}
 */
function guardLatchFaults({ counts, latched, marked }, calls, resolve) {
	/** @type {LatchFault[]} */
	const latchFaults = [];
	const spliced = new Set([...counts.keys(), ...calls.flat()]);
	const orphanSplice = [...spliced].some((k) => !latched.has(k));
	for (const id of latched) {
		let resolves = true;
		try {
			resolve(id);
		} catch {
			resolves = false;
		}
		const bound = counts.has(id);
		const isMarked = marked.has(id);
		const selfBounding = !orphanSplice && !resolves && !bound;
		const resolvesLimb = selfBounding || resolves;
		const boundLimb = selfBounding || bound;
		if (!resolvesLimb || !boundLimb || !isMarked)
			latchFaults.push({
				id,
				resolves: resolvesLimb,
				bound: boundLimb,
				marked: isMarked,
			});
	}
	return latchFaults;
}

/**
 * @param {string} rel
 * @param {string[]} texts
 * @param {string} root
 * @param {number} cap
 * @returns {GuardReach}
 */
function guardReach(rel, texts, root, cap) {
	const emitting = emittingTexts(texts);
	const effective = emitting.join("\n");
	const calls = liveRuleCalls(rel, effective, root);
	const resolve = (/** @type {string} */ id) => readRuleText(id, root);
	const reached = reachedIds(rel, calls, cap, resolve);
	const asCode = (/** @type {string[]} */ from) =>
		(isJsPath(rel) ? from.map(blankOnce) : from).join("\n");
	const code = asCode(emitting);
	const ids = {
		counts: directRuleCounts(code),
		latched: new Set(latchedRuleIds(code)),
		marked: new Set(markedRuleIds(code)),
	};
	const sitesOf = (/** @type {string} */ id) =>
		emissionSites(asCode(texts), id);
	const direct = directCensus(ids, sitesOf, resolve);
	const latchFaults = guardLatchFaults(ids, calls, resolve);
	return { ...reached, calls: calls.length, direct, latchFaults };
}

/** @param {Registration[]} registrations @returns {Set<string>} */
function matcherTools(registrations) {
	/** @type {Set<string>} */
	const tools = new Set();
	for (const { matcher } of registrations)
		for (const token of (matcher ?? "").split("|"))
			if (TOOL_NAME_RE.test(token)) tools.add(token);
	return tools;
}

/**
 * @param {string} tool
 * @param {Registration[]} registrations
 * @param {Map<string, GuardReach>} byGuard
 * @returns {{ bytes: number, ids: string[], guards: GuardFigure[] }}
 */
function toolFigure(tool, registrations, byGuard) {
	/** @type {GuardFigure[]} */
	const guards = [];
	const seen = new Set();
	/** @type {Map<string, number>} */
	const union = new Map();
	for (const { matcher, commandLine } of registrations) {
		if (!isCovered(matcher, tool)) continue;
		for (const m of commandLine.matchAll(WIRED_SCRIPT_RE)) {
			const rel = requiredGroup(m, 1, WIRED_SCRIPT_RE);
			const g = byGuard.get(rel);
			if (!g || g.ids.length === 0 || seen.has(rel)) continue;
			seen.add(rel);
			for (const [id, n] of g.bytes) union.set(id, n);
			guards.push({
				file: rel,
				bytes: sum(g.bytes.values()),
				calls: g.calls,
				ids: g.ids,
			});
		}
	}
	guards.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
	return { bytes: sum(union.values()), ids: [...union.keys()], guards };
}

/**
 * @param {Map<string, GuardReach>} byGuard
 * @returns {{ id: string, bytes: number, guards: string[] }[]}
 */
function overCapRows(byGuard) {
	/** @type {Map<string, { bytes: number, guards: string[] }>} */
	const overCapById = new Map();
	for (const [rel, g] of byGuard)
		for (const o of g.overCap) {
			const entry = overCapById.get(o.id);
			if (entry) entry.guards.push(rel);
			else overCapById.set(o.id, { bytes: o.bytes, guards: [rel] });
		}
	return [...overCapById.entries()].map(([id, v]) => ({
		id,
		bytes: v.bytes,
		guards: v.guards.slice().sort(),
	}));
}

/**
 * @param {Map<string, GuardReach>} byGuard
 * @returns {(LatchFault & { guard: string })[]}
 */
function latchFaultRows(byGuard) {
	return [...byGuard]
		.flatMap(([rel, g]) => g.latchFaults.map((f) => ({ ...f, guard: rel })))
		.sort((a, b) => a.id.localeCompare(b.id) || a.guard.localeCompare(b.guard));
}

/**
 * @param {Map<string, GuardReach>} byGuard
 * @param {Map<string, number>} acrossGuards
 * @returns {{ id: string, bytes: number | null, guards: string[], counted: boolean, latched: LatchState }[]}
 */
function directRows(byGuard, acrossGuards) {
	/** @type {Map<string, { bytes: number | null, guards: string[], latched: LatchState }>} */
	const directById = new Map();
	for (const [rel, g] of byGuard)
		for (const [id, d] of g.direct) {
			const entry = directById.get(id);
			if (entry) {
				entry.guards.push(rel);
				entry.latched = weakerLatch(entry.latched, d.latch);
			} else
				directById.set(id, {
					bytes: d.bytes,
					guards: [rel],
					latched: d.latch,
				});
		}
	return [...directById.entries()]
		.map(([id, v]) => ({
			id,
			bytes: v.bytes,
			guards: v.guards.slice().sort(),
			counted: acrossGuards.has(id),
			latched: v.latched,
		}))
		.sort(
			(a, b) => (b.bytes ?? 0) - (a.bytes ?? 0) || a.id.localeCompare(b.id),
		);
}

/**
 * @typedef {object} ReachOptions
 * @property {Settings} [settings]
 * @property {Record<string, string>} [sources]
 * @property {string} [root]
 * @property {string} [rulesDir]
 * @property {string} [rulesFallbackDir]
 * @property {string} [capFile]
 */

/**
 * @param {ReachOptions} options
 * @returns {{ cap: number, tools: Record<string, { bytes: number, ids: string[], guards: GuardFigure[] }>, ratchet: { bytes: number, ids: string[] }, overCap: { id: string, bytes: number, guards: string[] }[], direct: { id: string, bytes: number | null, guards: string[], counted: boolean, latched: LatchState }[], latchFaults: { id: string, guard: string, resolves: boolean, bound: boolean, marked: boolean }[], fragmentBytes: Record<string, number> }}
 */
function reachableByTool(options) {
	const root = options.root ?? hostRoot();
	const settings = readSettings(options, root);
	const cap = readRuleCap(options.capFile);
	const registrations = registrationsOn(
		settings,
		EVENT,
		readManifest(manifestAt(root)),
	);
	const tools = matcherTools(registrations);
	const byGuard = guardReaches(registrations, options, root, cap);

	/** @type {Record<string, { bytes: number, ids: string[], guards: GuardFigure[] }>} */
	const out = {};
	/** @type {Map<string, number>} */
	const acrossGuards = new Map();
	for (const g of byGuard.values())
		for (const [id, n] of g.bytes) acrossGuards.set(id, n);
	for (const tool of [...tools].sort())
		out[tool] = toolFigure(tool, registrations, byGuard);

	const overCap = overCapRows(byGuard);
	const direct = directRows(byGuard, acrossGuards);

	/** @type {Record<string, number>} */
	const fragmentBytes = {};
	for (const d of direct) if (d.bytes !== null) fragmentBytes[d.id] = d.bytes;
	for (const [id, n] of acrossGuards) fragmentBytes[id] = n;
	for (const o of overCap) fragmentBytes[o.id] = o.bytes;

	return {
		cap,
		tools: out,
		direct,
		latchFaults: latchFaultRows(byGuard),
		ratchet: {
			bytes: sum(acrossGuards.values()),
			ids: [...acrossGuards.keys()],
		},
		overCap,
		fragmentBytes,
	};
}

/**
 * @param {ReachOptions} options
 * @param {string} root
 * @returns {Settings}
 */
function readSettings(options, root) {
	return options.settings ?? { hooks: readOwnHooks(root) ?? {} };
}

/**
 * @param {Registration[]} registrations
 * @param {ReachOptions} options
 * @param {string} root
 * @param {number} cap
 * @returns {Map<string, GuardReach>}
 */
function guardReaches(registrations, options, root, cap) {
	const { sources, rulesDir, rulesFallbackDir } = options;
	/** @type {Map<string, GuardReach>} */
	const byGuard = new Map();
	const readLib = buildLibReader(sources, root);
	withRuleStore(rulesDir, rulesFallbackDir, () => {
		for (const { commandLine } of registrations)
			for (const m of commandLine.matchAll(WIRED_SCRIPT_RE)) {
				const rel = requiredGroup(m, 1, WIRED_SCRIPT_RE);
				if (byGuard.has(rel)) continue;
				const own = sources
					? sourceOf(sources, rel)
					: readGuard(path.join(root, rel), rel);
				const texts = readClosureTexts(rel, own, readLib);
				byGuard.set(rel, guardReach(rel, texts, root, cap));
			}
	});
	return byGuard;
}

/**
 * @param {GuardReach} g
 * @returns {{ once: Map<string, number>, perFire: { id: string, bytes: number | null }[] }}
 */
function afterSplit(g) {
	const once = new Map(g.bytes);
	/** @type {{ id: string, bytes: number | null }[]} */
	const perFire = [];
	for (const [id, d] of g.direct)
		if (d.latch === "bounded" && d.bytes !== null) once.set(id, d.bytes);
		else perFire.push({ id, bytes: d.bytes });
	return { once, perFire };
}

/**
 * @typedef {{ event: string, matcher: string | undefined, file: string, once: { bytes: number, ids: string[] }, perFire: { id: string, bytes: number | null }[] }} AfterHook
 */

/**
 * @param {ReachOptions} [options]
 * @returns {{ cap: number, hooks: AfterHook[], once: { bytes: number, ids: string[] }, overCap: { id: string, bytes: number, guards: string[] }[], latchFaults: (LatchFault & { guard: string })[] }}
 */
function reachableAfterCall(options = {}) {
	const root = options.root ?? hostRoot();
	const settings = readSettings(options, root);
	const manifest = readManifest(manifestAt(root));
	const wired = AFTER_EVENTS.flatMap((event) =>
		registrationsOn(settings, event, manifest).map((r) => ({ ...r, event })),
	);
	if (wired.length === 0)
		return {
			cap: 0,
			hooks: [],
			once: { bytes: 0, ids: [] },
			overCap: [],
			latchFaults: [],
		};
	const cap = readRuleCap(options.capFile);
	const byGuard = guardReaches(wired, options, root, cap);
	/** @type {AfterHook[]} */
	const hooks = [];
	/** @type {Map<string, number>} */
	const union = new Map();
	for (const { event, matcher, commandLine } of wired)
		for (const m of commandLine.matchAll(WIRED_SCRIPT_RE)) {
			const file = requiredGroup(m, 1, WIRED_SCRIPT_RE);
			const g = byGuard.get(file);
			if (!g)
				throw new Error(
					`rule-emission: ${file} is wired but guardReaches read no figure for it`,
				);
			const { once, perFire } = afterSplit(g);
			if (once.size === 0 && perFire.length === 0) continue;
			for (const [id, n] of once) union.set(id, n);
			hooks.push({
				event,
				matcher,
				file,
				once: { bytes: sum(once.values()), ids: [...once.keys()] },
				perFire,
			});
		}
	return {
		cap,
		hooks,
		once: { bytes: sum(union.values()), ids: [...union.keys()] },
		overCap: overCapRows(byGuard),
		latchFaults: latchFaultRows(byGuard),
	};
}

module.exports = {
	CAP_SOURCE,
	EVENT,
	registrationsOn,
	WIRED_SCRIPT_RE,
	readRuleCap,
	readHookPersistChars,
	buildHookCommandLine,
	readSourcedClosures,
	reachableAfterCall,
	reachableByTool,
};
