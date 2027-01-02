const { inlineOrFenced } = require("./md-fence.mts");
const {
	carriesVar,
	isBareSpan,
	literal,
	literalPlaces,
	scanSentinels,
	typedWord,
} = require("./shell-words.js");
const {
	BASH_SPACE,
	asWritten,
	backgroundPlaces,
	behindUnknownHead,
	chainAt,
	commandFallback,
	isBareRedirect,
	isRedirectOpener,
	isStuckRedirectOpener,
	joinPlaces,
	operatorAfter,
	parseCommand,
	placeSegments,
	reemit,
	typedPlaces,
	walkCommands,
	wordBeforeRedirect,
} = require("./shell-parse.js");
const {
	afterSlash,
	suiteLaunchKind,
	buildLiveReads,
	buildRunLaunchPorts,
	buildCallsWrapperScript,
	isNamedPytestRun,
	pytestRunWords,
	isTimedSnapshot,
} = require("./suite-launch.js");
const { fallbackDeny } = require("./guard-verdict.js");
const { entryAt, lastEntry } = require("./list-entry.mts");
const { launchTestFileCount } = require("./suite-bounded.js");
const { shellQuote } = require("./sh-quote.mts");
const { noop } = require("./noop.js");
const { perCommand } = require("./per-command.mts");
const { endRun } = require("./trim-run.mts");
const {
	MOVED_RUN_WAIT,
	PARENT_WAIT,
	SNAPSHOT_RUN_TIMEOUT_MS,
	buildForegroundClause,
	SUBAGENT_WAIT,
	WAIT_SLOT,
	withWait,
} = require("./wait-text.js");

/**
 * @typedef {object} BackgroundPorts
 * @property {() => string[]} runners
 * @property {(file: string) => import("./file-read.js").FileRead<string>} readAt
 * @property {(words: readonly string[], cwd: string) => boolean} isLiveRead
 * @typedef {import("./core-contract.js").CoreContext & BackgroundPorts} Ctx
 * @typedef {import("./shell-parse.js").TextEdit} TextEdit
 * @typedef {import("./shell-parse.js").CommandRun} Run
 */

const DISOWN_PREFIX = ["builtin", "command"];

const LINE_BLANKS = " \t";

/** @param {string} text @param {number} at */
function pastBlanks(text, at) {
	let end = at;
	while (true) {
		if (text.startsWith("\\\n", end)) end += 2;
		else if (end < text.length && LINE_BLANKS.includes(text.charAt(end))) end++;
		else return end;
	}
}

/** @param {string} text @param {number} at */
function beforeBlanks(text, at) {
	let start = at;
	while (start > 0 && LINE_BLANKS.includes(text.charAt(start - 1))) start--;
	return start;
}

/**
 * @param {string} text
 * @param {{ from: number, to: number }} amp
 * @param {TextEdit[]} drops
 * @returns {TextEdit}
 */
function foregroundAmp(text, amp, drops) {
	let at = pastBlanks(text, amp.to);
	for (const drop of [...drops].sort((x, y) => x.from - y.from))
		if (drop.from >= amp.to && drop.from <= at) at = pastBlanks(text, drop.to);
	if (at < text.length && !";\n)`".includes(text.charAt(at)))
		return { from: amp.from, to: amp.to, put: ";" };
	const past = pastBlanks(text, amp.to);
	const tail =
		past >= text.length ||
		text.charAt(past) === "\n" ||
		drops.some((d) => d.from === past);
	return {
		from: beforeBlanks(text, amp.from),
		to: tail ? past : amp.to,
		put: "",
	};
}

/**
 * @param {number[]} typed
 * @param {string} text
 * @returns {TextEdit}
 */
function dropWord(typed, text) {
	const { from, last } = typedEnds(typed);
	return { from, to: pastBlanks(text, last + 1), put: "" };
}

/** @param {number[]} typed */
function typedEnds(typed) {
	return {
		from: entryAt(typed, 0, "typed character"),
		last: lastEntry(typed, "typed character"),
	};
}

/** @param {string} quote @param {string} body @param {string} untimed */
function isQuoteFit(quote, body, untimed) {
	const live = quote === "'" ? "'" : '"\\$`';
	const had = [...body].filter((c) => live.includes(c));
	let at = 0;
	for (const c of untimed)
		if (live.includes(c)) {
			at = had.indexOf(c, at) + 1;
			if (at === 0) return false;
		}
	return true;
}

/**
 * @param {string} seg
 * @param {[string[], string[]][]} swaps
 */
function swapWords(seg, swaps) {
	const segWords = (seg.split("\n")[0] ?? "").split(/[ \t]+/).filter(Boolean);
	/** @type {string[] | null} */
	let kept = segWords;
	for (const [drop, put] of swaps) kept = kept && swap(kept, drop, put);
	if (kept === null) return null;
	const lead = /^[ \t\n\v\f\r]*/.exec(seg)?.[0] ?? "";
	const trail = endRun(seg, BASH_SPACE);
	return lead + kept.join(" ") + trail;
}

/** @param {string[]} words @param {string[]} drop @param {string[]} put */
function swap(words, drop, put) {
	for (let at = 0; at < words.length; at++) {
		const matched = matchDrop(words, at, drop);
		if (matched)
			return [
				...words.slice(0, at),
				...put,
				...matched.kept,
				...words.slice(matched.end),
			];
	}
	return null;
}

