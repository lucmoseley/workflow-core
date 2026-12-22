const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { parseFlag } = require("./argv-flag.mts");
const { caught } = require("./caught.js");
const { coreRoot, docPath, scriptPath } = require("./script-path.js");
const { trimmed } = require("./trimmed.js");
const { readText } = require("./file-read.js");
const { frontmatterValue } = require("./frontmatter.mts");
const { writeFd } = require("./write-fd.js");
const { isObject, isStrings } = require("./json-shape.mts");

const ROUTING_FILE = path.join(__dirname, "model-routing.json");

const LEVELS = ["low", "medium", "high", "xhigh", "max"];
const MODES = ["standard", "burn"];
const LONG_CONTEXT = "[1m]";
const BARE_TYPE = /^[\w-]+$/;

/**
 * @typedef {{to: string, effort: string | null}} Row
 * @typedef {{route: Record<string, Row>}} Mode
 * @typedef {{models: Record<string, {id: string, also: string[]}>,
 *   session: string, modelSettings: Record<string, string>,
 *   classes: Record<string, string>,
 *   modes: Record<"standard" | "burn", Mode>}} Routing
 */

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
function routingPath(env = process.env) {
	return env.WFC_MODEL_ROUTING || ROUTING_FILE;
}

/** @param {unknown} v */
const isLevel = (v) => typeof v === "string" && LEVELS.includes(v);

/**
 * @param {unknown} v
 * @param {string[]} aliases
 */
const isAlias = (v, aliases) => typeof v === "string" && aliases.includes(v);

/**
 * @param {Array<() => string>} checks
 */
function firstOf(checks) {
	for (const check of checks) {
		const fault = check();
		if (fault) return fault;
	}
	return "";
}

/**
 * @param {string} alias
 * @param {unknown} m
 * @param {Map<string, string>} seen
 */
function modelFault(alias, m, seen) {
	if (!isObject(m) || typeof m.id !== "string" || m.id === "")
		return `models.${alias} has no \`id\``;
	if (!isStrings(m.also)) return `models.${alias}.also is not a list of names`;
	for (const name of [alias, m.id, ...m.also]) {
		const owner = seen.get(name);
		if (owner !== undefined && owner !== alias)
			return `\`${name}\` names both ${owner} and ${alias}`;
		seen.set(name, alias);
	}
	return "";
}

/**
 * @param {unknown} modelSettings
 * @param {string[]} aliases
 */
function settingsFault(modelSettings, aliases) {
	if (!isObject(modelSettings)) return "`modelSettings` is missing";
	for (const [alias, level] of Object.entries(modelSettings)) {
		if (!aliases.includes(alias))
			return `modelSettings.${alias} is not a known alias`;
		if (!isLevel(level)) return `modelSettings.${alias} is not an effort level`;
	}
	return "";
}

/**
 * @param {unknown} classes
 */
function classesFault(classes) {
	if (!isObject(classes)) return "`classes` is missing";
	for (const [type, level] of Object.entries(classes)) {
		if (!BARE_TYPE.test(type) || type === "fork")
			return `classes.${type} is not a bare agent-type name`;
		if (!isLevel(level)) return `classes.${type} is not an effort level`;
	}
	return "";
}

/**
 * @param {string} at
 * @param {unknown} route
 * @param {string[]} aliases
 */
function routeFault(at, route, aliases) {
	if (!isObject(route)) return `${at}.route is missing`;
	const unknown = Object.keys(route).find((a) => !aliases.includes(a));
	if (unknown !== undefined)
		return `${at}.route.${unknown} is not a known alias`;
	for (const alias of aliases) {
		const row = route[alias];
		if (!isObject(row)) return `${at}.route has no row for ${alias}`;
		if (!isAlias(row.to, aliases))
			return `${at}.route.${alias}.to is not a known alias`;
		if (row.effort !== null && !isLevel(row.effort))
			return `${at}.route.${alias}.effort is neither an effort level nor null`;
	}
	return "";
}

/**
 * @param {string} name
 * @param {unknown} mode
 * @param {string[]} aliases
 */
function modeFault(name, mode, aliases) {
	const at = `modes.${name}`;
	if (!isObject(mode)) return `${at} is missing`;
	return routeFault(at, mode.route, aliases);
}

/**
 * @param {unknown} r
 * @returns {string}
 */
function firstFault(r) {
	if (!isObject(r) || !isObject(r.models)) return "no `models` object";
	const { models, modes } = r;
	const aliases = Object.keys(models);
	if (aliases.length === 0) return "`models` names no alias";
	/** @type {Map<string, string>} */
	const seen = new Map();
	return firstOf([
		...aliases.map((alias) => () => modelFault(alias, models[alias], seen)),
		() => (isAlias(r.session, aliases) ? "" : "`session` is not a known alias"),
		() => settingsFault(r.modelSettings, aliases),
		() => classesFault(r.classes),
		() => (isObject(modes) ? "" : "no `modes` object"),
		...MODES.map(
			(name) => () =>
				modeFault(name, isObject(modes) ? modes[name] : undefined, aliases),
		),
	]);
}

