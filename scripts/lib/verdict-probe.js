const crypto = require("node:crypto");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { spawnRaw } = require("./child-spawn.js");
const { noop } = require("./noop.js");
const { caught, orFallback } = require("./caught.js");
const { DIRECT_WAIT_ENV, LOAD_HOLD_MS } = require("./cpu-sample.js");
const { asObject } = require("./json-shape.mts");
const { now } = require("./clock.js");
const { readRunReach } = require("./code-edges.js");
const { isFile } = require("./file-reach.js");
const {
	TEXT_ONLY_PORTS,
	parseCommand,
	walkCommands,
} = require("./shell-parse.js");
const { decodedWords, literal } = require("./shell-words.js");
const { readText } = require("./file-read.js");
const { markersDir } = require("./marker-root.js");
const { scriptOfNpmLine } = require("./npm-options.js");
const { coreRoot, docPath } = require("./script-path.js");
const { shellQuote } = require("./sh-quote.mts");
const {
	SUITE_NOT_RUN_EXIT,
	noVerdictWhy,
	parseFailingRun,
} = require("./suite-output.js");

const PROBE_VAR = "WFC_VERDICT_PROBE";
const RECORD = "verdict-proof.json";
const CONTRACT_AT = `the \`commands.test\` row of §0's gate table in ${docPath("code-standards-base.md")}`;
// workflow-core#5294 guess
const PROBE_TIMEOUT_MS = 600_000;
// guess, workflow-core#8667
const PROBE_RUN_MS = 60_000; // ruling:R8667-3
// workflow-core#5294 guess
const PROBE_MAX_BUFFER = 64 * 1024 * 1024;
// workflow-core#5327 guess
const KEPT_KEYS = 16;

/**
 * @typedef {{ code: number | null, out: string }} RunResult
 * @typedef {(line: string, opts: { cwd: string, env: NodeJS.ProcessEnv }) =>
 *   RunResult} Runner
 * @typedef {{ verdict: "pass" | "fail", clause?: string, at: string }} Verdict
 * @typedef {Record<string, Verdict>} ProofRecord
 * @typedef {{ state: "fresh" } | { state: "stale" } |
 *   { state: "failed", clause: string } | { state: "none" }} ProofState
 */

/** @param {string} root @param {string} rel @returns {string | null} */
function readAt(root, rel) {
	const read = readText(path.join(root, rel));
	return read.state === "read" ? read.data : null;
}

/** @param {string} command @param {string} root */
function resolvedCommand(command, root) {
	const name = scriptOfNpmLine(command);
	if (name === undefined) return command;
	const script = orFallback(() => {
		const manifest = readAt(root, "package.json");
		const text =
			manifest && asObject(asObject(JSON.parse(manifest))?.scripts)?.[name];
		return typeof text === "string" ? text : "";
	}, "");
	return `${command}\n${script}`;
}

const RUNNER_CONFIGS = [
	"vitest.config.ts",
	"vitest.config.mts",
	"vitest.config.js",
	"vitest.config.mjs",
	"pytest.ini",
];