/**
 * workflow-core#7216
 * @param {string[]} words @param {number} at @param {string[]} drop
 * @returns {{ kept: string[], end: number } | null}
 */
function matchDrop(words, at, drop) {
	/** @type {string[]} */
	const kept = [];
	let i = at;
	/** @param {string} redirect @returns {number} */
	const keep = (redirect) => {
		kept.push(redirect);
		const target = isBareRedirect(redirect) ? words[i] : undefined;
		if (target === undefined) return 0;
		kept.push(target);
		return 1;
	};
	for (const [j, w] of drop.entries()) {
		for (let word = words[i]; j > 0 && word !== undefined; word = words[i]) {
			if (!isRedirectOpener(word) || word === w) break;
			i++;
			i += keep(word);
		}
		const word = words[i];
		if (word === undefined) return null;
		i++;
		if (word === w) continue;
		const rest = word.slice(w.length);
		if (!word.startsWith(w) || /^\d+$/.test(w) || !isStuckRedirectOpener(rest))
			return null;
		i += keep(rest);
	}
	return { kept, end: i };
}

/** @param {boolean} snapshot */
const fixOpener = (snapshot) =>
	`Run instead${buildForegroundClause(snapshot ? SNAPSHOT_RUN_TIMEOUT_MS : 600_000)}: `;

const DETACHED_TEXT = `This suite is DETACHED INSIDE THE SHELL — \`&\`, \`nohup\`, \`setsid\` or \`disown\` — so the call registers no job for the run and nothing will ever tell you it ended. \`run_in_background\` with a detachment does not help: the job is then the wrapper shell, which exits at once. An overrun is moved to the background and notifies: then ${WAIT_SLOT} A \`--full=<cause>\` run may overrun, so wrap it in \`scripts/bg-run.sh run <name>\` in the same call: a \`killed\` notification often lies, so before relaunching read \`scripts/bg-run.sh check <name>\`, which tells KILLED from DONE. If guard-suite-concurrency refuses the re-issue, no job exists: take its corrected command rather than reporting \`waiting:\`. Genuinely need the detachment? Prefix the command with \`WFC_SUITE_DETACH=1\`.`;

const PARENT_OVERRUN = `wait. ${PARENT_WAIT}`;

const PARENT_SNAPSHOT_OVERRUN = `keep working on independent work; with none left, end the turn with NO tool call, or in a background job hold it on ${MOVED_RUN_WAIT}.`;

const TIMED_TEXT = `This suite is WRAPPED IN A SHELL \`timeout\`, which kills it with no result and no pass/fail marker when the clock runs out — and the clock counts time spent waiting in the \`--queue\` too. The Bash tool's own timeout does not kill it: an overrun is moved to the background and notifies, and you ${WAIT_SLOT} If guard-suite-concurrency refuses the re-issue, take its corrected command. A run naming its own test files is not refused. Genuinely need the shell timeout? Prefix the command with \`WFC_SUITE_TIMEOUT=1\`.`;

/**
 * workflow-core#6827
 * @param {Judged} cmd
 * @param {number[]} indices
 * @param {string[]} spans
 * @returns {string[] | null}
 */
function typedSpelling(cmd, indices, spans) {
	const cover = typedCover(cmd, indices, spans);
	return cover.every((c) => c.quotedRest.length === 0)
		? cover.map((c) => c.spelling)
		: null;
}

/**
 * workflow-core#6827
 * @param {Judged} cmd
 * @param {number[]} indices
 * @param {string[]} spans
 * @returns {TypedCover[]}
 */
function typedCover(cmd, indices, spans) {
	return [...new Set(indices.map((i) => typedWordAt(cmd, i)))].map((source) => {
		const fields = cmd.typed.flatMap((t, i) => (t === source ? [i] : []));
		const quotedRest = fields
			.filter((i) => !indices.includes(i))
			.map((i) => shellQuote(literal(wordAt(cmd, i), spans).text));
		return {
			start: source.start,
			spelling: spellingOf(cmd, source, fields),
			quotedRest,
		};
	});
}

/**
 * @param {Judged} cmd @param {import("./shell-parse.js").TypedWord} source
 * @param {number[]} fields
 */
function spellingOf(cmd, source, fields) {
	const [only, extra] = fields;
	const own =
		only === undefined || extra !== undefined ? null : wordAt(cmd, only);
	const spelt = wordBeforeRedirect(source.text);
	return own !== null && spelt.startsWith(own) ? own : spelt;
}

/**
 * workflow-core#7043
 * @param {Judged} cmd
 * @param {number[][]} wrappers
 * @returns {number[][]}
 */
function sharedWordGroups(cmd, wrappers) {
	/** @type {number[][]} */
	let groups = [];
	for (const took of wrappers) {
		const sources = new Set(took.map((i) => typedWordAt(cmd, i)));
		/** @param {number[]} g */
		const shares = (g) => g.some((i) => sources.has(typedWordAt(cmd, i)));
		const merged = new Set([took, ...groups.filter(shares)].flat());
		groups = [
			...groups.filter((g) => !shares(g)),
			[...merged].sort((a, b) => a - b),
		];
	}
	return groups.sort(
		(a, b) =>
			entryAt(a, 0, "word of a wrapper group") -
			entryAt(b, 0, "word of a wrapper group"),
	);
}