/**
 * @param {unknown} r
 * @returns {r is Routing}
 */
const isRouting = (r) => firstFault(r) === "";

/** @type {Map<string, Routing>} */
const loaded = new Map();

/**
 * @param {Record<string, string | undefined>} [env]
 * @returns {Routing}
 */
function loadRouting(env = process.env) {
	const file = routingPath(env);
	const cached = loaded.get(file);
	if (cached) return cached;
	let text;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch (e) {
		throw new Error(`${file}: cannot be read — ${caught(e).message}`, {
			cause: e,
		});
	}
	/** @type {unknown} */
	let parsed;
	try {
		parsed = JSON.parse(text);
	} catch (e) {
		throw new Error(`${file}: will not read as JSON — ${caught(e).message}`, {
			cause: e,
		});
	}
	if (!isRouting(parsed)) throw new Error(`${file}: ${firstFault(parsed)}`);
	loaded.set(file, parsed);
	return parsed;
}

/**
 * @param {boolean} burn
 * @returns {Mode}
 */
function modeOf(burn) {
	return loadRouting().modes[burn ? "burn" : "standard"];
}

/**
 * @param {string} spelling
 * @returns {string}
 */
function bareSpelling(spelling) {
	const s = spelling.trim();
	return s.endsWith(LONG_CONTEXT) ? s.slice(0, -LONG_CONTEXT.length) : s;
}

/**
 * @param {string} spelling
 * @returns {string}
 */
function aliasOf(spelling) {
	const bare = bareSpelling(spelling);
	const { models } = loadRouting();
	for (const [alias, m] of Object.entries(models))
		if (bare === alias || bare === m.id || m.also.includes(bare)) return alias;
	return "";
}

/**
 * @param {string} alias
 * @returns {string}
 */
function modelId(alias) {
	return modelOf(alias).id;
}

/** @param {string} alias */
function modelOf(alias) {
	const m = loadRouting().models[alias];
	if (!m) throw new Error(`${routingPath()}: no model \`${alias}\``);
	return m;
}

/**
 * @param {boolean} burn
 * @param {string} alias
 */
function rowOf(burn, alias) {
	const row = modeOf(burn).route[alias];
	if (!row) throw new Error(`${routingPath()}: no route for \`${alias}\``);
	return row;
}

/** @param {string} spelling */
function standardRoute(spelling) {
	const alias = aliasOf(spelling);
	return alias ? rowOf(false, alias) : null;
}

/** @param {string} alias */
function launchSpelling(alias) {
	return `${modelId(alias)}${LONG_CONTEXT}`;
}

/**
 * @param {string} spelling
 * @returns {boolean}
 */
function isRoutedAway(spelling) {
	const alias = aliasOf(spelling);
	if (!alias) return false;
	if (rowOf(false, alias).to === alias) return false;
	return Object.values(modeOf(true).route).some((row) => row.to === alias);
}

// workflow-core#4919
const OVERFLOW_ALIAS = "opus";
const OVERFLOW_SESSION_VAR = "WFC_OVERFLOW_SESSION";

const OVERFLOW_PREFIX = "Overflow · ";

/** @param {string} spelling */
function isOverflowAdmitted(spelling) {
	const id = modelId(OVERFLOW_ALIAS);
	return [OVERFLOW_ALIAS, id]
		.flatMap((s) => [s, `${s}${LONG_CONTEXT}`])
		.includes(spelling);
}

function overflowModel() {
	return launchSpelling(OVERFLOW_ALIAS);
}

/**
 * @param {Record<string, string | undefined>} env
 * @param {string} session
 * @returns {boolean}
 */
function isOverflowSession(env, session) {
	const pinned = env[OVERFLOW_SESSION_VAR];
	return Boolean(pinned) && pinned === session;
}

/**
 * @param {string} model
 * @returns {string}
 */
function mapLaunch(model) {
	const alias = aliasOf(model);
	if (!alias) return model;
	const { to } = rowOf(false, alias);
	return to === alias && !isSuperseded(model) ? model : launchSpelling(to);
}

/**
 * @param {string} spelling
 * @returns {boolean}
 */
function isSuperseded(spelling) {
	const alias = aliasOf(spelling);
	if (!alias || rowOf(false, alias).to !== alias) return false;
	const bare = bareSpelling(spelling);
	return bare !== alias && bare !== modelId(alias);
}

/**
 * @param {string | undefined} model
 * @returns {string}
 */
function mapSessionModel(model) {
	if (!model) return launchSpelling(loadRouting().session);
	return mapLaunch(model);
}

