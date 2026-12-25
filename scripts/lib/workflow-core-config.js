const fs = require("node:fs");
const path = require("node:path");
const { GIT_TIMEOUT_MS, execGit } = require("./git.js");
const { noop } = require("./noop.js");
const { isRepoPath, isRepoPathList } = require("./repo-path.js");
const { hostRoot, readGitDirs } = require("./host-root.js");
const { caught, orFallback } = require("./caught.js");
const { readText } = require("./file-read.js");
const { isObject, isStringRecord, isStrings } = require("./json-shape.mts");

/** @type {typeof import("./write-fd.js").writeFd} */
const writeFd = (fd, text) => require("./write-fd.js").writeFd(fd, text);

const CONFIG_PATH = path.posix.join(".claude", "workflow-core.json");

/** @param {string} root */
const hasConfig = (root) => fs.existsSync(path.join(root, CONFIG_PATH));

const KNOWN_CONTRACTS = [1];
const CONTRACT = 1;

const MIGRATIONS_DIR = "migrations";

const PATH_KEYS = /** @type {const} */ ({
	// workflow-core#401
	capacityLadderPath: {
		fallback: "docs/capacity-procurement-ladder.md",
		what: "the capacity ladder",
	},
	// workflow-core#438
	cycleLogPath: { fallback: "docs/cycle-log.md", what: "the cycle log" },
	// workflow-core#452
	brandSheetPath: { fallback: "docs/brand-sheet.md", what: "the brand sheet" },
	// workflow-core#447
	userSettingsSnapshotPath: {
		fallback: "docs/claude-user-settings.md",
		what: "the settings snapshot",
	},
	// workflow-core#455
	pickNextRankingPath: {
		fallback: ".claude/pick-next-ranking.md",
		what: "the pick-next ranking rules",
	},
});
/** @typedef {keyof typeof PATH_KEYS} PathKey */
const PATH_KEY_NAMES = /** @type {PathKey[]} */ (Object.keys(PATH_KEYS));

const OUTPUT_STYLE_DEFAULT = ".claude/output-styles/core-voice.md";

const UPSTREAM_TRACKER = "lucmoseley/workflow-core-tracker";
const UPSTREAM_CODE_REPO = "lucmoseley/workflow-core";

const TRACKER_SHAPE = /^[\w.-]+\/[\w.-]+$/;
const OWN_MISSING_LINE = `WARN ${CONFIG_PATH}: no own tracker resolves, so "corpus" is ${UPSTREAM_TRACKER} alone — declare "corpus" or "tracker"`;

const DEPLOYS = /** @type {const} */ (["vercel"]);
const LANDING_TESTERS = /** @type {const} */ (["auto", "local", "actions"]);
const CI_RUNNERS = /** @type {const} */ (["ubuntu-slim", "ubuntu-24.04-arm"]);
const CI_TOOLS = /** @type {const} */ ([
	"shfmt",
	"ruffFormat",
	"ruffCheck",
	"shellcheck",
	"actionlint",
]);
// GitHub ends a single-CPU runner's job at 15 minutes: https://docs.github.com/en/actions/reference/runners/github-hosted-runners
const SLIM_MAX_MINUTES = 15;

const MODULES = /** @type {const} */ ([
	"roadmap",
	"governance",
	"site",
	"mutation",
	"comments",
]);
const COMMANDS = /** @type {const} */ ([
	"test",
	"lint",
	"typecheck",
	"check",
	"check_staged",
	"helper_check",
	"full_test",
]);
const TEST_CANARY = "testCanary";
const PYTHON_KINDS = /** @type {const} */ ([
	"program",
	"test",
	"library",
	"none",
]);
const KNOWN_KEYS = [
	"contract",
	"founder",
	"tracker",
	"trackerRoots",
	"codeRepo",
	"login",
	"name",
	"corpus",
	"commands",
	"deploy",
	"modules",
	"categories",
	"disabled",
	"overrides",
	"capacityLadder",
	"admissionGate",
	"refillLoop",
	"refillPanel",
	...PATH_KEY_NAMES,
	"manualRender",
	"alwaysLoaded",
	"roadmapMajorPin",
	"ruffExclude",
	"pythonRoutes",
	"commentMarkers",
	"sessionMeanMb",
	"sessionSigmaMb",
	"sessionSkew",
	"heavySteps",
	"gateSeatMb",
	"fullTestShards",
	"landingTester",
	"founderNotice",
	"ci",
	"ciSetup",
	"ciRuns",
	"suiteRunners",
	"worktreeLinks",
	"polled",
	"walkedTo",
	"retro",
	"archScan",
	"sensitivePaths",
	"mods",
	"stepsOwed",
	"statusChecks",
];

/** @returns {Record<Command, string|null>} */
const unsetCommands = () =>
	/** @type {Record<Command, string|null>} */ (
		Object.fromEntries(COMMANDS.map((c) => [c, null]))
	);

/** @typedef {typeof MODULES[number]} Module */
/** @typedef {Module|Module[]} ModuleGate */
/** @typedef {typeof COMMANDS[number]} Command */
/** @typedef {typeof DEPLOYS[number]} Deploy */
/** @typedef {typeof LANDING_TESTERS[number]} LandingTester */
/** @typedef {typeof CI_RUNNERS[number]} CiRunner */
/** @typedef {typeof CI_TOOLS[number]} CiTool */
/** @typedef {{runner: CiRunner, timeoutMinutes?: number}} Ci */
/** @typedef {typeof PYTHON_KINDS[number]} PythonKind */

/** @type {readonly string[]} */
const MODULE_NAMES = MODULES;

/** @type {readonly string[]} */
const COMMAND_NAMES = COMMANDS;

/** @param {string} name @returns {name is Module} */
const isModule = (name) => MODULE_NAMES.includes(name);

/** @param {string} name @returns {name is Command} */
const isCommand = (name) => COMMAND_NAMES.includes(name);

/**
 * @typedef {object} ConfigOpts
 * @property {string} [root]
 * @property {string} [rev]
 * @property {NodeJS.ProcessEnv} [env]
 */

/** @typedef {ConfigBase & Partial<Record<PathKey, string>>} Config */