/** @param {Walked} cmd @param {number} at */
const wordAt = (cmd, at) => entryAt(cmd.words, at, "field");

/** @param {Judged} cmd @param {number} at */
const typedWordAt = (cmd, at) => entryAt(cmd.typed, at, "typed word");

/**
 * @typedef {object} Walked
 * @property {string} segment
 * @property {number} segIdx
 * @property {string[]} words
 * @property {import("./shell-parse.js").TypedWord[]} typed
 * @property {string[]} leading
 * @property {() => [Run, ...Run[]]} runs
 * @property {import("./shell-parse.js").FallbackPath | null} fallback
 * @property {import("./shell-parse.js").ScriptNest | null} nest
 * @typedef {Walked & { chain: Chain, textAt: number[] | null }} Judged
 * @typedef {import("./shell-parse.js").Chain} Chain
 * @typedef {{ chain: Chain, to: string, segIdx: number }} Timed
 * @typedef {{ run: Run, wordIndices: number[] }} ScriptRun
 * @typedef {{ start: number, spelling: string, quotedRest: string[] }} TypedCover
 * @typedef {object} ScriptRead
 * @property {Run} run
 * @property {string[]} words
 * @property {number[]} wordIndices
 * @property {ReturnType<typeof literal>[]} literals
 * @property {string} body
 * @property {import("./shell-parse.js").Parsed} parsedBody
 * @property {Found} inner
 * @typedef {import("./shell-parse.js").NestedScript} NestedScript
 * @typedef {object} Found
 * @property {boolean} foundSuite
 * @property {boolean} escaped
 * @property {boolean} snapshot
 * @property {Timed[]} timed
 * @property {{ detached: boolean, edits: TextEdit[] }} detach
 * @typedef {object} Frame
 * @property {(cmd: Walked) => void} observe
 * @property {(cmd: Walked) => boolean} reachesLaunch
 * @property {() => Found} found
 */

/** @type {Found} */
const NOTHING_FOUND = {
	foundSuite: false,
	escaped: false,
	snapshot: true,
	timed: [],
	detach: { detached: false, edits: [] },
};

/**
 * workflow-core#7754
 * @param {import("./shell-parse.js").Parsed} parsed
 * @param {Ctx} ctx
 * @param {import("./suite-launch.js").RunLaunchPorts} portsOf
 */
function findLaunches(parsed, ctx, portsOf) {
	/** @type {Map<import("./shell-parse.js").Parsed, Frame>} */
	const frames = new Map();
	/** @type {Map<Walked, NestedScript[]>} */
	const opened = new Map();
	/** @param {Walked} cmd */
	const openedBy = (cmd) => opened.get(cmd) ?? [];
	const wrapperCheckFor = buildCallsWrapperScript(ctx);
	/** @param {import("./shell-parse.js").Parsed} at @returns {Frame} */
	const frameAt = (at) => {
		const known = frames.get(at);
		if (known) return known;
		const frame = buildFrame(at, ctx, {
			portsOf,
			wrapperCheckFor,
			openedBy,
			frameAt,
		});
		frames.set(at, frame);
		return frame;
	};
	/** @param {Walked} cmd */
	const frameOf = (cmd) => frameAt(cmd.nest?.script.parsed ?? parsed);
	const fell = walkCommands(parsed, noop, {
		...ctx,
		judged: (cmd) => frameOf(cmd).reachesLaunch(cmd),
		observe: (cmd) => {
			if (cmd.nest !== null) noteOpened(opened, cmd.nest.script);
			frameOf(cmd).observe(cmd);
		},
		descend: { literalOnly: true },
	});
	return { fell, ...(frames.get(parsed)?.found() ?? NOTHING_FOUND) };
}

/**
 * @param {Map<Walked, NestedScript[]>} opened
 * @param {NestedScript} script
 */
function noteOpened(opened, script) {
	const scripts = opened.get(script.by) ?? [];
	opened.set(script.by, scripts);
	if (!scripts.some((known) => known.parsed === script.parsed))
		scripts.push(script);
}

/**
 * @param {import("./shell-parse.js").Parsed} parsed
 * @param {Ctx} ctx
 * @param {{ portsOf: import("./suite-launch.js").RunLaunchPorts,
 *   wrapperCheckFor: ReturnType<typeof buildCallsWrapperScript>,
 *   openedBy: (cmd: Walked) => NestedScript[],
 *   frameAt: (parsed: import("./shell-parse.js").Parsed) => Frame }} with
 * @returns {Frame}
 */
