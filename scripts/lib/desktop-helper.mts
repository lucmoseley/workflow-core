import path from "node:path";
import { caught } from "./caught.js";
import {
	callExecutor,
	type ExecReply,
	type Executor,
	type Window,
} from "./desktop-executor.mts";
import {
	createStateStore,
	dHash,
	type InputKind,
	isSparse,
	MIN_IDLE_MS,
	PATTERNS,
	parseKey,
	refusal,
	type ScreenState,
	STATE_CAPS,
	TREE_CAPS,
	treeKey,
} from "./desktop-rules.mts";
import { CHROME_EXE } from "./windows-host.js";

const DIRECT_VERBS = ["apps", "launch", "wait", "focus"];
export const CHILD_VERBS = new Set([
	"tree",
	"act",
	"click",
	"type",
	"key",
	"screenshot",
	"browser",
]);
export const VERBS = [...DIRECT_VERBS, ...CHILD_VERBS];
// guess: a cold app start on a busy machine, workflow-core#6308
const WAIT_DEFAULT_MS = 15_000;
// guess: four cold starts; a child waiting longer has lost the window, workflow-core#6308
const WAIT_CEILING_MS = 60_000;
// guess: a window list measured 12–35 ms, so four a second stays cheap, workflow-core#6308
const WAIT_POLL_MS = 250;
// guess: a long form field, workflow-core#6308
const TYPE_CEILING = 2000;
// guess: half size still reads every control's label, at a quarter of the bytes, workflow-core#6308
const SCREENSHOT_SCALE = 0.5;
const FOUNDER_ACTIVE_WHY = `the founder's own input is under ${MIN_IDLE_MS / 1000} s old; wait, then try once more`;

type Args = Record<string, unknown>;
type Result = { ok: boolean; verb: string } & Record<string, unknown>;
interface OpenedWindow {
	hwnd: number;
	process: string;
}
export interface DesktopSummary {
	windowsLeftOpen: OpenedWindow[];
	screenshot: string | null;
	repeatStopped: boolean;
	refusedHelper: boolean;
	notes: string[];
	stepsDone: number;
}
export const emptySummary = (): DesktopSummary => ({
	windowsLeftOpen: [],
	screenshot: null,
	repeatStopped: false,
	refusedHelper: false,
	notes: [],
	stepsDone: 0,
});
interface Launch {
	before: Set<number>;
	match: (w: Window) => boolean;
	claimed: number | null;
}

const isText = (v: unknown) => typeof v === "string" && v !== "";

const founderActive = (verb: string, extra: Args = {}): Result => ({
	ok: false,
	verb,
	refused: "founder_active",
	...extra,
	why: FOUNDER_ACTIVE_WHY,
});

