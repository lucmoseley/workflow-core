const path = require("node:path");
const {
	isElsewhere,
	parseNpmArgv,
	scriptOfNpmArgv,
} = require("./npm-options.js");
const {
	COLLECTED_TEST,
	JS_TEST_FILE,
	PY_COLLECTED_TEST,
} = require("./test-kind.mts");
const { asObject } = require("./json-shape.mts");
const {
	COVERAGE,
	NPM,
	PYTEST_WRAPPER,
	QUEUE_RUNNER,
	VITEST,
	VITEST_WRAPPER,
	isNodeName,
	isPytestName,
	isPythonName,
	npxTargetAt,
} = require("./launch-spellings.mts");

/**
 * @typedef {"npm-vitest" | "npm-watch" | "npm-py" | "wrapper" | "other"} LaunchKind
 * @typedef {import("./launch-spellings.mts").LaunchForm} LaunchForm
 * @typedef {"pytest" | "unittest" | "node-test" | "other"} OtherSuite
 * @typedef {{ kind: LaunchKind, script: string, ownAt: number[],
 *   elsewhere: boolean, queueRun: QueueRun | null, args?: string[] }} Launch
 * @typedef {{ script: string, command: string[] }} QueueRun
 * @typedef {object} LaunchPorts
 * @property {() => string[]} runners
 * @property {(script: string) => boolean} isWrapperScript
 * @property {() => Record<string, unknown> | null} [packageScripts]
 */

const afterSlash = (/** @type {string} */ w) => w.slice(w.lastIndexOf("/") + 1);

/** @param {number} from @param {number} to */
const span = (from, to) =>
	Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

/**
 * @template T
 * @param {Pick<Launch, "ownAt">} launch
 * @param {T[]} words
 * @returns {T[]}
 */
const launchOwnWords = (launch, words) =>
	launch.ownAt.flatMap((i) => words.slice(i, i + 1));

/** @param {Launch} launch @param {string[]} words */
const pytestRunWords = (launch, words) =>
	launch.args ?? launchOwnWords(launch, words);

/** @param {QueueRun | null} queueRun @returns {Launch} */
const buildOtherLaunch = (queueRun) => ({
	kind: "other",
	script: "",
	ownAt: [],
	elsewhere: false,
	queueRun,
});

/**
 * @param {string[]} words
 * @returns {string[] | null}
 */
function coverageArgs(words) {
	const [command, ...rest] = words;
	if (command === undefined) return null;
	const name = afterSlash(command);
	if (name === COVERAGE) return rest;
	if (!isPythonName(name)) return null;
	const { interpreterProgram } = require("./shell-words.js");
	const program = interpreterProgram(name, rest);
	if (program?.module?.name === COVERAGE)
		return rest.slice(program.module.argsAt);
	const operandAt = program?.operandAt ?? null;
	if (operandAt === null) return null;
	const script = rest[operandAt];
	return script !== undefined && afterSlash(script) === COVERAGE
		? rest.slice(operandAt + 1)
		: null;
}

// https://coverage.readthedocs.io/en/latest/commands/cmd_run.html#execution-coverage-run —
// its options end at the first operand: the script, or the module under `-m`
const COVERAGE_RUN_VALUED_FLAGS = new Set([
	"--concurrency",
	"--context",
	"--data-file",
	"--debug",
	"--include",
	"--omit",
	"--rcfile",
	"--save-signal",
	"--source",
]);
const COVERAGE_MODULE_FLAG = /^(?:--module|-[aLhp]*m[aLhmp]*)$/;

/**
 * @param {string[]} words
 * @returns {string[]}
 */
function unwrapCoverageRun(words) {
	const args = coverageArgs(words);
	if (args?.[0] !== "run") return words;
	let module = false;
	let at = 1;
	for (let flag = args[at]; flag?.startsWith("-"); flag = args[++at]) {
		if (COVERAGE_MODULE_FLAG.test(flag)) module = true;
		if (COVERAGE_RUN_VALUED_FLAGS.has(flag)) at++;
	}
	return ["python3", ...(module ? ["-m"] : []), ...args.slice(at)];
}

