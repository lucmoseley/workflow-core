const crypto = require("node:crypto");
const path = require("node:path");
const { isBackgroundJob } = require("./job-paths.js");
const { caught } = require("./caught.js");
const {
	agentTypeOf,
	artefactPath,
	missingArtefact,
	buildWatchNote,
	JOB_WAIT,
} = require("./dispatch-artefact.js");
const { now } = require("./clock.js");
const { isReviewArtefactPath } = require("./review-artefact.mts");
const {
	REVIEWER_TYPE,
	isReviewer,
	tierDeparture,
	untrackedSearch,
} = require("./dispatch-rules.js");
const { shellQuote } = require("./sh-quote.mts");

/**
 * @typedef {Pick<import("./core-contract.js").CoreContext, "agent" |
 * "corePaths" | "env" | "input" | "isFile" | "log" | "ruleText" | "session"> & {
 * artefactFile: (description: unknown) => string,
 * hasRoute: (session: string, line: string) => boolean,
 * makeDir: (dir: string) => boolean,
 * recordRoute: (session: string, line: string) => void,
 * markReviewInFlight: (session: string, atS: number) => void,
 * sessionModel: (session: string) => string,
 * }} GateContext
 * @typedef {import("./guard-entry.js").Injection} Injection
 * @typedef {Pick<typeof import("./model-table.js"), "isOnClassModel" | "isRoutedAway" | "isOverflowSession" | "remapModel" | "standardRoute">} ModelTable
 */

/**
 * @typedef {{kind: "deny", deny: string, artefact: string | null}} Refusal
 * @typedef {{kind: "pass", rules: string[], context: string}} Passed
 * @typedef {{isRouted: (line: string) => boolean, record: (line: string) => boolean}} RouteRecord
 */

// guess (workflow-core#7536): 16 hex digits make two of one session's dispatch identities clash 1 in ~1.8e19
const ROUTE_KEY_LENGTH = 16;

/**
 * @param {unknown[]} identity
 * @param {Record<string, unknown>} target
 */
function buildKeyedLine(identity, target) {
	const key = crypto
		.createHash("sha256")
		.update(JSON.stringify(identity))
		.digest("hex")
		.slice(0, ROUTE_KEY_LENGTH);
	const field = (/** @type {unknown} */ v) => String(v ?? "").trim() || "-";
	return `${key} ${field(target.model)} ${field(target.effort)}`;
}

/**
 * @param {Record<string, unknown>} call
 * @param {{burn: boolean, inherited: string}} at
 * @param {Record<string, unknown>} target
 */
const buildRouteLine = (call, { burn, inherited }, target) =>
	buildKeyedLine(
		[agentTypeOf(call), String(call.description ?? "").trim(), burn, inherited],
		target,
	);

/**
 * @param {boolean} burn
 * @param {Record<string, unknown>} target
 */
const buildReviewerLine = (burn, target) =>
	buildKeyedLine([REVIEWER_TYPE, burn], target);

/**
 * @param {Record<string, unknown>} call
 * @param {boolean} burn
 * @param {RouteRecord} routes
 */
const isRoutedReviewer = (call, burn, routes) =>
	isReviewer(call) && routes.isRouted(buildReviewerLine(burn, call));

/**
 * @param {Record<string, unknown>} target
 * @returns {string[]}
 */
function buildTargetFields(target) {
	return ["model", "effort"].flatMap((k) =>
		typeof target[k] === "string" && target[k] !== ""
			? [`${k}: ${JSON.stringify(target[k])}`]
			: [],
	);
}

/**
 * @param {Record<string, unknown>} target
 * @param {string} reason
 * @param {Refusal | null} prompt
 * @returns {Refusal}
 */
function buildModelRefusal(target, reason, prompt) {
	const lines = buildTargetFields(target);
	const fields = lines.join("\n");
	const [these, them] =
		lines.length > 1 ? ["these fields", "them"] : ["this field", "it"];
	const model = `${prompt ? "Also refused" : "Refused"}: the routing file runs this dispatch on other settings. ${reason} Re-send the same call with ${these} as written; a re-send naming ${them} passes unchanged:\n\n\`\`\`\n${fields}\n\`\`\`\n`;
	return {
		kind: "deny",
		artefact: prompt?.artefact ?? null,
		deny: prompt ? `${prompt.deny}\n${model}` : model,
	};
}

// workflow-core#7369
/**
 * @param {Record<string, unknown>} call
 * @param {string} file
 * @returns {Refusal | null}
 */
function buildRefusal(call, file) {
	const artefact = missingArtefact(call, file);
	if (!artefact) return null;
	const placed = artefact.unfilled
		? `the \`Artefact:\` block in place of \`${artefact.unfilled}\``
		: "the `Artefact:` block at the end";
	return {
		kind: "deny",
		artefact: file,
		deny: `Refused: this dispatch's prompt lacks its \`Artefact:\` line. Re-send the same call with ${artefact.lines.includes("\n") ? "these lines" : "this line"} in its prompt, as written — ${placed}:\n\n\`\`\`\n${artefact.lines}\n\`\`\`\n`,
	};
}