/**
 * @typedef {object} ConfigBase
 * @property {string} file
 * @property {number} contract
 * @property {string} [founder]
 * @property {string} [tracker]
 * @property {string[]} [trackerRoots]
 * @property {string} [codeRepo]
 * @property {string} [login]
 * @property {string} [name]
 * @property {string[]} [corpus]
 * @property {Record<Command, string|null>} commands
 * @property {string|null} testCanary
 * @property {Deploy} [deploy]
 * @property {Module[]} modules
 * @property {Record<string, string>} categories
 * @property {string[]} disabled
 * @property {{skills: Record<string, string>, output_style: string|null}} overrides
 * @property {boolean} [capacityLadder]
 * @property {boolean} [admissionGate]
 * @property {boolean} refillLoop
 * @property {boolean} refillPanel
 * @property {{command: string, outputs: string[]}} [manualRender]
 * @property {number} [roadmapMajorPin]
 * @property {string[]} [ruffExclude]
 * @property {Record<string, PythonKind>} [pythonRoutes]
 * @property {string[]} [commentMarkers]
 * @property {number} [sessionMeanMb]
 * @property {number} [sessionSigmaMb]
 * @property {number} [sessionSkew]
 * @property {HeavyStep[]} [heavySteps]
 * @property {number} [gateSeatMb]
 * @property {LandingTester} landingTester
 * @property {number} [fullTestShards]
 * @property {Ci} [ci]
 * @property {string[]} [ciSetup]
 * @property {CiTool[]} [ciRuns]
 * @property {FounderNotice} [founderNotice]
 * @property {string[]} [suiteRunners]
 * @property {string[]} [worktreeLinks]
 * @property {string[]} polled
 * @property {string[]} [alwaysLoaded]
 * @property {{weeklyCount?: number}} [retro]
 * @property {{exclude?: string[]}} [archScan]
 * @property {SensitivePath[]} [sensitivePaths]
 * @property {ReadonlyArray<StatusCheck>} statusChecks
 * @property {string[]} warnings
 * @property {ConfigFault[]} faults
 */

/**
 * @typedef {object} ConfigFault
 * @property {string} key
 * @property {"malformed"|"unknown-key"} kind
 * @property {string} text
 */

/**
 * @typedef {object} SensitivePath
 * @property {string} name
 * @property {string} description
 * @property {string[]} globs
 * @property {string} focus
 * @property {string[]} examples
 * @property {boolean} live
 */

class ConfigContractError extends Error {}

/** @type {Set<string>} */
const warned = new Set();

/**
 * @param {string} line
 * @param {(line: string) => void} [say]
 */
const warnOnce = (line, say = (l) => writeFd(2, `${l}\n`)) => {
	if (warned.has(line)) return;
	warned.add(line);
	say(line);
};

/** @param {unknown} v @returns {v is number} */
const isPositiveInt = (v) =>
	typeof v === "number" && Number.isInteger(v) && v > 0;

/** @param {unknown} v @returns {v is number} */
const isNonNegativeNumber = (v) =>
	typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * @typedef {{workflow: string, repo: string, mention: string}} FounderNotice
 */

/** @param {unknown} v @returns {v is FounderNotice} */
function isFounderNotice(v) {
	if (!isObject(v)) return false;
	const { workflow, repo, mention } = v;
	return (
		[workflow, repo, mention].every((x) => typeof x === "string" && x !== "") &&
		String(repo).includes("/") &&
		!String(mention).startsWith("@")
	);
}

/** @param {unknown} v @returns {v is string} */
const isString = (v) => typeof v === "string";

/** @typedef {import("./heavy-steps.mts").HeavyStep} HeavyStep */

/** @param {string} source */
const compiles = (source) =>
	orFallback(() => new RegExp(source), null) !== null;

/** @param {unknown} v @returns {v is HeavyStep[]} */
const isHeavySteps = (v) =>
	Array.isArray(v) &&
	v.every(
		(x) =>
			isObject(x) &&
			Object.keys(x).every((k) =>
				["name", "command", "peakMb", "group"].includes(k),
			) &&
			typeof x.name === "string" &&
			x.name.trim() !== "" &&
			typeof x.command === "string" &&
			x.command !== "" &&
			compiles(x.command) &&
			isPositiveInt(x.peakMb) &&
			(x.group === undefined ||
				(typeof x.group === "string" && x.group.trim() !== "")),
	);

/** @param {unknown} v @returns {v is string[]} */
const isCommandList = (v) =>
	isStrings(v) &&
	v.length > 0 &&
	v.every((x) => x.trim() !== "" && !x.includes("\n"));

/** @param {unknown} v @returns {v is string[]} */
const isTokenList = (v) => isStrings(v) && v.every((x) => /^\S+$/.test(x));

/** @param {unknown} v @returns {v is string[]} */
const isShaList = (v) =>
	isStrings(v) && v.length > 0 && v.every((x) => /^[0-9a-f]{40}$/.test(x));

/** @param {unknown} v @returns {v is CiTool[]} */
const isCiToolList = (v) =>
	Array.isArray(v) &&
	v.length > 0 &&
	v.every((x) => CI_TOOLS.includes(/** @type {CiTool} */ (x)));

/** @param {unknown} v @returns {v is boolean} */
const isBoolean = (v) => typeof v === "boolean";

/** @param {unknown} v @returns {v is number} */
const isNumber = (v) => typeof v === "number";

/** @param {unknown} v @returns {v is Deploy} */
const isDeploy = (v) => DEPLOYS.includes(/** @type {Deploy} */ (v));
/** @param {unknown} v @returns {v is LandingTester} */
const isLandingTester = (v) =>
	LANDING_TESTERS.includes(/** @type {LandingTester} */ (v));

/** @param {unknown} v @returns {v is Ci} */
function isCi(v) {
	if (!isObject(v)) return false;
	return (
		Object.keys(v).every((k) => k === "runner" || k === "timeoutMinutes") &&
		CI_RUNNERS.includes(/** @type {CiRunner} */ (v.runner)) &&
		(v.timeoutMinutes === undefined ||
			(isPositiveInt(v.timeoutMinutes) &&
				(v.runner !== "ubuntu-slim" ||
					Number(v.timeoutMinutes) <= SLIM_MAX_MINUTES)))
	);
}

/** @param {unknown} v @returns {v is Record<string, PythonKind>} */
const isPythonRoutes = (v) =>
	isObject(v) &&
	Object.entries(/** @type {object} */ (v)).every(
		([g, k]) => g !== "" && PYTHON_KINDS.includes(k),
	);

/**
 * @param {Record<string, unknown>} raw
 * @param {string} file
 */
function contractOf(raw, file) {
	if (!("contract" in raw)) return CONTRACT;
	const n = raw.contract;
	if (typeof n === "number" && KNOWN_CONTRACTS.includes(n)) return n;
	throw new ConfigContractError(
		`${file} declares contract ${JSON.stringify(n)}, which this workflow-core does not read ` +
			`(it reads ${KNOWN_CONTRACTS.join(", ")}). Read the migration note in ${MIGRATIONS_DIR}/ of the ` +
			"workflow-core release that set it — its *Residue* section names the contract — then pin " +
			"that release or run its upgrade.",
	);
}

