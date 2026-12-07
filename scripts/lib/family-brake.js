const { parseErrLine } = require("./gh.js");
const { originLabel } = require("./issue-origin.js");
const { labelNames } = require("./json-shape.mts");
const { buildStandaloneLine } = require("./standalone-line.js");
const { takesLabel } = require("./takes-label.js");
const { URGENT_LABEL } = require("./urgent-label.js");

const { FAMILY_BRAKE_LABEL } = require("./family-brake-label.js");
const FINDING_LABELS = [
	originLabel("found-in-passing"),
	originLabel("code-review"),
];

// guess, #7118
const WINDOW_DAYS = 3;
// guess, #7118
const MIN_FILED = 8;
// guess, #7118
const RATIO = 1;
const DAY_MS = 86_400_000;

const REACHED_BY = /^[ \t]*\*\*Reached by:\*\*[ \t]*\S/m;
const AREA_LINE = /^\*\*Area:\*\*\s*`([^`\n]+)`/m;

/**
 * @typedef {object} Filing
 * @property {number} [number]
 * @property {string} title
 * @property {string[]} labels
 * @property {string} [body]
 * @property {string} createdAt
 * @property {string|null} [closedAt]
 */

/** @param {string} word */
const normalised = (word) =>
	word
		.toLowerCase()
		.replace(/\.(m?js|mts|ts|py|sh)$/, "")
		.replace(/^guard-/, "");

/**
 * @param {string} title
 * @returns {string|null}
 */
function areaOf(title) {
	const word = (String(title).trim().split(/\s+/)[0] ?? "").replace(
		/[:,;]$/,
		"",
	);
	if (!/^[a-z][\w.-]*$/.test(word)) return null;
	if (!/[-._]/.test(word) && !/[a-z][A-Z]/.test(word)) return null;
	return normalised(word);
}

/** @param {string[]} labels */
const isFinding = (labels) => labels.some((l) => FINDING_LABELS.includes(l));

/** @param {string|null|undefined} body */
const isReached = (body) => REACHED_BY.test(String(body ?? ""));

/**
 * @param {{labels: string[], body?: string|null}} issue
 */
const ranksAsBug = (issue) =>
	issue.labels.includes("bug") &&
	(!isFinding(issue.labels) || isReached(issue.body));

/**
 * @param {{labels: string[], body?: string|null}} issue
 * @returns {string|null}
 */
function brakeAreaOf(issue) {
	if (!issue.labels.includes(FAMILY_BRAKE_LABEL)) return null;
	return AREA_LINE.exec(String(issue.body ?? ""))?.[1] ?? null;
}

/**
 * @param {{number: number, state?: string, labels: string[], body?: string|null}[]} issues
 * @returns {Map<string, number>}
 */
function brakesOf(issues) {
	const out = new Map();
	for (const i of issues) {
		if (i.state && i.state.toLowerCase() !== "open") continue;
		const area = brakeAreaOf(i);
		if (area !== null && !out.has(area)) out.set(area, i.number);
	}
	return out;
}

/**
 * @param {{title: string, labels: string[], body?: string|null}} issue
 * @param {Map<string, number>} brakes
 * @returns {number|null}
 */
function heldBehind(issue, brakes) {
	if (issue.labels.includes(FAMILY_BRAKE_LABEL)) return null;
	if (!isFinding(issue.labels) || isReached(issue.body)) return null;
	const area = areaOf(issue.title);
	return area === null ? null : (brakes.get(area) ?? null);
}

/**
 * @param {string} area
 * @param {Filing[]} issues
 * @param {number} now
 * @param {{pending?: boolean}} [opts]
 */
function tripVerdict(area, issues, now, { pending = false } = {}) {
	const since = now - WINDOW_DAYS * DAY_MS;
	const inArea = issues.filter(
		(i) =>
			isFinding(i.labels) &&
			!i.labels.includes(FAMILY_BRAKE_LABEL) &&
			areaOf(i.title) === area,
	);
	const within = (/** @type {string|null|undefined} */ at) =>
		typeof at === "string" && Date.parse(at) > since && Date.parse(at) <= now;
	const filed =
		inArea.filter((i) => within(i.createdAt)).length + (pending ? 1 : 0);
	const closed = inArea.filter((i) => within(i.closedAt)).length;
	return {
		area,
		filed,
		closed,
		since: new Date(since).toISOString(),
		trips: filed >= MIN_FILED && filed > RATIO * closed,
	};
}

/**
 * @param {Filing[]} issues
 * @param {{from: number, to: number}} span
 */
function replay(issues, { from, to }) {
	const ordered = [...issues].sort(
		(a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
	);
	/** @type {Map<string, {at: string, number: number|undefined, filed: number, closed: number, diverted: number[]}>} */
	const tripped = new Map();
	for (const i of ordered) {
		const at = Date.parse(i.createdAt);
		if (at < from || at > to || !isFinding(i.labels) || isReached(i.body))
			continue;
		const area = areaOf(i.title);
		if (area === null) continue;
		const held = tripped.get(area);
		if (held) {
			held.diverted.push(/** @type {number} */ (i.number));
			continue;
		}
		const before = ordered.filter((j) => Date.parse(j.createdAt) < at);
		const v = tripVerdict(area, before, at, { pending: true });
		if (v.trips)
			tripped.set(area, {
				at: i.createdAt,
				number: i.number,
				filed: v.filed,
				closed: v.closed,
				diverted: [/** @type {number} */ (i.number)],
			});
	}
	return tripped;
}

/**
 * @param {ReturnType<typeof tripVerdict>} v
 */
function buildBrakeBody(v) {
	return [
		`**Area:** \`${v.area}\``,
		"",
		"## Question",
		"",
		`Findings titled \`${v.area}\` are breeding faster than they close: ${v.filed} were filed found-in-passing or from code review since ${v.since}, and ${v.closed} closed. Redesign the area, decline its corners, or fix what is open — which?`,
		"",
		"## While this is open",
		"",
		`- \`file-issue.js\` posts each new \`${v.area}\` finding here as a comment instead of filing it. A finding whose body carries a \`**Reached by:**\` line, quoting a real command an ordinary session typed, is still filed.`,
		`- \`pick-next.js\` holds the area's open findings that carry no \`**Reached by:**\` line.`,
		"- Closing this ticket releases both. Rule: `docs/agents/issue-tracker.md` §Family brake.",
		"",
		buildStandaloneLine(
			`opened by file-issue.js's family brake (#7118); the area's findings have no common parent`,
		),
		"",
	].join("\n");
}