function buildFrame(
	parsed,
	ctx,
	{ portsOf, wrapperCheckFor, openedBy, frameAt },
) {
	const text = parsed.subject;
	const { spans, chains } = parsed;
	const places = typedPlaces(parsed);
	/** @param {string} w */
	const typed = (w) => typedWord(w, spans);
	let foundSuite = false;
	let escaped = false;
	let snapshot = true;
	const { noteExports, readsFor } = buildLiveReads(ctx, spans);
	let detached = false;
	/** @type {Walked[]} */
	const observed = [];
	/** @type {WeakMap<Walked, { cmd: Walked, offset: number }>} */
	const origins = new WeakMap();
	/** @param {Walked} cmd */
	const originOf = (cmd) => origins.get(cmd) ?? { cmd, offset: 0 };
	/** @type {Found | null} */
	let result = null;
	/** @type {Timed[]} */
	const timed = [];
	/** @type {Set<number>} */
	const typedSegments = new Set();
	/** @type {TextEdit[]} */
	const drops = [];
	/** @type {TextEdit[]} */
	const disowns = [];
	/** @type {Map<number, { from: number, to: number }>} */
	const amps = new Map();
	/**
	 * @param {Judged} cmd
	 * @param {number} at
	 */
	const typedAt = (cmd, at) => {
		const [word] = typedSpelling(cmd, [at], spans) ?? [];
		return word === undefined
			? null
			: placed(cmd, typedWordAt(cmd, at).start, word);
	};
	/** @param {Judged} cmd @param {number[]} indices */
	const scriptEnds = (cmd, indices) => {
		const [firstAt] = indices;
		const lastAt = indices.at(-1);
		return {
			first: firstAt === undefined ? undefined : typedAt(cmd, firstAt)?.[0],
			last: lastAt === undefined ? undefined : typedAt(cmd, lastAt)?.at(-1),
		};
	};
	/**
	 * @param {Judged} cmd
	 * @param {number} start
	 * @param {string} word
	 */
	const placed = (cmd, start, word) => {
		if (!cmd.textAt) return null;
		const from = asWritten(cmd.segment.slice(0, start), spans).length;
		const length = asWritten(word, spans).length;
		const found = cmd.textAt.slice(from, from + length);
		return found.length === length ? found : null;
	};
	/**
	 * @param {Judged} cmd
	 * @param {{ run: Run }[]} launches
	 */
	const noteDetachers = (cmd, launches) => {
		const head = entryAt(cmd.chain.members, 0, "command segment");
		for (const amp of backgroundPlaces(parsed, head)) {
			amps.set(amp.from, amp);
			detached = true;
		}
		const detachers = launches.flatMap(({ run }) =>
			sharedWordGroups(
				cmd,
				run.typedWrappers.filter((took) =>
					isDetacherWord(wrapperHead(cmd, took), DETACHERS),
				),
			),
		);
		if (detachers.length > 0) detached = true;
		for (const took of detachers) {
			const edits = typedCover(cmd, took, spans).map((c) => coverEdit(cmd, c));
			if (edits.every((e) => e !== null)) drops.push(...edits);
			else
				ctx.log(
					`suite-background: the detacher \`${wrapperHead(cmd, took)}\` sits where the re-issue cannot place it — it is re-issued as typed`,
				);
		}
	};
	/**
	 * workflow-core#6827
	 * @param {Judged} cmd
	 * @param {TypedCover} cover
	 * @returns {TextEdit | null}
	 */
	const coverEdit = (cmd, cover) => {
		const at = placed(cmd, cover.start, cover.spelling);
		if (!at) return null;
		if (cover.quotedRest.length === 0) return dropWord(at, text);
		const { from, last } = typedEnds(at);
		const stuck = isStuckRedirectOpener(text.slice(last + 1)) ? " " : "";
		return { from, to: last + 1, put: cover.quotedRest.join(" ") + stuck };
	};
	/** @param {Judged} cmd @param {number} segIdx */
	const noteDisown = (cmd, segIdx) => {
		const head = cmd.words.findIndex((w) => !DISOWN_PREFIX.includes(w));
		if (!isDetacherWord(cmd.words[head], ["disown"])) return;
		const first = typedAt(cmd, 0)?.[0];
		const after = operatorAfter(text, places[segIdx]);
		if (first === undefined || !after) return;
		const edit =
			after.op === "" || "\n)`".includes(after.op)
				? { from: beforeBlanks(text, first), to: after.from, put: "" }
				: { from: first, to: pastBlanks(text, after.to), put: "" };
		const opened = /[({]\s*$/.test(text.slice(0, edit.from));
		const closer = /^\s*([)}])/.exec(text.slice(edit.to))?.[1];
		if (!opened || closer === undefined) disowns.push(edit);
		else disowns.push({ ...edit, put: closer === "}" ? " :; " : " :" });
	};
	/**
	 * @param {string[]} leading
	 * @param {Run} run
	 */
	const noteLaunch = (leading, run) => {
		const { words } = run;
		const launch = suiteLaunchKind(words.map(typed), portsOf(run));
		if (!launch) return null;
		if (carriesVar("WFC_SUITE_DETACH", leading, run, spans)) escaped = true;
		const isSnapshot = isTimedSnapshot({
			launch,
			words: words.map(typed),
			isLive: readsFor(run, leading),
			callsWrapper: wrapperCheckFor(run),
			leading,
			run,
			spans,
		});
		if (!isSnapshot) snapshot = false;
		foundSuite = true;
		return launch;
	};
	/**
	 * @param {Judged} cmd
	 * @param {Run} run
	 * @param {import("./suite-launch.js").Launch} launch
	 */
	const typedTimeouts = (cmd, run, launch) => {
		if (!isTypedTimed(cmd, run, launch)) return [];
		return sharedWordGroups(cmd, unescapedTimeoutWrappers(cmd, run)).map(
			(group) => {
				const cover = typedCover(cmd, group, spans);
				return /** @type {[string[], string[]]} */ ([
					cover.map((c) => c.spelling),
					cover.flatMap((c) => c.quotedRest),
				]);
			},
		);
	};
	/** @param {Walked} cmd @param {number[]} took */
	const wrapperHead = (cmd, took) =>
		wordAt(cmd, entryAt(took, 0, "word of a typed wrapper"));
	/** @param {string} w */
	const isTimeoutWord = (w) => afterSlash(literal(w, spans).text) === "timeout";
	/** @param {string | undefined} word @param {string[]} names */
	const isDetacherWord = (word, names) =>
		word !== undefined && names.includes(afterSlash(literal(word, spans).text));
	/**
	 * @param {Walked} cmd
	 * @param {ScriptRun} script
	 * @returns {ScriptRead | null}
	 */
	const openedScriptBody = (cmd, { run, wordIndices }) => {
		const origin = originOf(cmd);
		const key = wordIndices.map((i) => i + origin.offset).join(" ");
		const nested = openedBy(origin.cmd).find((s) => s.words?.join(" ") === key);
		if (!nested) return null;
		const words = wordIndices.flatMap((i) => cmd.words.slice(i, i + 1));
		const literals = words.map((w) => literal(w, spans));
		const body = literals.map((l) => l.text).join(" ");
		const parsedBody = nested.parsed;
		const inner = frameAt(parsedBody).found();
		return { run, words, wordIndices, literals, body, parsedBody, inner };
	};
	/**
	 * @param {Walked} cmd
	 * @param {Run[]} runs
	 * @returns {ScriptRead[]}
	 */
	const scriptsReachingLaunch = (cmd, runs) =>
		distinctScripts(runs)
			.flatMap((script) => openedScriptBody(cmd, script) ?? [])
			.filter(({ inner }) => inner.foundSuite);
	/**
	 * @param {Judged} cmd
	 * @param {ScriptRead} script
	 */
	const noteScriptDetach = (
		cmd,
		{ wordIndices, words, literals, body, inner },
	) => {
		if (inner.escaped || !inner.detach.detached) return;
		detached = true;
		const bodyAt = scriptCharsAt(
			wordIndices.map((at) => typedAt(cmd, at)),
			words.map((w) => literalPlaces(w, spans).places),
		);
		const mapped = bodyAt && carryEdits(inner.detach.edits, bodyAt);
		if (mapped) {
			for (const drop of mapped) drops.push(drop);
			return;
		}
		const fixed = reemit(body, inner.detach.edits);
		const { first, last } = scriptEnds(cmd, wordIndices);
		if (
			fixed !== null &&
			first !== undefined &&
			last !== undefined &&
			literals.every((l) => l.known)
		) {
			drops.push({ from: first, to: last + 1, put: shellQuote(fixed) });
			return;
		}
		ctx.log(
			"the detached script carries an expansion the re-issue cannot re-quote — it is re-issued as typed",
		);
	};
	/**
	 * @param {Judged} cmd
	 * @param {ScriptRead} script
	 * @returns {string[] | null}
	 */
	const buildScriptFix = (
		cmd,
		{ run, words, literals, body, parsedBody, inner },
	) => {
		if (carriesVar("WFC_SUITE_TIMEOUT", cmd.leading, run, spans)) return null;
		if (inner.timed.length === 0) return null;
		const untimed = applyTimed(
			{ text: body, parsed: parsedBody },
			inner.timed,
			ctx,
		);
		const inPlace = respanFix(words, spans, body, untimed);
		if (inPlace) return [inPlace];
		if (literals.every((l) => l.known)) return [shellQuote(untimed)];
		ctx.log(
			"the timed script carries an expansion the re-issue cannot re-quote — its launch is left unjudged",
		);
		return null;
	};
	/**
	 * @param {Judged} cmd
	 * @param {[string[], string[]][]} swaps
	 */
	const noteTimed = (cmd, swaps) => {
		const swapped = swapWords(cmd.segment, swaps);
		if (swapped === null)
			ctx.log(
				"swapWords could not place the words — the deny re-issues them as typed",
			);
		timed.push({
			chain: cmd.chain,
			to: asWritten(swapped ?? cmd.segment, spans),
			segIdx: cmd.segIdx,
		});
	};
	/**
	 * @param {Judged} cmd
	 * @param {ScriptRead} script
	 */
	const noteScript = (cmd, script) => {
		const { inner } = script;
		foundSuite ||= inner.foundSuite;
		snapshot &&= inner.snapshot;
		noteScriptDetach(cmd, script);
	};
	/**
	 * @param {Judged} cmd
	 * @param {{ run: Run }[]} launches
	 * @param {ScriptRead[]} scriptRuns
	 */
	const noteLaunchDetachers = (cmd, launches, scriptRuns) => {
		const runs = launches.map(({ run }) => run);
		const reaching = [
			...launches,
			...scriptRuns.filter(({ run }) => !runs.includes(run)),
		];
		if (reaching.length > 0) noteDetachers(cmd, reaching);
	};
	/** @param {Judged} cmd */
	const judge = (cmd) => {
		const runs = cmd.runs();
		const [first, ...later] = runs;
		const behind = afterSubstitution(cmd, first);
		/** @type {{ run: Run, launch: import("./suite-launch.js").Launch }[]} */
		const launches = [];
		for (const run of first.words.length === 0 ? later : runs) {
			const launch = noteLaunch(cmd.leading, run);
			if (launch) launches.push({ run, launch });
		}
		const scriptRuns = scriptsReachingLaunch(cmd, runs);
		noteLaunchDetachers(cmd, launches, scriptRuns);
		for (const script of scriptRuns) noteScript(cmd, script);
		noteTimedFix(cmd, first, behind, timedSwaps(cmd, launches, scriptRuns));
		if (behind !== null) judge(behind);
	};
	/**
	 * workflow-core#7342
	 * @param {Judged} cmd
	 * @param {Run} first
	 * @param {Judged | null} behind
	 * @param {[string[], string[]][]} swaps
	 */
	const noteTimedFix = (cmd, first, behind, swaps) => {
		if (typedSegments.has(cmd.segIdx)) return;
		const asTyped =
			behind !== null &&
			(swaps.length > 0
				? hasTypedTimeout(cmd, first)
				: isTimedUnknownLaunch(cmd, first, behind.words));
		if (asTyped) reissueAsTyped(cmd, first);
		else if (swaps.length > 0) noteTimed(cmd, swaps);
	};
	/**
	 * @param {Judged} cmd
	 * @param {{ run: Run, launch: import("./suite-launch.js").Launch }[]} launches
	 * @param {ScriptRead[]} scriptRuns
	 * @returns {[string[], string[]][]}
	 */
	const timedSwaps = (cmd, launches, scriptRuns) => {
		const [timeouts = []] = launches
			.map(({ run, launch }) => typedTimeouts(cmd, run, launch))
			.filter((t) => t.length > 0);
		return [
			...timeouts,
			...scriptRuns.flatMap((script) => {
				const put = buildScriptFix(cmd, script);
				const drop =
					typedSpelling(cmd, script.wordIndices, spans) ?? script.words;
				return put ? [/** @type {[string[], string[]]} */ ([drop, put])] : [];
			}),
		];
	};
	/**
	 * @param {Judged} cmd
	 * @param {Run} first
	 */
	const reissueAsTyped = (cmd, first) => {
		typedSegments.add(cmd.segIdx);
		ctx.log(
			"a shell timeout wraps an expansion standing as the command word, so the launch's words are not known — the deny re-issues the command as typed",
		);
		foundSuite = true;
		snapshot = false;
		noteDetachers(cmd, [{ run: first }]);
		for (let i = timed.length - 1; i >= 0; i--)
			if (timed[i]?.segIdx === cmd.segIdx) timed.splice(i, 1);
		timed.push({
			chain: cmd.chain,
			to: asWritten(cmd.segment, spans),
			segIdx: cmd.segIdx,
		});
	};
	/**
	 * workflow-core#7303
	 * @template {Walked} C
	 * @param {C} cmd
	 * @param {Run} first
	 * @returns {C | null}
	 */
	const afterSubstitution = (cmd, first) => {
		const found = behindUnknownHead({ words: cmd.words, spans }, first);
		if (found === null) return null;
		const { runs, offset } = found;
		const origin = originOf(cmd);
		const behind = {
			...cmd,
			words: cmd.words.slice(offset),
			typed: cmd.typed.slice(offset),
			runs: () => runs,
		};
		origins.set(behind, { cmd: origin.cmd, offset: origin.offset + offset });
		return behind;
	};
	/**
	 * workflow-core#7303
	 * @param {Walked} cmd
	 * @returns {boolean}
	 */
	const reachesLaunch = (cmd) => {
		const runs = cmd.runs();
		if (
			runs.some((run) => {
				const launch = suiteLaunchKind(run.words.map(typed), portsOf(run));
				return (
					launch !== null &&
					(!isFedOnStdin(run) || isFramedByTypedCommand(cmd, run, launch))
				);
			})
		)
			return true;
		if (scriptsReachingLaunch(cmd, runs).length > 0) return true;
		const [first] = runs;
		const behind = afterSubstitution(cmd, first);
		if (behind === null) return false;
		return (
			isTimedUnknownLaunch(cmd, first, behind.words) || reachesLaunch(behind)
		);
	};
	/**
	 * workflow-core#7310
	 * @param {Walked} cmd
	 * @param {Run} run
	 * @param {import("./suite-launch.js").Launch} launch
	 */
	const isFramedByTypedCommand = (cmd, run, launch) => {
		const inherited = cmd.nest?.script.by.fallback ?? null;
		if (commandFallback(parsed, cmd.segIdx, inherited) !== null) return true;
		const detaches =
			backgroundPlaces(parsed, chainAt(parsed, cmd.segIdx).from).length > 0 ||
			run.typedWrappers.some((took) =>
				isDetacherWord(wrapperHead(cmd, took), DETACHERS),
			);
		return (
			(detaches && !carriesVar("WFC_SUITE_DETACH", cmd.leading, run, spans)) ||
			isTypedTimed(cmd, run, launch)
		);
	};
	/**
	 * @param {Walked} cmd
	 * @param {Run} run
	 * @param {import("./suite-launch.js").Launch} launch
	 */
	const isTypedTimed = (cmd, run, launch) =>
		isUnbounded(launch, run.words, spans) && hasTypedTimeout(cmd, run);
	/**
	 * @param {Walked} cmd
	 * @param {Run} run
	 */
	const hasTypedTimeout = (cmd, run) =>
		unescapedTimeoutWrappers(cmd, run).length > 0;
	/**
	 * @param {Walked} cmd
	 * @param {Run} run
	 */
	const unescapedTimeoutWrappers = (cmd, run) =>
		carriesVar("WFC_SUITE_TIMEOUT", cmd.leading, run, spans)
			? []
			: run.typedWrappers.filter((took) =>
					isTimeoutWord(wrapperHead(cmd, took)),
				);
	/**
	 * @param {Walked} cmd
	 * @param {Run} first
	 * @param {string[]} rest
	 */
	const isTimedUnknownLaunch = (cmd, first, rest) =>
		hasTypedTimeout(cmd, first) &&
		[[], ["npm"], ["node"]].some((head) => {
			const words = [...head, ...rest];
			const launch = suiteLaunchKind(words.map(typed), portsOf(first));
			return launch !== null && isUnbounded(launch, words, spans);
		});
	const framed = perCommand((/** @type {Walked} */ walked) => {
		const chain = chainAt(parsed, walked.segIdx);
		const judged = {
			...walked,
			chain,
			textAt: joinPlaces(places, chain, text)?.textAt ?? null,
		};
		origins.set(judged, originOf(walked));
		return judged;
	});
	/** @returns {Found} */
	const findAll = () => {
		for (const walked of observed) {
			noteExports(walked);
			if (!chains.has(walked.segIdx)) noteDisown(framed(walked), walked.segIdx);
			if (walked.fallback === null && reachesLaunch(walked))
				judge(framed(walked));
		}
		const edits = detached
			? [
					...drops,
					...disowns,
					...[...amps.values()].map((amp) => foregroundAmp(text, amp, disowns)),
				]
			: [];
		return {
			foundSuite,
			escaped,
			snapshot,
			timed,
			detach: { detached, edits },
		};
	};
	return {
		observe: (cmd) => {
			observed.push(cmd);
		},
		reachesLaunch,
		found: () => {
			result ??= findAll();
			return result;
		},
	};
}