/**
 * @typedef {object} RawConfig
 * @property {Record<string, unknown>} raw
 * @property {string[]} warnings
 * @property {ConfigFault[]} faults
 */

/**
 * @param {RawConfig} cfg
 * @param {string} key
 * @param {string} want
 */
function warnReadAsDefault(cfg, key, want) {
	addFault(cfg, { key, kind: "malformed", text: `"${key}" is not ${want}` });
}

/**
 * @param {RawConfig} cfg
 * @param {string} key
 */
function warnUnknownKey(cfg, key) {
	addFault(cfg, { key, kind: "unknown-key", text: `unknown key "${key}"` });
}

/**
 * @param {RawConfig} cfg
 * @param {ConfigFault} fault
 */
function addFault(cfg, fault) {
	cfg.warnings.push(buildWarningLine(fault));
	cfg.faults.push(fault);
}

/** @param {ConfigFault} fault */
const buildWarningLine = (fault) =>
	fault.kind === "malformed"
		? `${fault.text} — read as its default`
		: fault.text;

/**
 * @param {string} file
 * @param {string} what
 * @param {unknown} err
 */
const configError = (file, what, err) =>
	new Error(`${file} ${what}: ${caught(err).message}`, { cause: err });

/**
 * @param {string} text
 * @param {string} file
 * @returns {Record<string, unknown>}
 */
function parseConfigText(text, file) {
	try {
		/** @type {unknown} */
		const parsed = JSON.parse(text);
		if (!isObject(parsed)) throw new Error("not a JSON object");
		return parsed;
	} catch (err) {
		throw configError(file, "does not parse", err);
	}
}

/**
 * @param {string} file
 * @returns {Record<string, unknown>}
 */
function parseConfigFile(file) {
	const got = readText(file);
	if (got.state === "absent") return {};
	if (got.state === "unreadable")
		throw configError(file, "does not parse", got.error);
	return parseConfigText(got.data, file);
}

/**
 * @param {string} root
 * @param {string} rev
 * @param {string} file
 * @returns {Record<string, unknown>}
 */
function parseConfigBlob(root, rev, file) {
	let text;
	try {
		text = require("./git-objects.js").readCommittedFile(rev, CONFIG_PATH, {
			cwd: root,
		});
	} catch (err) {
		throw configError(file, "cannot be read", err);
	}
	return text === null ? {} : parseConfigText(text, file);
}

/**
 * @template T
 * @param {RawConfig} cfg
 * @param {string} key
 * @param {(v: unknown) => v is T} isValid
 * @param {string} want
 * @returns {T|undefined}
 */
function readKey(cfg, key, isValid, want) {
	if (!(key in cfg.raw)) return;
	const v = cfg.raw[key];
	if (!isValid(v)) {
		warnReadAsDefault(cfg, key, want);
		return;
	}
	return v;
}

/**
 * @param {Pick<Config, "commands" | "fullTestShards">} config
 * @returns {number}
 */
const wholeRunShardCount = ({ commands, fullTestShards }) =>
	(commands.full_test ?? commands.test) ? (fullTestShards ?? 1) : 1; // ruling:R7738-703

/**
 * @param {RawConfig} cfg
 * @returns {LandingTester}
 */
const readLandingTester = (cfg) =>
	readKey(
		cfg,
		"landingTester",
		isLandingTester,
		`one of ${LANDING_TESTERS.join(", ")}`,
	) ?? "auto";

/**
 * @param {RawConfig} cfg
 * @returns {Record<Command, string|null>}
 */
function readCommands(cfg) {
	const commands = unsetCommands();
	if (!("commands" in cfg.raw)) return commands;
	if (!isObject(cfg.raw.commands)) {
		warnReadAsDefault(cfg, "commands", "an object");
		return commands;
	}
	for (const [k, v] of Object.entries(
		/** @type {Record<string, unknown>} */ (cfg.raw.commands),
	)) {
		if (k === TEST_CANARY) continue;
		if (!isCommand(k)) warnUnknownKey(cfg, `commands.${k}`);
		else if (typeof v === "string" && v.trim()) commands[k] = v;
		else if (v !== null)
			warnReadAsDefault(cfg, `commands.${k}`, "a command string or null");
	}
	return commands;
}

/**
 * @param {RawConfig} cfg
 * @returns {string|null}
 */
function readTestCanary(cfg) {
	if (!isObject(cfg.raw.commands)) return null;
	const commands = /** @type {Record<string, unknown>} */ (cfg.raw.commands);
	if (!(TEST_CANARY in commands)) return null;
	const v = commands[TEST_CANARY];
	if (isRepoPath(v)) return v;
	if (v !== null)
		warnReadAsDefault(
			cfg,
			`commands.${TEST_CANARY}`,
			"a repo-relative path or null",
		);
	return null;
}

/**
 * @param {RawConfig} cfg
 * @param {NodeJS.ProcessEnv} env
 * @returns {Module[]}
 */
function readModules(cfg, env) {
	/** @type {Module[]} */
	const modules = [];
	const injected = env.WFC_MODULES;
	if (injected !== undefined) {
		for (const m of injected.split(",").filter(Boolean)) {
			if (isModule(m)) modules.push(m);
			else cfg.warnings.push(`unknown module "${m}" in WFC_MODULES`);
		}
		return modules;
	}
	if (!("modules" in cfg.raw)) return modules;
	if (!Array.isArray(cfg.raw.modules)) {
		warnReadAsDefault(cfg, "modules", "an array");
		return modules;
	}
	for (const m of cfg.raw.modules) {
		if (MODULES.includes(m)) modules.push(m);
		else cfg.warnings.push(`unknown module ${JSON.stringify(m)}`);
	}
	return modules;
}

/**
 * @param {RawConfig} cfg
 * @param {Record<string, unknown>} obj
 * @returns {string|null}
 */
function readOutputStyle(cfg, obj) {
	if (typeof obj.output_style === "string") {
		if (/[\\/]/.test(obj.output_style) && isRepoPath(obj.output_style))
			return obj.output_style;
		warnReadAsDefault(cfg, "overrides.output_style", "a repo-relative path");
	} else if ("output_style" in obj && obj.output_style !== null)
		warnReadAsDefault(cfg, "overrides.output_style", "a string");
	return null;
}

/**
 * @param {RawConfig} cfg
 * @returns {ConfigBase["overrides"]}
 */
