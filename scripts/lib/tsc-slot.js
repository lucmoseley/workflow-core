const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { orFallback } = require("./caught.js");
const { asObject, stringOrNull } = require("./json-shape.mts");
const { chargeMb } = require("./launch-charge.js");
const { hostRoot } = require("./host-root.js");
const { escapeRe, requiredGroup } = require("./regex-group.mts");
const { unwrapArgv } = require("./shell-parse.js");
const { rungMb } = require("./suite-ladder.js");
const { nodeScriptLaunch } = require("./suite-launch.js");
const { warmTscMb } = require("./tsc-charge.mts");
const { windowsShortfall } = require("./windows-memory.js");

/** @param {number | null} major @param {string} root */
const tscPeakMb = (major, root) => chargeMb({ kind: "tsc", major, root });

// #3163 guess
const TSC_MAX = 1;

const TSC_SLOT_ENV = "WFC_TSC_SLOT";

const TSC_QUEUE_NAME = "wfc-tsc-queue";

/** @returns {string} */
function defaultTscQueueDir() {
	return path.join(os.tmpdir(), TSC_QUEUE_NAME);
}

const TSC_LAUNCHER =
	/^ *(?:\S*\/)?node(?:js)? +(?:-\S+ +)*(\S*bin\/tsc6?)((?: .*)?)$/;
const NATIVE_HEAD = "@typescript/typescript-";
const NATIVE_PLATFORM = "[a-z0-9]+-[a-z0-9]+";
const NATIVE_BIN = "/lib/tsc";
const TSC_NATIVE = new RegExp(
	`^ *(\\S*/node_modules/)${escapeRe(NATIVE_HEAD)}${NATIVE_PLATFORM}${escapeRe(NATIVE_BIN)}((?: .*)?)$`,
);

/** @param {string} args */
const isTscRunner = (args) => TSC_LAUNCHER.test(args) || TSC_NATIVE.test(args);

// #5217 measured: the shortest cut memwatch recorded
const NATIVE_CUT_FLOOR = "@typescr";
const TSC_NATIVE_CUT = new RegExp(
	`^ */\\S*/node_modules/(${escapeRe(NATIVE_CUT_FLOOR)}\\S*)$`,
);
const NATIVE_REST = new RegExp(
	`^[a-z0-9]+(?:-[a-z0-9]*)?$|^${NATIVE_PLATFORM}(/.*)$`,
);

/** @param {string} args */
function isCutTscRunner(args) {
	if (isTscRunner(args)) return true;
	const m = TSC_NATIVE_CUT.exec(args);
	if (m === null) return false;
	const tail = requiredGroup(m, 1, TSC_NATIVE_CUT);
	if (tail.length <= NATIVE_HEAD.length) return NATIVE_HEAD.startsWith(tail);
	if (!tail.startsWith(NATIVE_HEAD)) return false;
	const rest = NATIVE_REST.exec(tail.slice(NATIVE_HEAD.length));
	return (
		rest !== null && (rest[1] === undefined || NATIVE_BIN.startsWith(rest[1]))
	);
}

/** @param {string} file */
const modulesRootOf = (file) => {
	const at = file.lastIndexOf("/node_modules/");
	return at < 0 ? file : file.slice(0, at + "/node_modules/".length);
};

/** @param {import("./suite-ladder.js").PsRow} row @param {string} script */
const scriptOf = ({ pid }, script) => {
	if (path.isAbsolute(script)) return script;
	return pid === null ? null : path.join(`/proc/${pid}/cwd`, script);
};

/** @param {string} file */
const realOr = (file) => {
	try {
		return fs.realpathSync(file);
	} catch {
		return file;
	}
};

/** @param {string} modulesDir @param {string} args */
const pairKey = (modulesDir, args) => {
	const root = realOr(modulesDir);
	return `${root.endsWith("/") ? root : `${root}/`}\0${args}`;
};

/**
 * @param {import("./suite-ladder.js").PsRow[]} rows
 * @returns {(number | null)[]}
 */
function runningTsc(rows) {
	const launchers = new Set();
	for (const row of rows) {
		const m = TSC_LAUNCHER.exec(row.args);
		if (m === null) continue;
		const script = scriptOf(row, requiredGroup(m, 1, TSC_LAUNCHER));
		if (script !== null)
			launchers.add(
				pairKey(
					modulesRootOf(realOr(script)),
					requiredGroup(m, 2, TSC_LAUNCHER),
				),
			);
	}
	return rows
		.filter(({ args }) => {
			if (TSC_LAUNCHER.test(args)) return true;
			const m = TSC_NATIVE.exec(args);
			if (m === null) return false;
			return !launchers.has(
				pairKey(
					requiredGroup(m, 1, TSC_NATIVE),
					requiredGroup(m, 2, TSC_NATIVE),
				),
			);
		})
		.map(({ pid }) => pid);
}