/**
 * @typedef {{ script: string, operands: string[], python: boolean }} ScriptLaunch
 * @typedef {import("./shell-words.js").InterpreterProgram} InterpreterProgram
 */

/**
 * @param {string[]} given
 * @returns {{ suite: OtherSuite | null } | ScriptLaunch}
 */
function launchHead(given) {
	const [command, ...rest] = unwrapCoverageRun(given);
	if (command === undefined) return { suite: null };
	const name = afterSlash(command);
	if (isPytestName(name)) return { suite: "pytest" };
	const {
		SHELLS,
		interpreterProgram,
		shellScriptAt,
	} = require("./shell-words.js");
	if (SHELLS.includes(name))
		return scriptLaunchAt(rest, shellScriptAt(rest), false);
	const node = isNodeName(name);
	const program =
		node || isPythonName(name) ? interpreterProgram(name, rest) : null;
	return program
		? interpreterHead(program, rest, node)
		: { script: command, operands: rest, python: false };
}

/**
 * @param {string[]} words
 * @param {number | null} at
 * @param {boolean} python
 * @returns {{ suite: null } | ScriptLaunch}
 */
function scriptLaunchAt(words, at, python) {
	const script = at === null ? undefined : words[at];
	return at === null || script === undefined
		? { suite: null }
		: { script, operands: words.slice(at + 1), python };
}

/**
 * @param {InterpreterProgram} program
 * @param {string[]} words
 * @param {boolean} node
 * @returns {ReturnType<typeof launchHead>}
 */
function interpreterHead(program, words, node) {
	const suite = flagSuite(program, node);
	return suite === undefined
		? scriptLaunchAt(words, program.operandAt, !node)
		: { suite };
}

/**
 * @param {string[]} words
 * @param {() => string[]} runners
 * @returns {OtherSuite | null}
 */
function otherSuiteOf(words, runners) {
	const head = launchHead(words);
	if ("suite" in head) return head.suite;
	const base = afterSlash(head.script);
	if (head.python && base === "pytest") return "pytest";
	if (head.python && PY_COLLECTED_TEST.test(base)) return "other";
	return isDeclared(head.script, runners) ? "other" : null;
}

/** @param {string} script @param {() => string[]} runners */
const isDeclared = (script, runners) =>
	runners().some((r) => r !== "" && (script === r || script.endsWith(`/${r}`)));

/**
 * @param {string[]} words
 * @param {() => string[]} runners
 * @returns {string[] | null}
 */
function declaredRunnerArgs(words, runners) {
	const head = launchHead(words);
	return "script" in head && isDeclared(head.script, runners)
		? head.operands
		: null;
}

/**
 * @param {InterpreterProgram} program
 * @param {boolean} node
 * @returns {OtherSuite | null | undefined}
 */
function flagSuite({ options, module, packageScript }, node) {
	if (packageScript) return null;
	if (node && (options.includes("-c") || options.includes("--check")))
		return null;
	if (node && options.includes("--test")) return "node-test";
	const name = module?.name;
	return name === "pytest" || name === "unittest" ? name : undefined;
}

/** @param {string[]} words @param {() => string[]} runners */
const isOtherRunner = (words, runners) => otherSuiteOf(words, runners) !== null;

/** @param {string} word */
const isTestFileWord = (word) => {
	const at = word.indexOf("::");
	return COLLECTED_TEST.test(at === -1 ? word : word.slice(0, at));
};

/**
 * @param {string[]} words
 * @param {() => string[]} runners
 */