function readOverrides(cfg) {
	const overrides = {
		skills: /** @type {Record<string, string>} */ ({}),
		output_style: /** @type {string|null} */ (null),
	};
	if (!("overrides" in cfg.raw)) return overrides;
	const o = cfg.raw.overrides;
	if (!isObject(o)) {
		warnReadAsDefault(cfg, "overrides", "an object");
		return overrides;
	}
	const obj = o;
	for (const k of Object.keys(obj)) {
		if (k !== "skills" && k !== "output_style")
			warnUnknownKey(cfg, `overrides.${k}`);
	}
	if (isStringRecord(obj.skills)) overrides.skills = obj.skills;
	else if ("skills" in obj)
		warnReadAsDefault(cfg, "overrides.skills", "an object of strings");
	overrides.output_style = readOutputStyle(cfg, obj);
	return overrides;
}

/**
 * @param {RawConfig} cfg
 * @returns {ConfigBase["manualRender"]}
 */
function readManualRender(cfg) {
	if (!("manualRender" in cfg.raw)) return;
	const m = cfg.raw.manualRender;
	const obj = isObject(m) ? m : {};
	const { command, outputs } = obj;
	const isValid =
		typeof command === "string" &&
		command.trim() &&
		!/[\r\n]/.test(command) &&
		Array.isArray(outputs) &&
		outputs.length > 0 &&
		outputs.every((p) => isRepoPath(p) && !/[\r\n]/.test(p));
	if (!isValid) {
		warnReadAsDefault(
			cfg,
			"manualRender",
			"{command: a one-line command string, outputs: a non-empty array of one-line repo-relative paths}",
		);
		return;
	}
	return { command, outputs };
}

/**
 * @param {RawConfig} cfg
 * @param {NodeJS.ProcessEnv} env
 * @returns {string[]|undefined}
 */
function readAlwaysLoaded(cfg, env) {
	const injectedPool = env.WFC_ALWAYS_LOADED;
	const alwaysLoaded =
		injectedPool === undefined
			? readKey(cfg, "alwaysLoaded", isStrings, "an array of strings")
			: injectedPool.split(",").filter(Boolean);
	if (alwaysLoaded?.some((p) => !isRepoPath(p))) {
		warnReadAsDefault(cfg, "alwaysLoaded", "an array of repo-relative paths");
		return;
	}
	return alwaysLoaded;
}

/**
 * @param {RawConfig} cfg
 * @param {string} key
 * @param {Record<string, [(v: unknown) => boolean, string]>} checks
 * @returns {Record<string, unknown> | undefined}
 */
function readSubObject(cfg, key, checks) {
	if (!(key in cfg.raw)) return;
	if (!isObject(cfg.raw[key])) {
		warnReadAsDefault(cfg, key, "an object");
		return;
	}
	const declared = /** @type {Record<string, unknown>} */ (cfg.raw[key]);
	/** @type {Record<string, unknown>} */
	const read = {};
	for (const [k, v] of Object.entries(declared)) {
		const check = checks[k];
		if (check === undefined) warnUnknownKey(cfg, `${key}.${k}`);
		else if (check[0](v)) read[k] = v;
		else warnReadAsDefault(cfg, `${key}.${k}`, check[1]);
	}
	return read;
}

/** @type {Record<string, [(v: unknown) => boolean, string]>} */
const MOD_SWITCHES = { "wfc-liveness": [isBoolean, "a boolean"] }; // ruling:R7738-480

const DEFAULT_FOCUS = "access control and money logic";

/** @param {unknown} v @returns {v is string} */
const isNonEmptyString = (v) => typeof v === "string" && v !== "";

/** @typedef {readonly [string, string, ...string[]]} StatusCheck */

/** @param {unknown} v @returns {v is StatusCheck} */
const isStatusCheck = (v) =>
	isStrings(v) && v.length >= 2 && isNonEmptyString(v[0]) && isRepoPath(v[1]);

/**
 * @param {RawConfig} cfg
 * @returns {StatusCheck[]}
 */
function readStatusChecks(cfg) {
	const declared = readKey(cfg, "statusChecks", Array.isArray, "an array");
	if (!declared) return [];
	/** @type {StatusCheck[]} */
	const read = [];
	const names = new Set();
	declared.forEach((entry, i) => {
		if (!isStatusCheck(entry))
			cfg.warnings.push(
				`"statusChecks[${i}]" is not [name, script, ...args] strings with a repo-relative script — entry dropped`,
			);
		else if (names.has(entry[0]))
			cfg.warnings.push(
				`"statusChecks[${i}]" repeats the name ${JSON.stringify(entry[0])} — entry dropped`,
			);
		else {
			names.add(entry[0]);
			read.push(entry);
		}
	});
	return read;
}

/**
 * @param {{root: string, reserved: ReadonlySet<string>, text?: string | null, quiet?: boolean}} opts
 * @returns {{file: string, statusChecks: StatusCheck[]}}
 */
function loadStatusChecks({ root, reserved, text, quiet = false }) {
	const file = path.join(root, CONFIG_PATH);
	let raw;
	if (text === undefined) raw = parseConfigFile(file);
	else raw = text === null ? {} : parseConfigText(text, file);
	/** @type {RawConfig} */
	const cfg = { raw, warnings: [], faults: [] };
	const statusChecks = readStatusChecks(cfg).filter(([name]) => {
		if (!reserved.has(name)) return true;
		cfg.warnings.push(
			`"statusChecks" row ${JSON.stringify(name)} is a core row's name — entry dropped`,
		);
		return false;
	});
	if (!quiet) for (const w of cfg.warnings) warnOnce(`WARN ${file}: ${w}`);
	return { file, statusChecks };
}

/**
 * @param {RawConfig} cfg
 * @returns {SensitivePath[]|undefined}
 */
function readSensitivePaths(cfg) {
	const declared = readKey(cfg, "sensitivePaths", Array.isArray, "an array");
	if (!declared) return; // ruling:R7738-544
	/** @type {SensitivePath[]} */
	const read = [];
	const names = new Set();
	declared.forEach((entry, i) => {
		const one = readSensitivePath(cfg, entry, `sensitivePaths[${i}]`, names);
		if (one) read.push(one);
	});
	return read;
}

/**
 * @param {RawConfig} cfg
 * @param {Record<string, unknown>} entry
 * @param {string} at
 * @param {Set<unknown>} names
 * @returns {SensitivePath|null}
 */