/**
 * @param {(number[] | null)[]} wordsAt
 * @param {(import("./shell-words.js").CharPlace | null)[][]} wordPlaces
 * @returns {(number[] | null)[] | null}
 */
function scriptCharsAt(wordsAt, wordPlaces) {
	/** @type {(number[] | null)[]} */
	const chars = [];
	for (const [j, at] of wordsAt.entries()) {
		if (at === null) return null;
		const prevEnd = wordsAt[j - 1]?.at(-1);
		if (j > 0 && prevEnd !== undefined && at[0] !== undefined)
			chars.push(
				Array.from({ length: at[0] - prevEnd - 1 }, (_, k) => prevEnd + 1 + k),
			);
		for (const place of entryAt(wordPlaces, j, "word's places"))
			chars.push(place && at.slice(place[0], place[1]));
	}
	return chars;
}

/**
 * @param {number[] | null} c
 * @returns {c is number[]}
 */
const isPlacedChar = (c) => c !== null && c.length > 0;

/**
 * @param {TextEdit[]} edits
 * @param {(number[] | null)[]} bodyAt
 * @returns {TextEdit[] | null}
 */
function carryEdits(edits, bodyAt) {
	/** @type {TextEdit[]} */
	const out = [];
	for (const { from, to, put } of edits) {
		const covered = bodyAt.slice(from, to).filter(isPlacedChar);
		if (covered.length !== to - from) return null;
		if (put !== "") {
			const last = covered.at(-1)?.at(-1);
			if (to - from !== 1 || last === undefined) return null;
			out.push({ from: last, to: last + 1, put });
			continue;
		}
		for (const run of runsOf(covered.flat())) out.push(run);
	}
	return out;
}

