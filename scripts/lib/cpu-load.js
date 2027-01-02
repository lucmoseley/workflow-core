const {
	commandHead,
	isBareRedirect,
	isMarkSegment,
	isRedirectOpener,
	operatorAfter,
	parseCommand,
	buildSegmentPlace,
	unredirectedWords,
	typedPlaces,
	unmask,
	unwrap,
	walkCommands,
	walkStart,
} = require("./shell-parse.js");
const { fallbackDeny } = require("./guard-verdict.js");
const { MEMORY_BOUND, MEMORY_MAX_BYTES } = require("./session-scope.js");
const { NO_WORSE_METHOD, largeJobCommand } = require("./large-slot.mts");
const {
	afterSlash,
	isAssignment,
	parseArithmeticCommand,
	literal,
	SHELLS,
	WRAPPERS,
} = require("./shell-words.js");
const { trimEndRun } = require("./trim-run.mts");

const ZERO = BigInt(0);
const ONE = BigInt(1);
const TWO = BigInt(2);
const HUNDRED = BigInt(100);

const SIZE_UNITS = ["B", "K", "M", "G", "T"];
const MEMORY_CAP = MEMORY_BOUND.map(([name, , value]) => {
	const shown =
		name === "MemoryMax" ? `${MEMORY_MAX_BYTES / 1024 ** 2}M` : value;
	return `-p ${name}=${shown}`;
}).join(" ");

// guess, workflow-core#5529
const MAX_DEPTH = 3;
// 55 ms for 147 KB measured, workflow-core#5529
const MAX_SCRIPT_BYTES = 262_144;

const BUSY_BODY = [
	":",
	"true",
	"false",
	"echo",
	"printf",
	"let",
	"test",
	"[",
	"[[",
	"break",
	"continue",
];

const LOOPS = ["while", "until", "for", "select"];

const SCRIPT_WRAPPERS = [...WRAPPERS]
	.filter(([, grammar]) => "command" in grammar)
	.map(([name]) => name);

const RELEVANT = [
	"yes",
	"stress",
	"stress-ng",
	"systemd-run",
	"taskset",
	"source",
	".",
	"eval",
	...SCRIPT_WRAPPERS,
	...SHELLS,
];

const CAP_WRAPPERS = ["systemd-run", "taskset"];

const SINKS = ["cat", "tee", "dd", "pv"];

const UNIT_VALUE_FLAGS = [
	"-u",
	"--unit",
	"-E",
	"--setenv",
	"-M",
	"--machine",
	"-H",
	"--host",
	"--slice",
	"--description",
	"--uid",
	"--gid",
	"--nice",
	"--working-directory",
	"--on-calendar",
	"--on-active",
	"--on-boot",
	"--on-startup",
	"--on-unit-active",
	"--on-unit-inactive",
	"--expand-environment",
	"--background",
	"--json",
	"--timer-property",
	"--path-property",
	"--socket-property",
	"--service-type",
];

const SHELL_VALUE_FLAGS = ["-o", "+o", "-O", "+O", "--rcfile", "--init-file"];

/**
 * @typedef {object} CpuLoadPorts
 * @property {() => string} coreCount
 * @property {(path: string, maxBytes: number) => string | null} readScript
 * @typedef {import("./kit-context.js").KitContext & CpuLoadPorts} CpuLoadContext
 * @typedef {object} Scan
 * @property {bigint} maxCpus
 * @property {bigint} maxQuota
 * @property {string} base
 * @property {CpuLoadContext} ctx
 * @typedef {{ capped: boolean, runFrom: number }} Cap
 * @typedef {object} Verdict
 * @property {"generator" | "capped" | "multi" | "unbounded"} kind
 * @property {string} where
 * @property {FallbackRead} [fell]
 * @typedef {{ segment: string, spans: string[],
 *   fallback: import("./shell-parse.js").FallbackPath }} FallbackRead
 * @typedef {import("./shell-parse.js").Parsed} Parsed
 * @typedef {(parsed: Parsed, segIdx: number) => Parsed[]} Opened
 */

/**
 * @param {string} word
 * @param {string[]} spans
 */