function readSensitivePath(cfg, entry, at, names) {
	if (!isObject(entry) || !isNonEmptyString(entry.name)) {
		cfg.warnings.push(
			`"${at}" has no "name" string — entry dropped, so nothing matches it`,
		);
		return null;
	}
	const { name, description, globs, focus, examples, live, ...rest } = entry;
	for (const k of Object.keys(rest)) warnUnknownKey(cfg, `${at}.${k}`);
	if (names.has(name))
		cfg.warnings.push(`"${at}.name" repeats ${JSON.stringify(name)}`);
	names.add(name);
	const checkField = (
		/** @type {string} */ key,
		/** @type {(v: unknown) => boolean} */ isValid,
		/** @type {string} */ want,
		required = false,
	) => {
		const v = entry[key];
		if (isValid(v)) return true;
		if (required || v !== undefined)
			warnReadAsDefault(cfg, `${at}.${key}`, want);
		return false;
	};
	const kept = checkField("globs", Array.isArray, "an array")
		? keptGlobs(cfg, at, /** @type {unknown[]} */ (globs))
		: [];
	const nonEmpty = "a non-empty string";
	return {
		name: /** @type {string} */ (name),
		description: checkField("description", isNonEmptyString, nonEmpty, true)
			? /** @type {string} */ (description)
			: "",
		globs: kept,
		focus: checkField("focus", isNonEmptyString, nonEmpty)
			? /** @type {string} */ (focus)
			: DEFAULT_FOCUS,
		examples: checkField("examples", isStrings, "an array of strings")
			? /** @type {string[]} */ (examples)
			: [],
		live: checkField("live", isBoolean, "a boolean") && live === true, // ruling:R7738-562
	};
}

/**
 * @param {RawConfig} cfg
 * @param {string} at
 * @param {unknown[]} globs
 * @returns {string[]}
 */
function keptGlobs(cfg, at, globs) {
	/** @type {string[]} */
	const kept = [];
	globs.forEach((g, j) => {
		if (isNonEmptyString(g)) kept.push(g);
		else
			cfg.warnings.push(
				`"${at}.globs[${j}]" is not a non-empty string — glob dropped`,
			);
	});
	return kept;
}

/**
 * @param {RawConfig} cfg
 * @returns {string[]|undefined}
 */
function readCorpus(cfg) {
	const corpus = readKey(cfg, "corpus", isStrings, "an array of strings");
	if (corpus?.some((t) => !TRACKER_SHAPE.test(t))) {
		warnReadAsDefault(cfg, "corpus", "an array of owner/name trackers");
		return;
	}
	return corpus;
}

/** @param {RawConfig} cfg */
function checkKeyNames(cfg) {
	for (const key of Object.keys(cfg.raw))
		if (!KNOWN_KEYS.includes(key)) warnUnknownKey(cfg, key);
}

/**
 * @param {readonly string[]} modules
 * @param {SensitivePath[]|undefined} sensitivePaths
 */
function isHoldArmable(modules, sensitivePaths) {
	return (
		modules.includes("mutation") &&
		(sensitivePaths ?? []).some((entry) => entry.globs.length > 0)
	);
}

/**
 * @param {ConfigOpts & {quiet?: boolean}} [opts]
 * @returns {Config}
 */
function readConfig({
	env = process.env,
	root = hostRoot(undefined, { env }),
	rev,
	quiet = false,
} = {}) {
	let file = path.join(root, CONFIG_PATH);
	let raw;
	if (rev === undefined) raw = parseConfigFile(file);
	else {
		file = `${file} at ${rev}`;
		raw = parseConfigBlob(root, rev, file);
	}
	const contract = contractOf(raw, file);
	/** @type {RawConfig} */
	const cfg = { raw, warnings: [], faults: [] };
	const { warnings, faults } = cfg;
	checkKeyNames(cfg);

	const str = (/** @type {string} */ key) =>
		readKey(cfg, key, isString, "a string");
	const stringArray = (/** @type {string} */ key) =>
		readKey(cfg, key, isStrings, "an array of strings");

	const commands = readCommands(cfg);
	const testCanary = readTestCanary(cfg);
	const deploy = readKey(
		cfg,
		"deploy",
		isDeploy,
		`one of ${DEPLOYS.join(", ")}`,
	);
	const modules = readModules(cfg, env);
	const categories =
		readKey(cfg, "categories", isStringRecord, "an object of strings") ?? {};
	const overrides = readOverrides(cfg);
	const capacityLadder = readKey(cfg, "capacityLadder", isBoolean, "a boolean");
	const admissionGate = readKey(cfg, "admissionGate", isBoolean, "a boolean");
	const refillLoop = readKey(cfg, "refillLoop", isBoolean, "a boolean") ?? true;
	const refillPanel =
		readKey(cfg, "refillPanel", isBoolean, "a boolean") ?? false; // ruling:R7738-745

	/** @type {Partial<Record<PathKey, string>>} */
	const paths = {};
	for (const key of PATH_KEY_NAMES)
		paths[key] = readKey(cfg, key, isRepoPath, "a repo-relative path");

	const manualRender = readManualRender(cfg);

	const roadmapMajorPin = readKey(cfg, "roadmapMajorPin", isNumber, "a number");

	const sessionMeanMb = readKey(
		cfg,
		"sessionMeanMb",
		isPositiveInt,
		"a positive integer",
	);
	const sessionSigmaMb = readKey(
		cfg,
		"sessionSigmaMb",
		isPositiveInt,
		"a positive integer",
	);
	const sessionSkew = readKey(
		cfg,
		"sessionSkew",
		isNonNegativeNumber,
		"a non-negative number",
	);
	const heavySteps = readKey(
		cfg,
		"heavySteps",
		isHeavySteps,
		'an array of {"name", "command" (a regular expression a running process\'s args match), "peakMb" (a positive integer), and an optional "group" (a non-empty string naming the steps that serialise on one lock)}',
	);
	const gateSeatMb = readKey(
		cfg,
		"gateSeatMb",
		isPositiveInt,
		"a positive integer",
	);
	const fullTestShards = readKey(
		cfg,
		"fullTestShards",
		isPositiveInt,
		"a positive integer",
	);
	const landingTester = readLandingTester(cfg);
	const ci = readKey(
		cfg,
		"ci",
		isCi,
		`an object of "runner" (one of ${CI_RUNNERS.join(", ")}) and an optional "timeoutMinutes" (a positive integer, at most ${SLIM_MAX_MINUTES} on ubuntu-slim)`,
	);
	const ciSetup = readKey(
		cfg,
		"ciSetup",
		isCommandList,
		"a non-empty array of shell commands, each a non-empty string of one line",
	);
	const ciRuns = readKey(
		cfg,
		"ciRuns",
		isCiToolList,
		`a non-empty array of the tools CI reaches only through a script file, each one of ${CI_TOOLS.join(", ")}`,
	);
	const founderNotice = readKey(
		cfg,
		"founderNotice",
		isFounderNotice,
		'an object of "workflow", "repo" (owner/name, holding the holds\' issues) and "mention" (a login, no @)',
	);

	if (env.WFC_OUTPUT_STYLE !== undefined)
		overrides.output_style = env.WFC_OUTPUT_STYLE || null;

	const alwaysLoaded = readAlwaysLoaded(cfg, env);

	const retro = /** @type {{weeklyCount?: number}|undefined} */ (
		readSubObject(cfg, "retro", {
			weeklyCount: [isPositiveInt, "a positive integer"],
		})
	);
	const archScan = /** @type {{exclude?: string[]}|undefined} */ (
		readSubObject(cfg, "archScan", {
			exclude: [
				(v) => isStrings(v) && v.every((p) => p !== ""),
				"an array of non-empty strings",
			],
		})
	);

	const sensitivePaths = readSensitivePaths(cfg);
	const statusChecks = readStatusChecks(cfg);
	if (
		Array.isArray(raw.modules) &&
		raw.modules.includes("mutation") &&
		!isHoldArmable(raw.modules, sensitivePaths)
	)
		warnings.push(
			'module "mutation" is on but no "sensitivePaths" entry has a glob, so the mutation hold never fires',
		);
	const corpus = readCorpus(cfg);
	const founder = str("founder");
	const tracker = str("tracker");
	const trackerRoots = readKey(
		cfg,
		"trackerRoots",
		isShaList,
		"a non-empty array of full 40-character commit shas",
	);
	const codeRepo = str("codeRepo");
	const login = str("login");
	const name = str("name");
	const disabled = stringArray("disabled") ?? [];
	const ruffExclude = stringArray("ruffExclude");
	const pythonRoutes = readKey(
		cfg,
		"pythonRoutes",
		isPythonRoutes,
		`an object of globs to one of ${PYTHON_KINDS.join(", ")}`,
	);
	const commentMarkers = readKey(
		cfg,
		"commentMarkers",
		isTokenList,
		"an array of markers, each one word with no whitespace",
	);
	const suiteRunners = stringArray("suiteRunners");
	const worktreeLinks = readKey(
		cfg,
		"worktreeLinks",
		isRepoPathList,
		"an array of repo-relative paths",
	);
	const polled =
		readKey(cfg, "polled", isRepoPathList, "an array of repo-relative paths") ??
		[];
	readSubObject(cfg, "mods", MOD_SWITCHES);

	// workflow-core#1530
	if (!quiet) for (const w of warnings) warnOnce(`WARN ${file}: ${w}`);

	return {
		file,
		contract,
		founder,
		tracker,
		trackerRoots,
		codeRepo,
		login,
		name,
		corpus,
		commands,
		testCanary,
		deploy,
		modules,
		categories,
		disabled,
		overrides,
		capacityLadder,
		admissionGate,
		refillLoop,
		refillPanel,
		...paths,
		manualRender,
		roadmapMajorPin,
		ruffExclude,
		pythonRoutes,
		commentMarkers,
		sessionMeanMb,
		sessionSigmaMb,
		sessionSkew,
		heavySteps,
		gateSeatMb,
		fullTestShards,
		landingTester,
		ci,
		ciSetup,
		ciRuns,
		founderNotice,
		suiteRunners,
		worktreeLinks,
		polled,
		alwaysLoaded,
		retro,
		archScan,
		sensitivePaths,
		statusChecks,
		warnings,
		faults,
	};
}

