const os = require("node:os");
const { parseArgs } = require("node:util");
const { spawnRaw } = require("./child-spawn.js");
const { caught } = require("./caught.js");
const { claudeBin } = require("./claude-bin.js");
const { durationClock } = require("./clock.js");
const { configDirFrom } = require("./config-dir.js");
const { asObject } = require("./json-shape.mts");
const { secretsFile } = require("./env-file.js");
const { parseDaemonStatus } = require("./daemon-status.js");
const { buildKeyHelper } = require("./overflow-key.js");
const { readEnviron } = require("./proc-environ.js");
const {
	buildSignInText,
	overflowSeatsOf,
	readDeclaredSeats,
	seatOfLaunch,
} = require("./refill-seats.js");
const { readBlankedText } = require("./seat-credentials.mts");
const { SETTLE_TIMEOUT_MS, settleSeatTokens } = require("./seat-token.mts");
const { writeFd } = require("./write-fd.js");

// guess, workflow-core#2236
const STATUS_TIMEOUT_MS = 30_000;
const LOGIN_CHECK_TIMEOUT_MS = SETTLE_TIMEOUT_MS + STATUS_TIMEOUT_MS;

const RULE =
	"a workflow-core model launch bills the subscription seat, never per token (workflow-core#2236)"; // ruling:R7738-669

const NOT_LOGGED_IN = "the seat is not logged in";

const OUT_OF_TIME =
	"this model launch did not start: its time limit ran out during the login check";

const UNSET_REMEDY = "Unset what set it, or launch from a shell without it.";

// guess, workflow-core#2236
const OFF = ["0", "false", "no", "off"];

// guess, workflow-core#7769
const UNRUNNABLE = ["ENOENT", "EACCES", "ENOTDIR"];

/**
 * @param {string|undefined} v
 * @returns {v is string}
 */
const isSet = (v) => v !== undefined && v !== "";

/** @param {NodeJS.ProcessEnv} env */
const providerFlags = (env) =>
	Object.keys(env).filter(
		(k) =>
			k.startsWith("CLAUDE_CODE_USE_") &&
			isSet(env[k]) &&
			!OFF.includes(String(env[k]).toLowerCase()),
	);

/** @param {NodeJS.ProcessEnv} env */
const seatOf = (env) =>
	configDirFrom(env.CLAUDE_CONFIG_DIR, env.HOME ?? os.homedir());

// workflow-core#8549
/** @param {NodeJS.ProcessEnv} env */
const isSeatLoginBypassed = (env) =>
	isSet(env.CLAUDE_CODE_OAUTH_TOKEN) || providerFlags(env).length > 0;

/**
 * @typedef {{bin: string, env: NodeJS.ProcessEnv, spawn: typeof spawnRaw,
 *   cwd?: string, leftMs?: number}} AuthRead
 */

/**
 * @param {AuthRead & {leftMs: number}} read
 * @returns {string[]}
 */
function settleSeat({ bin, env, spawn, leftMs }) {
	if (isSeatLoginBypassed(env)) return [];
	const { unstarted, stillDue } = settleSeatTokens([seatOf(env)], {
		bin,
		env,
		spawn,
		timeoutMs: Math.min(leftMs, SETTLE_TIMEOUT_MS),
	});
	return [...unstarted, ...stillDue];
}

const OUT_OF_TIME_READ = /** @type {const} */ ({
	why: OUT_OF_TIME,
	outOfTime: true,
});

/**
 * @param {Error} error
 * @param {string} call
 * @param {boolean} isCallerBound
 */
const nameSpawnFault = (error, call, isCallerBound) =>
	isCallerBound && caught(error).code === "ETIMEDOUT"
		? OUT_OF_TIME_READ
		: { why: `\`${call}\` failed: ${error.message}`, error };

/**
 * @param {AuthRead} read
 * @returns {{why: string}|typeof OUT_OF_TIME_READ|{why: string, error: Error}|{why: string, due: true}|{status: {loggedIn: boolean, email?: string, authMethod?: string, apiProvider?: string}}}
 */