function hasNamedTestFiles(words, runners) {
	const operands = declaredRunnerArgs(words, runners);
	if (operands !== null)
		return operands.length > 0 && operands.every(isTestFileWord); // ruling:R8673-1
	const [command, ...rest] = unwrapCoverageRun(words);
	if (command === undefined) return false;
	const name = afterSlash(command);
	if (isPytestName(name)) return isNamedPytestRun(rest);
	const { interpreterProgram } = require("./shell-words.js");
	const program = interpreterProgram(name, rest);
	if (!program) return false;
	return isNodeName(name)
		? isNamedNodeRun(program, rest)
		: isNamedPythonRun(program, rest);
}

/** @param {InterpreterProgram} program @param {string[]} words */
function isNamedNodeRun({ options, operandAt }, words) {
	if (operandAt === null || !options.includes("--test")) return false;
	const paths = words.slice(operandAt).filter((w) => !w.startsWith("-"));
	return paths.length > 0 && paths.every((w) => JS_TEST_FILE.test(w));
}

/** @param {string[]} words */
const isNativeRun = (words) => isOtherRunner(words, () => []);

/** @param {InterpreterProgram} program @param {string[]} words */
function isNamedPythonRun({ operandAt, module }, words) {
	if (module !== null) {
		const argv = words.slice(module.argsAt);
		if (module.name === "unittest") return isNamedUnittestRun(argv);
		return module.name === "pytest" && isNamedPytestRun(argv);
	}
	const head = scriptLaunchAt(words, operandAt, true);
	if (!("script" in head)) return false;
	const base = afterSlash(head.script);
	return base === "pytest"
		? isNamedPytestRun(head.operands)
		: PY_COLLECTED_TEST.test(base);
}

/** @param {string[]} argv */
function isNamedPytestRun(argv) {
	const paths = pytestPathWords(argv);
	return (
		paths.length > 0 &&
		paths.every((w) => PY_COLLECTED_TEST.test(w.split("::")[0] ?? ""))
	);
}

const UNITTEST_VALUED_FLAGS = new Set(["-k", "--durations"]);
const UNITTEST_MODULE_SEGMENT = /^test_\w+$|^\w+_test$/;

/** @param {string[]} argv */
function isNamedUnittestRun(argv) {
	const targets = argv.filter(
		(w, i) =>
			!w.startsWith("-") && !UNITTEST_VALUED_FLAGS.has(argv[i - 1] ?? ""),
	);
	return targets.length > 0 && targets.every(isUnittestTarget);
}

/** @param {string} word */
function isUnittestTarget(word) {
	if (word.includes("/") || word.endsWith(".py"))
		return PY_COLLECTED_TEST.test(afterSlash(word));
	const segments = word.split(".");
	const end = segments.findIndex((seg) => /^[A-Z]/.test(seg));
	const module = end < 0 ? segments : segments.slice(0, end);
	return UNITTEST_MODULE_SEGMENT.test(module.at(-1) ?? "");
}

/**
 * @param {string | undefined} word
 */
const isVitestWord = (word) =>
	word !== undefined && (word === VITEST || word.endsWith(`/${VITEST}`));

/** @param {string | undefined} word */
const isNpxVitestWord = (word) =>
	isVitestWord(word) || word?.startsWith(`${VITEST}@`) === true;

/**
 * @param {string[]} words
 * @returns {string[] | null}
 */
function bareVitestArgs(words) {
	if (isVitestWord(words[0])) return words.slice(1);
	const at = npxTargetAt(words);
	return at > 0 && isNpxVitestWord(words[at]) ? words.slice(at + 1) : null;
}

/**
 * @param {string[]} words
 * @param {LaunchPorts} ports
 * @returns {LaunchForm | null}
 */
function launchForm(words, ports) {
	if (bareVitestArgs(words) !== null) return "vitest";
	const launch = suiteLaunchKind(words, ports);
	if (launch === null) return null;
	return launch.queueRun ? "queued" : launch.kind;
}

/** @type {Record<string, LaunchKind>} */
const SCRIPT_KINDS = {
	test: "npm-vitest",
	"test:changed": "npm-vitest",
	"test:watch": "npm-watch",
	"test:py": "npm-py",
};