/** @param {string} url */
function parseGithubRemote(url) {
	const m = url
		.trim()
		.match(
			/^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/,
		);
	return m ? `${m[1]}/${m[2]}` : undefined;
}

/** @param {string} spec */
function repoSlug(spec) {
	let r = spec.toLowerCase();
	const scheme = r.indexOf("://");
	if (scheme >= 0) r = r.slice(scheme + 3);
	if (r.startsWith("git@")) r = r.slice(4);
	if (r.startsWith("github.com:")) r = `github.com/${r.slice(11)}`;
	if (r.startsWith("github.com/")) r = r.slice(11);
	if (r.endsWith("/")) r = r.slice(0, -1);
	if (r.endsWith(".git")) r = r.slice(0, -4);
	return r;
}

/** @type {Map<string, {stamp: string, tracker: string | undefined}>} */
const derivedTrackers = new Map();

/** @param {string} file */
function readFileStamp(file) {
	const st = fs.statSync(file, { throwIfNoEntry: false });
	return st ? `${file}\0${st.ino}\0${st.size}\0${st.mtimeMs}` : `${file}\0`;
}

/** @param {string} root */
function readConfigStamp(root) {
	const dirs = readGitDirs(root);
	if (!dirs) return null;
	return orFallback(
		() =>
			[
				path.join(dirs.commonDir, "config"),
				path.join(dirs.gitDir, "config.worktree"),
			]
				.map(readFileStamp)
				.join("\0"),
		null,
	);
}

/** @param {string} root */
function deriveTracker(root) {
	const stamp = readConfigStamp(root);
	const kept = derivedTrackers.get(root);
	if (stamp !== null && kept?.stamp === stamp) return kept.tracker;
	const tracker = readOriginTracker(root);
	if (stamp !== null) derivedTrackers.set(root, { stamp, tracker });
	return tracker;
}

/** @param {string} root */
function readOriginTracker(root) {
	let url = "";
	try {
		url = execGit(["-C", root, "config", "--get", "remote.origin.url"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: GIT_TIMEOUT_MS,
		});
	} catch (err) {
		if (caught(err).code === "ETIMEDOUT") throw err;
	}
	return parseGithubRemote(url);
}

function deriveLogin() {
	const login = orFallback(require("./gh-binary.js").readGhLogin, "");
	return login || undefined;
}

/**
 * @overload
 * @param {"corpus"} key
 * @param {ConfigOpts} [opts]
 * @returns {string[]}
 */
/**
 * @overload
 * @param {"name"} key
 * @param {ConfigOpts} [opts]
 * @returns {string}
 */
/**
 * @overload
 * @param {"founder"|"tracker"|"codeRepo"|"login"|"name"} key
 * @param {ConfigOpts} [opts]
 * @returns {string|undefined}
 */
/**
 * @overload
 * @param {"corpus"|"trackerRoots"} key
 * @param {ConfigOpts} [opts]
 * @returns {string[]|undefined}
 */
/**
 * @param {"founder"|"tracker"|"codeRepo"|"login"|"name"|"corpus"|"trackerRoots"} key
 * @param {ConfigOpts} [opts]
 * @returns {string|string[]|undefined}
 */