function lit(word, spans) {
	const { text, known } = literal(word, spans);
	return { text: trimEndRun(text, "\n"), known };
}

/** @param {string} digits */
function arith(digits) {
	if (digits.length > 1 && digits.startsWith("0")) {
		if (/[89]/.test(digits)) return null;
		return BigInt.asIntN(64, BigInt(`0o${digits.slice(1)}`));
	}
	return BigInt.asIntN(64, BigInt(digits));
}

/** @param {string} s */
const ifsWords = (s) => s.split(/[ \t\n]+/).filter((w) => w !== "");

/**
 * @param {string[]} words
 * @param {number} i
 * @param {string[]} spans
 * @returns {{ step: number, v: string, flag?: string } | { runFrom: number }}
 */
function unitWord(words, i, spans) {
	const w = lit(words[i] ?? "", spans).text;
	if (w === "--") return { runFrom: i + 1 };
	if (w === "-p" || w === "--property")
		return { step: 2, v: lit(words[i + 1] ?? "", spans).text };
	if (w.startsWith("-p") || w.startsWith("--property="))
		return { step: 1, v: w.replace(/^--property=/, "").replace(/^-p/, "") };
	if (UNIT_VALUE_FLAGS.includes(w)) return { step: 2, v: "" };
	if (w.startsWith("-")) return { step: 1, v: "", flag: w };
	return { runFrom: i };
}

/**
 * @param {string} v
 * @returns {bigint | null | undefined}
 */
function quotaOf(v) {
	const m = /^CPUQuota=([0-9]+)(\.([0-9]*))?%$/.exec(v);
	if (!m) return;
	const quota = arith(m[1] ?? "");
	if (quota === null || !/[1-9]/.test(m[3] ?? "")) return quota;
	return BigInt.asIntN(64, quota + ONE);
}

/** @param {string} v */
function isWithinSessionBound(v) {
	const m = /^([0-9]+(?:\.[0-9]+)?)([BKMGT]?)$/.exec(v);
	if (!m) return false;
	const scale = 1024 ** Math.max(SIZE_UNITS.indexOf(m[2] ?? ""), 0);
	return Number(m[1]) * scale <= MEMORY_MAX_BYTES;
}

/**
 * @param {string[]} words
 * @param {string[]} spans
 */
function parseUnit(words, spans) {
	/** @type {bigint | null | undefined} */
	let quota;
	let memory = false;
	let user = false;
	let asks = false;
	let runFrom = words.length;
	for (let i = 1; i < words.length; ) {
		const r = unitWord(words, i, spans);
		if ("runFrom" in r) {
			runFrom = r.runFrom;
			break;
		}
		const q = quotaOf(r.v);
		if (q !== undefined) quota = q;
		if (r.v.startsWith("MemoryMax="))
			memory = isWithinSessionBound(r.v.slice("MemoryMax=".length));
		user ||= r.flag === "--user";
		asks ||= r.flag === "--help" || r.flag === "-h" || r.flag === "--version";
		i += r.step;
	}
	return { quota, unbounded: user && !asks && !memory, runFrom };
}

/**
 * @param {string} part
 * @returns {bigint | null}
 */
function partCount(part) {
	const range = /^([0-9]+)-([0-9]+)(:([1-9][0-9]*))?$/.exec(part);
	if (!range) return /^[0-9]+$/.test(part) ? ONE : null;
	const lo = arith(range[1] ?? "");
	const hi = arith(range[2] ?? "");
	if (lo === null || hi === null || hi < lo) return null;
	const stride = arith(range[4] ?? "1") ?? ONE;
	if (stride === ZERO) return ZERO;
	const width = BigInt.asIntN(64, hi - lo);
	return width / stride + ONE;
}

/**
 * @param {string} spec
 * @param {boolean} isList
 * @returns {bigint | null}
 */