const QUOTED = /["'`]([^"'`\s]+)["'`]/g;

/** @param {string} text @param {string[]} words @returns {string[]} */
function pathWords(text, words) {
	const quoted = [...text.matchAll(QUOTED)].map((m) => m[1] ?? "");
	return [...words, ...quoted].filter(
		(w) => w !== "" && !w.startsWith("-") && !w.includes("="),
	);
}

/** @param {string} command */
function commandPathWords(command) {
	/** @type {string[]} */
	const words = [];
	walkCommands(
		parseCommand(command, {}),
		(cmd) => {
			for (const run of cmd.runs())
				words.push(...decodedWords(run.words, cmd.spans));
			for (const { target } of cmd.redirects())
				words.push(literal(target, cmd.spans).text);
		},
		TEXT_ONLY_PORTS,
	);
	return pathWords(command, words);
}

/** @param {string} config */
const configPathWords = (config) =>
	pathWords(
		config,
		config.split(/\s+/).map((w) => w.replace(/^['"]|['"]$/g, "")),
	);

/**
 * @param {string} resolved
 * @param {string} root
 * @returns {{ base: string, rel: string }[]}
 */
function runnerStarts(resolved, root) {
	/** @type {Map<string, { base: string, rel: string }>} */
	const found = new Map();
	/** @param {string[]} bases @param {string} word */
	const add = (bases, word) => {
		const rel = path.normalize(word);
		if (path.isAbsolute(rel)) return;
		const base = bases.find((b) => isFile(path.join(b, rel)));
		if (base !== undefined) found.set(`${base}\0${rel}`, { base, rel });
	};
	for (const word of commandPathWords(resolved)) add([root, coreRoot()], word);
	for (const base of new Set([...found.values()].map((s) => s.base)))
		for (const config of RUNNER_CONFIGS) {
			const text = readAt(base, config);
			if (text === null) continue;
			add([base], config);
			for (const word of configPathWords(text)) add([base], word);
		}
	return [...found.values()];
}

/**
 * @param {string} resolved
 * @param {string} root
 * @returns {{ digest: string, faults: string[] }}
 */
function runnerDigest(resolved, root) {
	const hash = crypto.createHash("sha256");
	/** @type {Set<string>} */
	const faults = new Set();
	/** @type {Map<string, (start: string, fault?: (file: string, msg: string) => void) => import("./code-edges.js").RunReach>} */
	const walkers = new Map();
	for (const { base, rel } of runnerStarts(resolved, root)) {
		let walk = walkers.get(base);
		if (walk === undefined) {
			walk = readRunReach(base);
			walkers.set(base, walk);
		}
		/** @param {string} fault */
		const add = (fault) =>
			faults.add(fault.replaceAll(`${base}${path.sep}`, ""));
		let reach;
		try {
			reach = walk(rel, (file, msg) => add(`${file} ${msg}`));
		} catch (err) {
			add(`${rel} goes unwalked: ${caught(err).message}`);
			continue;
		}
		for (const { file } of reach.missing) add(`${file} is missing`);
		for (const file of [...reach.unread, ...reach.unknown])
			add(`${file} holds a load the walk cannot read`);
		for (const file of [...reach.files, ...reach.outside.map((o) => o.file)]) {
			const body = readAt(base, file);
			hash.update(`${file}\0${body === null ? "\0unreadable" : body}\0`);
		}
	}
	for (const fault of faults) hash.update(`fault\0${fault}\0`);
	return { digest: hash.digest("hex"), faults: [...faults] };
}

/**
 * @param {{ root: string, command: string, canary: string }} at
 * @returns {{ key: string, faults: string[] } | null}
 */
function proofKey({ root, command, canary }) {
	const body = readAt(root, canary);
	if (body === null) return null;
	const resolved = resolvedCommand(command, root);
	const runner = runnerDigest(resolved, root);
	const key = crypto
		.createHash("sha256")
		.update(resolved)
		.update("\0")
		.update(runner.digest)
		.update("\0")
		.update(canary)
		.update("\0")
		.update(body)
		.digest("hex");
	return { key, faults: runner.faults };
}

/** @param {string} [markers] */
const recordPath = (markers = markersDir()) => path.join(markers, RECORD);

/** @param {unknown} value @returns {value is Verdict} */
const isVerdict = (value) => {
	const verdict = asObject(value)?.verdict;
	return verdict === "pass" || verdict === "fail";
};

/** @param {string} markers @returns {ProofRecord} */
function readProof(markers) {
	const read = readText(recordPath(markers));
	if (read.state !== "read") return {};
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(read.data);
	} catch {
		return {};
	}
	/** @type {ProofRecord} */
	const record = {};
	for (const [key, v] of Object.entries(asObject(parsed) ?? {}))
		if (isVerdict(v)) record[key] = v;
	return record;
}

/**
 * @param {string} markers
 * @param {ProofRecord} record
 */
function writeProof(markers, record) {
	const kept = Object.entries(record)
		.sort(([, a], [, b]) => String(b.at).localeCompare(String(a.at)))
		.slice(0, KEPT_KEYS);
	writeFileAtomic(
		recordPath(markers),
		`${JSON.stringify(Object.fromEntries(kept))}\n`,
	);
}

/**
 * @param {string} markers
 * @param {string} key
 * @param {Omit<Verdict, "at">} verdict
 */
function recordVerdict(markers, key, verdict) {
	writeProof(markers, {
		...readProof(markers),
		[key]: { ...verdict, at: new Date(now()).toISOString() },
	});
}

/**
 * @param {{ root: string, command: string | null, canary: string | null,
 *   markers?: string }} at
 * @returns {ProofState}
 */
function proofState({ root, command, canary, markers = markersDir() }) {
	if (command === null || canary === null) return { state: "none" };
	const key = proofKey({ root, command, canary })?.key;
	const verdict = key === undefined ? undefined : readProof(markers)[key];
	if (verdict === undefined) return { state: "stale" };
	return verdict.verdict === "pass"
		? { state: "fresh" }
		: { state: "failed", clause: verdict.clause ?? "the probe failed" };
}

/** @type {Runner} */
function shellRun(line, { cwd, env }) {
	const r = spawnRaw("sh", ["-c", line], {
		cwd,
		env: {
			...env,
			[DIRECT_WAIT_ENV]: String(PROBE_TIMEOUT_MS - LOAD_HOLD_MS - PROBE_RUN_MS),
		},
		timeout: PROBE_TIMEOUT_MS,
		maxBuffer: PROBE_MAX_BUFFER,
	});
	return {
		code: r.status,
		out: `${r.stdout}${r.stderr}${r.error ? `\n${caught(r.error).message}` : ""}`,
	};
}

/**
 * @param {RunResult} r
 * @param {string} which
 * @returns {string | null}
 */
function inconclusiveWhy(r, which) {
	const why = noVerdictWhy(r.code);
	if (why === null) return null;
	const refusal =
		r.code === SUITE_NOT_RUN_EXIT
			? r.out.split("\n").findLast((l) => l.trim() !== "")
			: undefined;
	return `the ${which} run ${why}${refusal ? `: ${refusal.trim().replace(/\.$/, "")}` : ""}`;
}

/**
 * @param {{ root: string, command: string, canary: string, run?: Runner,
 *   env?: NodeJS.ProcessEnv }} at
 * @returns {{ outcome: "pass" } | { outcome: "fail", clause: string } |
 *   { outcome: "inconclusive", why: string }}
 */
function probe({ root, command, canary, run = shellRun, env = process.env }) {
	const line = `${command} ${shellQuote(canary)}`;
	const { [PROBE_VAR]: _, ...plain } = env;
	const red = run(line, { cwd: root, env: { ...plain, [PROBE_VAR]: "1" } });
	const redWhy = inconclusiveWhy(red, "red");
	if (redWhy !== null) return { outcome: "inconclusive", why: redWhy };
	if (red.code === 0)
		return {
			outcome: "fail",
			clause: `it exits 0 on a red: \`${line}\` passed with ${PROBE_VAR}=1, where the canary fails`,
		};
	const { files: named, why: shortWhy } = parseFailingRun(red.out);
	const namedNone = named.length === 0;
	const unnamedClause = shortWhy
		? `on a red it names too few failures, ${shortWhy}`
		: `on a red it prints no \`FAIL <path>\`, \`FAILED <path>::<test>\` or \`ERROR <path>\` line naming the canary ${canary}`;
	if (named.length > 0 && !named.includes(canary))
		return { outcome: "fail", clause: unnamedClause };
	const others = named.filter((f) => f !== canary);
	if (others.length > 0)
		return {
			outcome: "fail",
			clause: `given ${canary} alone it also named ${others.join(", ")}, so it does not run the files it is given alone`,
		};
	const green = run(line, { cwd: root, env: plain });
	const greenWhy = inconclusiveWhy(green, "green");
	if (greenWhy !== null) return { outcome: "inconclusive", why: greenWhy };
	if (namedNone)
		return green.code === 0
			? { outcome: "fail", clause: unnamedClause }
			: {
					outcome: "inconclusive",
					why: `the red run named no failing file and the green run exited ${green.code}, so this tree could not run \`${line}\``,
				};
	if (green.code !== 0)
		return {
			outcome: "fail",
			clause: `\`${line}\` exits ${green.code} without ${PROBE_VAR}, where the canary passes`,
		};
	return { outcome: "pass" };
}