/** @param {string} binTsc @returns {string | null} */
function readTscVersion(binTsc) {
	try {
		const pkg = path.dirname(path.dirname(fs.realpathSync(binTsc)));
		/** @type {unknown} */
		const manifest = JSON.parse(
			fs.readFileSync(path.join(pkg, "package.json"), "utf8"),
		);
		return stringOrNull(asObject(manifest)?.version);
	} catch {
		return null;
	}
}

/** @param {string | null} version */
const majorOf = (version) => {
	const major = Number.parseInt(String(version), 10);
	return Number.isInteger(major) ? major : null;
};

/** @param {string} binTsc @returns {number | null} */
const readTscMajor = (binTsc) => majorOf(readTscVersion(binTsc));

/**
 * @param {import("./suite-ladder.js").PsRow} row
 * @param {(binTsc: string) => number | null} [readMajor]
 */
function runnerPeakMb(row, readMajor = readTscMajor) {
	if (TSC_NATIVE.test(row.args)) return tscPeakMb(7, hostRoot());
	const m = TSC_LAUNCHER.exec(row.args);
	const script =
		m === null ? null : scriptOf(row, requiredGroup(m, 1, TSC_LAUNCHER));
	return tscPeakMb(script === null ? null : readMajor(script), hostRoot());
}

/** @param {string} dir @param {string} name */
function findBin(dir, name) {
	for (let at = path.resolve(dir); ; at = path.dirname(at)) {
		const bin = path.join(at, "node_modules", ".bin", name);
		if (fs.existsSync(bin)) return bin;
		if (path.dirname(at) === at) return null;
	}
}

/** @param {string} dir @param {{ bin?: string }} [launch] */
const launchPeakMb = (dir, { bin = "tsc" } = {}) =>
	tscLaunch(dir, [bin], { scoped: false }).chargeMb;

const PROJECT_FLAG = /^(?:-p|--project)$/;
const PROJECT_JOINED = /^--project=(.*)$/;
const BUILD_FLAG = /^(?:-b|--build)$/;
const NOT_INCREMENTAL = /^--incremental(?:=false)?$/;
const LEADING_VERSION = /^\{"version":"([^"]*)"/;
// guess, #6090
const LEADING_BYTES = 64;
const CHECKOUT_TSCONFIGS = ":(top,glob)**/tsconfig*.json";

/** @param {string} dir @param {string[]} words @returns {string | null} */
function projectOf(dir, words) {
	let named = "tsconfig.json";
	for (const [i, word] of words.entries()) {
		if (BUILD_FLAG.test(word)) return null;
		if (
			NOT_INCREMENTAL.test(word) &&
			(words[i + 1] === "false" || word.endsWith("=false"))
		)
			return null;
		const joined = PROJECT_JOINED.exec(word);
		if (joined) named = requiredGroup(joined, 1, PROJECT_JOINED);
		else if (PROJECT_FLAG.test(word)) {
			const next = words[i + 1];
			if (next === undefined) return null;
			named = next;
		}
	}
	const project = path.resolve(dir, named);
	return project.endsWith(".json")
		? project
		: path.join(project, "tsconfig.json");
}

/** @param {string} dir @param {readonly string[]} words @returns {string[] | null} */
function buildInfosOf(dir, words) {
	/** @type {string[]} */
	const infos = [];
	for (const run of unwrapArgv([...words])) {
		if (tscLaunchBin(run.words) === null) continue;
		if (run.chdirs.length > 0) return null;
		const project = projectOf(dir, run.words);
		if (project === null) return null;
		infos.push(project.replace(/\.json$/, ".tsbuildinfo"));
	}
	return infos.length > 0 ? infos : null;
}

/** @param {string} file @returns {string | null} */
function readLeadingVersion(file) {
	const buf = Buffer.alloc(LEADING_BYTES);
	const fd = fs.openSync(file, "r");
	try {
		const read = fs.readSync(fd, buf, 0, LEADING_BYTES, 0);
		const m = LEADING_VERSION.exec(buf.toString("utf8", 0, read));
		return m === null ? null : requiredGroup(m, 1, LEADING_VERSION);
	} finally {
		fs.closeSync(fd);
	}
}

/** @param {string} dir @returns {number} */
function readNewestConfigMs(dir) {
	const { execGit } = require("./git.js");
	const listed = String(
		execGit(["ls-files", "-z", "--", CHECKOUT_TSCONFIGS], { cwd: dir }),
	);
	let newest = 0;
	for (const name of listed.split("\0").filter(Boolean))
		newest = Math.max(newest, fs.statSync(path.resolve(dir, name)).mtimeMs);
	return newest;
}

