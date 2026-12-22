const { createHash } = require("node:crypto");
const { requiredGroup } = require("./regex-group.mts");
const { docPath } = require("./script-path");
const { witaDay, witaDayStart } = require("./wita");
const { caught } = require("./caught.js");
const { now: clockNow } = require("./clock.js");
const {
	BOUND_DAYS,
	UNKNOWN_GATE_REPO,
	hasLongerWaitRound,
} = require("./gate-projection.js");
const { parseWindow } = require("./gate-window.js");
const { SHA_SHAPE } = require("./git.js");
const { buildLineRe } = require("./marker-line.js");
const {
	namedRepo,
	parseCitations,
	replaceCitations,
} = require("./cited-issues.js");
/** @typedef {import("./cited-issues.js").Citation} Citation */
const { isFencedAt } = require("./markdown-fence.mts");
const {
	REF_FORMS,
	refKey,
	refRepoOf,
	scanIssueRefs,
} = require("./issue-ref.mts");

const EDGE = "[^ \\t\\n\\r\\u2028\\u2029]";
const TAIL = `${EDGE}(?:.*${EDGE})?`;
const PAST_BLANKS = "(?![ \\t])";
const BASIS_LABEL = "Gate basis";
const UNTIL_LABEL = "Gated until";
const ON_LABEL = "Gated on";

const GATE_RE = buildLineRe(
	UNTIL_LABEL,
	`${PAST_BLANKS}(${TAIL}|(?<=[ \\t]))[ \\t]*$`,
	"gim",
);

const ISO_DAY = "\\d{4}-\\d{2}-\\d{2}";
const GATE_DATE = new RegExp(
	`^(${ISO_DAY})(?:[ \\t]*[—–-][ \\t]*(?![ \\t])(.*))?$`,
);
const WHOLE_ISO_DAY = new RegExp(`^${ISO_DAY}$`);

/**
 * @param {string} iso
 * @returns {number|null}
 */
function parseIsoDay(iso) {
	const t = Date.parse(`${iso}T00:00:00Z`);
	return WHOLE_ISO_DAY.test(iso) &&
		Number.isFinite(t) &&
		new Date(t).toISOString().slice(0, 10) === iso
		? t
		: null;
}

/**
 * @param {string} body
 * @param {number} [at]
 * @returns {null
 *   | {malformed: true, raw: string, reason: string|null, iso?: undefined, active?: undefined, daysLeft?: undefined}
 *   | {malformed?: false, raw?: undefined, iso: string, reason: string|null, active: boolean, daysLeft: number}}
 */
function gateOf(body, at = Date.now()) {
	const m = firstLiveMatch(GATE_RE, String(body || ""));
	if (!m) return null;
	const tail = requiredGroup(m, 1, GATE_RE) || m[0].slice(-1);
	const d = GATE_DATE.exec(tail);
	const raw = d ? requiredGroup(d, 1, GATE_DATE) : tail;
	const reason = (d?.[2] || "").trim() || null;
	const t = d ? parseIsoDay(raw) : null;
	if (t === null) return { malformed: true, raw, reason };
	const daysLeft = (t - witaDay(at)) / 864e5;
	return { iso: raw, reason, active: daysLeft > 0, daysLeft };
}

const GATE_ON_RE = buildLineRe(
	ON_LABEL,
	`${PAST_BLANKS}((?:${TAIL})?)[ \\t]*$`,
	"gim",
);

/**
 * @param {RegExp} re
 * @param {string} body
 * @returns {RegExpExecArray|null}
 */
function firstLiveMatch(re, body) {
	const local = new RegExp(re);
	let m = local.exec(body);
	while (m && isFencedAt(body, m.index)) m = local.exec(body);
	return m;
}

/**
 * @param {string} body
 * @returns {string|null}
 */
function gateLinesOf(body) {
	const m = firstLiveMatch(GATE_ON_RE, body);
	if (m === null) return null;
	const gate = m[0].trim();
	const below = body.slice(m.index + m[0].length);
	const basis = firstLiveMatch(BASIS_RE, below)?.[0].trim();
	return basis === undefined ? gate : `${gate}\n${basis}`;
}

/**
 * @param {RegExp} re
 * @param {string} body
 * @returns {RegExpExecArray[]}
 */
function liveMatches(re, body) {
	return [...body.matchAll(new RegExp(re))].filter(
		(m) => !isFencedAt(body, m.index),
	);
}

const ABANDON_SEG = /[—–-][ \t]*abandon if:[ \t]*/gi;
const SEGMENT_HEAD = /[—–-][ \t]*(?:abandon if|check|runs by):/i;
const CHECK_SEG = /[—–-][ \t]*check:[ \t]*/gi;
const RUNS_BY_SEG = /[—–-][ \t]*runs by:[ \t]*([^ \t—–]*)[ \t]*/gi;

/**
 * @param {RegExp} re
 * @param {string} s
 * @returns {RegExpExecArray[]}
 */
function allMatches(re, s) {
	const local = new RegExp(re);
	const found = [];
	for (let m = local.exec(s); m; m = local.exec(s)) found.push(m);
	return found;
}

/**
 * @param {string} head
 * @returns {{reason: string} | {head: string, runsBy: string|null}}
 */
function splitRunsBy(head) {
	const [r, second] = allMatches(RUNS_BY_SEG, head);
	if (second) return { reason: "more than one `— runs by:`" };
	if (!r) return { head, runsBy: null };
	const runsBy = requiredGroup(r, 1, RUNS_BY_SEG);
	if (parseIsoDay(runsBy) === null)
		return { reason: "a `runs by:` that is not a YYYY-MM-DD date" };
	return {
		head: head.slice(0, r.index) + head.slice(r.index + r[0].length),
		runsBy,
	};
}

/**
 * @param {string} body
 * @returns {null
 *   | {malformed: true, raw: string, reason: string, condition?: undefined, command?: undefined, abandonIf?: undefined}
 *   | {malformed?: false, raw?: undefined, reason?: undefined, condition: string, command: string|null, abandonIf: string, runsBy?: string}}
 */
function gateOnOf(body) {
	const b = String(body || "");
	const m = firstLiveMatch(GATE_ON_RE, b);
	if (!m) return null;
	const tail = requiredGroup(m, 1, GATE_ON_RE);
	/** @param {string} reason @returns {{malformed: true, raw: string, reason: string}} */
	const malformed = (reason) => ({ malformed: true, raw: tail, reason });

	const [a, secondAbandon] = allMatches(ABANDON_SEG, tail);
	if (!a) return malformed("no `— abandon if:`");
	if (secondAbandon) return malformed("more than one `— abandon if:`");
	const abandonIf = tail.slice(a.index + a[0].length).trim();
	if (!abandonIf) return malformed("empty `abandon if:` clause");

	const dated = splitRunsBy(tail.slice(0, a.index));
	if ("reason" in dated) return malformed(dated.reason);
	const { head, runsBy } = dated;
	const checkMatches = allMatches(CHECK_SEG, head);
	if (checkMatches.length > 1) return malformed("more than one `— check:`");
	const [c] = checkMatches;
	const condition = (c ? head.slice(0, c.index) : head).trim();
	if (!condition) return malformed("empty condition");
	const command = c ? head.slice(c.index + c[0].length).trim() || null : null;

	return { condition, command, abandonIf, ...(runsBy ? { runsBy } : {}) };
}

/**
 * @param {ReturnType<typeof gateOnOf>} gateOn
 * @param {number} [at]
 */
