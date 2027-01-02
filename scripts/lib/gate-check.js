const path = require("node:path");

const { brokenError } = require("./check");
const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");
const {
	RUN_BUDGETED,
	TIMEOUT_EXIT,
	KILLED_EXIT,
	isRunnerFailure,
} = require("./run-budgeted.js");
const { now: clockNow } = require("./clock.js");
const { parseErrorFirstLine } = require("./first-line.js");
const { parseInstant } = require("./window-arg.mts");
const {
	coreScriptPath,
	docPath,
	isCoreRepo,
	scriptPath,
} = require("./script-path");
const {
	BOUND_DAYS,
	MIN_REFUSE_DAYS,
	isEventReading,
	judgeBound,
	LONGER_WAIT_FORM,
	parseCounts,
	RATE_WINDOW_DAYS,
	readHistory,
	reachableFloor,
	recordReading,
} = require("./gate-projection.js");
const {
	basisOf,
	gateOnOf,
	lateCheckAt,
	parseAddedGateLines,
} = require("./issue-gate.js");
const { hostRoot } = require("./host-root.js");
const { isSameRepo } = require("./issue-ref.mts");
const {
	buildCheckoutEnv,
	readCheckoutTracking,
	readHostTracker,
} = require("./refill-repos.js");
const { homeDir } = require("./home-path.js");
const {
	isCodeApartFromTracker,
	resolveKey,
} = require("./workflow-core-config.js");

// guess, workflow-core#2656
const DEFAULT_TIMEOUT_S = 60;
const DAY_MS = 864e5;

// guess, workflow-core#2656
const MAX_BUFFER = 64e6;

// guess, workflow-core#2855
const KILL_AFTER_MS = 5000;

const NOT_STATED = "NOT-STATED";

const RUNS_BY_DUE = "DUE";

const RELEASE_ANCESTRY = "RELEASE-ANCESTRY";

const TRACKER_RUNS = "TRACKER-RUNS";

const SHAPE_STATES = new Set([RELEASE_ANCESTRY, TRACKER_RUNS]);

const REPAIR_STATES = new Set([
	"NO-OUTPUT",
	"NOT-A-COMMAND",
	"DEAD",
	"OVER-BUDGET",
	...SHAPE_STATES,
]);

/**
 * @param {string} raw
 * @returns {{ ok: true, command: string } | { ok: false, why: string }}
 */
function unwrap(raw) {
	const s = raw.trim();
	if (!s.startsWith("`")) return { ok: true, command: s };
	if (!s.endsWith("`") || s.length === 1)
		return {
			ok: false,
			why: "opens with a backtick it never closes — prose wrapped round the command",
		};
	const inner = s.slice(1, -1).trim();
	if (!inner) return { ok: false, why: "an empty pair of backticks" };
	if (inner.includes("`"))
		return {
			ok: false,
			why: "carries a second pair of backticks inside the first — the inner pair would run as shell command substitution",
		};
	return { ok: true, command: inner };
}

/**
 * @typedef {{ state: string, reading: string, detail: string | null }} Reading
 */

/**
 * @param {string} command
 * @param {number} timeoutMs
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Reading}
 */
function runCheckCommand(command, timeoutMs, cwd, env) {
	const startedMs = performance.now();
	const r = spawnRaw(
		process.execPath,
		[
			RUN_BUDGETED,
			String(timeoutMs),
			String(KILL_AFTER_MS),
			"sh",
			"-c",
			command,
		],
		{
			cwd,
			env,
			maxBuffer: MAX_BUFFER,
			stdio: ["ignore", "pipe", "pipe"],
			timeout: NO_TIMEOUT,
		},
	);
	const out = r.stdout.trim();
	const err = r.stderr.trim();
	const code = /** @type {{code?: string} | undefined} */ (r.error)?.code;
	if (isRunnerFailure(r))
		throw brokenError(
			`${err.split("\n")[0]}\n        Nothing was read. Run a single check by hand.`,
		);
	if (code === "ENOBUFS")
		return {
			state: "DEAD",
			reading: `printed more than ${MAX_BUFFER / 1e6} MB — raise MAX_BUFFER in scripts/lib/gate-check.js, or narrow the command`,
			detail: null,
		};
	if (r.error)
		return {
			state: "DEAD",
			reading: `could not run: ${r.error.message.split("\n")[0]}`,
			detail: null,
		};
	return classifyExit(r, {
		out,
		err,
		timeoutMs,
		elapsedMs: performance.now() - startedMs,
	});
}