/**
 * @param {string} dir
 * @param {readonly string[]} words
 * @param {string} version
 */
function isWarm(dir, words, version) {
	const infos = buildInfosOf(dir, words);
	return infos !== null && infosCurrent(dir, infos, version);
}

/**
 * #7499
 * @param {string} dir
 * @param {readonly string[]} infos
 * @returns {boolean}
 */
function buildInfosCurrent(dir, infos) {
	const bin = findBin(dir, "tsc");
	const version = bin === null ? null : readTscVersion(bin);
	return version !== null && infosCurrent(dir, infos, version);
}

/**
 * @param {string} dir
 * @param {readonly string[]} infos
 * @param {string} version
 */
function infosCurrent(dir, infos, version) {
	return orFallback(() => {
		const newestConfigMs = readNewestConfigMs(dir);
		return infos.every(
			(file) =>
				readLeadingVersion(file) === version &&
				fs.statSync(file).mtimeMs > newestConfigMs,
		);
	}, false);
}

/**
 * @typedef {{ major: number | null, warm: boolean, chargeMb: number, capMb: number | null, coldMb: number }} TscLaunch
 */

/**
 * @param {string} dir
 * @param {readonly string[]} words
 * @param {{ scoped: boolean }} where
 * @returns {TscLaunch}
 */
function tscLaunch(dir, words, { scoped }) {
	const packages = launchPackages(words);
	const { version, major } =
		packages.length > 0
			? { version: null, major: compilerMajor(packages) }
			: checkoutCompiler(dir, words);
	const coldMb = chargeMb({ kind: "tsc", major, root: dir });
	const capMb =
		scoped && version !== null && isWarm(dir, words, version)
			? warmTscMb(major, dir)
			: null;
	return {
		major,
		warm: capMb !== null,
		chargeMb: capMb ?? coldMb,
		capMb,
		coldMb,
	};
}

/** @param {string} dir @param {readonly string[]} words */
function checkoutCompiler(dir, words) {
	const bin = findBin(dir, tscLaunchBin([...words]) ?? "tsc");
	const version = bin === null ? null : readTscVersion(bin);
	return { version, major: majorOf(version) };
}

/** @param {TscLaunch} launch @returns {TscLaunch} */
const coldLaunch = (launch) => ({
	...launch,
	warm: false,
	chargeMb: launch.coldMb,
	capMb: null,
});

const CAP_KILL_LEAD = "this warm type-check passed its ";
const CAP_KILL_TAIL = " MB cap and was killed inside its own scope";

/** @param {number | null} capMb @param {number} coldMb */
const capKillWhy = (capMb, coldMb) =>
	`${CAP_KILL_LEAD}${capMb}${CAP_KILL_TAIL}; queued again cold, charged ${coldMb} MB with no cap (#6090)`;

const CAP_KILL_SAID = new RegExp(
	`${escapeRe(CAP_KILL_LEAD)}\\d+${escapeRe(CAP_KILL_TAIL)}`,
);
/** @param {string} dir */
function checkoutPeakMb(dir) {
	const bin = findBin(dir, "tsc");
	return bin === null ? 0 : tscPeakMb(readTscMajor(bin), dir);
}

/**
 * @param {import("./suite-ladder.js").PsRow[] | null} rows
 * @param {number | null} mb
 * @param {number} climbMb
 * @param {{ windows?: import("./windows-memory.js").WindowsRead, peakMb: number }} limbs
 * @returns {import("./gate-wait.js").GateDenial | null}
 */
function tscDenial(
	rows,
	mb,
	climbMb,
	{ windows = { state: "absent" }, peakMb },
) {
	const running = rows === null ? [] : runningTsc(rows);
	if (running.length >= TSC_MAX) {
		const memory = memoryShortfall(mb, climbMb, peakMb);
		return { limb: "count", pids: running, ...(memory ? { memory } : {}) };
	}
	return memoryDenial(mb, climbMb, { windows, peakMb });
}

/**
 * @param {number | null} mb
 * @param {number} climbMb
 * @param {{ windows?: import("./windows-memory.js").WindowsRead, peakMb: number }} limbs
 * @returns {import("./gate-wait.js").GateDenial | null}
 */
function memoryDenial(mb, climbMb, { windows = { state: "absent" }, peakMb }) {
	const memory = memoryShortfall(mb, climbMb, peakMb);
	if (memory) return { limb: "memory", ...memory };
	// 0 is a launch with no compiler to weigh, so no charge
	const short = windowsShortfall(windows, peakMb || undefined);
	return short ? { limb: "windows", ...short } : null;
}