/**
 * @param {string[]} words
 * @param {LaunchPorts} ports
 * @returns {Launch | null}
 */
function suiteLaunchKind(words, ports) {
	if (words.length === 0) return null;
	if (isOtherRunner(words, ports.runners)) return buildOtherLaunch(null);
	const script = packageScriptOf(words);
	if (!script) return nodeLaunch(words, ports);
	return pytestScriptLaunch(words, ports) ?? packageScriptLaunch(script); // ruling:R8745-1
}

/**
 * @param {string[]} words
 * @param {LaunchPorts} ports
 * @returns {Launch | null}
 */
function pytestScriptLaunch(words, ports) {
	const read = readPytestScript(words, ports);
	return read
		? {
				kind: "npm-py",
				script: read.script,
				ownAt: read.ownAt,
				elsewhere: false,
				queueRun: null,
				args: read.given,
			}
		: null;
}

/** @param {string[]} words @returns {ScriptLaunch | null} */
function nodeScriptLaunch(words) {
	if (!isNodeName(afterSlash(words[0] ?? ""))) return null;
	const head = launchHead(words);
	return "script" in head ? pastLauncher(head) : null;
}

/** @param {ScriptLaunch} head @returns {ScriptLaunch} */
function pastLauncher(head) {
	const [script, ...operands] = head.operands;
	return script !== undefined && afterSlash(head.script) === "resolve-core.js"
		? { ...head, script, operands }
		: head;
}

/** @param {ScriptLaunch} head @returns {QueueRun | null} */
function queueRunAt({ script, operands }) {
	if (afterSlash(script) !== QUEUE_RUNNER) return null;
	return { script, command: operands.slice(operands[0] === "--" ? 1 : 0) };
}

/** @param {string[]} words */
function queueRunOf(words) {
	const head = nodeScriptLaunch(words);
	return head && queueRunAt(head);
}

/** @type {Map<string, LaunchKind>} */
const RUNNER_KINDS = new Map([
	[PYTEST_WRAPPER, "npm-py"],
	[VITEST_WRAPPER, "wrapper"],
]);

/**
 * @param {string[]} words
 * @param {LaunchPorts} ports
 * @returns {Launch | null}
 */
function nodeLaunch(words, ports) {
	const head = nodeScriptLaunch(words);
	if (head === null) return null;
	const queueRun = queueRunAt(head);
	if (queueRun)
		return isQueuedLaunch(queueRun.command, ports)
			? buildOtherLaunch(queueRun)
			: null;
	const kind = RUNNER_KINDS.get(afterSlash(head.script));
	if (!kind) return null;
	return {
		kind,
		script: "",
		ownAt: span(words.length - head.operands.length, words.length),
		elsewhere: false,
		queueRun: null,
	};
}

/**
 * @typedef {{ script: string, ownAt: number[],
 *   elsewhereOptions: string[] }} PackageScriptRun
 */

/**
 * @param {string[]} words
 * @returns {PackageScriptRun | null}
 */
function packageScriptOf(words) {
	const name = afterSlash(words[0] ?? "");
	if (name === NPM) return npmScriptOf(words);
	return isNodeName(name) ? nodeScriptOf(name, words) : null;
}

// https://nodejs.org/api/cli.html#--run — a script gets only the words after `--`
/**
 * @param {string} name
 * @param {string[]} words
 * @returns {PackageScriptRun | null}
 */
function nodeScriptOf(name, words) {
	const { interpreterProgram } = require("./shell-words.js");
	const run = interpreterProgram(name, words.slice(1))?.packageScript;
	if (run?.name === undefined) return null;
	const dash = words.indexOf("--", run.argsAt + 1);
	const ownAt = dash < 0 ? [] : span(dash + 1, words.length);
	return { script: run.name, ownAt, elsewhereOptions: [] };
}