/** @param {string} err */
function parseLastErrLine(err) {
	return err ? err.split("\n").pop() || null : null;
}

/**
 * @param {ReturnType<typeof spawnRaw>} r
 * @param {{ out: string, err: string, timeoutMs: number, elapsedMs: number }} run
 * @returns {Reading}
 */
function classifyExit(r, { out, err, timeoutMs, elapsedMs }) {
	const budgetS = Math.round(timeoutMs / 1000);
	const overBudget =
		elapsedMs >= timeoutMs &&
		(r.status === TIMEOUT_EXIT || r.status === KILLED_EXIT);
	if (overBudget)
		return {
			state: "OVER-BUDGET",
			reading: `killed at ${budgetS}s — run it by hand`,
			detail: out || null,
		};
	if (r.status === null && !out)
		return {
			state: "DEAD",
			reading: `killed by ${r.signal}, nothing on stdout`,
			detail: parseLastErrLine(err),
		};
	if (out)
		return {
			state: "READING",
			reading: out,
			detail: r.status === 0 ? null : `exit ${r.status}`,
		};
	if (r.status !== 0)
		return {
			state: "DEAD",
			reading: `exit ${r.status}, nothing on stdout`,
			detail: parseLastErrLine(err),
		};
	return {
		state: "NO-OUTPUT",
		reading: "exit 0, nothing on stdout",
		detail: parseLastErrLine(err),
	};
}

/** @param {string} reading @returns {"met"|"unmet"|null} */
function parseVerdict(reading) {
	const counts = parseCounts(reading);
	if (/^[ \t]*unmet\b/im.test(reading) || counts.some(({ a, b }) => a < b))
		return "unmet";
	if (/^[ \t]*met\b/im.test(reading) || counts.length > 0) return "met";
	return null;
}

const PRINTING_FIX =
	'`git merge-base --is-ancestor X origin/main && echo "met: on main" || echo "unmet: not on main"`';

const COUNT_FIX = '`echo "$(grep -c . data/log.jsonl) of 25 rows"`';

// guess, workflow-core#5756
const SHOWN_READING_CHARS = 120;

const SUBSTITUTED = "$(…)";
const PIN_FILE = "settings.json";
const GIT_WORD = "git";
const SHELL_KEYWORDS = new Set(
	"if then else elif fi do done while until ! { } time".split(" "),
);
const ASSIGNMENT = /^\w+=/;
const GIT_ENV_CHECKOUT = /^(?:GIT_DIR|GIT_WORK_TREE)=(.*)$/s;
const CHECKOUT_DIR_OPTIONS = new Set(["--git-dir", "--work-tree"]);
const OPTIONS_WITH_VALUE = new Set([
	"-C",
	...CHECKOUT_DIR_OPTIONS,
	"-c",
	"--namespace",
	"--config-env",
]);
const FETCHES = new Set(["fetch", "pull", "remote update"]);

/** @param {string} dir */
const checkoutKey = (dir) =>
	path.posix
		.normalize(dir.replace(/^(?:\$HOME|\$\{HOME\})(?=\/|$)/, "~"))
		.replace(/\/\.git\/?$|\/$/, "");

/**
 * workflow-core#5755
 * @typedef {{key: string, anchor: string}} Checkout
 */

/**
 * workflow-core#5755
 * @param {string} target
 * @param {Checkout|null} base
 * @returns {Checkout|null|undefined}
 */
function resolveCheckout(target, base) {
	if (target === "" || target === "-" || target.includes(SUBSTITUTED)) return;
	if (/\$(?!HOME\b|\{HOME\})/.test(target)) return;
	if (/^(?:~|\$HOME|\$\{HOME\}|\/)/.test(target)) return named(target);
	if (base !== null)
		return {
			key: checkoutKey(path.posix.join(base.key, target)),
			anchor: base.anchor,
		};
	if (/^\.\.(?:\/\.\.)*\/?$/.test(target)) return null;
	return target.startsWith("..") ? named(target) : null;
}

/** @param {string} dir */
const named = (dir) => ({ key: checkoutKey(dir), anchor: checkoutKey(dir) });

/**
 * workflow-core#5755
 * @param {string} value
 * @param {Checkout|null} base
 */
const gitCheckout = (value, base) => {
	const placed = resolveCheckout(value, base);
	return placed === undefined ? named(value) : placed;
};

/**
 * workflow-core#5755
 * @param {string[]} words
 * @param {Checkout|null} cwd
 * @param {Checkout|null} envDir
 */
