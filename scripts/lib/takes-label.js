const { requiredGroup } = require("./regex-group.mts");
const { isWslKernel, readKernelRelease } = require("./wsl-version.js");
const { docPath, scriptPath } = require("./script-path");

const TAKES_VALUES = [
	"wayfinder",
	"to-spec",
	"to-tickets",
	"implement",
	"triage",
	"human",
	"children",
];

const TAKES_PREFIX = "takes:";

const NO_COMMAND_VALUES = ["human", "children"];
const COMMAND_VALUES = TAKES_VALUES.filter(
	(v) => !NO_COMMAND_VALUES.includes(v),
);

/**
 * @param {string} value
 * @returns {string}
 */
function takesValue(value) {
	if (!TAKES_VALUES.includes(value))
		throw new Error(
			`${value} is not a takes: value (${TAKES_VALUES.join(", ")})`,
		);
	return value;
}

/**
 * @param {string[]} takes
 * @returns {string|null}
 */
function loneCommandOf(takes) {
	const [kind, ...more] = takes;
	return kind !== undefined &&
		more.length === 0 &&
		COMMAND_VALUES.includes(kind)
		? kind
		: null;
}

/** @param {string} kind @param {number} issue */
const buildTakesCommand = (kind, issue) => `/${kind} ${issue}`;

/**
 * @param {string[]} labels
 * @returns {string[]}
 */
const takesOf = (labels) =>
	labels
		.filter((l) => l.startsWith(TAKES_PREFIX))
		.map((l) => l.slice(TAKES_PREFIX.length));

/**
 * @param {string} value
 * @returns {string}
 */
const takesLabel = (value) => `${TAKES_PREFIX}${takesValue(value)}`;

const OUTSIDE_MARKER = "Outside Claude Code:";
const OUTSIDE_LINE = new RegExp(`${OUTSIDE_MARKER}[ \\t*]*[^\\s*]`);
const OUTSIDE_TEXT = new RegExp(`(?:\\*\\*)?${OUTSIDE_MARKER}[^\\n]*`);