/**
 * @param {{ root: string, command: string | null, canary: string | null,
 *   markers?: string, run?: Runner, env?: NodeJS.ProcessEnv,
 *   say?: (line: string) => void }} at
 * @returns {ProofState}
 */
function ensureProof({
	root,
	command,
	canary,
	markers = markersDir(),
	run,
	env,
	say = noop,
}) {
	const before = proofState({ root, command, canary, markers });
	if (before.state !== "stale" || command === null || canary === null)
		return before;
	const proof = proofKey({ root, command, canary });
	if (proof === null) {
		const clause = `the canary ${canary} cannot be read`;
		say(`verdict probe: ${clause}`);
		return { state: "failed", clause };
	}
	for (const fault of proof.faults)
		say(
			`verdict probe: the runner's walk cannot follow ${fault}, so its key holds the gap, not what lies past it (workflow-core#5327)`,
		);
	say(
		`verdict probe: running \`${command} ${canary}\` with and without ${PROBE_VAR}=1`,
	);
	const result = probe({ root, command, canary, run, env });
	if (result.outcome === "inconclusive") {
		say(
			`verdict probe: inconclusive, nothing recorded — ${result.why}; the next commit probes again`,
		);
		return { state: "stale" };
	}
	if (result.outcome === "pass") {
		recordVerdict(markers, proof.key, { verdict: "pass" });
		return { state: "fresh" };
	}
	recordVerdict(markers, proof.key, { verdict: "fail", clause: result.clause });
	return { state: "failed", clause: result.clause };
}

/** @param {string} reason @param {string} markers @returns {boolean} */
function voidProof(reason, markers) {
	const record = readProof(markers);
	const passed = Object.keys(record).filter(
		(k) => record[k]?.verdict === "pass",
	);
	if (passed.length === 0) return false;
	const clause = `the lander's run went red naming no failing file in its tree (${reason})`;
	for (const key of passed)
		record[key] = {
			verdict: "fail",
			clause,
			at: new Date(now()).toISOString(),
		};
	writeProof(markers, record);
	return true;
}

/** @param {ProofState} state */
function buildNoProofReason(state) {
	if (state.state === "none")
		return "no canary declared (`commands.testCanary`)";
	if (state.state === "failed")
		return `the verdict probe failed: ${state.clause}`;
	return "no fresh verdict proof";
}

/** @param {ProofState} state */
function buildStaysLine(state) {
	return `the commit-time gate run stays — ${buildNoProofReason(state)}. The verdict contract: ${CONTRACT_AT}.`;
}

module.exports = {
	CONTRACT_AT,
	buildNoProofReason,
	buildStaysLine,
	ensureProof,
	proofState,
	recordPath,
	voidProof,
};
