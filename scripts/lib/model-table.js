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
const RAISE = "+1";
const LONG_CONTEXT = "[1m]";
const BARE_TYPE = /^[\w-]+$/;

/**
 * @typedef {{to: string, effort: string | null}} Row
 * @typedef {{to: string, effort: string}} ClassRow
 * @typedef {{modelSettings: Record<string, string>,
 *   build: ClassRow | null, classes: Record<string, ClassRow>, route: Record<string, Row>}} Mode
 * @typedef {{models: string[], issue: number}} HarnessAudit
 * @typedef {{models: Record<string, {id: string, also: string[]}>,
 *   session: string,
 *   harnessAudit: unknown,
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
 * @param {string} at
 * @param {unknown} modelSettings
 * @param {string[]} aliases
 */
function settingsFault(at, modelSettings, aliases) {
	if (!isObject(modelSettings)) return `${at}.modelSettings is missing`;
	for (const [alias, level] of Object.entries(modelSettings)) {
		if (!aliases.includes(alias))
			return `${at}.modelSettings.${alias} is not a known alias`;
		if (!isLevel(level))
			return `${at}.modelSettings.${alias} is not an effort level`;
	}
	return "";
}

/**
 * @param {string} at
 * @param {unknown} row
 * @param {string[]} aliases
 */
function fixedRowFault(at, row, aliases) {
	if (!isObject(row)) return `${at} is not a row`;
	if (!isAlias(row.to, aliases)) return `${at}.to is not a known alias`;
	return isLevel(row.effort) ? "" : `${at}.effort is not an effort level`;
}

/**
 * @param {string} at
 * @param {unknown} classes
 * @param {string[]} aliases
 */