// lucmoseley/mantahostels#3555
const REPO_FILE_ACT =
	/`(docs|app|scripts|components|lib|public)\/[^`]*`|(?<![A-Za-z0-9_-])[A-Za-z0-9_-]+\.(svg|png|md|js|ts)($|[^A-Za-z0-9_])|[Ii]nkscape|[Ff]igma|[Pp]hotoshop|[Ss]preadsheet/;

const BARRED_ACT =
	/[Nn]o (agent|session) (may|can)|[Aa]n agent (may not|cannot|is not permitted|is barred)|[Aa]gents? (are|is) (barred|not permitted)|(may not|cannot) be [a-z]+ by (an agent|a session)|[Nn]o agent is (allowed|permitted)/;

/** @returns {string} */
const readRepoFileAct = () =>
	require("./rule-text.js").readRuleTextOr(
		"repo-file-act",
		"An act that ends in a repo file is never an outside act",
		"takes-label",
	);
const readSeatSignIn = () =>
	require("./rule-text.js").readRuleTextOr(
		"seat-sign-in",
		"Give the founder the sign-in in the reply, and gate the ticket whose work needs the seat on it",
		"takes-label",
	);
const readFounderActs = () =>
	require("./rule-text.js").readRuleTextOr(
		"founder-acts",
		"one of the founder's own acts",
		"takes-label",
	);

const TRIED_LINE = /^[ \t]*(\*\*)?Tried(:\*\*|\*\*:|:)/;
const LIST_ITEM = /^([ \t]*)([-*+]|[0-9]+[.)])[ \t]+\S/;
const TRIED_MIN = 3;
// guess: the ladder names two routes for a screen, workflow-core#4142
const TRIED_MIN_ROUTES = 2;

/**
 * @param {string[]} following
 * @returns {string[]}
 */
function topLevelItems(following) {
	const [first] = following;
	const head = first === undefined ? null : LIST_ITEM.exec(first);
	if (!head) return [];
	const indent = requiredGroup(head, 1, LIST_ITEM).length;
	/** @type {string[]} */
	const items = [];
	for (const next of following) {
		const item = LIST_ITEM.exec(next);
		if (!item) break;
		const depth = requiredGroup(item, 1, LIST_ITEM).length;
		if (depth < indent) break;
		if (depth === indent) items.push(next);
	}
	return items;
}

/**
 * @param {string} body
 * @returns {string[]}
 */
function triedItems(body) {
	const lines = body.split("\n");
	/** @type {string[]} */
	let best = [];
	for (const [i, line] of lines.entries()) {
		if (!TRIED_LINE.test(line)) continue;
		const items = topLevelItems(lines.slice(i + 1));
		if (items.length > best.length) best = items;
	}
	return best;
}

const runsOnWsl = () => {
	const kernel = readKernelRelease();
	return typeof kernel === "string" && isWslKernel(kernel);
};

const CHROME_CHILD_ITEM = /Chrome child|claude-child(?:\.js)? chrome\b/i;
const PROFILE_UNREACHED =
	/not connected|no (?:connected )?browsers?\b|out of usage|no launchable seat/i;
const CLAUDE_SETTINGS_PAGE =
	/claude\.ai\/(?:settings\b|code\b(?!\/\w))|\bcloud environments?\b|claude\.ai\b[^\n]*\b(?:settings|billing)\b|\b(?:settings|billing)\b[^\n]*\bclaude\.ai\b/i;
const DESKTOP_CHILD_ITEM = /desktop child|claude-child(?:\.js)? desktop\b/i;

// workflow-core#8345
/**
 * @param {string} line
 * @param {string[]} items
 * @returns {boolean}
 */
const isDesktopUntried = (line, items) =>
	runsOnWsl() &&
	(CLAUDE_SETTINGS_PAGE.test(line) ||
		items.some(
			(i) => CHROME_CHILD_ITEM.test(i) && PROFILE_UNREACHED.test(i),
		)) &&
	!items.some((i) => DESKTOP_CHILD_ITEM.test(i));

const CLOSE_WHEN_MARKER = "Close when:";
const CLOSE_WHEN_LINE = /Close when:[ \t*]*[^\s*]/;

/**
 * @typedef {{min: number, fault: HumanFault, tries: string, says: string}} SurfaceTries
 */

/** @satisfies {Record<Exclude<import("./founder-act.mts").Surface, "seat">, SurfaceTries|null>} */
const SURFACE_TRIES = {
	website: {
		min: TRIED_MIN, // ruling:R7738-352
		fault: "WEBSITE-UNTRIED",
		tries: "methods",
		says: "names a website job none of the founder's own acts covers",
	},
	screen: {
		min: TRIED_MIN_ROUTES, // ruling:R7944-8
		fault: "SURFACE-UNTRIED",
		tries: "routes",
		says: "names a screen a session can drive — a terminal, the agents view, a session or a desktop app — and no act a session cannot do there", // ruling:R7944-8
	},
	refused: {
		min: TRIED_MIN_ROUTES,
		fault: "REFUSED-UNTRIED",
		tries: "calls",
		says: "names an act the permission check refused and no other act of the founder's",
	},
	none: null,
};

/** @type {Record<import("./founder-act.mts").FounderActReading["whose"], HumanFault|null>} */
const WHOSE_FAULT = {
	founder: null,
	session: "SESSION-STEP", // ruling:R8431-1
};

const RELABEL_WAY =
	"relabel it takes:wayfinder where the step waits on his yes — the session asks in a round, then acts — or takes:implement where it does not";
const FOUNDER_ACT_OVERRIDE_LABEL = "Founder act override";
const OVERRIDE_WAY = `Where the reading is wrong, add a \`**${FOUNDER_ACT_OVERRIDE_LABEL}:** <why it is wrong>\` line to the body: it clears the reading and is listed for review by \`check-issue-labels.js\`.`;
/** @param {SurfaceTries} tries */
const untriedSays = ({ min, tries, says }) =>
	`Outside line ${says}, and its body lists no ${min} ${tries} tried`;
