import { FAMILY_BRAKE_LABEL } from "./family-brake-label.mts";
import { type GhRun, parseErrLine } from "./gh.js";
import { isScriptOrigin, originLabel, originOfLabels } from "./issue-origin.js";
import { labelNames, objectsOrThrow, stringOrNull } from "./json-shape.mts";
import { requiredGroup } from "./regex-group.mts";
import { buildStandaloneLine } from "./standalone-line.js";
import { takesLabel } from "./takes-label.js";
import { URGENT_LABEL } from "./urgent-label.js";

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
// guess, #7118: far over the brakes a tracker holds, open and closed
const BRAKE_LIST_LIMIT = 100;
// guess, #7118: over the most filings one listing has held (347 in 3 days, 12-07)
const LIST_LIMIT = 1000;
// guess, #7118: a week holds the 12-02 flood and its run-up
const DEFAULT_DAYS = 7;
const DAY_MS = 86_400_000;

const AREA_LINE = /^\*\*Area:\*\*\s*`([^`\n]+)`/m;
const REACHED_LINE = /^[ \t]*\*\*Reached by:\*\*(.*)$/m;
const REACH_FORM =
	/^[ \t]*`([^`\n]+)`[ \t]+in session[ \t]+`?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`?/;
const PLACEHOLDER = /^(?:<[^>]*>|n\/?a|none|tbd|todo|\.{3}|…|command|cmd)$/i;
const REACH_SHAPE =
	"**Reached by:** `<the command, as typed>` in session <the session id that typed it>";

interface Filing {
	number: number;
	title: string;
	labels: string[];
	body: string;
	state: string;
	createdAt: string;
	closedAt: string | null;
}

interface Trip {
	area: string;
	filed: number;
	closed: number;
	since: string;
	trips: boolean;
}

type RouteOutcome =
	| { kind: "file" }
	| { kind: "unread"; warning: string }
	| { kind: "routed"; brake: number; opened: Trip | null };

export interface SessionCalls {
	commands: string[];
	edited: string[];
}

const TRAILING = new Set([...`)"']:,;.!?`]);

const bare = (token: string) => {
	let word = token.replaceAll("`", "").replace(/^[("'[]+/, "");
	for (let was = ""; was !== word; ) {
		was = word;
		let end = word.length;
		while (end > 0 && TRAILING.has(word.charAt(end - 1))) end--;
		word = word.slice(0, end).replace(/[’']s$/, "");
	}
	return word;
};

const normalised = (word: string) =>
	(word.split("/").at(-1) ?? "")
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.toLowerCase()
		.replace(/\.(m?js|cjs|mts|cts|ts|py|sh)$/, "")
		.replace(/\.test$/, "")
		.replace(/^guard-/, "");

const isIdentifier = (word: string) =>
	/[-._/]/.test(word) || /[a-z][A-Z]/.test(word);

const titleAreas = (title: string) =>
	title.split(/\s+/).map(bare).filter(isIdentifier).map(normalised);

function areaOf(title: string): string | null {
	const token = title.trim().split(/\s+/)[0] ?? "";
	const word = bare(token);
	if (!token.includes("`") && !/^[a-z]/.test(word)) return null;
	if (!/^[A-Za-z][\w./-]*$/.test(word) || !isIdentifier(word)) return null;
	return normalised(word);
}

export const isFinding = (labels: string[]) =>
	labels.some((l) => FINDING_LABELS.includes(l));

export const isBrakeExempt = (labels: string[]) => {
	const origin = originOfLabels(labels);
	return (
		labels.includes(FAMILY_BRAKE_LABEL) ||
		isScriptOrigin(origin) ||
		origin === "founder"
	);
};

type Reach =
	| { kind: "none" }
	| { kind: "malformed" }
	| { kind: "given"; command: string; session: string };

function readReach(body: string | null | undefined): Reach {
	const line = REACHED_LINE.exec(String(body ?? ""));
	if (!line) return { kind: "none" };
	const form = REACH_FORM.exec(requiredGroup(line, 1, REACHED_LINE));
	if (!form) return { kind: "malformed" };
	const command = requiredGroup(form, 1, REACH_FORM);
	if (PLACEHOLDER.test(command.trim())) return { kind: "malformed" };
	return {
		kind: "given",
		command,
		session: requiredGroup(form, 2, REACH_FORM),
	};
}

const isReached = (body: string | null | undefined) =>
	readReach(body).kind === "given";

export const isRankedBug = (issue: {
	labels: string[];
	body?: string | null;
}) =>
	issue.labels.includes("bug") &&
	(!isFinding(issue.labels) || isReached(issue.body));

const REACH_FORM_TEXT = `Write it as ${REACH_SHAPE}, quoting a command a session not working on that code typed (#7140), or drop the line. docs/agents/issue-tracker.md §Family brake.`;

export function reachRefusal(
	{ title, body }: { title: string; body: string },
	readSession: (session: string) => SessionCalls | null,
): string | null {
	const reach = readReach(body);
	if (reach.kind === "none") return null;
	if (reach.kind === "malformed")
		return `the body's **Reached by:** line is not in its form. ${REACH_FORM_TEXT}`;
	const calls = readSession(reach.session);
	if (calls === null)
		return `the **Reached by:** line names session ${reach.session}, and no transcript of it is on this machine. ${REACH_FORM_TEXT}`;
	if (!calls.commands.some((c) => c.includes(reach.command)))
		return `session ${reach.session} typed no Bash command holding \`${reach.command}\`, so the **Reached by:** line shows no reach. ${REACH_FORM_TEXT}`;
	const areas = new Set(titleAreas(title));
	const worked = calls.edited.find((f) => areas.has(normalised(f)));
	if (worked !== undefined)
		return `session ${reach.session} edited ${worked}, so it was working on the code this finding names; a corner a session reaches while working on that code is no reach. ${REACH_FORM_TEXT}`;
	return null;
}

function brakeAreaOf(issue: {
	labels: string[];
	body?: string | null;
}): string | null {
	if (!issue.labels.includes(FAMILY_BRAKE_LABEL)) return null;
	return AREA_LINE.exec(String(issue.body ?? ""))?.[1] ?? null;
}

export function brakesOf(
	issues: {
		number: number;
		state?: string;
		labels: string[];
		body?: string | null;
	}[],
): Map<string, number> {
	const out = new Map<string, number>();
	for (const i of issues) {
		if (i.state && i.state.toLowerCase() !== "open") continue;
		const area = brakeAreaOf(i);
		if (area === null) continue;
		const held = out.get(area);
		if (held === undefined || i.number < held) out.set(area, i.number);
	}
	return out;
}

export function brakeForTitle(
	title: string,
	brakes: Map<string, number>,
): number | null {
	for (const area of titleAreas(title)) {
		const n = brakes.get(area);
		if (n !== undefined) return n;
	}
	return null;
}

export const namesIdentifier = (title: string) => titleAreas(title).length > 0;

export function heldBehind(
	issue: {
		title: string;
		labels: string[];
		body?: string | null;
		parent: number | null;
	},
	brakes: Map<string, number>,
): number | null {
	if (isBrakeExempt(issue.labels) || isReached(issue.body)) return null;
	const n = brakeForTitle(issue.title, brakes);
	return n === issue.parent ? null : n;
}

function tripVerdict(
	area: string,
	issues: Filing[],
	now: number,
	floor: number,
): Trip {
	const since = Math.max(now - WINDOW_DAYS * DAY_MS, floor);
	const inArea = issues.filter(
		(i) =>
			isFinding(i.labels) &&
			!i.labels.includes(FAMILY_BRAKE_LABEL) &&
			areaOf(i.title) === area,
	);
	const within = (at: string | null) =>
		at !== null && Date.parse(at) > since && Date.parse(at) <= now;
	const filed = inArea.filter((i) => within(i.createdAt)).length + 1;
	const closed = inArea.filter((i) => within(i.closedAt)).length;
	return {
		area,
		filed,
		closed,
		since: new Date(since).toISOString(),
		trips: filed >= MIN_FILED && filed > RATIO * closed,
	};
}

interface Tripped {
	at: string;
	number: number;
	filed: number;
	closed: number;
	diverted: number[];
}

function replay(issues: Filing[], { from, to }: { from: number; to: number }) {
	const ordered = [...issues].sort(
		(a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
	);
	const tripped = new Map<string, Tripped>();
	for (const i of ordered) {
		const at = Date.parse(i.createdAt);
		if (at < from || at > to || !isFinding(i.labels) || isReached(i.body))
			continue;
		const area = areaOf(i.title);
		if (area === null) continue;
		const held = tripped.get(area);
		if (held) {
			held.diverted.push(i.number);
			continue;
		}
		const before = ordered.filter((j) => Date.parse(j.createdAt) < at);
		const v = tripVerdict(area, before, at, Number.NEGATIVE_INFINITY);
		if (v.trips)
			tripped.set(area, {
				at: i.createdAt,
				number: i.number,
				filed: v.filed,
				closed: v.closed,
				diverted: [i.number],
			});
	}
	return tripped;
}

function buildBrakeBody(v: Trip) {
	return [
		`**Area:** \`${v.area}\``,
		"",
		"## Question",
		"",
		`Findings titled \`${v.area}\` are breeding faster than they close: ${v.filed} were filed found-in-passing or from code review since ${v.since}, and ${v.closed} closed. Redesign the area, decline its corners, or fix what is open — which?`,
		"",
		"## While this is open",
		"",
		`- \`file-issue.js\` posts each new filing naming \`${v.area}\` here as a comment instead of filing it, whatever its origin; a script's or the founder's filing, one parented here, and one whose \`**Reached by:**\` line names a command a session not working on that code typed, are still filed.`,
		`- \`pick-next.js\` holds the open issues naming \`${v.area}\` on the same terms, and a hand \`gh issue create\` naming it is refused.`,
		"- Closing this ticket releases both.",
		"",
		"## Closing",
		"",
		"Each comment opening `**Finding:**` is disposed of in the resolve comment, on a line holding its title and one of `filed #<n>` (through `file-issue.js`), `folded` (into the redesign) or `declined`; `resolve-ticket.js` refuses a close that leaves one out. Rule: `docs/agents/issue-tracker.md` §Family brake.",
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

function parseFilings(text: string): Filing[] {
	return objectsOrThrow(JSON.parse(text || "[]"), "gh issue list", {
		number: "number",
	}).map((r) => ({
		number: r.number,
		title: stringOrNull(r.title) ?? "",
		labels: labelNames(r.labels),
		body: stringOrNull(r.body) ?? "",
		state: stringOrNull(r.state) ?? "",
		createdAt: stringOrNull(r.createdAt) ?? "",
		closedAt: stringOrNull(r.closedAt),
	}));
}

const readFilings = (
	gh: GhRun,
	repo: string,
	filter: string[],
	fields: string,
) =>
	parseFilings(
		gh([
			"issue",
			"list",
			...(repo ? ["--repo", repo] : []),
			...filter,
			"--json",
			fields,
		]),
	);

const readBrakes = (gh: GhRun, repo: string, state: "open" | "all") =>
	readFilings(
		gh,
		repo,
		[
			"--state",
			state,
			"--label",
			FAMILY_BRAKE_LABEL,
			"--limit",
			String(BRAKE_LIST_LIMIT),
		],
		"number,labels,body,state,closedAt",
	);

export const readOpenBrakes = (gh: GhRun, repo: string) =>
	brakesOf(readBrakes(gh, repo, "open"));

function lastClose(brakes: Filing[], area: string) {
	let at = Number.NEGATIVE_INFINITY;
	for (const b of brakes)
		if (b.closedAt !== null && brakeAreaOf(b) === area)
			at = Math.max(at, Date.parse(b.closedAt));
	return at;
}

function openBrake(gh: GhRun, repo: string, v: Trip) {
	const created = gh(
		[
			"issue",
			"create",
			"--repo",
			repo,
			"--title",
			`Brake the ${v.area} findings family: redesign, decline or fix before more are filed`,
			"--body-file",
			"-",
			...BRAKE_LABELS.flatMap((l) => ["--label", l]),
		],
		{ input: buildBrakeBody(v), stdio: ["pipe", "pipe", "pipe"] },
	);
	const m = /\/issues\/(\d+)/.exec(created);
	if (!m) return null;
	const made = Number(m[1]);
	const older = readOpenBrakes(gh, repo).get(v.area) ?? made;
	if (older === made) return { brake: made, opened: v };
	gh([
		"issue",
		"close",
		String(made),
		"--repo",
		repo,
		"--reason",
		"not planned",
		"--comment",
		`Duplicate of #${older}: two filers tripped the \`${v.area}\` brake at once.`,
	]);
	return { brake: older, opened: null };
}

export function routeFinding(
	finding: {
		repo: string;
		title: string;
		labels: string[];
		body: string;
		parent: number | null;
		now: number;
	},
	gh: GhRun,
): RouteOutcome {
	const { repo, title, labels, body, parent, now } = finding;
	if (isBrakeExempt(labels) || isReached(body)) return { kind: "file" };
	const area = isFinding(labels) ? areaOf(title) : null;
	if (area === null && !namesIdentifier(title)) return { kind: "file" };
	try {
		const brakes = readBrakes(gh, repo, "all");
		let brake = brakeForTitle(title, brakesOf(brakes));
		if (brake !== null && brake === parent) return { kind: "file" };
		let opened = null;
		if (brake === null) {
			if (area === null) return { kind: "file" };
			const floor = lastClose(brakes, area);
			const since = new Date(
				Math.max(now - WINDOW_DAYS * DAY_MS, floor),
			).toISOString();
			const rows = FINDING_LABELS.flatMap((label) =>
				readFilings(
					gh,
					repo,
					[
						"--state",
						"all",
						"--label",
						label,
						"--search",
						`updated:>=${since}`,
						"--limit",
						String(LIST_LIMIT),
					],
					"number,title,labels,createdAt,closedAt",
				),
			);
			const v = tripVerdict(area, rows, now, floor);
			if (!v.trips) return { kind: "file" };
			const made = openBrake(gh, repo, v);
			if (made === null)
				return {
					kind: "unread",
					warning: "gh issue create printed no issue URL",
				};
			brake = made.brake;
			opened = made.opened;
		}
		gh(
			["issue", "comment", String(brake), "--repo", repo, "--body-file", "-"],
			{
				input: `**Finding:** ${title}\n\n${body.trim()}\n`,
				stdio: ["pipe", "pipe", "pipe"],
			},
		);
		return { kind: "routed", brake, opened };
	} catch (e) {
		return { kind: "unread", warning: parseErrLine(e) };
	}
}

const FINDING_COMMENT = /^\*\*Finding:\*\*(.+)$/m;
const DISPOSED = /filed #\d+|\bfolded\b|\bdeclined\b/i;

export function brakeCloseRefusal(
	n: number,
	comments: { body: string }[],
	resolution: string,
): string {
	const lines = resolution.split("\n").filter((l) => DISPOSED.test(l));
	const left = comments.flatMap((c) => {
		const m = FINDING_COMMENT.exec(c.body);
		const title = m ? requiredGroup(m, 1, FINDING_COMMENT).trim() : "";
		return title && !lines.some((l) => l.includes(title)) ? [title] : [];
	});
	if (left.length === 0) return "";
	return `#${n} is a family brake, and the resolve comment disposes of ${left.length === 1 ? "one posted finding" : `${left.length} posted findings`} on no line:\n${left.map((t) => `  - ${t}`).join("\n")}\nGive each its own line holding its title and one of \`filed #<n>\`, \`folded\` or \`declined\` (docs/agents/issue-tracker.md §Family brake).`;
}

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

export function measureFamilyBrake(
	{ days: given, json }: { days: string | null; json: boolean },
	{ gh, repo, now }: { gh: GhRun; repo: string; now: number },
): { code: number; stdout: string; stderr: string } {
	const days = given === null ? DEFAULT_DAYS : Number(given);
	if (!Number.isInteger(days) || days < 1)
		return {
			code: 2,
			stdout: "",
			stderr:
				"measure-family-brake: --days takes a whole number of days, 1 or more.\n",
		};
	const from = now - days * DAY_MS;
	const readFrom = from - WINDOW_DAYS * DAY_MS;
	const read = (search: string) =>
		readFilings(
			gh,
			repo,
			["--state", "all", "--search", search, "--limit", String(LIST_LIMIT)],
			"number,title,labels,body,createdAt,closedAt",
		);
	const byNumber = new Map<number, Filing>();
	for (let at = readFrom; at <= now; at += DAY_MS)
		for (const r of read(`created:${dayOf(at)}`)) byNumber.set(r.number, r);
	for (const r of read(
		`closed:>=${dayOf(readFrom)} created:<${dayOf(readFrom)}`,
	))
		byNumber.set(r.number, r);
	const areas = [...replay([...byNumber.values()], { from, to: now })].map(
		([area, t]) => ({
			area,
			trippedAt: t.at,
			trippedBy: t.number,
			filed: t.filed,
			closed: t.closed,
			diverted: t.diverted.length,
		}),
	);
	const window = {
		from: new Date(from).toISOString(),
		to: new Date(now).toISOString(),
	};
	const result = {
		window,
		values: { windowDays: WINDOW_DAYS, minFiled: MIN_FILED, ratio: RATIO },
		read: byNumber.size,
		areas,
	};
	const lines = [
		`Family brake replay, ${window.from} to ${window.to}: ${byNumber.size} issues read.`,
		...(areas.length === 0 ? ["No area would have tripped."] : []),
		...areas.map(
			(a) =>
				`  ${a.area}: tripped ${a.trippedAt} by #${a.trippedBy} (${a.filed} filed, ${a.closed} closed over ${WINDOW_DAYS}d); ${a.diverted} findings diverted`,
		),
	];
	return {
		code: 0,
		stdout: json
			? `${JSON.stringify(result, null, 2)}\n`
			: `${lines.join("\n")}\n`,
		stderr: "",
	};
}

export const MEASURE_USAGE = `usage: node scripts/measure-family-brake.mts [--days N] [--json]\n  Replays the last N days (default ${DEFAULT_DAYS}) of filings through the family brake.`;