/**
 * @param {number[]} typed
 * @returns {TextEdit[]}
 */
function runsOf(typed) {
	/** @type {TextEdit[]} */
	const out = [];
	for (const at of typed) {
		const last = out.at(-1);
		if (last && last.to === at) last.to = at + 1;
		else out.push({ from: at, to: at + 1, put: "" });
	}
	return out;
}

const DETACHERS = ["nohup", "setsid"];

/** @param {Run} run */
const isFedOnStdin = (run) => run.launched?.wordIndices.length === 0;

/** @param {Run[]} runs @returns {ScriptRun[]} */
function distinctScripts(runs) {
	/** @type {Map<string, ScriptRun>} */
	const byWords = new Map();
	for (const run of runs) {
		if (run.launched === null) continue;
		const { wordIndices } = run.launched;
		const key = wordIndices.join(" ");
		if (!byWords.has(key)) byWords.set(key, { run, wordIndices });
	}
	return [...byWords.values()];
}

/**
 * @param {string} word
 * @param {string[]} spans
 * @returns {number | null}
 */
function soleQuotedSpanIndex(word, spans) {
	let bare = "";
	/** @type {number[]} */
	const found = [];
	const { rest } = scanSentinels(word, (lit, idx) => {
		bare += lit;
		const span = idx === null ? undefined : spans[idx];
		if (idx !== null && span !== undefined && !isBareSpan(span))
			found.push(idx);
		return { text: "", stepPast: true };
	});
	const [only, ...more] = found;
	return bare === "" && rest === "" && more.length === 0
		? (only ?? null)
		: null;
}