function parseGit(words, cwd, envDir) {
	let base = cwd;
	let gitDir = envDir;
	let i = 0;
	for (let word = words[i]; word?.startsWith("-"); word = words[++i]) {
		const [name = "", inline] = word.split(/[=](.*)/s);
		const value =
			inline ?? (OPTIONS_WITH_VALUE.has(name) ? (words[++i] ?? "") : "");
		if (name === "-C") base = gitCheckout(value, base);
		else if (CHECKOUT_DIR_OPTIONS.has(name)) gitDir = gitCheckout(value, base);
	}
	return {
		dir: gitDir ?? base,
		sub: words[i],
		rest: words.slice(i + 1),
	};
}

/** @param {string[]} words */
const commandHeadAt = (words) =>
	words.findIndex((w) => !SHELL_KEYWORDS.has(w) && !ASSIGNMENT.test(w));

/**
 * workflow-core#5755
 * @param {string[]} words
 * @param {Checkout|null} cwd
 */
function commandStart(words, cwd) {
	const at = commandHeadAt(words);
	/** @type {Checkout|null} */
	let envDir = null;
	for (const word of at < 0 ? words : words.slice(0, at)) {
		const value = GIT_ENV_CHECKOUT.exec(word)?.[1];
		if (value !== undefined) envDir = gitCheckout(value, cwd);
	}
	return { words: at < 0 ? [] : words.slice(at), envDir };
}

