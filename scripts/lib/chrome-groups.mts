import path from "node:path";
import { caught } from "./caught.js";
import type { Page } from "./chrome-child.js";
import {
	type ChildRecord,
	isRunning,
	listRecords,
	type TabState,
} from "./chrome-child-store.js";
import {
	isInProfile,
	isPossiblySameProfile,
	listChildWindows,
	recordChildWindow,
} from "./chrome-child-windows.mts";
import {
	type ChromeWindow,
	readChromeState,
	runChromeScript,
} from "./chrome-windows.mts";
import { asObject, isStrings } from "./json-shape.mts";

const SCRIPT = path.join(import.meta.dirname, "..", "chrome-groups.ps1");
// guess: 4 s measured to delete one group with its dialog, fourfold for several, workflow-core#8542
const GROUPS_MS = 15_000;

interface GroupOwner {
	sessionId: string;
	session: string | null;
	profile: string | null;
	tabs: Page[];
	seen: Page[];
	groups: string[];
	tabState: TabState;
}
interface Group {
	target: string;
	hwnd: number;
	kind: "open" | "saved";
	labels: string[];
}
export interface Dropped {
	outcome: "closed" | "gone" | "no-window" | "no-bar" | "unread" | "failed";
	reason: string;
}
type Run = (args: string[]) => string;
interface Deps {
	readState?: typeof readChromeState;
	run?: Run;
}

export const runGroups: Run = (args) =>
	runChromeScript(args, GROUPS_MS, SCRIPT);

const HEADER_TABS = /Claude – \d+ tabs?, (.*) – (?:Expanded|Collapsed)$/i;
const HEADER_REST = /^\+ \d+ more$/i;

function parseHeader(name: string): string[] {
	const listed = HEADER_TABS.exec(name)?.[1] ?? "";
	return listed
		.split(/, (?=•|\+ \d+ more$)/i)
		.filter((l) => l !== "" && !HEADER_REST.test(l))
		.map((l) => l.replace(/^•\s*/, ""));
}

function toGroup(v: unknown): Group[] {
	const o = asObject(v);
	if (
		!o ||
		typeof o.hwnd !== "number" ||
		typeof o.id !== "string" ||
		typeof o.name !== "string" ||
		!isStrings(o.tabs)
	)
		return [];
	const kind = o.kind === "open" ? "open" : "saved";
	return [
		{
			target: `${o.hwnd}:${o.id}`,
			hwnd: o.hwnd,
			kind,
			labels: kind === "open" ? parseHeader(o.name) : o.tabs,
		},
	];
}