function classesFault(at, classes, aliases) {
	if (!isObject(classes)) return `${at}.classes is missing`;
	for (const [type, row] of Object.entries(classes)) {
		if (!BARE_TYPE.test(type) || type === "fork")
			return `${at}.classes.${type} is not a bare agent-type name`;
		const fault = fixedRowFault(`${at}.classes.${type}`, row, aliases);
		if (fault) return fault;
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
		if (row.effort !== null && row.effort !== RAISE && !isLevel(row.effort))
			return `${at}.route.${alias}.effort is not an effort level, "${RAISE}" or null`;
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
	return firstOf([
		() => settingsFault(at, mode.modelSettings, aliases),
		() =>
			mode.build === null
				? ""
				: fixedRowFault(`${at}.build`, mode.build, aliases),
		() => classesFault(at, mode.classes, aliases),
		() => routeFault(at, mode.route, aliases),
	]);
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

/** @param {boolean} burn */
const buildSessionRow = (burn) => modeOf(burn).build;

/** @returns {string[]} */
function routedModels() {
	const rows = [false, true].flatMap((burn) => {
		const { build, classes, route } = modeOf(burn);
		return [
			...(build ? [build] : []),
			...Object.values(classes),
			...Object.values(route),
		];
	});
	const aliases = [loadRouting().session, ...rows.map(({ to }) => to)];
	return [...new Set(aliases.map(modelId))].sort();
}

/** @returns {HarnessAudit | null} */
function readHarnessAudit() {
	const { harnessAudit: audit } = loadRouting();
	if (!isObject(audit) || !isStrings(audit.models)) return null;
	const { models, issue } = audit;
	if (typeof issue !== "number" || !Number.isInteger(issue) || issue < 1)
		return null;
	return { models: [...new Set(models)].sort(), issue };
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
	return alias !== "" && rowOf(false, alias).to !== alias;
}

// workflow-core#4919
const OVERFLOW_ALIAS = "opus";
const OVERFLOW_SESSION_VAR = "WFC_OVERFLOW_SESSION";

const OVERFLOW_PREFIX = "Overflow · ";

function overflowModel() {
	return launchSpelling(OVERFLOW_ALIAS);
}

function overflowEffort() {
	const effort = modeOf(false).modelSettings[OVERFLOW_ALIAS];
	if (!effort)
		throw new Error(`${routingPath()}: no effort for \`${OVERFLOW_ALIAS}\``);
	return effort;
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
 * @param {boolean} burn
 * @returns {{model: string, modelSettings: Record<string, {effortLevel: string}>}}
 */
function buildPlanSettings(burn) {
	/** @type {Record<string, {effortLevel: string}>} */
	const modelSettings = {};
	for (const [alias, effortLevel] of Object.entries(
		modeOf(burn).modelSettings,
	)) {
		const m = modelOf(alias);
		for (const id of [m.id, ...m.also]) modelSettings[id] = { effortLevel };
	}
	return { model: launchSpelling(loadRouting().session), modelSettings };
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
 * @returns {string}
 */
function readNamedEffort(call) {
	const type = trimmed(call.subagent_type);
	return (
		trimmed(call.effort) || (type ? readDefinitionField(type, "effort") : "")
	);
}

/**
 * @param {boolean} burn
 * @param {string} alias
 */
const settingsEffort = (burn, alias) => modeOf(burn).modelSettings[alias] ?? "";

/**
 * @param {Record<string, unknown>} call
 * @param {string} alias
 * @param {boolean} burn
 * @returns {string}
 */
const runningEffort = (call, alias, burn) =>
	readNamedEffort(call) || settingsEffort(burn, alias);

/**
 * @param {Record<string, unknown>} call
 * @param {string} alias
 * @returns {string}
 */
const unraisedEffort = (call, alias) =>
	readDefinitionField(trimmed(call.subagent_type), "effort") ||
	runningEffort(call, alias, false);

/** @param {string} level */
function raiseLevel(level) {
	const at = LEVELS.indexOf(level);
	return at === -1 ? level : (LEVELS[at + 1] ?? level);
}

/**
 * @param {Row} row
 * @param {Record<string, unknown>} call
 * @returns {string}
 */
function effortOf({ to, effort }, call) {
	const named = trimmed(call.effort);
	if (effort !== RAISE) return effort ?? named;
	const raised = raiseLevel(unraisedEffort(call, to));
	return LEVELS.indexOf(named) > LEVELS.indexOf(raised) ? named : raised;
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
	const classRow = classRowOf(type, burn);
	if (classRow) return routeClass(call, classRow, burn);
	const source = buildModelSource(dispatchedModel(call), inherited, burn);
	if (!source) return null;
	return source.kind === "named"
		? routeNamed(call, source.model, burn)
		: pinInherited(call, source.model, burn);
}

/**
 * @param {Record<string, unknown>} call
 * @param {boolean} burn
 * @returns {{model: string, effort: string}}
 */
function readDispatch(call, burn) {
	const sent = remapModel(call, burn)?.input ?? call;
	const model = aliasOf(dispatchedModel(sent));
	return { model, effort: runningEffort(sent, model, burn) };
}

/**
 * @param {string} type
 * @param {boolean} burn
 * @returns {ClassRow | undefined}
 */
function classRowOf(type, burn) {
	const { classes } = modeOf(burn);
	const bare = bareType(type);
	return Object.hasOwn(classes, bare) ? classes[bare] : undefined;
}

/**
 * @typedef {{kind: "named" | "inherited", model: string}} ModelSource
 */

/**
 * @param {string} from
 * @param {string} inherited
 * @param {boolean} burn
 * @returns {ModelSource | null}
 */
function buildModelSource(from, inherited, burn) {
	if (from) return { kind: "named", model: from };
	const moves = burn
		? aliasOf(inherited) !== ""
		: isRoutedAway(inherited) || isSuperseded(inherited);
	return moves ? { kind: "inherited", model: inherited } : null;
}

/**
 * @param {Record<string, unknown>} call
 * @param {boolean} burn
 */
const isOnClassModel = (call, burn) => {
	const row = classRowOf(trimmed(call.subagent_type), burn);
	return row !== undefined && dispatchedModel(call) === row.to;
};

/**
 * @param {Record<string, unknown>} call
 * @param {ClassRow} row
 * @param {boolean} burn
 */
function routeClass(call, { to, effort }, burn) {
	if (dispatchedModel(call) === to && runningEffort(call, to, burn) === effort)
		return null;
	const bare = bareType(trimmed(call.subagent_type));
	return {
		input: { ...call, model: to, effort },
		note: `This \`${bare}\` dispatch runs on \`${to}\` at \`${effort}\`: the per-class row \`${burn ? "burn" : "standard"}.classes.${bare}\` sets both (${standingSource()}).`,
	};
}

const standingSource = () =>
	`${scriptPath("lib/model-routing.json")}; ${docPath("effort-guide.md")} §Which model each subagent dispatch runs on`;

const buildBurnEnd = () =>
	`name each later dispatch as with burn mode off, since the gate raises it; \`${scriptPath("burn-mode.sh")} off\` ends it`;

/** @param {string} model */
const buildInheritedClause = (model) =>
	`, which would have inherited this session's \`${model}\`,`;

/** @param {string} effort */
const atEffort = (effort) => (effort ? ` at \`${effort}\`` : "");

/**
 * @param {Record<string, unknown>} call
 * @param {string} inherited
 * @param {boolean} burn
 */
function pinInherited(call, inherited, burn) {
	const row = rowOf(burn, aliasOf(inherited));
	const effort = effortOf(row, call);
	const source = burn
		? `burn mode (scripts/burn-mode.sh; ${buildBurnEnd()})`
		: "the standing model table";
	return {
		input: { ...call, model: row.to, ...(effort ? { effort } : {}) },
		note: `This dispatch${buildInheritedClause(inherited)} runs on \`${row.to}\`${atEffort(effort)}: ${source} routes \`${inherited}\` work there (workflow-core#4992).`,
	};
}

/**
 * @param {Row} row
 * @param {Record<string, unknown>} call
 */
const unroutedEffort = (row, call) =>
	row.effort === RAISE ? readNamedEffort(call) : trimmed(call.effort);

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
	const effort = effortOf(row, call);
	const runs = isLevel(row.effort)
		? runningEffort(call, alias, burn)
		: unroutedEffort(row, call);
	if (to === from && effort === runs) return null;
	const what = `\`${from}\`${atEffort(asked)} to \`${to}\`${atEffort(effort)}`;
	const standing = rowOf(false, alias);
	const burned =
		burn && (standing.to !== to || effortOf(standing, call) !== effort);
	return {
		input: { ...call, model: to, ...(effort ? { effort } : {}) },
		note: burned
			? `Burn mode routes this dispatch from ${what} (scripts/burn-mode.sh; ${buildBurnEnd()}).`
			: `The standing model table routes this dispatch from ${what} (${standingSource()}).`,
	};
}

module.exports = {
	LEVELS,
	RAISE,
	aliasOf,
	buildSessionRow,
	isOnClassModel,
	isOverflowSession,
	isRoutedAway,
	launchSpelling,
	loadRouting,
	rowOf,
	parseModelFlag,
	modelId,
	readDispatch,
	readHarnessAudit,
	buildPlanSettings,
	OVERFLOW_PREFIX,
	OVERFLOW_SESSION_VAR,
	overflowEffort,
	overflowModel,
	relaunchFlags,
	remapModel,
	routedModels,
	routingPath,
	settingsEffort,
	standardRoute,
};

/**
 * @type {Record<string, {arity: number,
 *   run: (args: string[], say: (s: string) => void) => number}>}
 */
const CLI = {
	settings: {
		arity: 1,
		run: ([mode = ""], say) => {
			if (mode !== "on" && mode !== "off") return 2;
			say(JSON.stringify(buildPlanSettings(mode === "on")));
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