function resolveKey(key, { root = hostRoot(), rev } = {}) {
	const config = readConfig({ root, rev });
	switch (key) {
		case "tracker":
			return config.tracker ?? deriveTracker(root);
		case "codeRepo":
			return config.codeRepo ?? deriveTracker(root) ?? config.tracker;
		case "login":
			return config.login ?? deriveLogin();
		case "name":
			return config.name ?? path.basename(root);
		case "corpus":
			return resolveCorpus({ root, rev }).trackers;
		default:
			return config[key];
	}
}

/** @param {{root?: string}} [opts] */
const codeRepoUrl = ({ root } = {}) =>
	`https://github.com/${resolveKey("codeRepo", { root }) ?? UPSTREAM_CODE_REPO}.git`;

/**
 * @param {{root?: string}} [opts]
 * @returns {string[]}
 */
function codeRepoArgs({ root } = {}) {
	const repo = resolveKey("codeRepo", { root });
	return typeof repo === "string" && repo ? ["--repo", repo] : [];
}

/** @param {{root?: string}} [opts] */
function isCodeApartFromTracker({ root } = {}) {
	const code = resolveKey("codeRepo", { root });
	return Boolean(code) && code !== resolveKey("tracker", { root });
}

/**
 * @param {ConfigOpts & {quiet?: boolean}} [opts]
 * @returns {{trackers: string[], ownMissing: boolean}}
 */
function resolveCorpus({ root = hostRoot(), rev, quiet = false } = {}) {
	const config = readConfig({ root, rev, quiet });
	if (config.corpus) return { trackers: config.corpus, ownMissing: false };
	let own = config.tracker ?? deriveTracker(root);
	if (own !== undefined && !TRACKER_SHAPE.test(own)) own = undefined;
	return {
		trackers: [
			...new Set([own, UPSTREAM_TRACKER].filter((t) => t !== undefined)),
		],
		ownMissing: own === undefined,
	};
}

const HOW = {
	founder: "declare it — it is the one required key",
	tracker: "declare it, or give the host repo a GitHub origin remote",
	codeRepo:
		'declare it or "tracker", or give the host repo a GitHub origin remote',
	login: "declare it, or authenticate gh (`gh auth login`)",
	name: "declare it",
};

/**
 * @param {"founder"|"tracker"|"codeRepo"|"login"|"name"} key
 * @param {{root?: string}} [opts]
 * @returns {string}
 */
function requireKey(key, { root = hostRoot() } = {}) {
	const value = resolveKey(key, { root });
	if (typeof value !== "string") {
		throw new Error(
			`${path.join(root, CONFIG_PATH)} declares no "${key}" and none could be derived — ${HOW[key]}.`,
		);
	}
	return value;
}

/**
 * @param {PathKey} key
 * @returns {(opts?: {root?: string, say?: (line: string) => void}) => string}
 */
const pathResolver =
	(key) =>
	({ say, ...opts } = {}) => {
		const { fallback, what } = PATH_KEYS[key];
		try {
			const c = readConfig({ ...opts, quiet: true });
			for (const f of faultsOn(c, key))
				warnOnce(`WARN ${c.file}: ${buildWarningLine(f)}`, say);
			return c[key] ?? fallback;
		} catch (err) {
			warnOnce(
				`WARN ${caught(err).message} — ${what} is read at ${fallback}`,
				say,
			);
			return fallback;
		}
	};

const ladderPath = pathResolver("capacityLadderPath");
const cycleLogPath = pathResolver("cycleLogPath");
const brandSheetPath = pathResolver("brandSheetPath");
const userSettingsSnapshotPath = pathResolver("userSettingsSnapshotPath");
const pickNextRankingPath = pathResolver("pickNextRankingPath");

/** @param {{root?: string, quiet?: boolean}} opts */
function declaresLadder(opts) {
	try {
		return readConfig(opts).capacityLadder === true;
	} catch {
		return false;
	}
}

/** @param {{root?: string, env?: NodeJS.ProcessEnv, say?: (line: string) => void}} [opts] */
function readOutputStylePath({ say, ...opts } = {}) {
	try {
		const c = readConfig({ ...opts, quiet: true });
		for (const f of faultsOn(c, "overrides.output_style"))
			warnOnce(`WARN ${c.file}: ${buildWarningLine(f)}`, say);
		return c.overrides.output_style ?? OUTPUT_STYLE_DEFAULT;
	} catch (err) {
		warnOnce(
			`WARN ${caught(err).message} — the output style is read at ${OUTPUT_STYLE_DEFAULT}`,
			say,
		);
		return OUTPUT_STYLE_DEFAULT;
	}
}

/** @param {Module} module */
const buildModuleOffLine = (module) =>
	`module "${module}" is off — ${CONFIG_PATH} does not list it under "modules"`;

/** @param {Command} name */
const buildCommandUndeclaredLine = (name) =>
	`commands.${name} is undeclared in ${CONFIG_PATH}`;

/**
 * @param {string} module
 * @param {ConfigOpts | undefined} opts
 */
function moduleOn(module, opts) {
	if (!isModule(module)) throw new Error(`no module "${module}"`);
	return readConfig(opts).modules.includes(module);
}

/**
 * @param {string} root
 * @param {(what: string, detail?: string) => void} log
 * @returns {(module: Module) => boolean}
 */
function moduleReader(root, log) {
	/** @type {Map<string, boolean>} */
	const seen = new Map();
	return (module) => {
		let on = seen.get(module);
		if (on === undefined) {
			try {
				on = moduleOn(module, { root });
			} catch (e) {
				on = false;
				log(
					`module ${module} read as off on a config fault`,
					caught(e).message,
				);
			}
			seen.set(module, on);
		}
		return on;
	};
}

/** @type {Module[]} */
const MANUAL_HALF = ["governance", "roadmap"];

/**
 * @param {ModuleGate} modules
 * @param {{root?: string}} [opts]
 * @returns {Module|null}
 */
function firstModuleOff(modules, opts) {
	return [modules].flat().find((m) => !moduleOn(m, opts)) ?? null;
}

/**
 * @param {string} basename
 * @param {{root?: string}} opts
 */
function guardDisabled(basename, opts) {
	try {
		return readConfig({ ...opts, quiet: true }).disabled.includes(basename);
	} catch {
		return false;
	}
}

/** @param {string} root @returns {string[]} */
function declaredRunners(root) {
	try {
		return readConfig({ root, quiet: true }).suiteRunners ?? [];
	} catch {
		return [];
	}
}

/**
 * @param {string} root
 * @returns {import("./guard-cores.js").DispatchHost}
 */