function isRunsByDue(gateOn, at = clockNow()) {
	if (!gateOn || gateOn.malformed || !gateOn.runsBy) return false;
	const t = parseIsoDay(gateOn.runsBy);
	return t !== null && t <= witaDay(at);
}

/**
 * @param {string} body
 * @param {"until"|"on"} kind
 * @returns {string|null}
 */
function gateLineOf(body, kind) {
	const m = firstLiveMatch(
		kind === "until" ? GATE_RE : GATE_ON_RE,
		String(body || ""),
	);
	return m ? m[0].trim() : null;
}

/** @param {string} body */
const hasGateLine = (body) =>
	gateLineOf(body, "until") !== null || gateLineOf(body, "on") !== null;

/**
 * @template {string|null} S
 * @param {string} body
 * @param {S} self
 * @returns {{repo: string|S, number: number}[]}
 */
function gateRefsOf(body, self) {
	const gate = gateOnOf(body);
	if (!gate) return [];
	/** @type {Map<string, {repo: string|S, number: number}>} */
	const out = new Map();
	const condition = gate.malformed
		? (gate.raw.split(SEGMENT_HEAD)[0] ?? "")
		: gate.condition;
	for (const r of scanIssueRefs(condition, REF_FORMS.citation)) {
		const repo = refRepoOf(r, self);
		out.set(refKey({ repo, number: r.number }), { repo, number: r.number });
	}
	return [...out.values()];
}

const BASIS_RE = buildLineRe(
	BASIS_LABEL,
	`${PAST_BLANKS}((?:${TAIL})?)[ \\t]*$`,
	"gim",
);

/**
 * @param {string} body
 * @returns {string|null}
 */
function basisOf(body) {
	return firstLiveMatch(BASIS_RE, String(body || ""))?.[1] || null;
}

const OVERRIDE_RE = buildLineRe(
	"Gate judge override",
	`${PAST_BLANKS}((?:${TAIL})?)[ \\t]*$`,
	"gim",
);

/**
 * @param {string} body
 * @returns {{reason: string}|null}
 */
function judgeOverrideOf(body) {
	const m = firstLiveMatch(OVERRIDE_RE, String(body || ""));
	return m ? { reason: requiredGroup(m, 1, OVERRIDE_RE).trim() } : null;
}

const OVERRIDE_REVIEWED_LEAD = "**Gate judge override reviewed:**";
// guess, workflow-core#5673
const OVERRIDE_KEY_LENGTH = 8;
const OVERRIDE_REVIEWED_RE = buildLineRe(
	"Gate judge override reviewed",
	`${PAST_BLANKS}([0-9a-f]{${OVERRIDE_KEY_LENGTH}})[ \\t]+—[ \\t]*\\S.*—[ \\t]*\\S`,
	"gim",
);

/** @param {string} reason */
function overrideFingerprint(reason) {
	return createHash("sha256")
		.update(reason.replace(/\s+/g, " ").trim())
		.digest("hex")
		.slice(0, OVERRIDE_KEY_LENGTH);
}

/** @param {string} key */
const overrideReviewedLine = (key) =>
	`${OVERRIDE_REVIEWED_LEAD} ${key} — <date> — <where the review is recorded>`;

/**
 * @param {string} body
 * @returns {string|null}
 */
function overrideReviewOf(body) {
	const m = firstLiveMatch(OVERRIDE_REVIEWED_RE, String(body || ""));
	return m ? requiredGroup(m, 1, OVERRIDE_REVIEWED_RE).toLowerCase() : null;
}

/**
 * workflow-core#5674
 * @param {string} body
 * @param {string} [before]
 * @returns {string|null}
 */
function selfReviewRefusal(body, before = "") {
	const reason = judgeOverrideOf(body)?.reason;
	if (!reason) return null;
	const key = overrideFingerprint(reason);
	if (overrideReviewOf(body) !== key) return null;
	const was = judgeOverrideOf(before)?.reason;
	if (was && overrideFingerprint(was) === key) return null;
	return `a \`${OVERRIDE_REVIEWED_LEAD}\` line keyed to the \`**Gate judge override:**\` line this same write adds or edits, so the override would never be listed for review. Write the override alone; the review that finds it right adds the reviewed line in a later edit.`;
}

const COUNT_WORDS = [
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
	"ten",
];
const COUNT = `(?:a|an|${COUNT_WORDS.join("|")}|\\d+)`;
const LONG_UNIT = "(?:days?|weeks?|months?)";
const UNIT = `(?:hours?|hrs?|${LONG_UNIT})`;
const MODIFIER = "(?: or more| full| consecutive(?: UTC)?)?";
const NOT_A_RATE = "(?<!\\b(?:once|twice|per|every) )";
const NOT_A_TAIL = "(?<!\\d[.,–-])";
const NOT_A_SPAN =
	"(?<!\\b(?:per|every|in|past) )(?<!\\b(?:once|twice) (?=an? ))(?<!\\d[.,–-])(?<!\\d ?(?:min|minutes?|h|hours?|days?) to )";
const COUNTED = `(?:\\d+ ?h|${COUNT}${MODIFIER}[ -]${UNIT})`;
const COUNTED_LONG = `${COUNT}${MODIFIER}[ -]${LONG_UNIT}`;
/** @param {string} unit */
const buildDetermined = (unit) => `the(?: first| next)?(?: full)? ${unit}`;
const DETERMINED = buildDetermined("(?:day|week|month)");
const WEEK_ONE = "week (?:one|1)";
const ELAPSES = "(?:pass(?:es|ed)?|elapse[sd]?|go(?:ne)? by|run|accrued)";

const WAIT_RE = new RegExp(
	`\\b(?:${[
		`${COUNT} ${LONG_UNIT} (?:(?:(?:pass(?:es|ed)?|elapse[sd]?|go(?:ne)? by) )?after|later|live|from now|of (?:soak|running|live))`,
		`${NOT_A_SPAN}${COUNTED} (?:(?:(?:ha(?:ve|s) )?${ELAPSES} )?(?:after|since)|live|of (?:soak|running|live))`,
		`${NOT_A_SPAN}${COUNTED_LONG} (?:later|from now)`,
		// guess, workflow-core#4949
		`${NOT_A_SPAN}${COUNTED} of [\\w-]+(?: [\\w-]+){0,2} ha(?:ve|s) ${ELAPSES} since`,
		`(?!the day after\\b)${DETERMINED} after`,
		`(?:(?:the )?${NOT_A_RATE}${NOT_A_TAIL}${COUNTED}|${DETERMINED}) (?:window|of [\\w-]+) after`,
		`after ${COUNTED_LONG}`,
		`has run ${COUNTED}`,
		`${COUNT} full ${UNIT} of`,
		`${NOT_A_RATE}${NOT_A_TAIL}${COUNT}-${LONG_UNIT}(?:(?: [\\w-]+)? (?:reading|soak|trial)s?| measurement windows?)`,
		WEEK_ONE,
		"no earlier than",
	].join("|")})\\b`,
	"gi",
);

const COUNTED_WINDOW = `${NOT_A_TAIL}(\\d+) ?(h)|(${COUNT})${MODIFIER}[ -](${UNIT})`;
const WINDOW_RE = new RegExp(`${NOT_A_RATE}\\b(?:${COUNTED_WINDOW})\\b`, "gi");
const DETERMINED_WINDOW_RE = new RegExp(
	`${NOT_A_RATE}\\b(?:${COUNTED_WINDOW}|${buildDetermined("(day|week|month)")}|(?=(week))${WEEK_ONE})\\b`,
	"gi",
);
/** @type {Record<string, number>} */
const UNIT_HOURS = { hour: 1, day: 24, week: 168 };