/** @param {SurfaceTries} tries @param {string} each */
const buildTriedList = ({ min }, each) =>
	`a **Tried:** line followed directly by at least ${min} list items, one per ${each}`;

/**
 * @typedef {"NO-OUTSIDE-ACT"|"BARRED-NOT-IMPOSSIBLE"|"REPO-FILE-ACT"|"NO-CLOSE-WHEN"
 *   |"SESSION-STEP"|"WEBSITE-UNTRIED"|"SURFACE-UNTRIED"|"REFUSED-UNTRIED"
 *   |"DESKTOP-UNTRIED"|"SEAT-SIGN-IN"} HumanFault
 * @typedef {{fault: HumanFault, line: string, why: string|null}} HumanFound
 */

/** @type {Record<HumanFault, {says: string, fix: () => string}>} */
const HUMAN_FAULTS = {
	"NO-OUTSIDE-ACT": {
		says: "body names no act performed outside Claude Code",
		fix: () =>
			`Add it on its own line — **${OUTSIDE_MARKER}** <the act, in plain words> — naming one of the founder's own acts (workflow-core#1077): ${readFounderActs()}. If you can honestly write none, the label is wrong.`,
	},
	"BARRED-NOT-IMPOSSIBLE": {
		says: "Outside line names a prohibition rather than an act",
		fix: () =>
			`Being barred is not being impossible: check that the bar is real — for a file \`test -w <path>\`, for a rule its own text. A real bar is takes:wayfinder, to rule on it; an unreal one is takes:implement. The line names what the founder does, one of his own acts (workflow-core#1077): ${readFounderActs()}.`,
	},
	"REPO-FILE-ACT": {
		says: "Outside line's act produces a file in this repository",
		fix: () =>
			`${readRepoFileAct()} (mantahostels#3503). The file is takes:implement; the founder's review of it is takes:wayfinder. Where a real outside act remains, drop the tool and the path from the Outside line.`,
	},
	"NO-CLOSE-WHEN": {
		says: `body has no **${CLOSE_WHEN_MARKER}** line`,
		fix: () =>
			`Add it — ${require("./rule-text.js").readRuleTextOr("close-when-line", "**Close when:** <what finishes it>", "takes-label")} Template: ${scriptPath("lib/rule-text.sh")} founder-deliverable.`,
	},
	"SESSION-STEP": {
		says: "step is a session's to do, not the founder's",
		fix: () => `An agent can do it: ${RELABEL_WAY}. ${OVERRIDE_WAY}`,
	},
	"WEBSITE-UNTRIED": {
		says: untriedSays(SURFACE_TRIES.website),
		fix: () =>
			`Name the act of his own the job needs, or add ${buildTriedList(SURFACE_TRIES.website, "different method, actually run, and what it showed")}. Where a session can do the step, ${RELABEL_WAY}. ${OVERRIDE_WAY}`,
	},
	"SURFACE-UNTRIED": {
		says: untriedSays(SURFACE_TRIES.screen),
		fix: () =>
			`Run the browser-ladder skill's routes for that screen; where they fail, add ${buildTriedList(SURFACE_TRIES.screen, "route and what it showed")}. Where a session can do the step, ${RELABEL_WAY}. ${OVERRIDE_WAY}`,
	},
	"REFUSED-UNTRIED": {
		says: untriedSays(SURFACE_TRIES.refused),
		fix: () =>
			`Add ${buildTriedList(SURFACE_TRIES.refused, "call and what the permission check said")} (\`rule:founder-handover\`, its auto-mode paragraph). ${OVERRIDE_WAY}`,
	},
	"DESKTOP-UNTRIED": {
		says: "step is a website job the desktop child serves on WSL — a claude.ai settings page, or one no Chrome child reached the profile for — and its **Tried:** list names no desktop child run",
		fix: () =>
			`Run \`node ${scriptPath("claude-child.js")} desktop --browser-profile <profile>\` (the browser-ladder skill, §The desktop child); hand back only where it fails, adding it to the list with its \`stopReason\` (workflow-core#8345). ${OVERRIDE_WAY}`,
	},
	"SEAT-SIGN-IN": {
		says: "step is a Claude plan seat's sign-in, which gets no ticket of its own",
		fix: () => `${readSeatSignIn()} ${OVERRIDE_WAY}`,
	},
};