const BRAKE_LABELS = [
	FAMILY_BRAKE_LABEL,
	URGENT_LABEL,
	takesLabel("wayfinder"),
	"kind:ticket",
	originLabel("family-brake-script"),
];

/**
 * @param {string} text
 * @returns {(Filing & {number: number})[]}
 */
function filingsOf(text) {
	/** @type {unknown} */
	const parsed = JSON.parse(text || "[]");
	if (!Array.isArray(parsed))
		throw new Error("gh issue list printed no JSON array");
	return parsed.map((r) => ({
		number: Number(r?.number),
		title: String(r?.title ?? ""),
		labels: labelNames(r?.labels),
		body: typeof r?.body === "string" ? r.body : "",
		createdAt: String(r?.createdAt ?? ""),
		closedAt: typeof r?.closedAt === "string" ? r.closedAt : null,
	}));
}

/**
 * @param {import("./gh.js").GhRun} gh
 * @param {string[]} args
 */
const listRows = (gh, args) => filingsOf(gh(args));

/**
 * @param {{repo: string, title: string, labels: string[], body: string, now: number}} finding
 * @param {import("./gh.js").GhRun} gh
 * @returns {{routed: number, opened: ReturnType<typeof tripVerdict>|null} | {warning: string} | null}
 */
function routeFinding(finding, gh) {
	const { repo, title, labels, body, now } = finding;
	if (!isFinding(labels) || isReached(body)) return null;
	const area = areaOf(title);
	if (area === null) return null;
	try {
		const open = listRows(gh, [
			"issue",
			"list",
			"--repo",
			repo,
			"--state",
			"open",
			"--label",
			FAMILY_BRAKE_LABEL,
			"--limit",
			"100",
			"--json",
			"number,title,labels,body",
		]);
		let brake = brakesOf(open).get(area) ?? null;
		let opened = null;
		if (brake === null) {
			const since = new Date(now - WINDOW_DAYS * DAY_MS).toISOString();
			const rows = FINDING_LABELS.flatMap((label) =>
				listRows(gh, [
					"issue",
					"list",
					"--repo",
					repo,
					"--state",
					"all",
					"--label",
					label,
					"--search",
					`updated:>=${since}`,
					"--limit",
					"1000",
					"--json",
					"number,title,labels,createdAt,closedAt",
				]),
			);
			const v = tripVerdict(area, rows, now, { pending: true });
			if (!v.trips) return null;
			const created = gh(
				[
					"issue",
					"create",
					"--repo",
					repo,
					"--title",
					`Brake the ${area} findings family: redesign, decline or fix before more are filed`,
					"--body-file",
					"-",
					...BRAKE_LABELS.flatMap((l) => ["--label", l]),
				],
				{ input: buildBrakeBody(v), stdio: ["pipe", "pipe", "pipe"] },
			);
			const m = /\/issues\/(\d+)/.exec(created);
			if (!m) return { warning: "gh issue create printed no issue URL" };
			brake = Number(m[1]);
			opened = v;
		}
		gh(
			["issue", "comment", String(brake), "--repo", repo, "--body-file", "-"],
			{
				input: `**Finding:** ${title}\n\n${body.trim()}\n`,
				stdio: ["pipe", "pipe", "pipe"],
			},
		);
		return { routed: brake, opened };
	} catch (e) {
		return { warning: parseErrLine(e) };
	}
}

module.exports = {
	areaOf,
	brakeAreaOf,
	brakesOf,
	buildBrakeBody,
	FAMILY_BRAKE_LABEL,
	filingsOf,
	heldBehind,
	isFinding,
	isReached,
	MIN_FILED,
	RATIO,
	ranksAsBug,
	replay,
	routeFinding,
	tripVerdict,
	WINDOW_DAYS,
};