/**
 * @param {string[]} words
 * @param {string[]} spans
 * @param {string} body
 * @param {string} untimed
 * @returns {string | null}
 */
function respanFix(words, spans, body, untimed) {
	const [only, ...more] = words;
	if (only === undefined || more.length > 0) return null;
	const at = soleQuotedSpanIndex(only, spans);
	const span = at === null ? undefined : spans[at];
	if (span === undefined || span.slice(1) !== body) return null;
	const quote = span.charAt(0);
	return isQuoteFit(quote, body, untimed) ? quote + untimed + quote : null;
}

/**
 * @param {{ text: string, parsed: import("./shell-parse.js").Parsed }} source
 * @param {Timed[]} timed
 * @param {Pick<Ctx, "log">} ctx
 */
function applyTimed({ text, parsed }, timed, ctx) {
	const places = placeSegments(parsed, text);
	/** @type {TextEdit[]} */
	const edits = [];
	let end = text.length;
	for (const edit of timed
		.map((t) => placedEdit(text, joinPlaces(places, t.chain, text), t.to))
		.sort((x, y) => (y?.from ?? -1) - (x?.from ?? -1))) {
		if (edit === null || edit.to > end) {
			ctx.log(
				"a timed launch has no place of its own in the typed command — the deny re-issues it as typed",
			);
			continue;
		}
		edits.push(edit);
		end = edit.from;
	}
	return reemit(text, edits) ?? text;
}