function coreHost(root) {
	return {
		disabled: (name) => guardDisabled(name, { root }),
		moduleOn: moduleReader(root, noop),
		runners: () => declaredRunners(root),
	};
}

/**
 * @param {string} name
 * @param {ConfigOpts & {quiet?: boolean}} [opts]
 * @returns {string|null}
 */
function readCommandFor(name, opts) {
	if (!isCommand(name)) throw new Error(`no command "${name}"`);
	return readConfig(opts).commands[name];
}

/**
 * @param {ModuleGate} modules
 * @param {{root?: string}} [opts]
 * @param {number} [offCode]
 */
function exitUnlessModule(modules, opts, offCode = 0) {
	let off;
	try {
		off = firstModuleOff(modules, opts);
	} catch (e) {
		writeFd(2, `BROKEN: ${caught(e).message}\n`);
		process.exit(2);
	}
	if (off) {
		writeFd(2, `SKIP: ${buildModuleOffLine(off)}\n`);
		process.exit(offCode);
	}
}

/**
 * @param {Config} c
 * @param {string} key
 * @param {{ under?: boolean }} [opts]
 */
const faultsOn = (c, key, { under = false } = {}) =>
	c.faults.filter(
		(f) => f.key === key || (under && f.key.startsWith(`${key}.`)),
	);

/**
 * @param {Config} c
 * @param {string} key
 * @param {ConfigFault["kind"][]} kinds
 */
function faultIn(c, key, kinds) {
	return (
		faultsOn(c, key, { under: true }).find((f) => kinds.includes(f.kind))
			?.text ?? null
	);
}

/** @param {Config} c */
const retroFault = (c) => faultIn(c, "retro", ["malformed", "unknown-key"]);

/** @param {Config} c */
const archScanFault = (c) => faultIn(c, "archScan", ["malformed"]);

/**
 * @param {(c: Config) => string | null} fault
 * @returns {Config}
 */
function readConfigOrBroken(fault) {
	let c;
	try {
		c = readConfig({ quiet: true });
	} catch (e) {
		writeFd(2, `BROKEN: ${caught(e).message}\n`);
		process.exit(2);
	}
	const why = fault(c);
	if (why) {
		writeFd(2, `BROKEN: ${c.file}: ${why}\n`);
		process.exit(2);
	}
	return c;
}

if (require.main === module) {
	const [verb, name, ...more] = process.argv.slice(2);
	if (verb === "module" && name) {
		const wanted = [name, ...more];
		const unknown = wanted.find((m) => !isModule(m));
		if (unknown !== undefined) {
			writeFd(2, `BROKEN: no module "${unknown}"\n`);
			process.exit(2);
		}
		exitUnlessModule(wanted.filter(isModule), undefined, 1);
		process.exit(0);
	}
	if (verb === "manual-render" && !name) {
		const c = readConfigOrBroken((cfg) =>
			faultIn(cfg, "manualRender", ["malformed"]),
		);
		if (!c.manualRender) {
			writeFd(2, `SKIP: manualRender is undeclared in ${CONFIG_PATH}\n`);
			process.exit(1);
		}
		writeFd(
			1,
			`${[c.manualRender.command, ...c.manualRender.outputs].join("\n")}\n`,
		);
		process.exit(0);
	}
	if (verb === "pick-next-ranking" && !name) {
		const say = (/** @type {string} */ l) => writeFd(2, `${l}\n`);
		writeFd(1, `${pickNextRankingPath({ say })}\n`);
		process.exit(0);
	}
	if (verb === "corpus" && !name) {
		let trackers;
		try {
			const corpus = resolveCorpus();
			trackers = corpus.trackers;
			if (corpus.ownMissing) writeFd(2, `${OWN_MISSING_LINE}\n`);
		} catch (e) {
			writeFd(2, `BROKEN: ${caught(e).message}\n`);
			process.exit(2);
		}
		if (trackers.length === 0) {
			writeFd(2, `SKIP: "corpus" in ${CONFIG_PATH} resolves no tracker\n`);
			process.exit(1);
		}
		writeFd(1, `${trackers.join("\n")}\n`);
		process.exit(0);
	}
	if (verb === "retro-count" && !name) {
		const c = readConfigOrBroken(retroFault);
		if (!c.retro?.weeklyCount) {
			writeFd(
				2,
				`SKIP: retro.weeklyCount is unset in ${CONFIG_PATH}; run retro-sweep in calibrate mode first, whose result sets it\n`,
			);
			process.exit(1);
		}
		writeFd(1, `${c.retro.weeklyCount}\n`);
		process.exit(0);
	}
	if (verb !== "command" || name === undefined || !isCommand(name)) {
		writeFd(
			2,
			`usage: node workflow-core-config.js command <${COMMANDS.join("|")}> | module <${MODULES.join("|")}>... | manual-render | pick-next-ranking | corpus | retro-count\n`,
		);
		process.exit(2);
	}
	let declared;
	try {
		declared = readCommandFor(name);
	} catch (e) {
		writeFd(2, `BROKEN: ${caught(e).message}\n`);
		process.exit(2);
	}
	if (declared === null) {
		writeFd(2, `SKIP: ${buildCommandUndeclaredLine(name)}\n`);
		process.exit(1);
	}
	writeFd(1, `${declared}\n`);
}

module.exports = {
	coreHost,
	hostRoot,
	readConfig,
	loadStatusChecks,
	wholeRunShardCount,
	resolveKey,
	resolveCorpus,
	requireKey,
	deriveTracker,
	moduleOn,
	declaredRunners,
	isHoldArmable,
	moduleReader,
	firstModuleOff,
	MANUAL_HALF,
	readCommandFor,
	guardDisabled,
	ladderPath,
	declaresLadder,
	cycleLogPath,
	brandSheetPath,
	userSettingsSnapshotPath,
	pickNextRankingPath,
	readOutputStylePath,
	buildModuleOffLine,
	buildCommandUndeclaredLine,
	exitUnlessModule,
	CONFIG_PATH,
	hasConfig,
	PYTHON_KINDS,
	CI_TOOLS,
	retroFault,
	faultsOn,
	archScanFault,
	buildWarningLine,
	CONTRACT,
	MIGRATIONS_DIR,
	MODULES,
	COMMANDS,
	unsetCommands,
	UPSTREAM_TRACKER,
	UPSTREAM_CODE_REPO,
	codeRepoUrl,
	codeRepoArgs,
	isCodeApartFromTracker,
	parseGithubRemote,
	repoSlug,
	TRACKER_SHAPE,
	USER_SETTINGS_SNAPSHOT_DEFAULT: PATH_KEYS.userSettingsSnapshotPath.fallback,
};