// https://docs.npmjs.com/cli/v11/commands/npm-run-script — a script gets only
// the operands after its name and every word after `--`
/**
 * @param {string[]} words
 * @returns {PackageScriptRun | null}
 */
function npmScriptOf(words) {
	if (words[1] === "test:py")
		return {
			script: "test:py",
			ownAt: span(2, words.length),
			elsewhereOptions: [],
		};
	const given = words.map((value, i) => ({ value, i })).slice(1);
	const run = scriptOfNpmArgv(given);
	if (!run) return null;
	const { options, operands } = parseNpmArgv(given);
	const at = operands.findIndex(({ from }) => from === run.from);
	const ownAt = operands
		.slice(at + 1)
		.filter(typedAsOperand)
		.map(({ from }) => from.i);
	return {
		script: run.script,
		ownAt,
		elsewhereOptions: options.filter(isElsewhere),
	};
}

/** @param {{ value: string, from: { value: string } }} operand */
const typedAsOperand = ({ value, from }) => value === from.value;

/** @param {PackageScriptRun} run @returns {Launch | null} */
function packageScriptLaunch({ script, ownAt, elsewhereOptions }) {
	const kind = Object.hasOwn(SCRIPT_KINDS, script)
		? SCRIPT_KINDS[script]
		: undefined;
	if (!kind) return null;
	const elsewhere = elsewhereOptions.length > 0;
	return { kind, script, ownAt, elsewhere, queueRun: null };
}

// lucmoseley/mantahostels#313 measured ~7% gain from `-n 2` on the 2-vCPU CI runner
const TEST_PY_WORKERS = 2;

const PYTEST_VALUED_FLAGS = new Set([
	"-c",
	"-k",
	"-m",
	"-n",
	"-o",
	"-p",
	"-r",
	"-W",
	"--basetemp",
	"--capture",
	"--color",
	"--confcutdir",
	"--deselect",
	"--dist",
	"--durations",
	"--ignore",
	"--ignore-glob",
	"--import-mode",
	"--junitxml",
	"--log-cli-level",
	"--log-file",
	"--log-level",
	"--maxfail",
	"--maxprocesses",
	"--numprocesses",
	"--rootdir",
	"--tb",
	"--timeout",
]);

/** @param {string[]} argv */
function pytestPathWords(argv) {
	return argv.filter(
		(w, i) => !w.startsWith("-") && !PYTEST_VALUED_FLAGS.has(argv[i - 1] ?? ""),
	);
}