function cpuCount(spec, isList) {
	let n = ZERO;
	if (!isList) {
		const mask = spec.replace(/^0x/, "");
		if (!/^[0-9a-fA-F]{1,15}$/.test(mask)) return null;
		for (let m = BigInt(`0x${mask}`); m; m >>= ONE) n += m & ONE;
		return n;
	}
	const parts = (spec.split("\n")[0] ?? "").split(",");
	if (parts.at(-1) === "") parts.pop();
	for (const part of parts) {
		const count = partCount(part);
		if (count === null) return null;
		n = BigInt.asIntN(64, n + count);
	}
	return n;
}

/**
 * @param {string[]} words
 * @param {string[]} spans
 * @param {Scan} scan
 * @returns {Cap}
 */
function cappedTaskset(words, spans, scan) {
	let isList = false;
	for (let i = 1; i < words.length; i++) {
		const w = lit(words[i] ?? "", spans).text;
		if (w === "-p" || w === "--pid")
			return { capped: false, runFrom: words.length };
		if (w === "-c" || w === "--cpu-list") isList = true;
		else if (!w.startsWith("-")) {
			const n = cpuCount(w, isList);
			if (n === null) {
				scan.ctx.log(`taskset affinity '${w}' unreadable — taken as a cap`);
				return { capped: true, runFrom: i + 1 };
			}
			return { capped: n <= scan.maxCpus, runFrom: i + 1 };
		}
	}
	return { capped: false, runFrom: words.length };
}

/**
 * @param {Parsed} root
 * @param {CpuLoadContext} ctx
 * @returns {Opened}
 */
function buildOpened(root, ctx) {
	/** @type {Map<Parsed, Map<number, Parsed[]>> | null} */
	let opened = null;
	return (parsed, segIdx) => {
		opened ??= walkOpened(root, ctx);
		return opened.get(parsed)?.get(segIdx) ?? [];
	};
}

/**
 * @param {Parsed} root
 * @param {CpuLoadContext} ctx
 */
function walkOpened(root, ctx) {
	/** @type {Map<Parsed, Map<number, Parsed[]>>} */
	const opened = new Map();
	walkCommands(
		root,
		({ nest }) => {
			if (nest === null) return;
			const { parsed, by } = nest.script;
			const at = by.nest?.script.parsed ?? root;
			const bySegment = opened.get(at) ?? new Map();
			opened.set(at, bySegment);
			const scripts = bySegment.get(by.segIdx) ?? [];
			bySegment.set(by.segIdx, scripts);
			if (!scripts.includes(parsed)) scripts.push(parsed);
		},
		{ ...ctx, judged: null, descend: {} },
	);
	return opened;
}

/**
 * @param {string} text
 * @param {number} depth
 * @param {string} where
 * @param {Scan} scan
 */
function scanText(text, depth, where, scan) {
	if (depth >= MAX_DEPTH) return null;
	const parsed = parseCommand(text, scan.ctx.vars);
	return scanSubject(parsed, depth, where, {
		scan,
		opened: buildOpened(parsed, scan.ctx),
	});
}

/**
 * @param {At} at
 * @param {Scan} scan
 * @returns {Verdict | null}
 */
function scanOpened(at, scan) {
	if (at.depth + 1 >= MAX_DEPTH) return null;
	for (const parsed of at.scripts()) {
		const verdict = scanSubject(parsed, at.depth + 1, at.where, {
			scan,
			opened: at.opened,
		});
		if (verdict) return verdict;
	}
	return null;
}

/**
 * @param {string} word
 * @param {string[]} spans
 * @param {number} depth
 * @param {Scan} scan
 */
function scanScript(word, spans, depth, scan) {
	const { text: shown, known } = lit(word, spans);
	if (!known) return null;
	const path = shown.startsWith("/") ? shown : `${scan.base}/${shown}`;
	const text = scan.ctx.readScript(path, MAX_SCRIPT_BYTES);
	if (text === null) return null;
	return scanText(
		trimEndRun(text.replaceAll("\0", ""), "\n"),
		depth,
		shown,
		scan,
	);
}

/** @param {string} where @returns {Verdict} */
const buildGenerator = (where) => ({ kind: "generator", where });