/**
 * @param {{ command: string, parsed: import("./shell-parse.js").Parsed,
 *   timed: Parameters<typeof applyTimed>[1],
 *   detach: ReturnType<typeof findLaunches>["detach"] | null }} launch
 * @param {Parameters<typeof decide>[1]} ctx
 * @param {ReturnType<typeof buildRunLaunchPorts>} portsOf
 * @returns {string}
 */
function reissued({ command, parsed, timed, detach }, ctx, portsOf) {
	let fix = applyTimed({ text: command, parsed }, timed, ctx);
	if (detach) {
		const { edits } =
			timed.length === 0
				? detach
				: findLaunches(
						parseCommand(fix, ctx.vars),
						{ ...ctx, log: noop },
						portsOf,
					).detach;
		const undetached = reemit(fix, edits);
		if (undetached === null)
			ctx.log(
				"two detachment edits overlap — the deny re-issues the detachment as typed",
			);
		fix = undetached ?? fix;
	}
	if (fix.trim() !== "") return fix;
	ctx.log(
		"the re-issue came out empty — the deny re-issues the command as typed",
	);
	return command;
}

/**
 * @param {string} command
 * @param {Ctx} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	const parsed = parseCommand(command, ctx.vars);
	const portsOf = buildRunLaunchPorts(ctx, ctx.runners);
	const { fell, foundSuite, escaped, snapshot, timed, detach } = findLaunches(
		parsed,
		ctx,
		portsOf,
	);
	if (fell !== null) return fallbackDeny(ctx, fell);
	const detached = foundSuite && !escaped && detach.detached;
	if (!detached && timed.length === 0) return null;

	const fix = reissued(
		{ command, parsed, timed, detach: detached ? detach : null },
		ctx,
		portsOf,
	);
	let reason = inlineOrFenced(fixOpener(snapshot), fix);
	if (snapshot && ctx.agent)
		reason += `\nPast ${SNAPSHOT_RUN_TIMEOUT_MS / 1000} s the run moves to the background; then ${SUBAGENT_WAIT}`;
	const subagentOverrun = snapshot
		? "hold your turn on it as the line above says, never ending it."
		: SUBAGENT_WAIT;
	const parentOverrun = snapshot ? PARENT_SNAPSHOT_OVERRUN : PARENT_OVERRUN;
	const overrun = ctx.agent ? subagentOverrun : parentOverrun;
	if (detached) reason += `\n${withWait(DETACHED_TEXT, overrun)}`;
	if (timed.length > 0) reason += `\n${withWait(TIMED_TEXT, overrun)}`;
	return { deny: ctx.corePaths(reason) };
}

/**
 * @param {string} text
 * @param {import("./shell-parse.js").Place | null} place
 * @param {string} rewrite
 * @returns {TextEdit | null}
 */
function placedEdit(text, place, rewrite) {
	if (place === null) return null;
	if (place.backtick && !rewrite.endsWith("$")) return null;
	const put = place.backtick ? rewrite.slice(0, -1) : rewrite;
	const { textAt } = place;
	const typed = textAt.map((at) => text.charAt(at)).join("");
	const shorter = Math.min(typed.length, put.length);
	let head = 0;
	while (head < shorter && typed[head] === put[head]) head++;
	let tail = 0;
	while (tail < shorter - head && typed.at(-1 - tail) === put.at(-1 - tail))
		tail++;
	return {
		from: textAt[head] ?? place.to,
		to: textAt[typed.length - tail] ?? place.to,
		put: put.slice(head, put.length - tail),
	};
}

/**
 * @param {import("./suite-launch.js").Launch} launch
 * @param {string[]} words
 * @param {string[]} spans
 */
function isUnbounded(launch, words, spans) {
	/** @param {string} w */
	const read = (w) => literal(w, spans).text;
	if (launch.kind === "npm-py")
		return !isNamedPytestRun(pytestRunWords(launch, words).map(read)); // ruling:R8745-1
	if (launch.kind !== "wrapper" && launch.kind !== "npm-vitest") return false;
	return launchTestFileCount(launch, words, read) === null;
}

module.exports = { field: "command", noun: "suite launch", decide };