/**
 * @param {number | null} mb
 * @param {number} climbMb
 * @param {number} peakMb
 */
function memoryShortfall(mb, climbMb, peakMb) {
	const rung = rungMb(peakMb);
	return mb !== null && mb - climbMb < rung
		? { mb, rungMb: rung, ...(climbMb > 0 ? { climbMb } : {}) }
		: null;
}

const TSC_WORD = /(?:^|\/)(tsc6?)$/;
const SPEC_MAJOR = /^[\^~=v]?(\d+)(?:\.(?:\d+|[xX*])){0,2}(?:-[\w.]+)?$/;
const COMPILER_PACKAGES = new Set([
	"typescript",
	"@typescript/native-preview",
	"@typescript/typescript6",
]);
const PACKAGE_JOINED = "--package=";
const VALUED_OPTIONS = new Set([
	"-c",
	"--call",
	"-w",
	"--workspace",
	"--cache",
	"--prefix",
	"--registry",
	"--userconfig",
	"--loglevel",
]);
const NPX_PACKAGE_FLAGS = new Set(["-p", "--package"]);
const NPM_EXEC_PACKAGE_FLAGS = new Set(["--package"]);

/** @param {readonly string[]} words @returns {{ start: number, packageFlags: Set<string> } | null} */
function launcherOf(words) {
	const [w0 = "", w1 = ""] = words;
	if (w0 === "npx") return { start: 1, packageFlags: NPX_PACKAGE_FLAGS };
	return w0 === "npm" && w1 === "exec"
		? { start: 2, packageFlags: NPM_EXEC_PACKAGE_FLAGS }
		: null;
}

/**
 * @param {readonly string[]} words
 * @param {number} i
 * @param {Set<string>} packageFlags
 * @returns {{ width: number, spec: string | undefined }}
 */
function optionAt(words, i, packageFlags) {
	const word = words[i] ?? "";
	if (word.startsWith(PACKAGE_JOINED))
		return { width: 1, spec: word.slice(PACKAGE_JOINED.length) };
	if (packageFlags.has(word)) return { width: 2, spec: words[i + 1] };
	if (VALUED_OPTIONS.has(word)) return { width: 2, spec: undefined };
	return { width: word.startsWith("-") ? 1 : 0, spec: undefined };
}

/** @param {readonly string[]} words @returns {string[]} */
function launchPackages(words) {
	const launcher = launcherOf(words);
	if (launcher === null) return [];
	/** @type {string[]} */
	const packages = [];
	for (let i = launcher.start; i < words.length; ) {
		const { width, spec } = optionAt(words, i, launcher.packageFlags);
		if (width === 0) break;
		if (spec !== undefined) packages.push(spec);
		i += width;
	}
	return packages;
}

/** @param {string} spec */
function splitSpec(spec) {
	const at = spec.lastIndexOf("@");
	return at <= 0
		? { name: spec, range: "" }
		: { name: spec.slice(0, at), range: spec.slice(at + 1) };
}

/** @param {readonly string[]} packages @returns {number | null} */
function compilerMajor(packages) {
	const compilers = packages
		.map(splitSpec)
		.filter(({ name }) => COMPILER_PACKAGES.has(name));
	const [only, ...more] = compilers;
	if (only === undefined || more.length > 0) return null;
	const m = SPEC_MAJOR.exec(only.range);
	return m === null ? null : Number(requiredGroup(m, 1, SPEC_MAJOR));
}

/** @param {string[]} words @returns {string | null} */
function tscLaunchBin(words) {
	const [w0 = "", w1 = "", w2 = ""] = words;
	const named = (/** @type {string} */ w) => {
		const m = TSC_WORD.exec(w);
		return m === null ? null : requiredGroup(m, 1, TSC_WORD);
	};
	if (w0 === "npx") return w1 === "tsc" || w1 === "tsc6" ? w1 : null;
	if (w0 === "npm")
		return w1 === "exec" && (w2 === "tsc" || w2 === "tsc6") ? w2 : null;
	return named(nodeScriptLaunch(words)?.script ?? w0);
}

module.exports = {
	buildInfosCurrent,
	CAP_KILL_SAID,
	CHECKOUT_TSCONFIGS,
	TSC_QUEUE_NAME,
	TSC_MAX,
	capKillWhy,
	TSC_SLOT_ENV,
	defaultTscQueueDir,
	isCutTscRunner,
	isTscRunner,
	coldLaunch,
	launchPeakMb,
	tscLaunch,
	checkoutPeakMb,
	runnerPeakMb,
	tscDenial,
	memoryDenial,
	tscLaunchBin,
};