/**
 * @returns {{model: string, modelSettings: Record<string, {effortLevel: string}>}}
 */
function buildPlanSettings() {
	const routing = loadRouting();
	/** @type {Record<string, {effortLevel: string}>} */
	const modelSettings = {};
	for (const [alias, effortLevel] of Object.entries(routing.modelSettings)) {
		const m = modelOf(alias);
		for (const id of [m.id, ...m.also]) modelSettings[id] = { effortLevel };
	}
	return { model: launchSpelling(routing.session), modelSettings };
}

/**
 * @param {string[]} flags
 * @returns {string[]}
 */
function relaunchFlags(flags) {
	const found = parseModelFlag(flags);
	if (!found || !(isRoutedAway(found.model) || isSuperseded(found.model)))
		return flags;
	const to = mapLaunch(found.model);
	const moved = found.width === 1 ? [`--model=${to}`] : ["--model", to];
	return [
		...flags.slice(0, found.at),
		...moved,
		...flags.slice(found.at + found.width),
	];
}

/**
 * @param {string[]} flags
 * @returns {{at: number, width: 1 | 2, model: string} | null}
 */
function parseModelFlag(flags) {
	const found = parseFlag(flags, "--model");
	return found && { at: found.at, width: found.width, model: found.value };
}

const AGENTS_DIR = path.join(coreRoot(), ".claude", "agents");

/** @param {string} type */
const bareType = (type) => type.replace(/^[\w-]+:/, "");

/**
 * @param {string} type
 * @returns {string | null}
 */
const definitionPath = (type) =>
	BARE_TYPE.test(type) ? path.join(AGENTS_DIR, `${type}.md`) : null;

/**
 * @param {string} type
 * @param {"model" | "effort"} field
 * @returns {string}
 */
function readDefinitionField(type, field) {
	const file = definitionPath(bareType(type));
	const read = file === null ? null : readText(file);
	if (read?.state !== "read") return "";
	return frontmatterValue(read.data, field) ?? "";
}

/**
 * @param {Record<string, unknown>} call
 * @param {string} alias
 * @returns {string}
 */
function runningEffort(call, alias) {
	const type = trimmed(call.subagent_type);
	return (
		trimmed(call.effort) ||
		(type ? readDefinitionField(type, "effort") : "") ||
		(loadRouting().modelSettings[alias] ?? "")
	);
}

/**
 * @param {Record<string, unknown>} call
 * @returns {string}
 */
function dispatchedModel(call) {
	const type = trimmed(call.subagent_type);
	const named = trimmed(call.model);
	if (named === "inherit") return "";
	return named || (type ? readDefinitionField(type, "model") : "");
}

/**
 * @param {unknown} input
 * @param {boolean} burn
 * @param {string} [inherited]
 * @returns {null | {input: Record<string, unknown>, note: string}}
 */
function remapModel(input, burn, inherited = "") {
	if (input === null || typeof input !== "object") return null;
	const call = /** @type {Record<string, unknown>} */ (input);
	const type = trimmed(call.subagent_type);
	if (type === "fork") return null;
	const source = buildModelSource(dispatchedModel(call), inherited);
	const classEffort = classEffortOf(type);
	if (classEffort) return routeClass(call, source, burn, classEffort);
	if (!source) return null;
	return source.kind === "named"
		? routeNamed(call, source.model, burn)
		: pinInherited(call, source.model);
}

/**
 * @param {string} type
 * @returns {string | undefined}
 */
function classEffortOf(type) {
	const { classes } = loadRouting();
	const bare = bareType(type);
	return Object.hasOwn(classes, bare) ? classes[bare] : undefined;
}

/**
 * @typedef {{kind: "named" | "inherited", model: string}} ModelSource
 */

/**
 * @param {string} from
 * @param {string} inherited
 * @returns {ModelSource | null}
 */
function buildModelSource(from, inherited) {
	if (from) return { kind: "named", model: from };
	return isRoutedAway(inherited) || isSuperseded(inherited)
		? { kind: "inherited", model: inherited }
		: null;
}

/**
 * @param {Record<string, unknown>} call
 * @param {ModelSource | null} source
 * @param {boolean} burn
 * @param {string} effort
 */
function routeClass(call, source, burn, effort) {
	const named = trimmed(call.model);
	const alias = source ? aliasOf(source.model) : "";
	const byBurn = burn && source?.kind === "named";
	const to = alias ? rowOf(byBurn, alias).to : named;
	const runs = named || (source?.kind === "named" ? source.model : "");
	if (to === runs && effort === runningEffort(call, alias)) return null;
	const burned = byBurn && alias !== "" && rowOf(false, alias).to !== to;
	return {
		input: { ...call, ...(to ? { model: to } : {}), effort },
		note:
			buildClassNote(
				bareType(trimmed(call.subagent_type)),
				source,
				to,
				effort,
			) + (burned ? ` Burn mode routes its model (${buildBurnEnd()}).` : ""),
	};
}