/**
 * @param {string} count
 * @param {string} unit
 * @returns {string}
 */
function durationKey(count, unit) {
	const c = count.toLowerCase();
	const n = /^an?$/.test(c) ? 1 : COUNT_WORDS.indexOf(c) + 1 || Number(c);
	const u = unit.toLowerCase().replace(/s$/, "").replace(/^hr?$/, "hour");
	const hours = UNIT_HOURS[u];
	return hours === undefined ? `${n}${u}` : `${n * hours}h`;
}

/**
 * @param {string} line
 * @returns {[number, number]|null}
 */
function checkSpan(line) {
	const [c] = allMatches(CHECK_SEG, line);
	if (!c) return null;
	const [a] = allMatches(ABANDON_SEG, line);
	return [c.index, a && a.index > c.index ? a.index : line.length];
}

/**
 * @param {string} body
 * @param {RegExpMatchArray} at
 * @param {{determined?: boolean}} [opts]
 * @returns {{written: string, key: string, index: number}[]}
 */
function durationsIn(body, at, opts = {}) {
	const skip = checkSpan(at[0]);
	const re = opts.determined ? DETERMINED_WINDOW_RE : WINDOW_RE;
	return [...at[0].matchAll(re)]
		.filter((m) => {
			const i = m.index ?? 0;
			return (
				!(skip && i >= skip[0] && i < skip[1]) &&
				!inCodeSpan(body, (at.index ?? 0) + i)
			);
		})
		.map((m) => {
			const unit = m[2] ?? m[4] ?? m[5] ?? m[6];
			if (unit === undefined)
				throw new Error(`no unit group took part in a match of /${re.source}/`);
			return {
				written: m[0],
				key: durationKey(m[1] ?? m[3] ?? "1", unit),
				index: m.index ?? 0,
			};
		});
}

const basisRule = () =>
	`Every gate line, and every wait written as prose, carries a \`**Gate basis:**\` line on its own line — beneath the gate line where there is one — and the basis names every window the gate and the waits write, an \`abandon if:\` clause's included (workflow-core#823). Wait windows are the shortest the data defends (workflow-core#616, workflow-core#672). The wording patterns read the basis's form, each window named and a warrant present; a model reading also asks which sentences make work wait and whether each basis derives its window, and refuses a wait or basis it faults. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue. ${require("./rule-text.js").readRuleTextOr("gate-basis-line", "The line is `**Gate basis:** <what sets the window, with its warrant>`", "issue-gate")}`;

