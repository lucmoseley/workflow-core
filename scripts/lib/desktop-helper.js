const path = require("node:path");
const {
	MIN_IDLE_MS,
	PATTERNS,
	STATE_CAPS,
	TREE_CAPS,
	createStateStore,
	dHash,
	isSparse,
	parseKey,
	refusal,
	treeKey,
} = require("./desktop-rules.js");

const DIRECT_VERBS = new Set(["apps", "launch", "wait", "focus", "browser"]);
const CHILD_VERBS = new Set([
	"tree",
	"act",
	"click",
	"type",
	"key",
	"screenshot",
]);
const WAIT_DEFAULT_MS = 15_000;
const WAIT_CEILING_MS = 60_000;
const WAIT_POLL_MS = 250;
// guess: a long form field, #6308
const TYPE_CEILING = 2000;
const CHROME_EXE = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

/**
 * @typedef {import("./desktop-executor.js").Executor} Executor
 * @typedef {{hwnd: number, pid?: number, process: string, className: string, aumid: string}} Window
 * @typedef {Record<string, unknown>} Args
 * @typedef {{ok: boolean, verb: string} & Record<string, unknown>} Result
 * @typedef {import("./desktop-rules.js").TreeElement & {path: string}} Element
 * @typedef {import("./desktop-rules.js").WindowFacts & {
 *   awareness?: string, windows?: Window[], appIds?: string[],
 *   elements?: Element[], truncated?: boolean, gray?: number[],
 *   width?: number, height?: number,
 *   savedWidth?: number, savedHeight?: number, focused?: boolean,
 *   why?: string, done?: number, stopped?: string | null, restored?: boolean,
 *   centre?: number[] | null, offscreen?: boolean}} ExecReply
 */

/** @param {unknown} v */
const isText = (v) => typeof v === "string" && v !== "";

/**
 * @param {{executor: Executor, runDir?: string | null,
 *   browserProfile?: string | null, toWin?: (p: string) => string,
 *   sleep?: (ms: number) => Promise<void>, now?: () => number}} opts
 */