/**
 * @typedef {{ sep: string, next: string, depth: number, where: string,
 *   scripts: () => Parsed[], opened: Opened }} At
 * @typedef {(at: At, words: string[], spans: string[], scan: Scan) =>
 *   Verdict | null} Judge
 */

/**
 * @param {Cap} cap
 * @param {(runFrom: number) => Verdict | null} judgeRest
 * @returns {Verdict | null}
 */
function underCap({ capped, runFrom }, judgeRest) {
	const inner = judgeRest(runFrom);
	if (!capped || !inner || inner.kind === "unbounded") return inner;
	return { ...inner, kind: "capped" };
}

/** @type {Judge} */
const judgeUnit = (at, words, spans, scan) => {
	const { quota, unbounded, runFrom } = parseUnit(words, spans);
	const capped = typeof quota === "bigint" && quota <= scan.maxQuota;
	const inner = underCap({ capped, runFrom }, (from) =>
		judge(at, words.slice(from), spans, scan),
	);
	if (!unbounded || (inner !== null && inner.kind !== "capped")) return inner;
	return { kind: "unbounded", where: at.where };
};

/** @type {Judge} */
const judgeTaskset = (at, words, spans, scan) =>
	underCap(cappedTaskset(words, spans, scan), (from) =>
		judge(at, words.slice(from), spans, scan),
	);

/** @type {Judge} */
function judgeYes(at, words) {
	if (at.sep !== "|" && at.sep !== "|&") return buildGenerator(at.where);
	if (words.slice(1).some((w) => /^(1?>|&>)/.test(w)))
		return buildGenerator(at.where);
	return SINKS.includes(at.next) ? buildGenerator(at.where) : null;
}

/** @type {Judge} */
function judgeStress(at, words, spans) {
	const only = lit(words[1] ?? "", spans).text;
	if (words.length === 2 && /^(--version|--help|-V|-h|-\?)$/.test(only))
		return null;
	return buildGenerator(at.where);
}

/** @type {Judge} */
const judgeSource = (at, words, spans, scan) =>
	words.length > 1
		? scanScript(words[1] ?? "", spans, at.depth + 1, scan)
		: null;

/** @type {Judge} */
const judgeEval = (at, _words, _spans, scan) => scanOpened(at, scan);

/**
 * @param {string} w
 * @returns {{ step: number, code: boolean } | "check" | null}
 */
function shellFlag(w) {
	if (SHELL_VALUE_FLAGS.includes(w)) return { step: 2, code: false };
	const flag = w.startsWith("-");
	const long = w.startsWith("--");
	if (flag && w.slice(1).includes("n"))
		return long ? { step: 1, code: false } : "check";
	if (flag && w.slice(1).includes("c")) return { step: 1, code: !long };
	if (flag || w.startsWith("+")) return { step: 1, code: false };
	return null;
}

/**
 * @param {string[]} words
 * @param {string[]} spans
 */
function shellOperand(words, spans) {
	let code = false;
	let i = 1;
	while (i < words.length) {
		const w = lit(words[i] ?? "", spans).text;
		if (w === "--") return { i: i + 1, code };
		const f = shellFlag(w);
		if (f === "check") return null;
		if (f === null) break;
		code ||= f.code;
		i += f.step;
	}
	return { i, code };
}

/** @type {Judge} */
function judgeShell(at, words, spans, scan) {
	const op = shellOperand(words, spans);
	if (op === null || op.i >= words.length) return null;
	const { i } = op;
	if (op.code) return scanOpened(at, scan);
	const arg = lit(words[i] ?? "", spans).text;
	if (afterSlash(arg) === "bg-run.sh") {
		if (lit(words[i + 1] ?? "", spans).text !== "run") return null;
		return judge(at, words.slice(i + 3), spans, scan);
	}
	return scanScript(words[i] ?? "", spans, at.depth + 1, scan);
}

/** @type {Judge} */
const judgeScript = (at, words, spans, scan) =>
	scanScript(words[0] ?? "", spans, at.depth + 1, scan);

