import {
	type ChildRecord,
	isRunning,
	type TabState,
	tabStateOf,
} from "./chrome-child-store.js";
import {
	type ChildWindow,
	filterEndedWithTabs,
	findShown,
	isBlankWindow,
	isPossiblySameProfile,
	type ShownChildWindow,
} from "./chrome-child-windows.mts";
import type {
	ChromeState,
	ChromeWindow,
	OpenedWindow,
} from "./chrome-windows.mts";

export interface Ledgers {
	opened: OpenedWindow[];
	handed: number[];
	childWindows: ChildWindow[];
	children: ChildRecord[];
}
export type Asker =
	| {
			by: "child";
			self: string | null;
			session: string | null | undefined;
			profile: string | null;
	  }
	| { by: "session"; session: string }
	| { by: "stop"; session: string; message: string }
	| { by: "desktop" };
type WhyLeft = "running" | "tab" | "page" | "named" | "stranded" | "recorded";
type JudgedWindow = OpenedWindow & { startedChrome?: boolean };
export type Verdict =
	| { window: JudgedWindow; close: true }
	| { window: JudgedWindow; close: false; why: WhyLeft };
export interface StrandedTabs {
	child: string;
	window: ShownChildWindow;
}
interface Judgement {
	verdicts: Verdict[];
	stranded: StrandedTabs[];
}
interface StandingWindow {
	window: ShownChildWindow;
	standing: "blank" | "running" | "tab" | "page";
}

export const WHY_LEFT: Record<WhyLeft, string> = {
	running:
		"another Chrome child still runs on its profile, and the last to end closes it",
	tab: "a Chrome child's tab is still open on its profile, and the closer of that tab closes it",
	page: "it shows a page",
	named: "this session's reply names it",
	stranded: "a Chrome child that ended may have left a tab in it",
	recorded: "a Chrome child opened it, and that child's closers close it",
};

const HOLDS_WINDOW: TabState[] = ["open", "held"];
const CLOSE_ORDER = { blank: 0, running: 1, tab: 1, page: 2 };
const CHROME_SUFFIX = " - Google Chrome";

const isPossiblyTabWindow = (r: ChildRecord, hwnd: number) =>
	r.tabWindows?.includes(hwnd) ?? true;

function standingOf(
	w: ShownChildWindow,
	children: ChildRecord[],
	self: string | null,
): StandingWindow["standing"] {
	const users = children.filter((r) =>
		isPossiblySameProfile(r.profile ?? null, w.profile),
	);
	if (users.some((r) => r.sessionId !== self && isRunning(r))) return "running";
	if (
		users.some(
			(r) =>
				HOLDS_WINDOW.includes(tabStateOf(r)) && isPossiblyTabWindow(r, w.hwnd),
		)
	)
		return "tab";
	return isBlankWindow(w) ? "blank" : "page";
}

const listStanding = (
	{ childWindows, children }: Ledgers,
	state: ChromeState,
	self: string | null,
): StandingWindow[] =>
	childWindows
		.flatMap((w) => {
			const shown = findShown(w, state);
			if (!shown) return [];
			const window = { ...w, ...shown };
			return [{ window, standing: standingOf(window, children, self) }];
		})
		.sort((a, b) => CLOSE_ORDER[a.standing] - CLOSE_ORDER[b.standing]);

function namesWindow(message: string, title: string) {
	const page = title.endsWith(CHROME_SUFFIX)
		? title.slice(0, -CHROME_SUFFIX.length)
		: title;
	return page !== "" && message.includes(page);
}

const buildVerdict = (window: JudgedWindow, why: WhyLeft | null): Verdict =>
	why === null ? { window, close: true } : { window, close: false, why };

function judgeForDesktop({ opened, childWindows }: Ledgers): Verdict[] {
	const recorded = new Set(childWindows.map((w) => w.hwnd));
	return opened.map((w) =>
		buildVerdict(w, recorded.has(w.hwnd) ? "recorded" : null),
	);
}

function judgeForChild(
	ledgers: Ledgers,
	state: ChromeState,
	{ self, session, profile }: Extract<Asker, { by: "child" }>,
): Verdict[] {
	const isOwn = (w: ShownChildWindow) =>
		w.startedChrome &&
		(w.session === null ? w.child === self : w.session === session); // ruling:R8535-1
	const childWindows = ledgers.childWindows.filter((w) =>
		isPossiblySameProfile(w.profile, profile),
	);
	return listStanding({ ...ledgers, childWindows }, state, self).map(
		({ window, standing }) =>
			buildVerdict(
				window,
				standing === "blank" || (standing === "page" && isOwn(window))
					? null
					: standing,
			),
	);
}

function listStranded(
	session: string,
	children: ChildRecord[],
	windows: ShownChildWindow[],
): StrandedTabs[] {
	return filterEndedWithTabs(children, session).flatMap((r) => {
		const window = windows.find(
			(w) =>
				isPossiblySameProfile(w.profile, r.profile ?? null) &&
				isPossiblyTabWindow(r, w.hwnd),
		);
		return window ? [{ child: r.sessionId, window }] : [];
	});
}

function judgeForSession(
	ledgers: Ledgers,
	state: ChromeState,
	asker: Extract<Asker, { by: "session" | "stop" }>,
): Judgement {
	const { session } = asker;
	const standing = listStanding(ledgers, state, null);
	const stranded = listStranded(
		session,
		ledgers.children,
		standing.filter((s) => s.standing !== "blank").map((s) => s.window),
	);
	const withTabs = new Set(stranded.map(({ window }) => window.hwnd));
	const whyPassed = ({ hwnd, title }: ChromeWindow): WhyLeft | null => {
		if (asker.by === "session") return null;
		if (ledgers.handed.includes(hwnd) || namesWindow(asker.message, title))
			return "named";
		return withTabs.has(hwnd) ? "stranded" : null;
	};
	const childsOwn = new Set(
		standing
			.filter((s) => s.standing === "blank" || s.standing === "running")
			.map((s) => s.window.hwnd),
	);
	const titles = new Map(state.windows.map((w) => [w.hwnd, w.title]));
	const opened = ledgers.opened.flatMap((w) => {
		const title = titles.get(w.hwnd);
		return title === undefined || childsOwn.has(w.hwnd)
			? []
			: [{ ...w, title }];
	});
	const claimed = new Set(opened.map((w) => w.hwnd));
	const whyChildsLeft = (s: StandingWindow): WhyLeft | null => {
		if (s.standing === "blank") return null;
		if (s.standing !== "page") return s.standing;
		return whyPassed(s.window) ?? (s.window.startedChrome ? null : "page");
	};
	return {
		verdicts: [
			...opened.map((w) => buildVerdict(w, whyPassed(w))),
			...standing
				.filter(
					({ window }) =>
						window.session === session && !claimed.has(window.hwnd),
				)
				.map((s) => buildVerdict(s.window, whyChildsLeft(s))),
		],
		stranded,
	};
}

export function judgeWindows(
	ledgers: Ledgers,
	state: ChromeState,
	asker: Asker,
): Judgement {
	switch (asker.by) {
		case "desktop":
			return { verdicts: judgeForDesktop(ledgers), stranded: [] };
		case "child":
			return { verdicts: judgeForChild(ledgers, state, asker), stranded: [] };
		case "session":
		case "stop":
			return judgeForSession(ledgers, state, asker);
	}
}