function createHelper({
	executor,
	runDir = null,
	browserProfile = null,
	toWin = (p) => p,
	sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
	now = Date.now,
}) {
	const store = createStateStore();
	/** @type {Map<number, {hwnd: number, process: string}>} */
	const opened = new Map();
	/** @type {{before: Set<number>} | null} */
	let launched = null;
	/** @type {string | null} */
	let lastScreenshot = null;
	let shots = 0;
	let refusedHelper = false;
	/** @type {Promise<string | null> | null} */
	let started = null;

	/** @param {Record<string, unknown>} request */
	async function call(request) {
		const reply = await executor.call(request);
		if (!reply.ok)
			throw new Error(/** @type {{error: string}} */ (reply).error);
		return /** @type {ExecReply} */ (reply);
	}

	function start() {
		started ??= call({ op: "dpi", set: true }).then(
			(r) =>
				r.awareness === "per-monitor-v2"
					? null
					: `the DPI awareness read back as ${r.awareness}, not per-monitor-v2; every verb is refused, since a click could land off its control`,
			(e) => `the DPI awareness could not be set (${e.message})`,
		);
		return started;
	}

	/** @returns {Promise<Window[]>} */
	const windows = async () => (await call({ op: "windows" })).windows ?? [];

	/** @param {unknown} hwnd */
	async function windowOf(hwnd) {
		if (typeof hwnd !== "number" || !Number.isSafeInteger(hwnd) || hwnd <= 0)
			return null;
		return (await windows()).find((w) => w.hwnd === hwnd) ?? null;
	}

	/** @param {number} hwnd */
	async function screenState(hwnd) {
		const elements =
			(await call({ op: "tree", hwnd, ...STATE_CAPS })).elements ?? [];
		if (!isSparse(elements))
			return /** @type {const} */ ({ kind: "tree", key: treeKey(elements) });
		const shot = await call({ op: "capture", hwnd, scale: 0.5 });
		return /** @type {const} */ ({
			kind: "dhash",
			hash: dHash(shot.gray ?? []),
		});
	}

	/**
	 * @param {string} verb
	 * @param {Window} win
	 * @param {"act" | "click" | "keys"} kind
	 * @param {string} [elementPath]
	 * @returns {Promise<{refused: Result} | {facts: ExecReply}>}
	 */
	async function gate(verb, win, kind, elementPath) {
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
		if (store.record(await screenState(win.hwnd)).stopped)
			return { refused: repeatRefusal(verb) };
		return { facts };
	}

	/**
	 * @param {string} verb
	 * @returns {Result}
	 */
	const repeatRefusal = (verb) => ({
		ok: false,
		verb,
		refused: "repeat_screen",
		why: "this screen has come back twice; the helper takes no more input this run",
	});

	/**
	 * @param {string} verb
	 * @param {Window} win
	 * @param {Record<string, unknown>[]} events
	 * @returns {Promise<Result>}
	 */
	async function input(verb, win, events) {
		const r = await call({
			op: "input",
			hwnd: win.hwnd,
			minIdleMs: MIN_IDLE_MS,
			events,
		});
		const done = r.done;
		if (r.stopped === null)
			return { ok: true, verb, done, focusRestored: r.restored };
		if (r.stopped === "idle" || r.stopped === "founder_input")
			return {
				ok: false,
				verb,
				refused: "founder_active",
				done,
				why: `the founder's own input is under ${MIN_IDLE_MS / 1000} s old; wait, then try once more`,
			};
		return {
			ok: false,
			verb,
			refused: "foreground",
			done,
			why: "the target window was not, or stopped being, the foreground window",
		};
	}

	/** @type {Record<string, (args: Args) => Promise<Result>>} */
	const verbs = {
		async apps({ match }) {
			const all = /** @type {string[]} */ (
				(await call({ op: "startApps" })).appIds
			);
			const needle = typeof match === "string" ? match.toLowerCase() : "";
			return {
				ok: true,
				verb: "apps",
				appIds: all.filter((id) => id.toLowerCase().includes(needle)),
			};
		},

		async launch({ appId }) {
			if (!isText(appId) || !isPlainId(String(appId)))
				return { ok: false, verb: "launch", failed: "--app-id is required" };
			const ids = (await call({ op: "startApps" })).appIds ?? [];
			if (!ids.includes(String(appId)))
				return {
					ok: false,
					verb: "launch",
					failed: `no Start entry has the AppID '${appId}'; list them with the apps verb`,
				};
			launched = { before: new Set((await windows()).map((w) => w.hwnd)) };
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
			const before = launched?.before ?? null;
			const deadline = now() + limit;
			let hit = matchWindow(await windows(), want, before);
			while (!hit && now() < deadline) {
				await sleep(WAIT_POLL_MS);
				hit = matchWindow(await windows(), want, before);
			}
			if (!hit)
				return {
					ok: false,
					verb: "wait",
					failed: `no window appeared in ${limit} ms`,
				};
			const isNew = before !== null && !before.has(hit.hwnd);
			if (isNew) opened.set(hit.hwnd, { hwnd: hit.hwnd, process: hit.process });
			return {
				ok: true,
				verb: "wait",
				hwnd: hit.hwnd,
				process: hit.process,
				opened: isNew,
			};
		},

		async focus({ hwnd }) {
			const win = await windowOf(hwnd);
			if (!win) return { ok: false, verb: "focus", failed: "no such window" };
			const r = await call({
				op: "focus",
				hwnd: win.hwnd,
				minIdleMs: MIN_IDLE_MS,
				keys: refusal(win, "keys") === null,
			});
			if (r.focused) return { ok: true, verb: "focus", hwnd: win.hwnd };
			if (r.why === "idle")
				return {
					ok: false,
					verb: "focus",
					refused: "founder_active",
					why: `the founder's own input is under ${MIN_IDLE_MS / 1000} s old; wait, then try once more`,
				};
			return {
				ok: false,
				verb: "focus",
				failed: `the window did not come to the front (${r.why})`,
			};
		},

		async browser({ url }) {
			if (!browserProfile)
				return {
					ok: false,
					verb: "browser",
					refused: "refused_helper",
					why: "this run names no Chrome profile",
				};
			if (url !== undefined && !/^https:\/\/[^\s"]+$/.test(String(url)))
				return {
					ok: false,
					verb: "browser",
					failed: "--url is an https:// address",
				};
			const before = new Set((await windows()).map((w) => w.hwnd));
			launched = { before };
			await call({
				op: "chrome",
				exe: CHROME_EXE,
				profile: browserProfile,
				...(url === undefined ? {} : { url }),
			});
			return { ok: true, verb: "browser", profile: browserProfile };
		},

		async tree({ hwnd, depth, max }) {
			const win = await windowOf(hwnd);
			if (!win) return { ok: false, verb: "tree", failed: "no such window" };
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
				elements: (r.elements ?? []).map(
					/** @param {Record<string, unknown>} e */ (e) => {
						const { rect, className, depth: _d, ...kept } = e;
						return kept;
					},
				),
			};
		},

		async act({ hwnd, path: at, pattern, value }) {
			if (!PATTERNS.has(String(pattern)))
				return {
					ok: false,
					verb: "act",
					failed: `--pattern is one of ${[...PATTERNS].join(", ")}`,
				};
			if (typeof at !== "string")
				return { ok: false, verb: "act", failed: "--path is required" };
			if (pattern === "SetValue" && typeof value !== "string")
				return { ok: false, verb: "act", failed: "SetValue takes --value" };
			const win = await windowOf(hwnd);
			if (!win) return { ok: false, verb: "act", failed: "no such window" };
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

		async click({ hwnd, path: at, right }) {
			if (typeof at !== "string")
				return { ok: false, verb: "click", failed: "--path is required" };
			const win = await windowOf(hwnd);
			if (!win) return { ok: false, verb: "click", failed: "no such window" };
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

		async type({ hwnd, text }) {
			if (!isText(text) || String(text).length > TYPE_CEILING)
				return {
					ok: false,
					verb: "type",
					failed: `--text is 1 to ${TYPE_CEILING} characters`,
				};
			const win = await windowOf(hwnd);
			if (!win) return { ok: false, verb: "type", failed: "no such window" };
			const g = await gate("type", win, "keys");
			if ("refused" in g) return g.refused;
			const chars = Array.from(String(text).replace(/\r\n?/g, "\n"));
			return input(
				"type",
				win,
				chars.map((char) => ({ kind: "char", char })),
			);
		},

		async key({ hwnd, key }) {
			const parsed = parseKey(String(key ?? ""));
			if ("why" in parsed)
				return { ok: false, verb: "key", failed: parsed.why };
			const win = await windowOf(hwnd);
			if (!win) return { ok: false, verb: "key", failed: "no such window" };
			const g = await gate("key", win, "keys");
			if ("refused" in g) return g.refused;
			return input("key", win, [{ kind: "key", ...parsed }]);
		},

		async screenshot({ hwnd }) {
			if (!runDir)
				return {
					ok: false,
					verb: "screenshot",
					failed: "screenshots are taken only inside the desktop child",
				};
			const win = await windowOf(hwnd);
			if (!win)
				return { ok: false, verb: "screenshot", failed: "no such window" };
			shots++;
			const file = path.join(runDir, `screen-${shots}.png`);
			const r = await call({
				op: "capture",
				hwnd: win.hwnd,
				scale: 0.5,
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

	return {
		/**
		 * @param {string} verb
		 * @param {Args} args
		 * @returns {Promise<Result>}
		 */
		async run(verb, args) {
			const fn = verbs[verb];
			if (!fn) return { ok: false, verb, failed: `no verb ${verb}` };
			const broken = await start();
			if (broken) return { ok: false, verb, refused: "dpi", why: broken };
			try {
				return await fn(args);
			} catch (e) {
				return {
					ok: false,
					verb,
					failed: e instanceof Error ? e.message : String(e),
				};
			}
		},

		async summary() {
			const all = [...opened.values()];
			const shown = await windows().then(
				(ws) => new Set(ws.map((w) => w.hwnd)),
				() => null,
			);
			return {
				windowsLeftOpen: shown ? all.filter((w) => shown.has(w.hwnd)) : all,
				screenshot: lastScreenshot,
				repeatStopped: store.stopped,
				refusedHelper,
			};
		},
	};
}

/** @param {string} id */
const isPlainId = (id) =>
	![...id].some((c) => c === '"' || (c.codePointAt(0) ?? 0) < 0x20);

/** @param {unknown} timeoutMs */
const waitLimit = (timeoutMs) =>
	Math.min(
		typeof timeoutMs === "number" && timeoutMs > 0
			? timeoutMs
			: WAIT_DEFAULT_MS,
		WAIT_CEILING_MS,
	);

/**
 * @param {Window[]} all
 * @param {{process: string} | {appId: string}} want
 * @param {Set<number> | null} before
 */
function matchWindow(all, want, before) {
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

/**
 * @param {unknown} given
 * @param {number} fallback
 * @param {number} ceiling
 */
const bounded = (given, fallback, ceiling) =>
	typeof given === "number" && Number.isInteger(given) && given > 0
		? Math.min(given, ceiling)
		: fallback;

module.exports = { CHILD_VERBS, DIRECT_VERBS, createHelper };