/**
 * @param {string} body
 * @param {string} line
 * @returns {HumanFault|null}
 */
function scriptFault(body, line) {
	if (!OUTSIDE_LINE.test(body)) return "NO-OUTSIDE-ACT";
	if (BARRED_ACT.test(line)) return "BARRED-NOT-IMPOSSIBLE";
	if (REPO_FILE_ACT.test(line)) return "REPO-FILE-ACT";
	return CLOSE_WHEN_LINE.test(body) ? null : "NO-CLOSE-WHEN";
}

/**
 * @param {string} body
 * @param {string} line
 * @param {import("./founder-act.mts").FounderActReading} reading
 * @returns {HumanFault|null}
 */
function readingFault(body, line, { whose, surface }) {
	if (surface === "seat") return "SEAT-SIGN-IN";
	const owed = SURFACE_TRIES[surface];
	if (!owed) return WHOSE_FAULT[whose];
	const items = triedItems(body);
	if (items.length < owed.min) return owed.fault;
	return surface === "website" && isDesktopUntried(line, items)
		? "DESKTOP-UNTRIED"
		: null;
}

/**
 * @param {string} body
 * @param {import("./founder-act.mts").FounderActReading|null} reading
 * @returns {HumanFound|null}
 */
function humanFault(body, reading) {
	const line = OUTSIDE_TEXT.exec(body)?.[0] ?? "";
	const scripted = scriptFault(body, line);
	if (scripted) return { fault: scripted, line, why: null };
	const read = reading && readingFault(body, line, reading);
	return read ? { fault: read, line, why: reading.why } : null;
}

/** @param {HumanFound} found */
const quoteReading = ({ why }) =>
	why === null ? "" : `The model reading of it: "${why}"`;

/**
 * @param {HumanFound} found
 * @returns {string}
 */
function humanRefusal(found) {
	const { says, fix } = HUMAN_FAULTS[found.fault];
	return [
		`takes:human, but the ${says}${found.line ? `: "${found.line}"` : ""}.`,
		quoteReading(found),
		fix(),
		`Rule: ${docPath("agents/triage-labels.md")} §\`takes:\`, the nuances block.`,
	]
		.filter(Boolean)
		.join(" ");
}

/**
 * @param {string[]} labels
 * @param {string} body
 * @returns {string|null}
 */
function takesRefusal(labels, body) {
	const seven = TAKES_VALUES.map(takesLabel).join(", ");
	const takes = labels.filter((l) => l.startsWith(TAKES_PREFIX));
	const [label, ...extra] = takes;
	if (label === undefined)
		return `no takes: label — an issue carries exactly one, naming the command that opens it. Add one of: ${seven}.`;
	if (extra.length > 0)
		return `${takes.length} takes: labels (${takes.join(", ")}) — an issue carries exactly one. Keep the one naming the command that opens it.`;
	if (!TAKES_VALUES.includes(label.slice(TAKES_PREFIX.length)))
		return `${label} is not a takes: value. Use one of the seven: ${seven}.`;
	if (label !== takesLabel("human")) return null;

	const found = humanFault(body, null);
	return found && humanRefusal(found);
}

module.exports = {
	COMMAND_VALUES,
	FOUNDER_ACT_OVERRIDE_LABEL,
	HUMAN_FAULTS,
	OVERRIDE_WAY,
	NO_COMMAND_VALUES,
	OUTSIDE_MARKER,
	TAKES_PREFIX,
	TAKES_VALUES,
	TRIED_MIN,
	humanFault,
	humanRefusal,
	loneCommandOf,
	quoteReading,
	takesLabel,
	takesOf,
	buildTakesCommand,
	takesRefusal,
	takesValue,
};