const WATCHER = path.resolve(__dirname, "..", "watch-artefact.js");

// guess (workflow-core#539): never measured against a band's timings
const WATCH_INTERVAL_S = 120;
// guess (workflow-core#5520): 10 s under rule:job-holds-turn's `timeout 540`
const JOB_CEILING_S = 530;

/**
 * @param {string | null} file
 * @param {boolean} [job]
 * @returns {string}
 */
function watchCommand(file, job = false) {
	const watched = file === null ? "--no-artefact" : shellQuote(file);
	const ceiling = job ? ` ${JOB_CEILING_S}` : "";
	return `node ${shellQuote(WATCHER)} ${watched} ${WATCH_INTERVAL_S}${ceiling} --log <output_file>`;
}

const EMITTED = { injectRules: ["dispatch-tier", "dispatch-search-tracker"] };
const [TIER_RULE = "", SEARCH_RULE = ""] = EMITTED.injectRules;

const END_TURN =
	"While this agent runs, end the turn: its completion notification wakes this session, so a poll learns nothing.";
const HOLD_TURN = `Background job: hold the turn on \`${watchCommand(null, true)}\`, \`<output_file>\` from the launch result, until it exits \`DONE\`. ${JOB_WAIT}`;

/**
 * @param {Record<string, unknown>} asked
 * @param {{at: {burn: boolean, inherited: string}, routes: RouteRecord, table: ModelTable | null}} opts
 */
function judgeRoute(asked, { at, routes, table }) {
	if (!table) return { tier: tierDeparture(asked), target: null };
	const { burn, inherited } = at;
	const remapped = table.remapModel(asked, burn, inherited);
	const isReviewRoute =
		remapped !== null && isRoutedReviewer(asked, burn, routes);
	const isResend =
		remapped !== null &&
		!isReviewRoute &&
		routes.isRouted(buildRouteLine(asked, at, asked));
	const isTierSettled =
		isReviewRoute || (burn && isResend) || table.isOnClassModel(asked, burn);
	const tier = isTierSettled ? null : tierDeparture(asked);
	if (remapped === null || isReviewRoute || isResend)
		return { tier, target: null };
	const isRecorded = routes.record(buildRouteLine(asked, at, remapped.input));
	return { tier, target: isRecorded ? remapped : null };
}

/**
 * @param {unknown} input
 * @param {{file: string, burn: boolean, home?: string, inherited?: string, job?: boolean, routes: RouteRecord, table: ModelTable | null}} opts
 * @returns {null | Refusal | Passed}
 */
function gate(
	input,
	{ file, burn, home, inherited = "", job = false, routes, table },
) {
	if (input === null || typeof input !== "object") return null;
	const asked = /** @type {Record<string, unknown>} */ (input);
	/** @type {string[]} */
	const notes = [];
	/** @type {string[]} */
	const rules = [];

	const refusal = buildRefusal(asked, file);
	const { tier, target } = judgeRoute(asked, {
		at: { burn, inherited },
		routes,
		table,
	});
	if (target) {
		const reason = tier ? `${target.note} ${tier}` : target.note;
		return buildModelRefusal(target.input, reason, refusal);
	}
	if (refusal) return refusal;
	notes.push(
		buildWatchNote(asked, watchCommand, home, job) ??
			(job ? HOLD_TURN : END_TURN),
	);

	if (tier) {
		notes.push(tier);
		rules.push(TIER_RULE);
	}
	const search = untrackedSearch(asked);
	if (search) {
		notes.push(search);
		rules.push(SEARCH_RULE);
	}

	return {
		kind: "pass",
		rules,
		context: notes.join("\n\n"),
	};
}

/**
 * @param {Pick<GateContext, "log">} ctx
 * @returns {ModelTable | null}
 */
function loadModelTable(ctx) {
	try {
		const {
			isOnClassModel,
			isRoutedAway,
			isOverflowSession,
			loadRouting,
			remapModel,
			standardRoute,
		} = require("./model-table.js");
		if (
			typeof isOnClassModel !== "function" ||
			typeof isRoutedAway !== "function" ||
			typeof loadRouting !== "function" ||
			typeof isOverflowSession !== "function" ||
			typeof remapModel !== "function" ||
			typeof standardRoute !== "function"
		)
			throw new Error("its exports are not functions");
		loadRouting();
		return {
			isOnClassModel,
			isRoutedAway,
			isOverflowSession,
			remapModel,
			standardRoute,
		};
	} catch (e) {
		ctx.log(
			`lib/model-table.js unreadable — the model table left this dispatch unmapped: ${caught(e).message}`,
		);
		return null;
	}
}

/**
 * @param {ModelTable} table
 * @param {Pick<GateContext, "env" | "isFile" | "log" | "session">} ctx
 */