export async function pollUntil<T>(
	read: () => Promise<T | null>,
	limitMs: number,
	{
		sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
		now = Date.now,
	}: { sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
): Promise<T | null> {
	const deadline = now() + limitMs;
	let hit = await read();
	while (hit === null && now() < deadline) {
		await sleep(WAIT_POLL_MS);
		hit = await read();
	}
	return hit;
}

export function createHelper({
	executor,
	runDir = null,
	browserProfile = null,
	toWin = (p) => p,
	sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
	now = Date.now,
}: {
	executor: Executor;
	runDir?: string | null;
	browserProfile?: string | null;
	toWin?: (p: string) => string;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
}) {
	const store = createStateStore();
	const opened = new Map<number, OpenedWindow>();
	const launches: Launch[] = [];
	let lastScreenshot: string | null = null;
	let lastWindow: number | null = null;
	const notes: string[] = [];
	let shots = 0;
	let refusedHelper = false;
	let stepsDone = 0;
	let ownTick: number | null = null;
	let started: Promise<string | null> | null = null;

	const call = (request: Record<string, unknown>) =>
		callExecutor(executor, request);
	const note = (line: string) => {
		if (!notes.includes(line)) notes.push(line);
	};

	function start() {
		started ??= call({ op: "dpi", set: true }).then(
			(r) =>
				r.awareness === "per-monitor-v2"
					? null
					: `the DPI awareness read back as ${r.awareness}, not per-monitor-v2; every verb is refused`,
			(e: unknown) =>
				`the DPI awareness could not be set (${caught(e).message})`,
		);
		return started;
	}

	const readWindows = async (): Promise<Window[]> =>
		(await call({ op: "windows" })).windows ?? [];

	async function readWindow(hwnd: unknown): Promise<Window | null> {
		if (typeof hwnd !== "number" || !Number.isSafeInteger(hwnd) || hwnd <= 0)
			return null;
		return (await readWindows()).find((w) => w.hwnd === hwnd) ?? null;
	}

	async function readScreenState(hwnd: number): Promise<ScreenState> {
		const elements =
			(await call({ op: "tree", hwnd, ...STATE_CAPS })).elements ?? [];
		if (!isSparse(elements)) return { kind: "tree", key: treeKey(elements) };
		const shot = await call({ op: "capture", hwnd, scale: SCREENSHOT_SCALE });
		return { kind: "dhash", hash: dHash(shot.gray ?? []) };
	}

	const noteTick = (r: ExecReply) => {
		if (typeof r.tick === "number") ownTick = r.tick;
	};

	async function noteLaunch(match: (w: Window) => boolean) {
		launches.push({
			before: new Set((await readWindows()).map((w) => w.hwnd)),
			match,
			claimed: null,
		});
	}

	const repeatRefusal = (verb: string): Result => ({
		ok: false,
		verb,
		refused: "repeat_screen",
		why: "this screen has come back twice; the helper takes no more input this run",
	});

	async function gate(
		verb: string,
		win: Window,
		kind: InputKind,
		elementPath?: string,
	): Promise<{ refused: Result } | { facts: ExecReply }> {
		if (store.stopped) return { refused: repeatRefusal(verb) };
		const facts = await call({
			op: "facts",
			hwnd: win.hwnd,
			...(elementPath === undefined ? {} : { path: elementPath }),
		});
		const why = refusal(facts, kind);
		if (why) {
			refusedHelper = true;
			return { refused: { ok: false, verb, refused: "refused_helper", why } };
		}
		if (store.record(await readScreenState(win.hwnd)).stopped)
			return { refused: repeatRefusal(verb) };
		return { facts };
	}

	async function input(
		verb: string,
		win: Window,
		events: Record<string, unknown>[],
	): Promise<Result> {
		const r = await call({
			op: "input",
			hwnd: win.hwnd,
			minIdleMs: MIN_IDLE_MS,
			ownTick,
			events,
		});
		noteTick(r);
		const done = r.done;
		if (r.stopped === null)
			return { ok: true, verb, done, focusRestored: r.restored };
		if (r.stopped === "idle" || r.stopped === "founder_input")
			return founderActive(verb, { done });
		return {
			ok: false,
			verb,
			refused: "foreground",
			done,
			why: "the target window was not, or stopped being, the foreground window",
		};
	}

	const verbs: Record<string, (args: Args) => Promise<Result>> = {
		async apps({ match }) {
			const all = (await call({ op: "startApps" })).appIds ?? [];
			const needle = typeof match === "string" ? match.toLowerCase() : "";
			return {
				ok: true,
				verb: "apps",
				appIds: all.filter((id) => id.toLowerCase().includes(needle)),
			};
		},

		async launch({ appId }) {
			if (typeof appId !== "string" || appId === "" || !isPlainId(appId))
				return { ok: false, verb: "launch", failed: "--app-id is required" };
			const ids = (await call({ op: "startApps" })).appIds ?? [];
			if (!ids.includes(appId))
				return {
					ok: false,
					verb: "launch",
					failed: `no Start entry has the AppID '${appId}'; list them with the apps verb`,
				};
			await noteLaunch((w) => w.aumid === appId);
			await call({ op: "launch", appId });
			return { ok: true, verb: "launch", appId };
		},

		async wait({ process: proc, appId, timeoutMs }) {
			if (isText(proc) === isText(appId))
				return {
					ok: false,
					verb: "wait",
					failed: "wait takes one of --process or --app-id",
				};
			const limit = waitLimit(timeoutMs);
			const want = isText(proc)
				? { process: String(proc).toLowerCase() }
				: { appId: String(appId) };
			const launch = launches.at(-1);
			const before = launch?.before ?? null;
			const hit = await pollUntil(
				async () => matchWindow(await readWindows(), want, before),
				limit,
				{ sleep, now },
			);
			if (!hit)
				return {
					ok: false,
					verb: "wait",
					failed: `no window appeared in ${limit} ms`,
				};
			const isNew = before !== null && !before.has(hit.hwnd);
			if (isNew && launch) claim(launch, hit);
			return {
				ok: true,
				verb: "wait",
				hwnd: hit.hwnd,
				process: hit.process,
				opened: isNew,
			};
		},

		async browser({ url }) {
			if (!browserProfile) {
				refusedHelper = true;
				return {
					ok: false,
					verb: "browser",
					refused: "refused_helper",
					why: "this run names no Chrome profile",
				};
			}
			if (url !== undefined && !/^https:\/\/[^\s"]+$/.test(String(url)))
				return {
					ok: false,
					verb: "browser",
					failed: "--url is an https:// address",
				};
			await noteLaunch((w) => w.process.toLowerCase() === "chrome.exe");
			await call({
				op: "chrome",
				exe: toWin(CHROME_EXE),
				profile: browserProfile,
				...(url === undefined ? {} : { url }),
			});
			return { ok: true, verb: "browser", profile: browserProfile };
		},
	};

	const windowVerbs: Record<
		string,
		(args: Args, win: Window) => Promise<Result>
	> = {
		async focus(_args, win) {
			const r = await call({
				op: "focus",
				hwnd: win.hwnd,
				minIdleMs: MIN_IDLE_MS,
				ownTick,
				keys: refusal(win, "keys") === null,
			});
			noteTick(r);
			if (r.focused) return { ok: true, verb: "focus", hwnd: win.hwnd };
			if (r.why === "idle") return founderActive("focus");
			return {
				ok: false,
				verb: "focus",
				failed: `the window did not come to the front (${r.why})`,
			};
		},

		async tree({ depth, max }, win) {
			const r = await call({
				op: "tree",
				hwnd: win.hwnd,
				depth: bounded(depth, TREE_CAPS.depth, TREE_CAPS.depthCeiling),
				max: bounded(max, TREE_CAPS.max, TREE_CAPS.maxCeiling),
			});
			return {
				ok: true,
				verb: "tree",
				truncated: r.truncated,
				elements: (r.elements ?? []).map((e) => {
					const { rect: _r, className: _c, depth: _d, ...kept } = e;
					return kept;
				}),
			};
		},

		async act({ path: at, pattern, value }, win) {
			if (!PATTERNS.has(String(pattern)))
				return {
					ok: false,
					verb: "act",
					failed: `--pattern is one of ${[...PATTERNS].join(", ")}`,
				};
			if (typeof at !== "string")
				return { ok: false, verb: "act", failed: "--path is required" };
			if (pattern === "SetValue" && typeof value !== "string")
				return {
					ok: false,
					verb: "act",
					failed: "SetValue takes --value or --value-file",
				};
			const g = await gate("act", win, "act", at);
			if ("refused" in g) return g.refused;
			await call({
				op: "act",
				hwnd: win.hwnd,
				path: at,
				pattern,
				...(typeof value === "string" ? { value } : {}),
			});
			return { ok: true, verb: "act" };
		},

		async click({ path: at, right }, win) {
			if (typeof at !== "string")
				return { ok: false, verb: "click", failed: "--path is required" };
			const g = await gate("click", win, "click", at);
			if ("refused" in g) return g.refused;
			if (g.facts.offscreen || !g.facts.centre)
				return {
					ok: false,
					verb: "click",
					failed: "the element is off screen",
				};
			return input("click", win, [
				{ kind: "click", at: g.facts.centre, button: right ? "right" : "left" },
			]);
		},

		async type({ text }, win) {
			if (typeof text !== "string" || text === "" || text.length > TYPE_CEILING)
				return {
					ok: false,
					verb: "type",
					failed: `--text is 1 to ${TYPE_CEILING} characters`,
				};
			const g = await gate("type", win, "keys");
			if ("refused" in g) return g.refused;
			const chars = Array.from(text.replace(/\r\n?/g, "\n"));
			return input(
				"type",
				win,
				chars.map((char) => ({ kind: "char", char })),
			);
		},

		async key({ key }, win) {
			const parsed = parseKey(String(key ?? ""));
			if ("why" in parsed)
				return { ok: false, verb: "key", failed: parsed.why };
			const g = await gate("key", win, "keys");
			if ("refused" in g) return g.refused;
			return input("key", win, [{ kind: "key", ...parsed }]);
		},

		async screenshot(_args, win) {
			if (!runDir)
				return {
					ok: false,
					verb: "screenshot",
					failed: "screenshots are taken only inside the desktop child",
				};
			shots++;
			const file = path.join(runDir, `screen-${shots}.png`);
			const r = await call({
				op: "capture",
				hwnd: win.hwnd,
				scale: SCREENSHOT_SCALE,
				file: toWin(file),
			});
			lastScreenshot = file;
			return {
				ok: true,
				verb: "screenshot",
				file,
				width: r.savedWidth,
				height: r.savedHeight,
			};
		},
	};

	const withWindow =
		(verb: string, fn: (args: Args, win: Window) => Promise<Result>) =>
		async (args: Args): Promise<Result> => {
			const win = await readWindow(args.hwnd);
			if (!win) return { ok: false, verb, failed: "no such window" };
			const result = await fn(args, win);
			if (result.ok) lastWindow = win.hwnd;
			return result;
		};
	const allVerbs: Record<string, (args: Args) => Promise<Result>> = {
		...verbs,
		...Object.fromEntries(
			Object.entries(windowVerbs).map(([verb, fn]) => [
				verb,
				withWindow(verb, fn),
			]),
		),
	};

	function claim(launch: Launch, w: Window) {
		launch.claimed = w.hwnd;
		opened.set(w.hwnd, { hwnd: w.hwnd, process: w.process });
	}

	function claimFirstSightings(shown: Window[]) {
		for (const l of launches) {
			if (l.claimed !== null) continue;
			const hit = shown.find(
				(w) => !l.before.has(w.hwnd) && !opened.has(w.hwnd) && l.match(w),
			);
			if (hit) claim(l, hit);
		}
	}

	async function readShown(): Promise<Window[] | null> {
		try {
			return await readWindows();
		} catch (e) {
			note(
				`the window list could not be read (${caught(e).message}), so windowsLeftOpen may miss a window the child opened or list one already closed.`,
			);
			return null;
		}
	}

	async function claimPending() {
		if (launches.every((l) => l.claimed !== null)) return;
		const shown = await readShown();
		if (shown) claimFirstSightings(shown);
	}

	function listLeftOpen(shown: Window[] | null): OpenedWindow[] {
		if (!shown) return [...opened.values()];
		claimFirstSightings(shown);
		const here = new Set(shown.map((w) => w.hwnd));
		return [...opened.values()].filter((w) => here.has(w.hwnd));
	}

	async function captureEndState(
		shown: Window[] | null,
	): Promise<string | null> {
		if (!runDir || lastWindow === null) return lastScreenshot;
		const hwnd = lastWindow;
		if (shown && !shown.some((w) => w.hwnd === hwnd)) {
			note(
				`the window the child last acted on (${hwnd}) has closed, so the screenshot is the child's last, not the end state.`,
			);
			return lastScreenshot;
		}
		const file = path.join(runDir, "final.png");
		try {
			await call({
				op: "capture",
				hwnd,
				scale: SCREENSHOT_SCALE,
				file: toWin(file),
			});
			return file;
		} catch (e) {
			note(
				`the end-state screenshot failed (${caught(e).message}), so the screenshot is the child's last.`,
			);
			return lastScreenshot;
		}
	}

	return {
		async run(verb: string, args: Args): Promise<Result> {
			const fn = allVerbs[verb];
			if (!fn) return { ok: false, verb, failed: `no verb ${verb}` };
			const { done, ...rest } = args;
			const step = parseStep(done);
			if (step === null)
				return { ok: false, verb, failed: "--done is a step number from 1" };
			const broken = await start();
			if (broken) return { ok: false, verb, refused: "dpi", why: broken };
			await claimPending();
			try {
				const result = await fn(rest);
				if (result.ok && !store.stopped && !refusedHelper)
					stepsDone = Math.max(stepsDone, step);
				return result;
			} catch (e) {
				return {
					ok: false,
					verb,
					failed: e instanceof Error ? e.message : String(e),
				};
			}
		},

		async summary(): Promise<DesktopSummary> {
			const shown = await readShown();
			return {
				windowsLeftOpen: listLeftOpen(shown),
				screenshot: await captureEndState(shown),
				repeatStopped: store.stopped,
				refusedHelper,
				notes: [...notes],
				stepsDone,
			};
		},
	};
}

const parseStep = (done: unknown): number | null => {
	if (done === undefined) return 0;
	return typeof done === "number" && Number.isSafeInteger(done) && done > 0
		? done
		: null;
};

const isPlainId = (id: string) =>
	![...id].some((c) => c === '"' || (c.codePointAt(0) ?? 0) < 0x20);

const waitLimit = (timeoutMs: unknown) =>
	Math.min(
		typeof timeoutMs === "number" && timeoutMs > 0
			? timeoutMs
			: WAIT_DEFAULT_MS,
		WAIT_CEILING_MS,
	);

function matchWindow(
	all: Window[],
	want: { process: string } | { appId: string },
	before: Set<number> | null,
): Window | null {
	const hits = all.filter((w) =>
		"process" in want
			? w.process.toLowerCase() === want.process
			: w.aumid === want.appId,
	);
	const fresh = before ? hits.filter((w) => !before.has(w.hwnd)) : [];
	const pool = fresh.length > 0 ? fresh : hits;
	return (
		pool.find((w) => w.className !== "Windows.UI.Core.CoreWindow") ??
		pool[0] ??
		null
	);
}

const bounded = (given: unknown, fallback: number, ceiling: number) =>
	typeof given === "number" && Number.isInteger(given) && given > 0
		? Math.min(given, ceiling)
		: fallback;