/** @type {Judge} */
function judgeScriptWrapper(at, words, spans, scan) {
	const judged = [...CAP_WRAPPERS, ...SHELLS];
	const reachesWrapper = unwrap(words, spans, judged).some(({ words: run }) =>
		judged.includes(afterSlash(lit(run[0] ?? "", spans).text)),
	);
	if (!reachesWrapper && at.scripts().length > 0) return scanOpened(at, scan);
	return judgeRuns(at, words, { spans, scan, judged });
}

/** @type {Map<string, Judge>} */
const JUDGES = new Map([
	["flock", judgeScriptWrapper],
	["watch", judgeScriptWrapper],
	["systemd-run", judgeUnit],
	["taskset", judgeTaskset],
	["yes", judgeYes],
	["stress", judgeStress],
	["stress-ng", judgeStress],
	["source", judgeSource],
	[".", judgeSource],
	["eval", judgeEval],
	...SHELLS.map((s) => /** @type {[string, Judge]} */ ([s, judgeShell])),
]);

/**
 * @param {At} at
 * @param {string[]} raw
 * @param {string[]} spans
 * @param {Scan} scan
 * @returns {Verdict | null}
 */
const judge = (at, raw, spans, scan) =>
	judgeRuns(at, raw, {
		spans,
		scan,
		judged: [...CAP_WRAPPERS, ...SCRIPT_WRAPPERS, ...SHELLS],
	});

/**
 * @param {At} at
 * @param {string[]} raw
 * @param {{ spans: string[], scan: Scan, judged: string[] }} with
 * @returns {Verdict | null}
 */
function judgeRuns(at, raw, { spans, scan, judged }) {
	for (const { words } of unwrap(raw, spans, judged)) {
		if (words.length === 0) continue;
		const cmd = afterSlash(lit(words[0] ?? "", spans).text);
		const by = JUDGES.get(cmd) ?? (cmd.endsWith(".sh") ? judgeScript : null);
		const verdict = by ? by(at, words, spans, scan) : null;
		if (verdict) return verdict;
	}
	return null;
}

/**
 * workflow-core#7678
 * @param {string[]} words
 */
function runWords(words) {
	/** @type {string[]} */
	const redirects = [];
	let i = 0;
	for (let w = words[i]; w !== undefined; w = words[i]) {
		if (isRedirectOpener(w)) {
			const width = isBareRedirect(w) ? 2 : 1;
			redirects.push(...words.slice(i, i + width));
			i += width;
		} else if (isAssignment(w)) i++;
		else break;
	}
	return [...words.slice(i), ...redirects];
}

/** @param {string[]} words */
const isRelevant = (words) =>
	words.some((w) => {
		const name = afterSlash(w);
		return RELEVANT.includes(name) || name.endsWith(".sh");
	});

/**
 * @typedef {{ sep: string, raw: string[], closes: string[], words: string[], caseWord: boolean,
 *   segment: string, segIdx: number, fallback: import("./shell-parse.js").FallbackPath | null }} Command
 * @typedef {object} ScanState
 * @property {Parsed} parsed
 * @property {Opened} opened
 * @property {Command[]} commands
 * @property {string[]} spans
 * @property {number} depth
 * @property {string} suffix
 * @property {Scan} scan
 * @property {Verdict | null} capped
 * @property {{ busy: boolean, breaks: boolean, innerRunaway: string | null, head: string }[]} frames
 */

const UNPLACED = { op: "", from: -1, to: -1 };

/** @param {string[]} raw @param {import("./shell-parse.js").SegmentPlace} place */
function loopKeptHead(raw, place) {
	const { closes, at, words, namesOnly } = commandHead(raw, place);
	if (namesOnly) return { closes, words: [] };
	const loopAt = raw.slice(0, at).findLastIndex((w) => LOOPS.includes(w));
	return { closes, words: loopAt === -1 ? words : raw.slice(loopAt) };
}

/**
 * @param {import("./shell-parse.js").Parsed} parsed
 * @returns {Command[]}
 */