const UNREAD_BODY = /[;&|<>()`$\\'"*?{}\n#]/;
const ASSIGNMENT = /^\w+=/;
const PYTEST_PLAIN_FLAGS = new Set([
	"--exitfirst",
	"--quiet",
	"--strict-markers",
	"--verbose",
	"-q",
	"-s",
	"-v",
	"-vv",
	"-x",
]);

/** @param {string} word @param {number} i @param {string[]} argv */
const isKnownPytestWord = (word, i, argv) =>
	!word.startsWith("-") ||
	PYTEST_PLAIN_FLAGS.has(word) ||
	PYTEST_VALUED_FLAGS.has(word.split("=")[0] ?? "") ||
	PYTEST_VALUED_FLAGS.has(argv[i - 1] ?? "") ||
	/^-n(\d+|auto)$/.test(word);

/**
 * @param {Record<string, unknown>} scripts
 * @param {string} script
 * @returns {string[] | null}
 */
function parsePytestWrapperArgs(scripts, script) {
	const body = scripts[script];
	if (typeof body !== "string" || UNREAD_BODY.test(body)) return null;
	if (`pre${script}` in scripts || `post${script}` in scripts) return null;
	const words = body.trim().split(/\s+/);
	const at = words.findIndex((w) => !ASSIGNMENT.test(w));
	if (words.slice(0, at).some((w) => w.startsWith("PYTEST_"))) return null;
	const head = nodeScriptLaunch(words.slice(at));
	return head && afterSlash(head.script) === PYTEST_WRAPPER
		? head.operands
		: null;
}

/**
 * @param {string[]} words
 * @param {LaunchPorts} ports
 * @returns {PackageScriptRun & { given: string[] } | null}
 */
function readPytestScript(words, { packageScripts }) {
	const run = packageScriptOf(words);
	if (!run || run.elsewhereOptions.length > 0) return null;
	const scripts = packageScripts?.();
	const args = scripts ? parsePytestWrapperArgs(scripts, run.script) : null;
	if (args === null) return null;
	const typed = launchOwnWords(run, words);
	const given = [...args, ...(typed[0] === "--" ? typed.slice(1) : typed)];
	return { ...run, given };
}

/**
 * @param {string[]} words
 * @param {LaunchPorts} ports
 * @returns {string[]}
 */
function asPytestRun(words, ports) {
	const given = readPytestScript(words, ports)?.given;
	if (!given) return words;
	const own = given.length === 1 && given[0] === "--full" ? [] : given;
	if (!own.every(isKnownPytestWord)) return words;
	const counted = own.some((w) => /^(-n|--numprocesses)/.test(w));
	return ["pytest", ...(counted ? [] : ["-n", `${TEST_PY_WORKERS}`]), ...own];
}

/** @param {string[]} argv */
function isWholePytestRun(argv) {
	const own = argv[0] === "--" ? argv.slice(1) : argv;
	if (own.length === 0) return false;
	return !isNamedPytestRun(own);
}

/** @param {string[]} words @param {LaunchPorts} ports */
function isQueuedLaunch(words, ports) {
	if (words.length === 0) return false;
	const { unwrapArgv } = require("./shell-parse.js");
	return unwrapArgv(words).some(
		({ words: inner }) => inner.length > 0 && isQueueable(inner, ports),
	);
}

/** @param {string[]} words @param {LaunchPorts} ports */
function isQueueable(words, ports) {
	const launch = suiteLaunchKind(words, ports);
	if (launch?.kind === "other") return launch.queueRun === null;
	if (launch?.kind === "npm-py") return true;
	if (launch?.kind === "npm-vitest")
		return !ports.isWrapperScript(launch.script);
	return false;
}

/**
 * @typedef {(queueRun: QueueRun) => boolean} LiveReads
 * @typedef {Pick<import("./shell-parse.js").WalkPorts, "cwd" | "fallbackCwd">
 *   & Pick<PackageReads, "readAt">
 *   & { isLiveRead: (words: readonly string[], cwd: string) => boolean }} LiveReadPorts
 */

/**
 * @param {LiveReadPorts} call
 * @param {string[]} spans
 * @returns {{ noteExports: (cmd: { runs: () => { words: string[] }[] }) => void,
 *   readsFor: (run: RunDirs & import("./shell-words.js").RunEnv, leading: string[]) => LiveReads }}
 */
function buildLiveReads(call, spans) {
	const { QUOTED, lastValue, typedWord } = require("./shell-words.js");
	const { walkStart } = require("./shell-parse.js");
	const callCwd = walkStart(call);
	/** @type {string[]} */
	const exports = [];
	/** @param {{ runs: () => { words: string[] }[] }} cmd */
	const noteExports = (cmd) => {
		for (const { words } of cmd.runs())
			if (words[0] === "export") exports.push(...words.slice(1));
	};
	/** @type {ReturnType<typeof buildLiveReads>["readsFor"]} */
	const readsFor = (run, leading) => (queueRun) => {
		const { PATH_VARS } = require("./live-tree-words.mts");
		const pathVars = PATH_VARS.flatMap((name) => {
			const value =
				lastValue(name, leading, run) ??
				exports
					.findLast((word) => word.startsWith(`${name}=`))
					?.slice(name.length + 1);
			return value === undefined ? [] : [typedWord(value, spans)];
		});
		const read = [...queueRun.command, ...pathVars];
		const dirs = run.dirs().map((dir) => dir || callCwd);
		return (
			read.some((word) => word.includes(QUOTED)) ||
			dirs.some(
				(dir) =>
					isOldQueueRun(path.resolve(dir, queueRun.script), call.readAt) ||
					call.isLiveRead(read, dir),
			)
		);
	};
	return { noteExports, readsFor };
}

/**
 * @param {string} script
 * @param {PackageReads["readAt"]} readAt
 */
const isOldQueueRun = (script, readAt) =>
	readAt(script).state === "read" &&
	readAt(path.join(path.dirname(script), "lib", "launch-snapshot.mts"))
		.state === "absent";

/**
 * @param {Launch} launch
 * @param {string[]} words
 * @param {LiveReads} isLive
 */
const isSnapshotLaunch = (launch, words, isLive) => {
	if (launch.queueRun) return !isLive(launch.queueRun);
	const { isSnapshotArgv } = require("./launch-route.js");
	return (
		(launch.kind === "wrapper" || launch.kind === "npm-vitest") &&
		!launch.elsewhere &&
		isSnapshotArgv(launchOwnWords(launch, words))
	);
};

const TEST_TIMEOUT_ESCAPE_VAR = "WFC_TEST_TIMEOUT";

/**
 * @param {object} at
 * @param {Launch} at.launch
 * @param {string[]} at.words
 * @param {LiveReads} at.isLive
 * @param {(script: string) => boolean} at.callsWrapper
 * @param {string[]} at.leading
 * @param {import("./shell-parse.js").CommandRun} at.run
 * @param {string[]} at.spans
 */
const isTimedSnapshot = ({
	launch,
	words,
	isLive,
	callsWrapper,
	leading,
	run,
	spans,
}) => {
	const { carriesVar } = require("./shell-words.js");
	return (
		isSnapshotLaunch(launch, words, isLive) &&
		(launch.queueRun !== null ||
			launch.kind === "wrapper" ||
			callsWrapper(launch.script)) &&
		!carriesVar(TEST_TIMEOUT_ESCAPE_VAR, leading, run, spans)
	);
};

/** @param {string | null} body */
const hasWrapperCall = (body) => !body || body.includes(VITEST_WRAPPER);

/**
 * @param {import("./file-read.js").FileRead<string>} got
 * @param {(fault: string) => void} say
 * @returns {Record<string, unknown> | null}
 */
function parsePackageScripts(got, say) {
	if (got.state === "absent") return null;
	if (got.state === "unreadable") {
		say("package.json unreadable");
		return null;
	}
	try {
		return asObject(asObject(JSON.parse(got.data))?.scripts) ?? {};
	} catch {
		say("package.json is not JSON");
		return null;
	}
}

/**
 * @typedef {object} PackageReads
 * @property {(file: string) => import("./file-read.js").FileRead<string>} readAt
 * @property {(dir: string) => boolean} isDir
 * @property {(what: string) => void} log
 */

/**
 * @typedef {{ dirs: () => readonly string[] }} RunDirs
 * @typedef {(run: RunDirs) => LaunchPorts
 *   & { callsWrapper: (script: string) => boolean }} RunLaunchPorts
 * @typedef {Pick<import("./shell-parse.js").WalkPorts, "cwd" | "fallbackCwd">
 *   & PackageReads} CallReads
 * @typedef {(scripts: Record<string, unknown> | null, script: string) => boolean} ScriptJudge
 */

/**
 * @param {CallReads} call
 * @param {() => string[]} runners
 * @returns {RunLaunchPorts}
 */
function buildRunLaunchPorts(call, runners) {
	const scriptsAt = buildScriptsReader(
		call,
		"`--queue` offered without knowing whether its npm scripts run run-vitest.js, and a package script's run read as no pytest run",
	);
	const wrapperCheckFor = buildRunScriptCheck(scriptsAt, (scripts, script) => {
		if (!scripts) return true;
		const body = scripts[script];
		return hasWrapperCall(typeof body === "string" ? body : null);
	});
	const callsWrapperFor = buildRunScriptCheck(scriptsAt, isWrapperCall);
	return (run) => ({
		runners,
		isWrapperScript: wrapperCheckFor(run),
		callsWrapper: callsWrapperFor(run),
		packageScripts: () => scriptsAt(run.dirs()[0] ?? ""),
	});
}

/**
 * @param {CallReads} call
 * @returns {(run: RunDirs) => (script: string) => boolean}
 */
const buildCallsWrapperScript = (call) =>
	buildRunScriptCheck(
		buildScriptsReader(call, "no npm script counted as running run-vitest.js"),
		isWrapperCall,
	);

/** @type {ScriptJudge} */
function isWrapperCall(scripts, script) {
	const body = scripts?.[script];
	return typeof body === "string" && body !== "" && hasWrapperCall(body);
}

/**
 * @param {CallReads} call
 * @param {string} consequence
 * @returns {(dir: string) => Record<string, unknown> | null}
 */
function buildScriptsReader(call, consequence) {
	const { walkStart } = require("./shell-parse.js");
	const callCwd = walkStart(call);
	/** @type {Map<string, Record<string, unknown> | null>} */
	const byDir = new Map();
	return (given) => {
		const dir = given || callCwd;
		let scripts = byDir.get(dir);
		if (scripts === undefined) {
			scripts = readNpmPrefixScripts(dir, call, consequence);
			byDir.set(dir, scripts);
		}
		return scripts;
	};
}

/**
 * @param {ReturnType<typeof buildScriptsReader>} scriptsAt
 * @param {ScriptJudge} judge
 * @returns {(run: RunDirs) => (script: string) => boolean}
 */
function buildRunScriptCheck(scriptsAt, judge) {
	return (run) => (script) =>
		run.dirs().some((dir) => judge(scriptsAt(dir), script));
}

// https://docs.npmjs.com/cli/v11/configuring-npm/folders#more-information — the
// first folder up holding a package.json or node_modules is npm's prefix
/**
 * @param {string} dir
 * @param {PackageReads} reads
 * @param {string} consequence
 * @returns {Record<string, unknown> | null}
 */
function readNpmPrefixScripts(dir, { readAt, isDir, log }, consequence) {
	for (let at = path.resolve(dir); ; at = path.dirname(at)) {
		const got = readAt(path.join(at, "package.json"));
		if (got.state !== "absent" || isDir(path.join(at, "node_modules")))
			return parsePackageScripts(got, (fault) =>
				log(`${fault} in ${at} — ${consequence}`),
			);
		if (path.dirname(at) === at) return null;
	}
}

/** @type {LaunchPorts} */
const NO_HOST_PORTS = { runners: () => [], isWrapperScript: () => false };

/** @type {LaunchPorts} */
const ASSUMED_WRAPPER_PORTS = { ...NO_HOST_PORTS, isWrapperScript: () => true };

module.exports = {
	ASSUMED_WRAPPER_PORTS,
	NO_HOST_PORTS,
	asPytestRun,
	bareVitestArgs,
	buildLiveReads,
	launchForm,
	otherSuiteOf,
	afterSlash,
	isOtherRunner,
	launchOwnWords,
	pytestRunWords,
	packageScriptOf,
	unwrapCoverageRun,
	nodeScriptLaunch,
	queueRunOf,
	readPytestScript,
	suiteLaunchKind,
	isQueueable,
	isWholePytestRun,
	isNamedPytestRun,
	hasNamedTestFiles,
	isNativeRun,
	isTestFileWord,
	declaredRunnerArgs,
	pytestPathWords,
	TEST_PY_WORKERS,
	buildCallsWrapperScript,
	buildRunLaunchPorts,
	isTimedSnapshot,
	TEST_TIMEOUT_ESCAPE_VAR,
};