const SUBSTITUTION_SPAN = /^(?:\$\((?!\()|`)/;
const SUBSTITUTING = /\$\((?!\()|`/;

/**
 * @typedef {{text: string, pinned: boolean}} ReadWord
 * @param {string} word
 * @param {string[]} spans
 * @param {typeof import("./shell-words.js")} shellWords
 * @returns {ReadWord}
 */
function readWord(word, spans, shellWords) {
	const { buildSpanWord, literal, scanSentinels } = shellWords;
	let pinned = false;
	const { out, rest } = scanSentinels(word, (lit, idx) => {
		const span = idx === null ? undefined : spans[idx];
		if (idx === null || span === undefined)
			return { text: lit, stepPast: true };
		const substituted = SUBSTITUTION_SPAN.test(span);
		if (SUBSTITUTING.test(span) && span.includes(PIN_FILE)) pinned = true;
		const text = substituted
			? SUBSTITUTED
			: literal(buildSpanWord(idx), spans).text;
		return { text: lit + text, stepPast: true };
	});
	return { text: out + rest, pinned };
}

const WALK_HOME = "~";
const LOST_CWD = "";
const WALK_HOST = "/.gate-check-host";

/**
 * workflow-core#7420
 * @param {string} command
 * @param {(words: ReadWord[], cwd: string) => string|null} visit
 * @returns {string|null}
 */
function firstFound(command, visit) {
	const {
		TEXT_ONLY_PORTS,
		parseCommand,
		walkCommands,
	} = require("./shell-parse.js");
	const shellWords = require("./shell-words.js");
	/** @type {string|null} */
	let found = null;
	walkCommands(
		parseCommand(command, { HOME: WALK_HOME }),
		(cmd) => {
			if (found !== null) return;
			const words = [...cmd.leading, ...cmd.words].map((w) =>
				readWord(w, cmd.spans, shellWords),
			);
			found = visit(words, cmd.cwd);
		},
		{
			...TEXT_ONLY_PORTS,
			cwd: WALK_HOST,
			descend: {},
			bareAssignments: true,
		},
	);
	return found;
}

/** @param {string} word */
const isGitWord = (word) => path.posix.basename(word) === GIT_WORD;

/**
 * workflow-core#5755
 * @param {string[]} texts
 * @param {Checkout|null} cwd
 * @param {Set<string>} fetched
 * @returns {{found: string|null, moved?: Checkout|null}}
 */
function unfetchedReadOf(texts, cwd, fetched) {
	const { words, envDir } = commandStart(texts, cwd);
	if (words[0] === "cd") {
		const target = words.slice(1).find((w) => w === "-" || !w.startsWith("-"));
		const moved =
			target === undefined ? null : (resolveCheckout(target, cwd) ?? null);
		return { found: null, moved };
	}
	return { found: unfetchedGitRead(words, cwd, envDir, fetched) };
}

/**
 * @param {string[]} words
 * @param {Checkout|null} cwd
 * @param {Checkout|null} envDir
 * @param {Set<string>} fetched
 * @returns {string|null}
 */
function unfetchedGitRead(words, cwd, envDir, fetched) {
	const at = words.findIndex(
		(w, i) => isGitWord(w) && !isGitWord(words[i + 1] ?? ""),
	);
	if (at < 0) return null;
	const git = parseGit(words.slice(at + 1), cwd, envDir);
	const { dir } = git;
	if (dir === null) return null;
	if (FETCHES.has(`${git.sub}`) || FETCHES.has(`${git.sub} ${git.rest[0]}`))
		fetched.add(dir.key);
	else if (
		words.some((w) => w.includes("origin/")) &&
		!fetched.has(dir.key) &&
		!fetched.has(dir.anchor)
	)
		return dir.key;
	return null;
}

/**
 * workflow-core#5697 workflow-core#5755 workflow-core#7420
 * @param {string} command
 * @returns {string|null}
 */
function unfetchedCheckout(command) {
	/** @type {Map<string, Checkout|null>} */
	const checkoutAt = new Map();
	/** @type {Set<string>} */
	const fetched = new Set();
	/** @type {Checkout|null} */
	let pendingCd = null;
	/** @type {Checkout|null} */
	let latestCd = null;
	return firstFound(command, (words, walkCwd) => {
		if (walkCwd !== LOST_CWD && !checkoutAt.has(walkCwd)) {
			checkoutAt.set(walkCwd, pendingCd);
			pendingCd = null;
		}
		const read = unfetchedReadOf(
			words.map(({ text }) => text),
			walkCwd === LOST_CWD ? latestCd : (checkoutAt.get(walkCwd) ?? null),
			fetched,
		);
		if (read.moved !== undefined) {
			pendingCd = read.moved;
			latestCd = read.moved;
		}
		return read.found;
	});
}

/** @param {string} script */
const releaseContainsCommand = (script) =>
	`\`node ${script} <sha> --pinned-by <owner/repo>\``;

/**
 * @param {string} command
 * @param {string} dir
 */
const buildUnfetchedRefusal = (command, dir) => {
	const ghContentsRead = `\`gh api -H "Accept: application/vnd.github.raw+json" repos/<owner/repo>/contents/<path>\``;
	const live = isCoreRepo()
		? `for an adopter's workflow-core pin, ${releaseContainsCommand(scriptPath("release-contains.js"))}; for any other file, ${ghContentsRead}`
		: ghContentsRead;
	return `the \`check:\` \`${command}\` on the \`**Gated on:**\` line reads an \`origin/\` ref in ${dir}, which nothing fetches, so its reading never changes and no judge is queued when the condition comes true (workflow-core#5697). Read GitHub live instead: ${live}. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`;
};

const RELEASE_REF =
	/^(?:(?:refs\/)?tags\/)?v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?(?:\^\{\w*\}|[~^]\d*)*$/;
const ANCESTRY_FLAGS = new Map([
	["merge-base", "--is-ancestor"],
	["branch", "--contains"],
	["tag", "--contains"],
]);
const DECLARERS = new Set(["export", "readonly", "local", "declare"]);

/**
 * @param {ReadWord} word
 * @param {Set<string>} pinVars
 */
function isReleaseRef({ text, pinned }, pinVars) {
	const variable = /^\$\{?(\w+)\}?$/.exec(text)?.[1];
	return (
		pinned ||
		RELEASE_REF.test(text) ||
		(variable !== undefined && pinVars.has(variable))
	);
}

/**
 * @param {ReadWord[]} assignments
 * @param {Set<string>} pinVars
 */
function recordPinVars(assignments, pinVars) {
	for (const word of assignments) {
		const [name = "", value] = word.text.split(/[=](.*)/s);
		if (value === undefined) continue;
		const pinned =
			word.pinned ||
			value.includes(PIN_FILE) ||
			isReleaseRef({ text: value, pinned: false }, pinVars);
		if (pinned) pinVars.add(name);
		else pinVars.delete(name);
	}
}

/**
 * @param {ReadWord[]} scopeWords
 * @param {Set<string>} pinVars
 * @returns {string|null}
 */
function ancestryTestIn(scopeWords, pinVars) {
	const at = commandHeadAt(scopeWords.map(({ text }) => text));
	recordPinVars(at < 0 ? scopeWords : scopeWords.slice(0, at), pinVars);
	if (at < 0) return null;
	const words = scopeWords.slice(at);
	const texts = words.map(({ text }) => text);
	if (DECLARERS.has(texts[0] ?? "")) {
		recordPinVars(words.slice(1), pinVars);
		return null;
	}
	const git = texts.findIndex(
		(w, i) => isGitWord(w) && !isGitWord(texts[i + 1] ?? ""),
	);
	if (git < 0) return null;
	const { sub, rest } = parseGit(texts.slice(git + 1), null, null);
	const flag = ANCESTRY_FLAGS.get(`${sub}`);
	if (
		flag === undefined ||
		!rest.some((w) => w === flag || w.startsWith(`${flag}=`))
	)
		return null;
	const shown = texts.slice(git).join(" ");
	if (sub === "tag") return shown;
	const operands = words
		.slice(words.length - rest.length)
		.filter(({ text }) => !text.startsWith("-"));
	return operands.some((w) => isReleaseRef(w, pinVars)) ? shown : null;
}

/**
 * workflow-core#6616
 * @param {string} command
 * @returns {string|null}
 */
function findAncestryTest(command) {
	/** @type {Set<string>} */
	const pinVars = new Set();
	return firstFound(command, (words) => ancestryTestIn(words, pinVars));
}

const RELEASE_ROOT =
	"a release is a root commit, so no commit on main is its ancestor (workflow-core#6616)";

const buildAncestryFix = () =>
	isCoreRepo()
		? `${releaseContainsCommand(scriptPath("release-contains.js"))}, which prints \`met:\` or \`unmet:\``
		: `a gate on the workflow-core issue that ships the commit, whose check is ${releaseContainsCommand(coreScriptPath("release-contains.js"))}`;

/**
 * @param {string} command
 * @param {string} git
 */
const buildAncestryRefusal = (command, git) =>
	`the \`check:\` \`${command}\` on the \`**Gated on:**\` line tests a release by git ancestry (\`${git}\`): ${RELEASE_ROOT}. Ask the release instead: ${buildAncestryFix()}. Rule: ${docPath("agents/adopter-upgrade.md")} §Which release carries a commit.`;

const GH_WORD = "gh";
const GH_RUN_SUBS = new Set(["run", "workflow"]);
const GH_REPO_NAME = "GH_REPO";
const GH_REPO_ASSIGNED = /^GH_REPO=./;
const REPO_FLAG = /^(?:-R|--repo(?:=|$))/;
const GH_WRAPPERS = new Set(
	"env timeout nice nohup sudo command exec time xargs".split(" "),
);

/** @param {string} w */
const namesGhRepo = (w) => w === GH_REPO_NAME || GH_REPO_ASSIGNED.test(w);

/**
 * @param {string[]} words
 * @returns {boolean}
 */
const exportsGhRepo = ([head, ...rest]) =>
	(head === "export" || (head === "declare" && rest.includes("-x"))) &&
	rest.some(namesGhRepo);

/**
 * @param {string} w
 * @returns {boolean}
 */
const isWrapperWord = (w) =>
	GH_WRAPPERS.has(w) || /^-|^\d/.test(w) || ASSIGNMENT.test(w);

/**
 * @param {string[]} texts
 * @param {{ghRepoExported: boolean}} shell
 * @returns {string|null}
 */
function repolessGhRunIn(texts, shell) {
	const at = commandHeadAt(texts);
	if (at < 0) return null;
	const words = texts.slice(at);
	if (DECLARERS.has(words[0] ?? "")) {
		if (exportsGhRepo(words)) shell.ghRepoExported = true;
		return null;
	}
	const gh = words.findIndex(
		(w) => !isWrapperWord(w) || path.posix.basename(w) === GH_WORD,
	);
	if (gh < 0 || path.posix.basename(words[gh] ?? "") !== GH_WORD) return null;
	if (!GH_RUN_SUBS.has(words[gh + 1] ?? "") || shell.ghRepoExported)
		return null;
	if (texts.slice(0, at + gh).some((w) => GH_REPO_ASSIGNED.test(w)))
		return null;
	const call = words.slice(gh);
	return call.some((w) => REPO_FLAG.test(w)) ? null : call.join(" ");
}

/**
 * @param {string} command
 * @returns {string|null}
 */
function findRepolessGhRun(command) {
	const shell = { ghRepoExported: false };
	return firstFound(command, (words) =>
		repolessGhRunIn(
			words.map(({ text }) => text),
			shell,
		),
	);
}

/**
 * @param {string} gh
 * @param {string} root
 * @returns {{gh: string, code: string, tracker: string}|null}
 */
function trackerRunsOf(gh, root) {
	if (!isCodeApartFromTracker({ root })) return null;
	const code = resolveKey("codeRepo", { root });
	const tracker = resolveKey("tracker", { root });
	return typeof code === "string" && typeof tracker === "string"
		? { gh, code, tracker }
		: null;
}

/**
 * @param {string} command
 * @param {string} root
 * @returns {{state: string, reading: string}|null}
 */
function shapeReadingOf(command, root) {
	const git = findAncestryTest(command);
	if (git !== null)
		return {
			state: RELEASE_ANCESTRY,
			reading: `tests a release by git ancestry: \`${git}\`\n${RELEASE_ROOT}\nask the release instead: ${buildAncestryFix()}`,
		};
	const gh = findRepolessGhRun(command);
	const runs = gh === null ? null : trackerRunsOf(gh, root);
	if (runs === null) return null;
	return {
		state: TRACKER_RUNS,
		reading: `\`${runs.gh}\` names no repo, so it reads ${runs.tracker}'s Actions runs, never ${runs.code}'s\nadd \`-R ${runs.code}\` to it`,
	};
}

/**
 * @param {string} command
 * @param {() => ReturnType<typeof readCheckTree>} treeOf
 * @returns {string|null}
 */
function shapeFaultOf(command, treeOf) {
	const git = findAncestryTest(command);
	if (git !== null) return buildAncestryRefusal(command, git);
	const unfetched = unfetchedCheckout(command);
	if (unfetched !== null) return buildUnfetchedRefusal(command, unfetched);
	const gh = findRepolessGhRun(command);
	if (gh === null) return null;
	const where = treeOf();
	const runs = "why" in where ? null : trackerRunsOf(gh, where.root);
	return runs === null
		? null
		: `the \`check:\` \`${command}\` on the \`**Gated on:**\` line runs \`${runs.gh}\` with no \`-R\`, so it reads ${runs.tracker}'s Actions runs, never ${runs.code}'s, and its reading never moves (workflow-core#7851). Add \`-R ${runs.code}\`. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`;
}

/**
 * @param {string} [repo]
 * @returns {{root: string, env?: NodeJS.ProcessEnv} | {why: string}}
 */
function readCheckTree(repo) {
	const host = hostRoot();
	if (!repo || isSameRepo(readHostTracker(host), repo)) return { root: host };
	const checkout = readCheckoutTracking(repo, homeDir());
	return "why" in checkout
		? checkout
		: { root: checkout.root, env: buildCheckoutEnv(checkout.root) };
}

/**
 * @param {string} line
 * @returns {{command: string} | {refusal: string} | null}
 */
function readCheck(line) {
	const gateOn = gateOnOf(line);
	if (gateOn?.malformed)
		return lateCheckAt(gateOn.raw) === null
			? null
			: { refusal: buildLateCheckRefusal(gateOn) };
	if (!gateOn?.command) return null;
	const u = unwrap(gateOn.command);
	return u.ok
		? { command: u.command }
		: { refusal: buildSilentRefusal(gateOn.command, u.why, "NOT-A-COMMAND") };
}

/**
 * @param {string} before
 * @param {string} after
 * @param {{run: boolean, repo?: string, issue?: number, timeoutMs?: number,
 *   now?: number}} opts
 * @returns {{refusals: string[], warnings: string[]}}
 */
function addedCheckVerdict(
	before,
	after,
	{ run, repo, issue, timeoutMs = DEFAULT_TIMEOUT_S * 1000, now = clockNow() },
) {
	/** @type {string[]} */
	const refusals = [];
	/** @type {string[]} */
	const warnings = [];
	/** @type {ReturnType<typeof readCheckTree> | undefined} */
	let where;
	const treeOf = () => {
		where ??= readCheckTree(repo);
		return where;
	};
	for (const line of parseAddedGateLines(before, after)) {
		const u = readCheck(line);
		if (u === null) continue;
		if ("refusal" in u) {
			refusals.push(u.refusal);
			continue;
		}
		const shapeFault = shapeFaultOf(u.command, treeOf);
		if (shapeFault !== null) {
			refusals.push(shapeFault);
			continue;
		}
		const gate = buildHistoryGate(line, after, u.command, { repo, issue, now });
		if (!run) {
			projectGate(gate, null, { refusals, warnings });
			warnings.push(
				`The \`check:\` \`${u.command}\` was not run here, so nothing says it prints a reading. Run \`node ${scriptPath("check-gates.js")} --issue <n>\` once it is filed; a NO-OUTPUT or DEAD row there, or a reading with no line opening \`met:\` or \`unmet:\` and no \`<a> of <b>\` count, is a check to rewrite so that it prints what it saw and a verdict, for example ${PRINTING_FIX} or ${COUNT_FIX}.`,
			);
			continue;
		}
		where = treeOf();
		if ("why" in where) {
			refusals.push(
				`the \`check:\` \`${u.command}\` on the \`**Gated on:**\` line was not run: ${where.why}. Clone ${repo} there with its \`.claude/workflow-core.json\`, or write the line from its checkout.`,
			);
			continue;
		}
		const reading = judgeRun(u.command, where, timeoutMs, {
			refusals,
			warnings,
		});
		if (reading !== null) judgeCountGate(gate, reading, { refusals, warnings });
	}
	return { refusals, warnings };
}

/**
 * @param {HistoryGate} gate
 * @param {string} reading
 * @param {{refusals: string[], warnings: string[]}} verdict
 */
function judgeCountGate(gate, reading, verdict) {
	const unopened = judgeUnopenedCount(gate.command, reading, gate.now);
	if (unopened !== null) verdict.refusals.push(unopened);
	projectGate(gate, reading, verdict);
}

/** @param {string} reading */
const shownLine = (reading) =>
	reading.replace(/\n[\s\S]*/, "").slice(0, SHOWN_READING_CHARS);

/**
 * workflow-core#8750
 * @param {string} command
 * @param {string} reading
 * @param {number} now
 * @returns {string|null}
 */
function judgeUnopenedCount(command, reading, now) {
	const counts = parseCounts(reading);
	if (!counts.some((c) => c.a === 0) || isEventReading(counts)) return null;
	const dates = (command.match(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g) ?? [])
		.map(parseInstant)
		.filter((at) => at !== null);
	if (dates.length === 0) return null;
	const opens = Math.min(...dates);
	if (opens - now <= RATE_WINDOW_DAYS * DAY_MS) return null;
	return `the count gate \`${command}\` on the \`**Gated on:**\` line reads \`${shownLine(reading)}\`, and its count does not open until ${dayOf(opens)}, over ${RATE_WINDOW_DAYS} days ahead, so the daily stale-ticket run would report it unmoved (workflow-core#8750). Until ${dayOf(opens)}, have the command print \`unmet: <event> not yet\` with no count; from then on it prints \`<a> of <b>\`. Where that date ends the window, name the window's start date in the command too. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`;
}

/** @param {number} n */
const roundTo = (n) => Number(n.toFixed(2));

/** @param {number} at */
const dayOf = (at) => new Date(at).toISOString().slice(0, 10);

const WAYS_OUT = `Re-size or re-measure the gate, or take the longer wait to the founder as a question round and cite it in the \`**Gate basis:**\` as \`${LONGER_WAIT_FORM}\``;

const BOUND_CITE = `the ${BOUND_DAYS}-day bound (workflow-core#5687 Q1: "Nothing should need more than a week")`;

/**
 * @typedef {{repo: string, issue: number|null, command: string, basis: string,
 *   now: number}} HistoryGate
 */

/**
 * @param {string} line
 * @param {string} after
 * @param {string} command
 * @param {{repo?: string, issue?: number, now: number}} opts
 * @returns {HistoryGate}
 */
const buildHistoryGate = (line, after, command, { repo, issue, now }) => ({
	repo: repo ?? readHostTracker(hostRoot()) ?? "",
	issue: issue ?? null,
	command,
	basis: basisOf(after.slice(after.indexOf(line))) ?? "",
	now,
});

/**
 * @param {HistoryGate} gate
 * @param {string|null} reading
 * @returns {{rows: import("./gate-projection.js").HistoryRow[],
 *   counts: {a: number, b: number}[], shown: string}}
 */
function readGateHistory(gate, reading) {
	const rows = readHistory(gate);
	const latest = (rows.at(-1)?.counts ?? []).map(({ a, b }) => ({ a, b }));
	const counts = reading === null ? latest : parseCounts(reading);
	const shown = reading ?? counts.map(({ a, b }) => `${a} of ${b}`).join(", ");
	return { rows, counts, shown };
}

/**
 * @param {HistoryGate} gate
 * @param {string|null} reading
 * @param {{refusals: string[], warnings: string[]}} verdict
 */
function projectGate(gate, reading, { refusals, warnings }) {
	let history;
	try {
		history = readGateHistory(gate, reading);
	} catch (e) {
		warnings.push(
			`The gate history could not be read (${parseErrorFirstLine(e)}), so the count gate \`${gate.command}\` was not projected.`,
		);
		return;
	}
	if (reading !== null) {
		const fault = recordReading({ ...gate, reading, at: gate.now });
		if (fault !== null)
			warnings.push(
				`The reading of \`${gate.command}\` was not added to the gate history (${fault}).`,
			);
	}
	const { rows, counts, shown } = history;
	const bound = judgeBound(rows, counts, gate);
	if (bound.verdict === "unreachable")
		refusals.push(
			buildUnreachableRefusal(gate.command, shown, bound.projection),
		);
	else if (bound.verdict === "unprojected")
		warnings.push(
			`The count gate \`${gate.command}\` has under ${MIN_REFUSE_DAYS} days of reading history and its basis states no expected time, so nothing projects its met date yet; the daily stale-ticket run projects it once it has a day of readings (workflow-core#5861).`,
		);
	else if (bound.verdict === "stated-past-bound")
		refusals.push(
			`the count gate \`${gate.command}\` on the \`**Gated on:**\` line has a \`**Gate basis:**\` whose pass clause expects ${bound.days} days, past ${BOUND_CITE}. ${WAYS_OUT}. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`,
		);
}

/**
 * @param {string} command
 * @param {string} shown
 * @param {{metAt: number|null, ratePerDay: number, spanDays: number,
 *   remaining: number, a: number}} p
 */
function buildUnreachableRefusal(command, shown, p) {
	const met =
		p.metAt === null ? "never at this rate" : `met on ${dayOf(p.metAt)}`;
	return `the count gate \`${command}\` on the \`**Gated on:**\` line reads \`${shownLine(shown)}\`; at its measured rate of ${roundTo(p.ratePerDay)} a day over ${roundTo(p.spanDays)} days its ${roundTo(p.remaining)} remaining are ${met}, past ${BOUND_CITE}. At that rate it reaches ${roundTo(reachableFloor(p.a, p.ratePerDay))} within ${BOUND_DAYS} days. ${WAYS_OUT}. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`;
}

/**
 * @param {string} command
 * @param {{root: string, env?: NodeJS.ProcessEnv}} where
 * @param {number} timeoutMs
 * @param {{refusals: string[], warnings: string[]}} verdict
 * @returns {string|null}
 */
function judgeRun(command, where, timeoutMs, { refusals, warnings }) {
	let r;
	try {
		r = runCheckCommand(command, timeoutMs, where.root, where.env);
	} catch (e) {
		warnings.push(
			`The \`check:\` \`${command}\` could not be run (${parseErrorFirstLine(e)}), so nothing says it prints a reading.`,
		);
		return null;
	}
	if (r.state === "NO-OUTPUT" || r.state === "DEAD")
		refusals.push(buildSilentRefusal(command, r.reading, r.state));
	else if (r.state === "READING" && parseVerdict(r.reading) === null)
		refusals.push(buildNoVerdictRefusal(command, r.reading));
	else if (r.state === "OVER-BUDGET")
		warnings.push(
			`The \`check:\` \`${command}\` ran past its ${Math.round(timeoutMs / 1000)} s budget, so the gate sweep will read it as OVER-BUDGET and its judge will run it by hand. Where it is not meant to run that long, make it print what it saw sooner.`,
		);
	return r.state === "READING" ? r.reading : null;
}

/** @param {{raw: string, reason: string}} gateOn */
const buildLateCheckRefusal = ({ raw, reason }) =>
	`the \`**Gated on:**\` line \`${raw}\` is malformed (${reason}) and carries a \`check:\` after its \`abandon if:\`, so that check was not tested (workflow-core#8586). Write one of each, in this order: \`**Gated on:** <condition> — check: <command> — abandon if: <clause>\`. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`;

/**
 * @param {string} command
 * @param {string} what
 * @param {string} state
 */
const buildSilentRefusal = (command, what, state) =>
	`the \`check:\` \`${command}\` on the \`**Gated on:**\` line reads as ${state} (${what}), so the gate sweep gets no reading to judge (workflow-core#3487). Make the command print what it saw, for example ${PRINTING_FIX}. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`;

/**
 * @param {string} command
 * @param {string} reading
 */
const buildNoVerdictRefusal = (command, reading) =>
	`the \`check:\` \`${command}\` on the \`**Gated on:**\` line prints \`${shownLine(reading)}\`, which carries no verdict (workflow-core#5756). Open a line with \`met:\` or \`unmet:\`, for example ${PRINTING_FIX}, or print a count against its threshold as \`<a> of <b>\`, for example ${COUNT_FIX}. Rule: ${docPath("agents/issue-tracker.md")} §Gating an issue.`;

module.exports = {
	DEFAULT_TIMEOUT_S,
	NOT_STATED,
	RUNS_BY_DUE,
	PRINTING_FIX,
	REPAIR_STATES,
	SHAPE_STATES,
	addedCheckVerdict,
	parseVerdict,
	runCheckCommand,
	shapeReadingOf,
	unwrap,
};