function listCommands(parsed) {
	const places = typedPlaces(parsed);
	/** @type {Command[]} */
	const commands = [];
	let last = UNPLACED;
	parsed.segments.forEach((segment, i) => {
		if (isMarkSegment(segment)) return;
		const after = operatorAfter(parsed.subject, places[i]) ?? UNPLACED;
		const repeat =
			after.op !== "" && after.from === last.from && after.to === last.to;
		last = after;
		if (repeat) return;
		const raw = ifsWords(segment);
		const place = buildSegmentPlace(parsed, i);
		commands.push({
			sep: after.op || "\n",
			raw,
			segment,
			segIdx: i,
			fallback: parsed.fallbacks[i] ?? null,
			caseWord: place.caseWord,
			...loopKeptHead(raw, place),
		});
	});
	return commands;
}

/** @param {Command} command */
const isCaseSyntax = ({ caseWord, closes, words }) =>
	caseWord || words[0] === "case" || closes.includes("esac");

/**
 * @param {string[]} words
 * @param {string[]} spans
 */
function isBusyHead(words, spans) {
	if (/^(while (true|:)|until false)$/.test(words.join(" "))) return true;
	const expr =
		words.length === 2 ? parseArithmeticCommand(words[1] ?? "", spans) : null;
	if (expr === null) return false;
	return words[0] === "while"
		? /^\s*1\s*$/.test(expr)
		: words[0] === "for" && /^\s*;\s*;\s*$/.test(expr);
}

/**
 * @param {ScanState} st
 * @param {Command} command
 * @param {number} idx
 * @returns {At}
 */
function commandAt(st, { sep, words, segIdx }, idx) {
	const piped = sep === "|" || sep === "|&";
	const shown = `${unmask(words.join(" "), st.spans)}${sep === "&" ? " &" : ""}`;
	const reader = st.commands[idx + 1]?.raw[0] ?? "";
	return {
		sep,
		next: piped ? afterSlash(reader) : "",
		depth: st.depth,
		where: `${shown}${st.suffix}`,
		scripts: () => st.opened(st.parsed, segIdx),
		opened: st.opened,
	};
}

/**
 * @param {ScanState} st
 * @param {Command} command
 * @param {number} idx
 * @returns {Verdict | null}
 */
function judgeCondition(st, command, idx) {
	const [head, ...rest] = command.words;
	if (head !== "while" && head !== "until") return null;
	const run = runWords(rest[0] === "!" ? rest.slice(1) : rest);
	if (!isRelevant(run)) return null;
	const verdict = judge(commandAt(st, command, idx), run, st.spans, st.scan);
	return verdict?.kind === "unbounded" ? verdict : null;
}

/**
 * @param {ScanState} st
 * @param {Command} command
 * @param {number} idx
 * @returns {Verdict | null | undefined}
 */
function loopWord(st, command, idx) {
	const { sep, closes, words } = command;
	if (LOOPS.includes(words[0] ?? "")) {
		st.frames.push({
			busy: isBusyHead(words, st.spans),
			breaks: false,
			innerRunaway: null,
			head: words.join(" "),
		});
		return judgeCondition(st, command, idx);
	}
	if (!closes.includes("done")) return;
	const top = st.frames.pop();
	if (!top) return null;
	const own = top.busy ? top.head : null;
	const runaway = top.innerRunaway ?? (top.breaks ? null : own);
	const parent = st.frames.at(-1);
	if (parent && runaway !== null) parent.innerRunaway ??= runaway;
	else if (parent) parent.busy = false;
	const spinner = top.innerRunaway ?? own;
	return spinner !== null && sep === "&"
		? buildGenerator(`${unmask(spinner, st.spans)}; do …; done &${st.suffix}`)
		: null;
}

/**
 * @param {ScanState} st
 * @param {Command} command
 * @param {number} idx
 * @returns {Verdict | null}
 */
