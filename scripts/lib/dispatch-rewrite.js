const path = require("node:path");
const { isBackgroundJob } = require("./job-paths.js");
const { caught } = require("./caught.js");
const {
	agentTypeOf,
	artefactPath,
	missingArtefact,
	buildWatchNote,
	JOB_WAIT,
	SHELL_LESS_TYPES,
} = require("./dispatch-artefact.js");
const { now } = require("./clock.js");
const { isReviewArtefactPath } = require("./review-artefact.js");
const { tierDeparture, untrackedSearch } = require("./dispatch-rules.js");
const { shellQuote } = require("./sh-quote.mts");
const { namedStems, scratchStem, stemLine } = require("./scratch-stem.mts");

/**
 * @typedef {Pick<import("./core-contract.js").CoreContext, "agent" |
 * "corePaths" | "env" | "input" | "isFile" | "log" | "ruleText" | "session"> & {
 * artefactFile: (description: unknown) => string,
 * stemTaken: (session: string, stem: string) => boolean,
 * takeStem: (session: string, stem: string) => void,
 * makeDir: (dir: string) => boolean,
 * markReviewInFlight: (session: string, atS: number) => void,
 * sessionModel: (session: string) => string,
 * }} RewriteContext
 * @typedef {import("./guard-entry.js").Injection} Injection
 * @typedef {Pick<typeof import("./model-table.js"), "isRoutedAway" | "isOverflowSession" | "remapModel" | "standardRoute">} ModelTable
 */

/**
 * @param {Record<string, unknown>} call
 * @returns {boolean}
 */
function takesStem(call) {
	return (
		typeof call.prompt === "string" &&
		!!call.prompt.trim() &&
		!SHELL_LESS_TYPES.has(agentTypeOf(call))
	);
}

// #7369
/**
 * @param {Record<string, unknown>} call
 * @param {{file: string, stem: string | null, ownStem: string | null, paths: (text: string) => string}} opts
 * @returns {null | {deny: string, artefact: string | null}}
 */
function buildRefusal(call, { file, stem, ownStem, paths }) {
	const artefact = missingArtefact(call, file);
	const needsStem = stem !== null && ownStem === null && takesStem(call);
	if (!artefact && !needsStem) return null;
	const lacks = [
		...(artefact ? ["its `Artefact:` line"] : []),
		...(needsStem ? ["a scratch stem of its own"] : []),
	].join(" or ");
	const lines = [
		...(artefact ? [artefact.lines] : []),
		...(needsStem && stem ? [stemLine(stem, paths)] : []),
	];
	const where = [
		...(artefact?.unfilled
			? [`the \`Artefact:\` line in place of \`${artefact.unfilled}\``]
			: []),
		...(needsStem
			? ["the `Scratch stem:` line in place of any it carries"]
			: []),
	]
		.map((x) => `, ${x}`)
		.join("");
	return {
		artefact: artefact ? file : null,
		deny: `Refused: this dispatch's prompt lacks ${lacks}. Re-send the same call with ${lines.length > 1 ? "these lines" : "this line"} added to the end of its prompt, as written${where}:\n\n\`\`\`\n${lines.join("\n")}\n\`\`\`\n`,
	};
}

const WATCHER = path.resolve(__dirname, "..", "watch-artefact.js");

// guess (#539): never measured against a band's timings
const WATCH_INTERVAL_S = 120;
// guess (#5520): 10 s under rule:job-holds-turn's `timeout 540`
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
const HOLD_TURN = `This session is a background job: hold the turn on \`${watchCommand(null, true)}\`, its \`<output_file>\` the one the launch result names, until it exits \`DONE\`. ${JOB_WAIT}`;

/**
 * @param {unknown} input
 * @param {{file: string, burn: boolean, home?: string, inherited?: string, job?: boolean, stem?: string | null, ownStem?: string | null, paths?: (text: string) => string, table: ModelTable | null}} opts
 * @returns {null | {deny: string, artefact: string | null} | {rules: string[], context: string, updatedInput?: Record<string, unknown>}}
 */