function readAuthStatus(read) {
	const { bin, env, cwd, spawn, leftMs = Number.POSITIVE_INFINITY } = read;
	const clock = durationClock();
	const startedAt = clock();
	const due = settleSeat({ ...read, leftMs });
	const statusLeftMs = leftMs - (clock() - startedAt);
	if (statusLeftMs <= 0) return OUT_OF_TIME_READ;
	const isCallerBound = statusLeftMs < STATUS_TIMEOUT_MS;
	const command = due.length > 0 ? ["--version"] : ["auth", "status"];
	const r = spawn(bin, due.length > 0 ? command : [...command, "--json"], {
		env,
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		timeout: Math.min(statusLeftMs, STATUS_TIMEOUT_MS),
		killSignal: Number.isFinite(leftMs) ? "SIGKILL" : undefined,
	});
	if (r.error)
		return nameSpawnFault(
			r.error,
			`${bin} ${command.join(" ")}`,
			isCallerBound,
		);
	if (due.length > 0)
		return {
			why: `the login token of ${due[0]} is due and \`claude -p /usage\` has not refreshed it, so \`auth status\` could sign the seat out (workflow-core#8549)`,
			due: true,
		};
	try {
		const said = asObject(JSON.parse(r.stdout));
		if (said === null) throw new Error("no JSON object");
		const { authMethod, apiProvider, email, loggedIn } = said;
		return {
			status: {
				loggedIn: loggedIn === true,
				...(typeof email === "string" ? { email } : {}),
				...(typeof authMethod === "string" ? { authMethod } : {}),
				...(typeof apiProvider === "string" ? { apiProvider } : {}),
			},
		};
	} catch {
		const said = (r.stderr || r.stdout || "").trim().split("\n")[0];
		return {
			why: `\`${bin} auth status\` printed no JSON (exit ${r.status}${said ? `: ${said}` : ""})`,
		};
	}
}

/**
 * @param {string|undefined} settings
 * @returns {{helper: unknown}|{why: string}}
 */
function parseSettingsHelper(settings) {
	if (settings === undefined) return { helper: null };
	try {
		return { helper: asObject(JSON.parse(settings))?.apiKeyHelper ?? null };
	} catch {
		return {
			why: "--settings is not inline JSON, so its apiKeyHelper cannot be read",
		};
	}
}

/**
 * @param {unknown} helper
 * @param {NodeJS.ProcessEnv} env
 */
function isSeatHelper(helper, env) {
	const dir = env.CLAUDE_CONFIG_DIR;
	if (typeof helper !== "string" || !isSet(dir)) return false;
	const list = readDeclaredSeats();
	if (list.errors.length > 0) return false;
	const file = secretsFile();
	return overflowSeatsOf(list.seats).some(
		(s) =>
			helper === buildKeyHelper(s.keyVar, file) &&
			!("why" in seatOfLaunch(list, { dir, keyVar: s.keyVar })),
	);
}

/**
 * @param {string} bin
 * @param {NodeJS.ProcessEnv} env
 * @param {string} cwd
 * @param {typeof spawnRaw} spawn
 * @returns {{why: string, error?: Error}|null}
 */
function daemonRefusal(bin, env, cwd, spawn) {
	const r = spawn(bin, ["daemon", "status"], {
		env,
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		timeout: STATUS_TIMEOUT_MS,
	});
	if (r.error)
		return {
			why: `\`${bin} daemon status\` failed: ${r.error.message}`,
			error: r.error,
		};
	const out = String(r.stdout ?? "");
	const status = parseDaemonStatus(out);
	if (status.state === "none") return null;
	if (status.state === "unread") {
		const said = (String(r.stderr ?? "") || out).trim().split("\n")[0];
		return {
			why: `\`${bin} daemon status\` named no daemon pid (exit ${r.status}${said ? `: ${said}` : ""})`,
		};
	}
	const { pid } = status;
	const daemon = `the Claude daemon (pid ${pid}) this --bg launch hands its session to`;
	const read = readEnviron(pid);
	if (!read.ok)
		return { why: `${daemon} has an environment that will not read` };
	const set = [
		...[
			"ANTHROPIC_API_KEY",
			"ANTHROPIC_AUTH_TOKEN",
			"ANTHROPIC_BASE_URL",
		].filter((k) => isSet(read.env[k])),
		...providerFlags(read.env),
	];
	if (set.length === 0) return null;
	return { why: `${daemon} has ${set.join(", ")} set in its environment` };
}

/**
 * @param {string} bin
 * @param {Error|undefined} error
 * @returns {string|null}
 */
function unrunnableRefusal(bin, error) {
	const code = error && "code" in error ? String(error.code) : "";
	if (!UNRUNNABLE.includes(code)) return null;
	return `this model launch cannot run its claude binary \`${bin}\` (${code}). Point WFC_CLAUDE_BIN at a claude binary, or install one.`;
}

/**
 * @param {string} why
 * @returns {{why: string, remedy: string}}
 */
const unsetIt = (why) => ({ why, remedy: UNSET_REMEDY });