function isBurnApplied(table, ctx) {
	if (table.isOverflowSession(ctx.env, ctx.session)) return false;
	let markerPath;
	try {
		({ markerPath } = require("./burn-mode.js"));
		if (typeof markerPath !== "function")
			throw new Error("its markerPath is not a function");
	} catch (e) {
		ctx.log(
			`lib/burn-mode.js unreadable — burn mode left this dispatch unmapped: ${caught(e).message}`,
		);
		return false;
	}
	let marker;
	try {
		marker = markerPath(ctx.env);
	} catch {
		ctx.log(
			"burn-mode marker path unresolved — burn mode left this dispatch unmapped",
		);
		return false;
	}
	return ctx.isFile(marker);
}

/**
 * @param {Record<string, unknown>} input
 * @param {string} session
 */
function isReviewAxisDispatch(input, session) {
	const named = artefactPath(input.prompt);
	return named !== null && !!session && isReviewArtefactPath(named, session);
}

/**
 * @param {GateContext} ctx
 */
function recordReviewInFlight(ctx) {
	if (!isReviewAxisDispatch(ctx.input, ctx.session)) return;
	try {
		ctx.markReviewInFlight(ctx.session, Math.floor(now(ctx.env) / 1000));
	} catch (e) {
		ctx.log(
			`review in-flight record not written — the Stop guard may nag while this review runs: ${caught(e).message}`,
		);
	}
}

/**
 * @param {Pick<GateContext, "hasRoute" | "log" | "recordRoute" | "session">} ctx
 * @returns {RouteRecord}
 */
function routeRecordOf(ctx) {
	return {
		isRouted: (line) => {
			if (!ctx.session) return false;
			try {
				return ctx.hasRoute(ctx.session, line);
			} catch (e) {
				ctx.log(
					`routed-target record unread — dispatch left as written: ${caught(e).message}`,
				);
				return true;
			}
		},
		record: (line) => {
			if (!ctx.session) return false;
			try {
				ctx.recordRoute(ctx.session, line);
				return true;
			} catch (e) {
				ctx.log(
					`routed-target record not written — dispatch left as written: ${caught(e).message}`,
				);
				return false;
			}
		},
	};
}

/**
 * @param {Pick<GateContext, "env" | "hasRoute" | "isFile" | "log" | "recordRoute" | "session">} ctx
 * @returns {string[]}
 */
function recordReviewerRoute(ctx) {
	const table = loadModelTable(ctx);
	if (!table) return [];
	const burn = isBurnApplied(table, ctx);
	const routed = table.remapModel({ subagent_type: REVIEWER_TYPE }, burn);
	if (!routed) return [];
	const routes = routeRecordOf(ctx);
	const line = buildReviewerLine(burn, routed.input);
	return routes.isRouted(line) || routes.record(line)
		? buildTargetFields(routed.input)
		: [];
}

/**
 * @param {ModelTable} table
 * @param {string} inherited
 * @param {{ruleText: (id: string) => string}} ctx
 */
function forkDeny(table, inherited, ctx) {
	const to = table.standardRoute(inherited)?.to;
	const rule = ctx.ruleText("dispatch-fable-fork");
	return to
		? `${rule.trimEnd()}\n\nFor this session: \`model: "${to}"\`.\n`
		: rule;
}

/**
 * @param {string} _prompt
 * @param {GateContext} ctx
 * @returns {import("./guard-entry.js").Deny
 * | (Injection & Required<Pick<Injection, "skip" | "prelude">>)
 * | null}
 */
function decide(_prompt, ctx) {
	if (ctx.agent)
		return { deny: ctx.corePaths(ctx.ruleText("dispatch-grandchild")) };
	let out;
	try {
		const table = loadModelTable(ctx);
		const burn = table ? isBurnApplied(table, ctx) : false;
		const inherited = table ? ctx.sessionModel(ctx.session) : "";
		if (
			table?.isRoutedAway(inherited) &&
			String(ctx.input.subagent_type ?? "").trim() === "fork"
		)
			return { deny: ctx.corePaths(forkDeny(table, inherited, ctx)) };
		out = gate(ctx.input, {
			file: ctx.artefactFile(ctx.input.description),
			burn,
			home: ctx.env.HOME,
			inherited,
			job: isBackgroundJob(ctx.env),
			routes: routeRecordOf(ctx),
			table,
		});
	} catch (e) {
		ctx.log(
			`dispatch gate threw — dispatch left as written: ${caught(e).message}`,
		);
		return null;
	}
	if (!out) return null;
	if (out.kind === "deny") {
		if (out.artefact && !ctx.makeDir(path.dirname(out.artefact)))
			ctx.log(
				"artefact directory not made — the agent's first shell append will fail",
			);
		return { deny: out.deny };
	}
	recordReviewInFlight(ctx);
	const tripped = new Set(out.rules);
	return {
		...EMITTED,
		skip: EMITTED.injectRules.filter((id) => !tripped.has(id)),
		prelude: out.context,
	};
}

module.exports = {
	decide,
	recordReviewerRoute,
	field: "prompt",
	noun: "agent dispatch",
};