function rewrite(
	input,
	{
		file,
		burn,
		home,
		inherited = "",
		job = false,
		stem = null,
		ownStem = null,
		paths = (text) => text,
		table,
	},
) {
	if (input === null || typeof input !== "object") return null;
	const asked = /** @type {Record<string, unknown>} */ (input);
	let call = asked;
	/** @type {string[]} */
	const notes = [];
	/** @type {string[]} */
	const rules = [];

	const refusal = buildRefusal(asked, { file, stem, ownStem, paths });
	if (refusal) return refusal;
	notes.push(
		buildWatchNote(call, watchCommand, home, job) ??
			(job ? HOLD_TURN : END_TURN),
	);
	const remapped = table ? table.remapModel(call, burn, inherited) : null;
	if (remapped) {
		call = remapped.input;
		notes.push(remapped.note);
	}

	const tier = tierDeparture(asked);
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
		rules,
		context: notes.join("\n\n"),
		...(call === asked ? {} : { updatedInput: call }),
	};
}

/**
 * @param {RewriteContext} ctx
 * @returns {ModelTable | null}
 */
function loadModelTable(ctx) {
	try {
		const {
			isRoutedAway,
			isOverflowSession,
			loadRouting,
			remapModel,
			standardRoute,
		} = require("./model-table.js");
		if (
			typeof isRoutedAway !== "function" ||
			typeof loadRouting !== "function" ||
			typeof isOverflowSession !== "function" ||
			typeof remapModel !== "function" ||
			typeof standardRoute !== "function"
		)
			throw new Error("its exports are not functions");
		loadRouting();
		return { isRoutedAway, isOverflowSession, remapModel, standardRoute };
	} catch (e) {
		ctx.log(
			`lib/model-table.js unreadable — the model table left this dispatch unmapped: ${caught(e).message}`,
		);
		return null;
	}
}

/**
 * @param {ModelTable} table
 * @param {RewriteContext} ctx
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
 * @param {RewriteContext} ctx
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

// #7432
/**
 * @param {RewriteContext} ctx
 * @returns {string | null}
 */
function untakenStem(ctx) {
	const prompt = ctx.input.prompt;
	if (typeof prompt !== "string") return null;
	return (
		namedStems(prompt, ctx.session).find(
			(stem) => !ctx.stemTaken(ctx.session, stem),
		) ?? null
	);
}

/**
 * @param {RewriteContext} ctx
 * @param {string} stem
 */
function takeStem(ctx, stem) {
	try {
		ctx.takeStem(ctx.session, stem);
	} catch (e) {
		ctx.log(
			`scratch stem not recorded — a prompt copied from this dispatch may share its stem: ${caught(e).message}`,
		);
	}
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
 * @param {RewriteContext} ctx
 * @returns {import("./guard-entry.js").Deny
 * | (Injection & Required<Pick<Injection, "skip" | "prelude">>
 * & { updatedInput?: Record<string, unknown> })
 * | null}
 */
function decide(_prompt, ctx) {
	if (ctx.agent)
		return { deny: ctx.corePaths(ctx.ruleText("dispatch-grandchild")) };
	let out;
	let ownStem = null;
	try {
		ownStem = untakenStem(ctx);
		const table = loadModelTable(ctx);
		const burn = table ? isBurnApplied(table, ctx) : false;
		const inherited = table ? ctx.sessionModel(ctx.session) : "";
		if (
			table?.isRoutedAway(inherited) &&
			String(ctx.input.subagent_type ?? "").trim() === "fork"
		)
			return { deny: ctx.corePaths(forkDeny(table, inherited, ctx)) };
		out = rewrite(ctx.input, {
			file: ctx.artefactFile(ctx.input.description),
			burn,
			home: ctx.env.HOME,
			inherited,
			job: isBackgroundJob(ctx.env),
			stem: scratchStem(ctx.session),
			ownStem,
			paths: ctx.corePaths,
			table,
		});
	} catch (e) {
		ctx.log(
			`dispatch rewrite threw — dispatch left as written: ${caught(e).message}`,
		);
		return null;
	}
	if (!out) return null;
	if ("deny" in out) {
		if (out.artefact && !ctx.makeDir(path.dirname(out.artefact)))
			ctx.log(
				"artefact directory not made — the agent's first shell append will fail",
			);
		return { deny: out.deny };
	}
	recordReviewInFlight(ctx);
	if (ownStem) takeStem(ctx, ownStem);
	const tripped = new Set(out.rules);
	return {
		...EMITTED,
		skip: EMITTED.injectRules.filter((id) => !tripped.has(id)),
		prelude: out.context,
		...(out.updatedInput ? { updatedInput: out.updatedInput } : {}),
	};
}

module.exports = { decide, field: "prompt", noun: "agent dispatch" };