/** @param {string} seat */
function buildLoginRemedy(seat) {
	const text = buildSignInText(seat);
	return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/**
 * @param {{authMethod?: string, apiProvider?: string}} status
 * @param {NodeJS.ProcessEnv} env
 * @returns {{why: string, remedy: string}}
 */
function sourceOf(status, env) {
	switch (status.authMethod) {
		case "api_key":
			return unsetIt(
				isSet(env.ANTHROPIC_API_KEY)
					? "ANTHROPIC_API_KEY is set"
					: "an API key is stored in the seat's config",
			);
		case "oauth_token":
			return unsetIt("ANTHROPIC_AUTH_TOKEN is set");
		case "api_key_helper":
			return unsetIt("an apiKeyHelper setting is in force");
		case "third_party": {
			const flags = providerFlags(env);
			return unsetIt(
				flags.length > 0
					? `${flags.join(", ")} ${flags.length > 1 ? "are" : "is"} set`
					: `the API provider is ${status.apiProvider}`,
			);
		}
		case "none": {
			const seat = seatOf(env);
			const blanked = readBlankedText(seat);
			return {
				why: blanked === null ? NOT_LOGGED_IN : `${NOT_LOGGED_IN}: ${blanked}`,
				remedy: buildLoginRemedy(seat),
			};
		}
		default:
			return unsetIt(
				`\`auth status\` reports authMethod ${JSON.stringify(status.authMethod)}`,
			);
	}
}

/**
 * @param {string|undefined} method
 * @param {NodeJS.ProcessEnv} env
 * @param {boolean} seatHelper
 */
const isSeatBilled = (method, env, seatHelper) =>
	method === "claude.ai" ||
	(seatHelper && method === "none") ||
	(method === "oauth_token" &&
		isSet(env.CLAUDE_CODE_OAUTH_TOKEN) &&
		!isSet(env.ANTHROPIC_AUTH_TOKEN));

/**
 * @param {{bin: string, env: NodeJS.ProcessEnv, cwd: string,
 *   settings?: string, bg: boolean, spawn?: typeof spawnRaw, leftMs?: number}} launch
 * @returns {string|null}
 */
function launchAuthRefusal({
	bin,
	env,
	cwd,
	settings,
	bg,
	spawn = spawnRaw,
	leftMs,
}) {
	const refused = (/** @type {string} */ why, remedy = UNSET_REMEDY) =>
		`this model launch would not bill the subscription: ${why}. ${remedy} Rule: ${RULE}.`;
	if (isSet(env.ANTHROPIC_BASE_URL))
		return refused("ANTHROPIC_BASE_URL is set");
	if (bg) {
		const daemon = daemonRefusal(bin, env, cwd, spawn);
		if (daemon)
			return (
				unrunnableRefusal(bin, daemon.error) ??
				refused(
					daemon.why,
					"The daemon keeps the environment it started with: let it idle-exit (`claude daemon status` names what holds it open), then launch from a shell without it.",
				)
			);
	}
	const parsed = parseSettingsHelper(settings);
	if ("why" in parsed) return refused(parsed.why);
	const { helper } = parsed;
	const seatHelper = helper !== null && isSeatHelper(helper, env);
	if (helper !== null && !seatHelper)
		return refused(
			"an apiKeyHelper in --settings is in force, and is no declared overflow seat's on this config dir",
		);
	const read = readAuthStatus({ bin, env, cwd, spawn, leftMs });
	if ("outOfTime" in read) return `${read.why}.`;
	if ("due" in read)
		return `this model launch waits: ${read.why}. Launch again in a minute.`;
	if ("error" in read)
		return unrunnableRefusal(bin, read.error) ?? refused(read.why);
	if ("why" in read) return refused(read.why);
	const { status } = read;
	if (isSeatBilled(status.authMethod, env, seatHelper)) return null;
	const source = sourceOf(status, env);
	return refused(source.why, source.remedy);
}

if (require.main === module) {
	parseArgs({});
	const why = launchAuthRefusal({
		bin: claudeBin(),
		env: process.env,
		cwd: process.cwd(),
		bg: false,
	});
	if (why) {
		writeFd(2, `REFUSED: ${why}\n`);
		process.exitCode = 2;
	}
}

module.exports = {
	buildLoginRemedy,
	launchAuthRefusal,
	LOGIN_CHECK_TIMEOUT_MS,
	NOT_LOGGED_IN,
	OUT_OF_TIME,
	readAuthStatus,
	STATUS_TIMEOUT_MS,
};