function scanCommand(st, command, idx) {
	const { sep, words } = command;
	if (isCaseSyntax(command)) return null;
	const first = words[0] ?? "";
	if (first.startsWith("#")) return null;
	const loop = loopWord(st, command, idx);
	if (loop !== undefined) return loop;
	if (words.length === 0) return null;
	const top = st.frames.at(-1);
	const runWord = unredirectedWords(words)[0];
	if (top && runWord === "break") top.breaks = true;
	if (
		top &&
		runWord !== undefined &&
		!BUSY_BODY.includes(runWord) &&
		parseArithmeticCommand(runWord, st.spans) === null &&
		!/^[A-Za-z_].*=/s.test(runWord)
	)
		top.busy = false;
	if (!isRelevant(words)) return null;
	const verdict = judge(
		commandAt(st, command, idx),
		runWords(words),
		st.spans,
		st.scan,
	);
	if (verdict === null) return null;
	if (verdict.kind !== "capped") return verdict;
	if (st.capped !== null || (st.frames.length > 0 && sep === "&"))
		return { ...verdict, kind: "multi" };
	st.capped = verdict;
	return null;
}

/**
 * @param {Parsed} parsed
 * @param {number} depth
 * @param {string} file
 * @param {{ scan: Scan, opened: Opened }} with
 * @returns {Verdict | null}
 */
function scanSubject(parsed, depth, file, { scan, opened }) {
	/** @type {ScanState} */
	const st = {
		parsed,
		opened,
		commands: listCommands(parsed),
		spans: parsed.spans,
		depth,
		suffix: file ? ` (in ${file})` : "",
		scan,
		capped: null,
		frames: [],
	};
	for (const [idx, command] of st.commands.entries()) {
		const cappedBefore = st.capped;
		const verdict =
			scanCommand(st, command, idx) ??
			(st.capped === cappedBefore ? null : st.capped);
		if (verdict === null) continue;
		const { segment, fallback } = command;
		if (fallback !== null)
			return { ...verdict, fell: { segment, spans: parsed.spans, fallback } };
		if (verdict !== st.capped) return verdict;
	}
	return st.capped;
}

const WHY = {
	generator: "is a CPU load generator with no CPU cap",
	multi:
		"is a capped CPU load generator beside another, or started in a loop — two caps add up to more than one",
};

/** @param {string} where */
const buildUnboundedReason = (where) =>
	`Refused: \`${where}\` sets no memory cap within the session's ${MEMORY_MAX_BYTES / 1024 ** 3} GiB bound. \`systemd-run --user\` starts the job outside the session's scope, so without one it can take the whole machine (workflow-core#8668).

Give it a \`MemoryMax\` no larger than that bound:

  systemd-run --user ${MEMORY_CAP} -- <the command>

A job that needs more runs fewer things at once. One that cannot be split runs queued, under a cap of its own:

  ${largeJobCommand()}

${NO_WORSE_METHOD}`;

/**
 * @param {string} command
 * @param {CpuLoadContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	const cores = ctx.coreCount();
	if (!/^[1-9][0-9]*$/.test(cores)) {
		ctx.log("the core count did not resolve — every command allowed unchecked");
		return null;
	}
	const half = BigInt.asIntN(64, BigInt(cores)) / TWO;
	const maxCpus = half || ONE;
	const maxQuota = BigInt.asIntN(64, maxCpus * HUNDRED);
	const base = walkStart(ctx);
	const verdict = scanText(command, 0, "", {
		maxCpus,
		maxQuota,
		base,
		ctx,
	});
	if (verdict?.fell) return fallbackDeny(ctx, verdict.fell);
	if (verdict === null || verdict.kind === "capped") return null;
	if (verdict.kind === "unbounded")
		return { deny: buildUnboundedReason(verdict.where) };
	const reason = `Refused: \`${verdict.where}\` ${WHY[verdict.kind]}. Every session shares this machine's ${cores} cores; on 23 Oct 2026 eight uncapped \`yes\` loops starved the kernel's RCU thread and WSL had to be restarted (workflow-core#2710).

Synthetic load runs inside a cap of at most ${maxCpus} cores, the whole load under one cap:

  systemd-run --user --scope -p CPUQuota=${maxQuota}% ${MEMORY_CAP} -- bash -c '<the load>; wait'
  taskset -c 0-${BigInt.asIntN(64, maxCpus - ONE)} bash -c '<the load>; wait'

\`yes | <command>\`, feeding a command, passes.`;
	return { deny: reason };
}

module.exports = { field: "command", noun: "command", decide };