const SHA_WORD_RE = new RegExp(
	`\\b(?=[0-9a-f]*\\d)(?=[0-9a-f]*[a-f])${SHA_SHAPE}\\b`,
);
const REPO_PATH_RE = /\/[\w-]+\.[a-z]+\b/;
const URL_RE = /\bhttps?:\/\/\S+/g;
const CODE_SPAN_RE = /`[^`\n]+`/;
const FRACTION_RE = /\b(\d[\d,]*)(?:\/| of )(\d[\d,]*)\b/g;
const PERCENT_RE = /\d(?:\.\d+)? ?%/;
// guess, workflow-core#4949
const RATE_RE =
	/\d(?: [\w-]+){0,4} (?:a|an|per|each) (?:minute|hour|day|week|month)\b/i;
const CYCLE_RE =
	/\b(?:daily|weekly|day-of-week|weekdays?|weekends?|work units?|load cycles?|cron|cadence|sweep schedule)\b/i;
const EVENT =
	"(?:land(?:s|ed|ing)?|clos(?:e[sd]?|ing)|merg(?:e[sd]?|ing)|ship(?:s|ped|ping)?|install(?:s|ed)?|beg[ai]ns?|start(?:s|ed)?|(?:went|goes|go) live)";
// guess, workflow-core#4949
const EVENT_AFTER_REF_RE = new RegExp(
	`^(?:\\s*\\([^)]*\\))?(?:['’]s)?(?:\\s+[\\w-]+){0,2}\\s+${EVENT}\\b`,
	"i",
);
const EVENT_RE = new RegExp(`\\b${EVENT}\\b`, "i");
const TEMPORAL_BEFORE_REF_RE = /\b(?:after|since|once|until|when)\s+$/i;
const CLAUSE_END_RE = /[,;:](?=\s)|\.(?=\s|$)|\s[—–]\s/g;
const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
const COUNT_OF_RE = new RegExp(
	`(?<![\\w.,/#:-])(?<!\\b${MONTH} )(?!0\\b)(\\d[\\d,]*)(?= +(?!${MONTH}\\b)[a-z])`,
	"gi",
);

/**
 * @param {string} basis
 * @param {Citation} ref
 * @returns {boolean}
 */
function isEventAnchor(basis, ref) {
	const at = ref.index;
	const end = ref.end;
	if (EVENT_AFTER_REF_RE.test(basis.slice(end))) return true;
	const before = basis.slice(0, at);
	if (TEMPORAL_BEFORE_REF_RE.test(before)) return true;
	const clauseStart = Math.max(
		0,
		...[...before.matchAll(CLAUSE_END_RE)].map(
			(m) => (m.index ?? 0) + m[0].length,
		),
	);
	return (
		before.endsWith("(") &&
		basis.charAt(end) === ")" &&
		EVENT_RE.test(before.slice(clauseStart))
	);
}

/**
 * @param {string} basis
 * @param {number | undefined} own
 * @returns {Citation[]}
 */
const otherIssueRefs = (basis, own) =>
	parseCitations(basis).filter((c) => c.n !== own || c.qualifier !== null);

/**
 * @param {string} basis
 * @param {number | undefined} own
 * @returns {"count"|"cycle"|"issue"|null}
 */
function warrantOf(basis, own) {
	const refs = otherIssueRefs(basis, own);
	return (
		ownWarrantOf(basis, refs) ??
		(refs.some((m) => !isEventAnchor(basis, m)) ? "issue" : null)
	);
}

/**
 * @param {string} basis
 * @param {Citation[]} refs
 * @returns {"count"|"cycle"|null}
 */
function ownWarrantOf(basis, refs) {
	const sourced =
		refs.length > 0 ||
		SHA_WORD_RE.test(basis) ||
		REPO_PATH_RE.test(basis.replace(URL_RE, "")) ||
		CODE_SPAN_RE.test(basis);
	if (!sourced) return null;
	const fractions = [...basis.matchAll(FRACTION_RE)];
	const hasBound = PERCENT_RE.test(basis) || RATE_RE.test(basis);
	if (fractions.length > 0 && hasBound) {
		const baseline = new Set(fractions.flatMap((m) => [m[1], m[2]]));
		const counts = replaceCitations(basis, parseCitations(basis), () => "")
			.replace(WINDOW_RE, "~")
			.matchAll(COUNT_OF_RE);
		for (const c of counts) if (!baseline.has(c[1])) return "count";
	}
	if (CYCLE_RE.test(basis) && (fractions.length > 0 || hasBound))
		return "cycle";
	return null;
}

const ROUND_AFTER_REF_RE = /^\s+(Q\d+)\b/;

/**
 * @typedef {{repo: string, number: number, round: string|null,
 *   written: string}} CitedRef
 * @typedef {{texts: string[]}} CitedIssue
 * @typedef {"no-basis"|"no-window"|"no-own-warrant"|"no-round"} CitedReason
 * @typedef {{basis: string, cited: {ref: string, key: string, repo: string,
 *   number: number, verdict: "stands"|"unread"|CitedReason}[]}} FollowRecord
 * @typedef {{tracker: string, issues: Map<string, CitedIssue|null>,
 *   skip?: Set<string>, trace?: FollowRecord[]}} Follow
 */

/**
 * @param {string} prefix
 * @param {string} tracker
 */
function citedRepo(prefix, tracker) {
	if (!prefix) return tracker.toLowerCase();
	if (prefix.includes("/")) return prefix.toLowerCase();
	return `${tracker.split("/")[0]}/${prefix}`.toLowerCase();
}

/** @param {{repo: string, number: number}} ref */
const citedKey = (ref) => `${ref.repo}#${ref.number}`;

/**
 * @param {string} basis
 * @param {number|undefined} own
 * @param {string} tracker
 * @returns {CitedRef[]}
 */
function citedRefsOf(basis, own, tracker) {
	const home = tracker.toLowerCase();
	return otherIssueRefs(basis, own)
		.filter((c) => !isEventAnchor(basis, c))
		.map((c) => {
			const prefix = namedRepo(c.qualifier) ?? c.qualifier ?? "";
			const round = ROUND_AFTER_REF_RE.exec(basis.slice(c.end))?.[1] ?? null;
			return {
				repo: citedRepo(prefix, tracker),
				number: c.n,
				round,
				written: `${prefix}${c.written}${round ? ` ${round}` : ""}`,
			};
		})
		.filter((ref) => ref.repo !== home || ref.number !== own);
}

/**
 * @param {CitedRef} ref
 * @param {CitedIssue|null} issue
 * @param {Set<string>} windows
 * @returns {CitedReason|null}
 */
function citedFault(ref, issue, windows) {
	if (!issue) return "no-basis";
	if (ref.round) {
		const marker = `**${ref.round}**`;
		const live = (/** @type {string} */ t) => {
			for (
				let at = t.indexOf(marker);
				at !== -1;
				at = t.indexOf(marker, at + 1)
			)
				if (!isFencedAt(t, at) && !inCodeSpan(t, at)) return true;
			return false;
		};
		return issue.texts.some(live) ? null : "no-round";
	}
	const bases = issue.texts.flatMap((t) =>
		liveBases(t)
			.filter((m) => !inCodeSpan(t, m.index ?? 0))
			.map((m) => ({ t, m })),
	);
	if (bases.length === 0) return "no-basis";
	const naming = bases.filter(({ t, m }) =>
		durationsIn(t, m, { determined: true }).some((d) => windows.has(d.key)),
	);
	if (naming.length === 0) return "no-window";
	return naming.some(({ m }) => {
		const w = warrantOf(requiredGroup(m, 1, BASIS_RE), ref.number);
		return w === "count" || w === "cycle";
	})
		? null
		: "no-own-warrant";
}

/**
 * @param {RegExpMatchArray[]} bases
 * @returns {WordedFault[]}
 */
function windowFaults(bases) {
	return bases.flatMap((m) => {
		const basis = requiredGroup(m, 1, BASIS_RE);
		const w = parseWindow(basis);
		if (!w || w.holds) return [];
		const { stated, computed, says } = w;
		return [
			{
				kind: /** @type {const} */ ("window-mismatch"),
				text: basis,
				words: basis,
				recomputed: { stated, computed, says },
			},
		];
	});
}

/**
 * @param {string} text
 * @param {RegExpMatchArray} m
 * @param {number|undefined} own
 * @param {Follow} follow
 * @returns {{ref: string, reason: CitedReason}[]|null}
 */
function followCited(text, m, own, follow) {
	const basis = requiredGroup(m, 1, BASIS_RE);
	const refs = citedRefsOf(basis, own, follow.tracker);
	const windows = new Set(
		durationsIn(text, m, { determined: true }).map((d) => d.key),
	);
	const verdicts = refs.map((ref) => {
		const key = citedKey(ref);
		const issue = follow.issues.get(key);
		return {
			ref,
			key,
			verdict:
				issue === undefined
					? "unread"
					: (citedFault(ref, issue, windows) ?? "stands"),
		};
	});
	follow.trace?.push({
		basis,
		cited: verdicts.map((v) => ({
			ref: v.ref.written,
			key: v.key,
			repo: v.ref.repo,
			number: v.ref.number,
			verdict: /** @type {FollowRecord["cited"][number]["verdict"]} */ (
				v.verdict
			),
		})),
	});
	if (verdicts.some((v) => v.verdict === "stands" || v.verdict === "unread"))
		return null;
	return verdicts.map((v) => ({
		ref: v.ref.written,
		reason: /** @type {CitedReason} */ (v.verdict),
	}));
}

/**
 * @typedef {{kind: "no-basis", text: string}} NoBasisFault
 * @typedef {{kind: "unnamed-window", text: string}} UnnamedWindowFault
 * @typedef {{kind: "no-warrant", text: string,
 *   cited: {ref: string, reason: CitedReason}[]}} NoWarrantFault
 * @typedef {{kind: "window-mismatch", text: string,
 *   recomputed: {stated: string, computed: string, says: string}}} WindowMismatchFault
 * @typedef {{kind: "early-lapse", text: string,
 *   lapse: {moment: string, ends?: string, holds: string}}} EarlyLapseFault
 * @typedef {{kind: "waiver-undated", text: string}} WaiverUndatedFault
 * @typedef {{kind: "waiver-late", text: string,
 *   late: {date: string, latest: string}}} WaiverLateFault
 * @typedef {NoBasisFault|UnnamedWindowFault|NoWarrantFault|WindowMismatchFault|EarlyLapseFault|WaiverUndatedFault|WaiverLateFault} BasisFault
 * @typedef {(NoBasisFault|UnnamedWindowFault) & {words: string, window: string}} WordedWaitFault
 * @typedef {WordedWaitFault
 *   |((NoWarrantFault|WindowMismatchFault|EarlyLapseFault|WaiverUndatedFault|WaiverLateFault) & {words: string})} WordedFault
 */
/**
 * @template F
 * @typedef {F extends unknown ? Omit<F, "words"|"window"> : never} BareFault
 */

/**
 * @param {string} body
 * @param {number} [own]
 * @param {Follow} [follow]
 * @returns {BasisFault[]}
 */
function basisFaults(body, own, follow) {
	return wordedBasisFaults(body, own, follow).map(bareFault);
}

/**
 * @param {string} body
 * @param {number} [own]
 * @param {Follow} [follow]
 * @returns {WordedFault[]}
 */
function wordedBasisFaults(body, own, follow) {
	const text = String(body || "");
	const bases = liveBases(text);
	if (bases.length === 0) {
		const gate =
			firstLiveMatch(GATE_RE, text) || firstLiveMatch(GATE_ON_RE, text);
		const line = gate?.[0].trim();
		return [
			...[
				...(line ? [{ text: line, words: line, window: line }] : []),
				...liveWaits(text).map((m) => ({
					text: m[0],
					words: sentenceOf(text, m),
					window: m[0],
				})),
			].map((f) => ({ kind: /** @type {const} */ ("no-basis"), ...f })),
			...earlyLapseFaults(text),
			...waiverFaults(text),
		];
	}
	const named = new Set(
		bases.flatMap((m) => [
			...durationsIn(text, m, { determined: true }).map((d) => d.key),
			...daysIn(text, m),
		]),
	);
	const windows = windowsOf(text);
	/** @type {Map<string, WordedFault>} */
	const faults = new Map();
	for (const d of windows)
		if (!named.has(d.key) && !faults.has(d.written.toLowerCase()))
			faults.set(d.written.toLowerCase(), {
				kind: "unnamed-window",
				text: d.written,
				words: d.words,
				window: d.written,
			});
	if (windows.length > 0)
		for (const m of bases) {
			const fault = warrantFault(text, m, own, follow);
			if (fault) faults.set(fault.text.toLowerCase(), fault);
		}
	return [
		...faults.values(),
		...windowFaults(bases),
		...earlyLapseFaults(text),
		...waiverFaults(text),
	];
}

const WAIVED_RE = buildLineRe("Waived check", `${PAST_BLANKS}${TAIL}`, "gim");
/** @param {string} text */
const waivedCheckLines = (text) =>
	liveMatches(WAIVED_RE, text).map((m) => m[0].trim());
/**
 * @param {string} text
 * @returns {((WaiverUndatedFault|WaiverLateFault) & {words: string})[]}
 */
function waiverFaults(text) {
	if (waivedCheckLines(text).length === 0) return [];
	const dated = waiverDateOf(text);
	if (!dated) return [];
	const { line, date } = dated;
	if (!date) return [{ kind: "waiver-undated", text: line, words: line }];
	const latestAt = witaDay(clockNow()) + BOUND_DAYS * 864e5;
	const dateAt = parseIsoDay(date) ?? Number.POSITIVE_INFINITY;
	if (
		dateAt <= latestAt ||
		liveBases(text).some((b) =>
			hasLongerWaitRound(requiredGroup(b, 1, BASIS_RE), UNKNOWN_GATE_REPO),
		)
	)
		return [];
	const latest = new Date(latestAt).toISOString().slice(0, 10);
	return [
		{ kind: "waiver-late", text: line, words: line, late: { date, latest } },
	];
}

/**
 * @param {string} text
 * @returns {{line: string, date: string|null}|null}
 */
function waiverDateOf(text) {
	const on = firstLiveMatch(GATE_ON_RE, text);
	const gateOn = gateOnOf(text);
	if (on && gateOn && !gateOn.malformed)
		return { line: on[0].trim(), date: gateOn.runsBy ?? null };
	const until = firstLiveMatch(GATE_RE, text);
	const gate = gateOf(text, 0);
	if (!on && until && gate && !gate.malformed)
		return { line: until[0].trim(), date: gate.iso };
	return null;
}

const MOMENT_RE =
	/\b(?<day>\d{4}-\d{2}-\d{2})[T ](?<time>\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?:Z|(?<sign>[+-])(?<hh>\d{2}):?(?<mm>\d{2})| ?UTC(?:(?<utcSign>[+-])(?<utcHh>\d{1,2})(?::?(?<utcMm>\d{2}))?)?| ?(?<wita>WITA))(?![\w:+-])/gi;

/** @param {RegExpMatchArray} t */
function momentAt(t) {
	const g = t.groups ?? {};
	const sign = g.sign ?? g.utcSign ?? (g.wita ? "+" : undefined);
	const hh = g.hh ?? g.utcHh ?? (g.wita ? "8" : "0");
	const mm = g.mm ?? g.utcMm ?? "00";
	const zone = sign ? `${sign}${hh.padStart(2, "0")}:${mm}` : "Z";
	return Date.parse(`${g.day}T${g.time}${zone}`);
}

const OPENS_RE =
	/(?<![\w-])(?:from|after|since|start(?:s|ed|ing)?|begin(?:s|ning)?|open(?:s|ed|ing)?)(?![\w-])/i;
const CLAUSE_BREAK_RE = /[,;:—–]|\.\s/;
const CLOSES_AT_MOMENT_RE =
	/(?:(?<![\w-])(?:until|till|through|by|before|to|ending|expiring|lapsing|closing)|(?:\(|(?<![\w-])(?:and|then|but) )(?:ends?|expires?|lapses?|closes?|runs? out))(?: (?:at|on|in|around|about|roughly|or after|or before|no earlier than|no later than))*\s*$/i;
const ADDED_RE = /^,? (?:for|plus|\+) $/i;

/**
 * @param {number} at
 * @param {string} key
 */
function windowEnd(at, key) {
	const [, count, unit] = /^(\d+)(h|month)$/.exec(key) ?? [];
	if (!count) throw new Error(`no window end for the duration key ${key}`);
	const n = Number(count);
	if (unit === "h") return at + n * 36e5;
	const end = new Date(at);
	const day = end.getUTCDate();
	end.setUTCDate(1);
	end.setUTCMonth(end.getUTCMonth() + n);
	const monthDays = new Date(
		Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0),
	).getUTCDate();
	end.setUTCDate(Math.min(day, monthDays));
	return end.getTime();
}

/**
 * @param {string} text
 * @param {RegExpMatchArray} m
 * @returns {{written: string, at: number, ends?: number}[]}
 */
function momentsIn(text, m) {
	const line = m[0];
	const windows = durationsIn(text, m, { determined: true });
	return [...line.matchAll(MOMENT_RE)]
		.filter((t) => !inCodeSpan(text, (m.index ?? 0) + (t.index ?? 0)))
		.map((t) => {
			const start = t.index ?? 0;
			const end = start + t[0].length;
			const at = momentAt(t);
			const before = windows
				.filter((d) => d.index + d.written.length <= start)
				.filter((d) => {
					const gap = line.slice(d.index + d.written.length, start);
					return (
						OPENS_RE.test(gap) &&
						!CLOSES_AT_MOMENT_RE.test(gap) &&
						!CLAUSE_BREAK_RE.test(gap)
					);
				})
				.at(-1);
			const after = windows.find((d) =>
				ADDED_RE.test(line.slice(end, d.index)),
			);
			const opened = before ?? after;
			if (!opened) return { written: t[0], at };
			const from = Math.min(start, opened.index);
			const to = Math.max(end, opened.index + opened.written.length);
			return {
				written: line.slice(from, to),
				at,
				ends: windowEnd(at, opened.key),
			};
		});
}

/**
 * @param {string} text
 * @returns {(EarlyLapseFault & {words: string})[]}
 */
function earlyLapseFaults(text) {
	const gate = firstLiveMatch(GATE_RE, text);
	const parsed = gateOf(text);
	if (!gate || !parsed || parsed.malformed) return [];
	const lapsesAt = witaDayStart(Date.parse(`${parsed.iso}T00:00:00Z`));
	const late = [gate, ...liveBases(text)]
		.flatMap((m) => momentsIn(text, m))
		.map((t) => ({ ...t, until: t.ends ?? t.at }))
		.filter((t) => t.until > lapsesAt)
		.sort((a, b) => b.until - a.until);
	const [last] = late;
	if (!last) return [];
	const line = gate[0].trim();
	const holds = new Date(witaDay(last.until - 1) + 864e5)
		.toISOString()
		.slice(0, 10);
	return [
		{
			kind: "early-lapse",
			text: line,
			words: line,
			lapse: {
				moment: last.written,
				...(last.ends === undefined
					? {}
					: {
							ends: new Date(last.ends)
								.toISOString()
								.replace(/(?::00)?\.000Z$/, "Z"),
						}),
				holds,
			},
		},
	];
}

/**
 * @param {string} text
 * @param {RegExpMatchArray} m
 * @param {number|undefined} own
 * @param {Follow|undefined} follow
 * @returns {WordedFault|null}
 */
function warrantFault(text, m, own, follow) {
	const basis = requiredGroup(m, 1, BASIS_RE);
	const warrant = warrantOf(basis, own);
	if (!warrant)
		return { kind: "no-warrant", text: basis, cited: [], words: basis };
	if (warrant !== "issue" || !follow || follow.skip?.has(basis.toLowerCase()))
		return null;
	const cited = followCited(text, m, own, follow);
	return cited
		? { kind: "no-warrant", text: basis, cited, words: basis }
		: null;
}

/**
 * @param {string} text
 * @returns {RegExpMatchArray[]}
 */
function liveWaits(text) {
	return [...text.matchAll(WAIT_RE)].filter(
		(m) => !isFencedAt(text, m.index) && !inCodeSpan(text, m.index),
	);
}

const ISO_DAY_RE = new RegExp(`(?<![\\w-])${ISO_DAY}(?![\\d-])`, "g");

/**
 * @param {string} text
 * @param {RegExpMatchArray} m
 * @returns {string[]}
 */
const daysIn = (text, m) =>
	[...m[0].matchAll(ISO_DAY_RE)]
		.filter((d) => !inCodeSpan(text, (m.index ?? 0) + (d.index ?? 0)))
		.map((d) => d[0]);

/**
 * @param {string} line
 * @param {{line: string, date: string|null}|null} waiver
 * @returns {{written: string, key: string}[]}
 */
function gateDayOf(line, waiver) {
	const on = gateOnOf(line);
	const day =
		(on && !on.malformed ? on.runsBy : undefined) ??
		(waiver?.line === line.trim() ? waiver.date : null);
	return day ? [{ written: day, key: day }] : [];
}

/**
 * @param {string} text
 * @returns {{written: string, key: string, words: string}[]}
 */
function windowsOf(text) {
	const waiver = waivedCheckLines(text).length > 0 ? waiverDateOf(text) : null;
	return [
		...parseLiveGateLines(text).flatMap((m) =>
			[...durationsIn(text, m), ...gateDayOf(m[0], waiver)].map((d) => ({
				...d,
				words: m[0].trim(),
			})),
		),
		...liveWaits(text).flatMap((m) =>
			durationsIn(text, m, { determined: true }).map((d) => ({
				...d,
				words: sentenceOf(text, m),
			})),
		),
	];
}

const SENTENCE_END_RE = /[.!?](?=\s)|\n/g;

/**
 * @param {string} text
 * @param {RegExpMatchArray} m
 */
function sentenceOf(text, m) {
	const at = m.index ?? 0;
	const end = at + m[0].length;
	let from = 0;
	for (const e of text.slice(0, at).matchAll(SENTENCE_END_RE))
		from = (e.index ?? 0) + 1;
	const stop = text.slice(end).search(/[.!?](?=\s|$)|\n/);
	return text.slice(from, stop === -1 ? text.length : end + stop + 1).trim();
}

/**
 * @param {string} text
 * @returns {RegExpMatchArray[]}
 */
function parseLiveGateLines(text) {
	return [...liveMatches(GATE_RE, text), ...liveMatches(GATE_ON_RE, text)];
}

/**
 * @param {string} text
 * @returns {RegExpMatchArray[]}
 */
function liveBases(text) {
	return liveMatches(BASIS_RE, text).filter((m) => m[1]);
}

/** @param {string} body */
function gateFacts(body) {
	const text = String(body || "");
	const windows = new Set(windowsOf(text).map((d) => d.key));
	return {
		bases: liveBases(text).map((m) => requiredGroup(m, 1, BASIS_RE)),
		windows,
		writesWindow: windows.size > 0,
		/** @param {number} index */
		isLiveAt: (index) => !isFencedAt(text, index) && !inCodeSpan(text, index),
	};
}

const OWN_LINE_BLOCK =
	/^[ \t]{0,3}(?:#{1,6}(?:[ \t]|$)|`{3,}|~{3,}|(?:[-*_][ \t]*){3,}$|=+[ \t]*$|-+[ \t]*$|\|)/;
const LIST_ITEM = /^[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const QUOTE_MARKER = /^[ \t]{0,3}>[ \t]?/;

/** @typedef {{depth: number, blank: boolean, ownLine: boolean, item: boolean}} LineShape */

/**
 * @param {string} line
 * @returns {LineShape}
 */
function lineShape(line) {
	let depth = 0;
	let rest = line;
	for (let m = QUOTE_MARKER.exec(rest); m; m = QUOTE_MARKER.exec(rest)) {
		depth++;
		rest = rest.slice(m[0].length);
	}
	return {
		depth,
		blank: rest.trim() === "",
		ownLine: OWN_LINE_BLOCK.test(rest),
		item: LIST_ITEM.test(rest),
	};
}

/**
 * @param {LineShape|null} prev
 * @param {LineShape} line
 * @returns {boolean}
 */
function opensBlock(prev, line) {
	if (prev === null || prev.blank || prev.ownLine) return true;
	return line.blank || line.ownLine || line.item || line.depth > prev.depth;
}

/**
 * @param {string} body
 * @param {number} index
 * @returns {[number, number]}
 */
function blockAround(body, index) {
	let from = 0;
	let at = 0;
	/** @type {LineShape|null} */
	let prev = null;
	for (const line of body.split("\n")) {
		const shape = lineShape(line);
		if (opensBlock(prev, shape)) {
			if (at > index) return [from, at - 1];
			from = at;
		}
		prev = shape;
		at += line.length + 1;
	}
	return [from, body.length];
}

/**
 * @param {string} body
 * @param {number} index
 * @returns {boolean}
 */
function inCodeSpan(body, index) {
	const [from, to] = blockAround(body, index);
	const runs = parseBacktickRuns(body.slice(from, to), from);
	let resume = 0;
	for (const run of runs) {
		if (run.k < resume || run.opens === 0) continue;
		if (run.opensAt > index) return false;
		const close = runs.find((r) => r.k > run.k && r.len === run.opens);
		if (close === undefined) continue;
		if (index > run.opensAt && index < close.at + close.len) return true;
		resume = close.k + 1;
	}
	return false;
}

/**
 * @param {string} block
 * @param {number} from
 * @returns {{k: number, at: number, len: number, opensAt: number, opens: number}[]}
 */
function parseBacktickRuns(block, from) {
	return [...block.matchAll(/`+/g)].map((m, k) => {
		const escaped = /(?:^|[^\\])(?:\\\\)*\\$/.test(block.slice(0, m.index))
			? 1
			: 0;
		const at = from + m.index;
		const len = m[0].length;
		return { k, at, len, opensAt: at + escaped, opens: len - escaped };
	});
}

/** @typedef {{body: string, own?: number, before?: string}} BasisWrite */

/**
 * @template {WordedFault} F
 * @param {F[]} faults
 * @param {BasisWrite} write
 * @returns {BareFault<F>[]}
 */
function faultsAdded(faults, { body, before }) {
	if (before === undefined) return faults.map(bareFault);
	const b = String(before);
	const facts = gateFacts(b);
	/** @type {PriorBody} */
	const prior = {
		before: b,
		facts,
		untouched: untouchedBases(b, body),
		owedWarrant: facts.writesWindow || !gateFacts(body).writesWindow,
	};
	return faults.filter((f) => !faultKind(f).held(f, prior)).map(bareFault);
}

/**
 * @param {WordedWaitFault} f
 * @param {PriorBody} prior
 */
const quotedBefore = (f, { before, facts }) =>
	isLiveQuote(before, f.words, f.window, facts.isLiveAt);

/**
 * @template {WordedFault} F
 * @param {F & {window?: string}} f
 * @returns {BareFault<F>}
 */
const bareFault = ({ words: _words, window: _window, ...f }) =>
	/** @type {BareFault<F>} */ (f);

/**
 * @param {string} before
 * @param {string} after
 * @returns {Set<string>}
 */
const untouchedBases = (before, after) =>
	new Set(
		isRegate(before, after)
			? []
			: liveBases(before).map((m) =>
					requiredGroup(m, 1, BASIS_RE).toLowerCase(),
				),
	);

/**
 * @param {string} body
 * @param {string} quote
 * @param {string} inner
 * @param {(index: number) => boolean} isLiveAt
 */
function isLiveQuote(body, quote, inner, isLiveAt) {
	if (quote.trim() === "") return false;
	const isLive = (/** @type {number} */ from, /** @type {number} */ length) =>
		isLiveAt(from) && isLiveAt(from + length);
	const innerAt = inner ? quote.indexOf(inner) : -1;
	for (
		let at = body.indexOf(quote);
		at !== -1;
		at = body.indexOf(quote, at + 1)
	)
		if (
			isLive(at, quote.length) &&
			(innerAt === -1 || isLive(at + innerAt, inner.length))
		)
			return true;
	return false;
}

/**
 * @param {string} before
 * @param {string} after
 */
const isRegate = (before, after) =>
	parseAddedGateLines(before, after).length > 0;

/**
 * @param {string} body
 * @param {number} [at]
 * @returns {{
 *   gate: ReturnType<typeof gateOf>,
 *   gateOn: ReturnType<typeof gateOnOf>,
 *   conflict: boolean,
 *   gateHolds: boolean,
 *   gateOnHolds: boolean,
 *   basis: string|null,
 * }}
 */
function resolveGate(body, at = Date.now()) {
	const gate = gateOf(body, at);
	const gateOn = gateOnOf(body);
	const conflict = Boolean(gate && gateOn);
	return {
		gate,
		gateOn,
		conflict,
		gateHolds: !conflict && gate?.active === true,
		gateOnHolds:
			!conflict &&
			gateOn !== null &&
			!gateOn.malformed &&
			!isRunsByDue(gateOn, at),
		basis: basisOf(body),
	};
}

/**
 * @param {string} body
 * @param {number} [at]
 */
function isGateHolding(body, at = Date.now()) {
	const { gateHolds, gateOnHolds } = resolveGate(body, at);
	return gateHolds || gateOnHolds;
}

/** @type {Record<CitedReason, string>} */
const CITED_SAYS = {
	"no-basis": "which has no `**Gate basis:**` line",
	"no-window": "whose bases name none of its windows",
	"no-own-warrant":
		"whose basis naming its window carries no count or cycle warrant of its own",
	"no-round": "where that question round is not found",
};

/**
 * @param {EarlyLapseFault} f
 * @param {number} at
 */
const isLapseOwed = (f, at) =>
	Date.parse(`${f.lapse.holds}T00:00:00Z`) > witaDay(at);

/**
 * @typedef {{before: string, facts: ReturnType<typeof gateFacts>,
 *   untouched: Set<string>, owedWarrant: boolean}} PriorBody
 * @typedef {{marker: string, now: number}} WarnGate
 */
/**
 * @template {BasisFault} F
 * @typedef {{
 *   held(f: F & WordedFault & {by?: "patterns"|"model"}, prior: PriorBody): boolean,
 *   refusal(quoted: string, many: boolean): string,
 *   detail(f: F): string,
 *   warn(f: F, gate: WarnGate): {says: string, fix: string}|null,
 * }} FaultKind
 */
/** @typedef {{[K in BasisFault["kind"]]: FaultKind<Extract<BasisFault, {kind: K}>>}} FaultKinds */

const MISMATCH_FIX =
	"re-gate to the window the basis's own figures give, or correct the figures";

/**
 * @param {WaiverUndatedFault|WaiverLateFault} f
 * @param {PriorBody} prior
 */
const heldWaiver = (f, { before }) =>
	waiverFaults(before).some(
		(was) => was.kind === f.kind && was.text === f.text,
	);

/** @type {FaultKinds} */
const FAULT_KINDS = {
	"no-basis": {
		held: (f, prior) =>
			quotedBefore(f, prior) && prior.facts.bases.length === 0,
		refusal: (quoted) => `${quoted} with no \`**Gate basis:**\` line`,
		detail: () => "",
		warn: (_f, { marker }) => ({
			says: `**${marker}:** line with no \`**Gate basis:**\` — nothing says what data sets its date or window`,
			fix: `add a \`**Gate basis:**\` line directly beneath the ${marker} line, to the template in ${docPath("agents/issue-tracker.md")} §Gating an issue`,
		}),
	},
	"unnamed-window": {
		held: (f, prior) =>
			quotedBefore(f, prior) &&
			(f.by === "model" ||
				!WHOLE_ISO_DAY.test(f.text) ||
				prior.facts.windows.has(f.text)),
		refusal: (quoted, many) =>
			`${quoted}, ${many ? "windows" : "a window"} the \`**Gate basis:**\` line does not name`,
		detail: () => "",
		warn: (f) => ({
			says: `writes the window "${f.text}", which its \`**Gate basis:**\` does not name`,
			fix: "name the window in the basis, with the data that sets it",
		}),
	},
	"no-warrant": {
		held: (f, { untouched, owedWarrant }) =>
			owedWarrant && untouched.has(f.words.toLowerCase()),
		refusal: (quoted, many) =>
			`the ${many ? "bases" : "basis"} ${quoted}, which ${many ? "carry" : "carries"} no warrant`,
		detail: (f) =>
			f.cited.length === 0
				? ""
				: ` (it cites ${f.cited.map((c) => `${c.ref}, ${CITED_SAYS[c.reason]}`).join("; and ")})`,
		warn: (f) => ({
			says: `\`**Gate basis:**\` with no warrant — ${quotedFault(f)}`,
			fix: `rewrite the basis to carry one of the three warrants in ${docPath("agents/issue-tracker.md")} §Gating an issue`,
		}),
	},
	"window-mismatch": {
		held: (f, { untouched }) => untouched.has(f.words.toLowerCase()),
		refusal: (quoted, many) =>
			`the ${many ? "bases" : "basis"} ${quoted}, whose own figures do not give the window ${many ? "they state" : "it states"}`,
		detail: ({ recomputed: r }) =>
			` (it states n = ${r.stated}, where ${r.says} gives n = ${r.computed})`,
		warn: (f) => ({
			says: `\`**Gate basis:**\` whose own figures do not give its window — ${quotedFault(f)}`,
			fix: MISMATCH_FIX,
		}),
	},
	"waiver-undated": {
		held: heldWaiver,
		refusal: (quoted) =>
			`${quoted}, which holds a waived acceptance check but carries no \`— runs by: YYYY-MM-DD\` date`,
		detail: () =>
			` (on that date the check runs on the data there is, or its waiver goes back to the founder; give a date at most ${BOUND_DAYS} days out)`,
		warn: (f) => ({
			says: `\`**Gated on:**\` holding a waived acceptance check with no \`runs by:\` date — ${quotedFault(f)}`,
			fix: `add \`— runs by: YYYY-MM-DD\` to the line, at most ${BOUND_DAYS} days out (${docPath("agents/issue-tracker.md")} §Gating an issue)`,
		}),
	},
	"waiver-late": {
		held: heldWaiver,
		refusal: (quoted) =>
			`${quoted}, whose date for a waived acceptance check is more than ${BOUND_DAYS} days out`,
		detail: ({ late: l }) =>
			` (it names ${l.date}; the latest is ${l.latest}, past which ${docPath("agents/issue-tracker.md")} §Gating an issue names the one exception)`,
		warn: (f) => ({
			says: `date for a waived acceptance check more than ${BOUND_DAYS} days out — ${quotedFault(f)}`,
			fix: `bring the date within ${BOUND_DAYS} days, or meet the exception ${docPath("agents/issue-tracker.md")} §Gating an issue names`,
		}),
	},
	"early-lapse": {
		held: (f, { before }) =>
			earlyLapseFaults(before).some(
				(was) => was.text === f.text && was.lapse.moment === f.lapse.moment,
			),
		refusal: (quoted) =>
			`${quoted}, whose date is read as a WITA day (UTC+8) and so lapses at 16:00Z the day before, earlier than the moment its own words name`,
		detail: ({ lapse: l }) =>
			` (it names ${l.moment}${l.ends ? `, which ends ${l.ends}` : ""}; the date that holds is no earlier than ${l.holds}, or gate on the moment itself with a \`**Gated on:**\` line and a \`check:\` that compares the time)`,
		warn: (f, { now }) =>
			isLapseOwed(f, now)
				? {
						says: `\`**Gated until:**\` date lapses at its WITA day's start, before the moment it names — ${quotedFault(f)}`,
						fix: "re-gate to the date that holds, or to a `**Gated on:**` line with a time check",
					}
				: null,
	},
};

/** @param {BasisFault} f */
const faultKind = (f) =>
	/** @type {FaultKind<BasisFault>} */ (FAULT_KINDS[f.kind]);

/** @param {BasisFault} f */
const quotedFault = (f) => `"${f.text}"${faultKind(f).detail(f)}`;

/**
 * @param {BasisFault} f
 * @param {WarnGate} gate
 */
const basisWarn = (f, gate) => faultKind(f).warn(f, gate);

/**
 * @param {BasisFault[]} faults
 * @param {string} [reading]
 * @returns {string}
 */
function basisRefusal(faults, reading) {
	const says = Object.entries(FAULT_KINDS).flatMap(([kind, rules]) => {
		const of = faults.filter((f) => f.kind === kind);
		return of.length === 0
			? []
			: [rules.refusal(of.map(quotedFault).join(", "), of.length > 1)];
	});
	return `${says.join("; and ")}${reading ? `, as ${reading} read it` : ""}. ${basisRule()}`;
}

/**
 * @param {string} before
 * @param {string} after
 * @returns {string[]}
 */
function parseAddedGateLines(before, after) {
	/** @param {string} b */
	const lines = (b) => parseLiveGateLines(b).map((m) => m[0].trim());
	const held = new Set(lines(String(before || "")));
	return lines(String(after || "")).filter((l) => !held.has(l));
}

/**
 * @param {string} before
 * @param {string} after
 */
const isNewlyGated = (before, after) =>
	parseLiveGateLines(String(before || "")).length === 0 &&
	parseLiveGateLines(String(after || "")).length > 0;

/**
 * @param {string} before
 * @param {string} after
 * @param {() => string} readRule
 * @returns {string|null}
 */
function gateRuleHandover(before, after, readRule) {
	if (parseAddedGateLines(before, after).length === 0) return null;
	let text;
	try {
		text = readRule();
	} catch (e) {
		text = `The rule could not be read (${caught(e).message}) — read ${docPath("agents/issue-tracker.md")} §Gating an issue before relying on this gate.`;
	}
	return `This write adds a gate line, so here is the rule that governs it, ${docPath("agents/issue-tracker.md")} §Gating an issue:\n\n${text}\n`;
}

const MAP_LABEL = "wayfinder:map";

const UNFILLED_DESTINATION = "Not named yet — the first session grills it";

/**
 * @param {string} body
 * @returns {string|null}
 */
function destinationOf(body) {
	const lines = String(body || "").split("\n");
	const at = lines.findIndex((l) => /^##[ \t]+Destination$/.test(l.trimEnd()));
	if (at < 0) return null;
	const rest = lines.slice(at + 1);
	const end = rest.findIndex((l) => /^#{1,2}[ \t]/.test(l));
	return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

/**
 * @param {string | undefined} repo
 * @returns {string[]}
 */
function openMapsArgs(repo) {
	const { ISSUE_LIST_LIMIT } = require("./gh.js");
	return [
		"issue",
		"list",
		...(repo ? ["--repo", repo] : []),
		"--label",
		MAP_LABEL,
		"--state",
		"open",
		"--json",
		"number,body",
		"--limit",
		String(ISSUE_LIST_LIMIT),
	];
}

/**
 * @param {string} [repo]
 * @param {import("./gh.js").GhRun} [run]
 * @returns {unknown}
 */
function listOpenMaps(repo, run) {
	const { gh, ghJson } = require("./gh.js");
	return ghJson(openMapsArgs(repo), {}, run ?? gh);
}

/**
 * @param {string[]} labels
 * @param {() => unknown} readMaps
 * @returns {null | {refusal: string} | {unreadable: string}}
 */
function secondMapVerdict(labels, readMaps) {
	if (!labels.includes(MAP_LABEL)) return null;
	let maps;
	try {
		maps = readMaps();
	} catch (e) {
		const { parseErrLine } = require("./gh.js");
		return {
			unreadable: `the open maps could not be listed (${parseErrLine(e)})`,
		};
	}
	if (!Array.isArray(maps))
		return { unreadable: "the open-map list is not a JSON array" };
	const unfilled = maps
		.filter((m) => destinationOf(m?.body) === UNFILLED_DESTINATION)
		.map((m) => m.number)
		.sort((a, b) => a - b)
		.map((n) => `#${n}`);
	if (unfilled.length === 0) return null;
	const [first] = unfilled;
	const which =
		unfilled.length === 1
			? `${first} is an open wayfinder map whose Destination`
			: `${unfilled.join(", ")} are open wayfinder maps whose Destination`;
	return {
		refusal: `${which} still reads \`${UNFILLED_DESTINATION}\`, so a second map would split this repo's first effort across two. Fill ${first} instead: run /wayfinder on it and grill its Destination in. If that effort is abandoned, close it first. Rule: the /new-repo spec's §Second-map refusal (workflow-core#713, workflow-core#717).`,
	};
}

module.exports = {
	BASIS_LABEL,
	MISMATCH_FIX,
	ON_LABEL,
	UNTIL_LABEL,
	basisOf,
	gateOf,
	gateLineOf,
	gateOnOf,
	hasGateLine,
	isRunsByDue,
	waivedCheckLines,
	gateRefsOf,
	gateLinesOf,
	resolveGate,
	isGateHolding,
	basisFaults,
	faultsAdded,
	basisRefusal,
	basisWarn,
	basisRule,
	gateFacts,
	judgeOverrideOf,
	overrideFingerprint,
	overrideReviewOf,
	overrideReviewedLine,
	selfReviewRefusal,
	otherIssueRefs,
	gateRuleHandover,
	citedKey,
	isNewlyGated,
	isLiveQuote,
	untouchedBases,
	wordedBasisFaults,
	parseAddedGateLines,
	MAP_LABEL,
	UNFILLED_DESTINATION,
	listOpenMaps,
	openMapsArgs,
	secondMapVerdict,
};