/**
 * @param {string} bare
 * @param {ModelSource | null} source
 * @param {string} to
 * @param {string} effort
 */
function buildClassNote(bare, source, to, effort) {
	const would =
		source?.kind === "inherited" ? buildInheritedClause(source.model) : "";
	const on = to && to !== "inherit" ? ` on \`${to}\`` : "";
	const moved =
		source?.kind === "named" && to !== source.model
			? ` from \`${source.model}\``
			: "";
	return `This \`${bare}\` dispatch${would} runs${on}${moved} at \`${effort}\`: the per-class row \`classes.${bare}\` sets its effort (${standingSource()}).`;
}

const standingSource = () =>
	`${scriptPath("lib/model-routing.json")}; ${docPath("effort-guide.md")} §Which model each subagent dispatch runs on`;

const buildBurnEnd = () => `\`${scriptPath("burn-mode.sh")} off\` ends it`;

/** @param {string} model */
const buildInheritedClause = (model) =>
	`, which would have inherited this session's \`${model}\`,`;

/** @param {string} effort */
const atEffort = (effort) => (effort ? ` at \`${effort}\`` : "");

/**
 * @param {Record<string, unknown>} call
 * @param {string} inherited
 */
function pinInherited(call, inherited) {
	const row = rowOf(false, aliasOf(inherited));
	const effort = row.effort ?? trimmed(call.effort);
	return {
		input: { ...call, model: row.to, ...(effort ? { effort } : {}) },
		note: `This dispatch${buildInheritedClause(inherited)} runs on \`${row.to}\`${atEffort(effort)}: the standing model table routes \`${inherited}\` work there (workflow-core#4992).`,
	};
}

/**
 * @param {Record<string, unknown>} call
 * @param {string} from
 * @param {boolean} burn
 */
function routeNamed(call, from, burn) {
	const asked = trimmed(call.effort);
	const alias = aliasOf(from);
	if (!alias) return null;
	const row = rowOf(burn, alias);
	const { to } = row;
	const effort = row.effort ?? asked;
	const runs = row.effort === null ? asked : runningEffort(call, alias);
	if (to === from && effort === runs) return null;
	const what = `\`${from}\`${atEffort(asked)} to \`${to}\`${atEffort(effort)}`;
	const standing = rowOf(false, alias);
	const burned =
		burn && (standing.to !== to || (standing.effort ?? asked) !== effort);
	return {
		input: { ...call, model: to, ...(effort ? { effort } : {}) },
		note: burned
			? `Burn mode routes this dispatch from ${what} (scripts/burn-mode.sh; ${buildBurnEnd()}).`
			: `The standing model table routes this dispatch from ${what} (${standingSource()}).`,
	};
}

module.exports = {
	isOverflowSession,
	isRoutedAway,
	launchSpelling,
	loadRouting,
	parseModelFlag,
	modelId,
	buildPlanSettings,
	OVERFLOW_PREFIX,
	OVERFLOW_SESSION_VAR,
	overflowModel,
	relaunchFlags,
	remapModel,
	routingPath,
	standardRoute,
};

/**
 * @type {Record<string, {arity: number,
 *   run: (args: string[], say: (s: string) => void) => number}>}
 */
const CLI = {
	launch: {
		arity: 1,
		run: ([spelling = ""], say) => {
			if (!spelling) return 2;
			say(mapLaunch(spelling));
			return 0;
		},
	},
	session: {
		arity: 1,
		run: ([model = ""], say) => {
			say(mapSessionModel(model));
			return 0;
		},
	},
	alias: {
		arity: 1,
		run: ([spelling = ""], say) => {
			say(aliasOf(spelling));
			return 0;
		},
	},
	admits: {
		arity: 1,
		run: ([spelling = ""]) => (isOverflowAdmitted(spelling) ? 0 : 1),
	},
	settings: {
		arity: 0,
		run: (_args, say) => {
			say(JSON.stringify(buildPlanSettings()));
			return 0;
		},
	},
};

/**
 * @param {string[]} argv
 * @returns {number}
 */
function runCli(argv) {
	const { positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		strict: true,
	});
	const [mode = "", ...args] = positionals;
	const spec = Object.hasOwn(CLI, mode) ? CLI[mode] : undefined;
	if (!spec || args.length !== spec.arity) return 2;
	loadRouting();
	return spec.run(args, (line) => writeFd(1, `${line}\n`));
}

if (require.main === module) {
	let code = 2;
	try {
		code = runCli(process.argv.slice(2));
	} catch (e) {
		writeFd(2, `model-table: ${caught(e).message}\n`);
		code = 2;
	}
	process.exit(code);
}