const plain = (label: string) =>
	label
		.trim()
		.replace(/^\(\d+\+?\) /, "")
		.replaceAll("&", "")
		.replace(/^https?:\/\//, "")
		.replace(/^www\./, "")
		.replace(/\/$/, "");

const BLANK = "New tab";

function isKnown(label: string, known: string[]) {
	const cut = label.endsWith("…");
	const shown = plain(cut ? label.slice(0, -1) : label);
	return known.some((k) => (cut ? k.startsWith(shown) : k === shown));
}

function hasOnlyPagesOf(
	group: Group,
	{ tabs = [], seen = [] }: { tabs?: Page[]; seen?: Page[] },
) {
	const known = [...tabs, ...seen]
		.flatMap((p) => [plain(p.title), plain(p.url)])
		.filter((k) => k !== "");
	const paged = group.labels.filter((l) => l !== BLANK);
	return paged.length > 0 && paged.every((l) => isKnown(l, known));
}

const listRunningOthers = ({ profile }: GroupOwner, ending: Set<string>) =>
	listRecords().filter(
		(r: ChildRecord) =>
			!ending.has(r.sessionId) &&
			isRunning(r) &&
			isPossiblySameProfile(r.profile ?? null, profile),
	);

const isGroupMaybeLeft = ({ tabState }: GroupOwner) => tabState !== "none";

function findAloneInOwnWindow(
	owner: GroupOwner,
	open: Group[],
	ending: Set<string>,
) {
	if (listRunningOthers(owner, ending).length > 0) return [];
	return listChildWindows()
		.filter((w) => w.child === owner.sessionId)
		.map((w) => open.filter((g) => g.hwnd === w.hwnd))
		.filter((groups) => groups.length === 1)
		.flat();
}

function findOpen(owner: GroupOwner, open: Group[], ending: Set<string>) {
	const handed = open.filter((g) => owner.groups.includes(g.target));
	if (handed.length > 0 || !isGroupMaybeLeft(owner)) return handed;
	const paged = open.filter((g) => hasOnlyPagesOf(g, owner));
	return paged.length > 0 ? paged : findAloneInOwnWindow(owner, open, ending);
}

function call(run: Run, args: string[]): Record<string, unknown> {
	const out = asObject(JSON.parse(run(args)));
	if (!out) throw new Error("chrome-groups.ps1 answered no object");
	return out;
}

function windowsByProfile(windows: ChromeWindow[]) {
	const byApp = new Map<string, number[]>();
	for (const { app = "", hwnd } of windows)
		byApp.set(app, [...(byApp.get(app) ?? []), hwnd]);
	return [...byApp.values()].map((hwnds) => hwnds.join(","));
}

function readGroups(run: Run, windows: ChromeWindow[]) {
	const { groups, bars } = call(run, ["read", ...windowsByProfile(windows)]);
	if (!Array.isArray(groups) || !Array.isArray(bars))
		throw new Error("chrome-groups.ps1 answered no group list");
	return { groups: groups.flatMap(toGroup), bars: new Set<unknown>(bars) };
}

function deleteGroups(run: Run, targets: string[]) {
	if (targets.length === 0)
		return { left: new Set<unknown>(), blank: new Set<unknown>() };
	const { left, blank } = call(run, ["delete", ...targets]); // ruling:R8542-2
	if (!Array.isArray(left) || !Array.isArray(blank))
		throw new Error("chrome-groups.ps1 did not say which groups are left");
	return { left: new Set<unknown>(left), blank: new Set<unknown>(blank) };
}

interface Claim {
	owner: GroupOwner;
	shown: Set<number>;
	visible: Group[];
	open: Group[];
	mine: Group[];
	isContested: boolean;
}

const listHandedOver = (ending: Set<string>) =>
	new Set(
		listRecords()
			.filter((r: ChildRecord) => !ending.has(r.sessionId))
			.flatMap((r: ChildRecord) => r.groups ?? []),
	);

function buildClaims(
	owners: GroupOwner[],
	windows: ChromeWindow[],
	groups: Group[],
): Claim[] {
	const ending = new Set(owners.map((o) => o.sessionId));
	const handedOver = listHandedOver(ending);
	return owners.map((owner) => {
		const shown = new Set(
			windows.filter((w) => isInProfile(w, owner.profile)).map((w) => w.hwnd),
		);
		const visible = groups.filter(
			(g) => shown.has(g.hwnd) && !handedOver.has(g.target),
		);
		const open = findOpen(
			owner,
			visible.filter((g) => g.kind === "open"),
			ending,
		);
		const saved = visible.filter(
			(g) => g.kind === "saved" && hasOnlyPagesOf(g, owner),
		);
		const isContested = listRunningOthers(owner, ending).some(
			(r: ChildRecord) =>
				open.some(
					(g) => !owner.groups.includes(g.target) && hasOnlyPagesOf(g, r),
				),
		);
		const mine = [...open, ...saved];
		return { owner, shown, visible, open, mine, isContested };
	});
}

const isAmbiguous = ({ open, isContested }: Claim, claims: Claim[]) =>
	isContested ||
	open.length >
		claims.filter((c) => c.open.some((g) => open.includes(g))).length;

const GONE: Dropped = { outcome: "gone", reason: "gone" };
const judgeUnshown = ({ tabs, seen }: GroupOwner): Dropped =>
	tabs.length + seen.length === 0
		? GONE
		: {
				outcome: "no-window",
				reason: "no Chrome window of its profile is open",
			};
const AMBIGUOUS =
	"another open Claude tab group, or a running helper, shows the same pages";
const failed = (reason: string): Dropped => ({ outcome: "failed", reason });

function judgeUnclaimed(
	{ owner, shown, visible }: Claim,
	claimed: Set<Group>,
	bars: Set<unknown>,
): Dropped {
	if (shown.size === 0) return judgeUnshown(owner);
	if (owner.profile === null && owner.tabs.length + owner.seen.length > 0)
		return failed("its Chrome profile is not known");
	if (
		isGroupMaybeLeft(owner) &&
		visible.some((g) => g.kind === "open" && !claimed.has(g))
	)
		return failed("an open Claude tab group shows a page it never listed");
	if (![...shown].some((h) => bars.has(h)))
		return {
			outcome: "no-bar",
			reason: "the bookmarks bar, which lists saved groups, is hidden",
		};
	return GONE;
}

function recordEmptied({ owner, mine }: Claim, blank: Set<unknown>) {
	const { sessionId, session, profile } = owner;
	for (const { hwnd, kind } of mine)
		if (kind === "open" && blank.has(hwnd))
			recordChildWindow({
				hwnd,
				profile,
				session,
				child: sessionId,
				startedChrome: false,
			});
}

export const parseGroupHwnd = (target: string) => Number(target.split(":")[0]);

export function findOpenGroups(
	owner: GroupOwner,
	{ readState = readChromeState, run = runGroups }: Deps = {},
): string[] {
	const state = readState();
	if ("why" in state) throw new Error(state.why);
	const windows = state.windows.filter((w) => isInProfile(w, owner.profile));
	if (windows.length === 0) return [];
	const { groups } = readGroups(run, windows);
	const claims = buildClaims([owner], windows, groups);
	if (claims.some((c) => isAmbiguous(c, claims))) throw new Error(AMBIGUOUS);
	return claims.flatMap((c) => c.open.map((g) => g.target));
}

export function dropGroups(
	owners: GroupOwner[],
	{ readState = readChromeState, run = runGroups }: Deps = {},
): Dropped[] {
	if (owners.length === 0) return [];
	const state = readState();
	if ("why" in state)
		return owners.map(() => ({ outcome: "unread", reason: state.why }));
	const windows = state.windows.filter((w) =>
		owners.some((o) => isInProfile(w, o.profile)),
	);
	if (windows.length === 0) return owners.map(judgeUnshown);
	try {
		const { groups, bars } = readGroups(run, windows);
		const claims = buildClaims(owners, windows, groups);
		const unsure = new Set(claims.filter((c) => isAmbiguous(c, claims)));
		const sure = claims.filter((c) => !unsure.has(c));
		const claimed = new Set(sure.flatMap((c) => c.mine));
		const { left, blank } = deleteGroups(
			run,
			[...claimed].map((g) => g.target),
		);
		for (const claim of sure) recordEmptied(claim, blank);
		return claims.map((claim): Dropped => {
			if (unsure.has(claim)) return failed(AMBIGUOUS);
			if (claim.mine.length === 0) return judgeUnclaimed(claim, claimed, bars);
			return claim.mine.some((g) => left.has(g.target))
				? failed("Chrome kept the group")
				: { outcome: "closed", reason: "closed" };
		});
	} catch (e) {
		const reason = `Chrome's tab groups could not be read (${caught(e).message})`;
		return owners.map(() => ({ outcome: "unread", reason }));
	}
}
