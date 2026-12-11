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
	SHELL_LESS_TYPES,
} = require("./dispatch-artefact.js");
const { now } = require("./clock.js");
const { isReviewArtefactPath } = require("./review-artefact.js");
const { tierDeparture, untrackedSearch } = require("./dispatch-rules.js");
const { shellQuote } = require("./sh-quote.mts");
const {
	carriesStemLine,
	namedStem,
	scratchStem,
	stemLine,
} = require("./scratch-stem.mts");

/**
 * @typedef {Pick<import("./core-contract.js").CoreContext, "agent" |
 * "corePaths" | "env" | "input" | "isFile" | "log" | "ruleText" | "session"> & {
 * artefactFile: (description: unknown) => string,
 * claimStem: (session: string, stem: string) => boolean,
 * hasRoute: (session: string, line: string) => boolean,
 * makeDir: (dir: string) => boolean,
 * recordRoute: (session: string, line: string) => void,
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

/**
 * @typedef {{kind: "deny", deny: string, artefact: string | null}} Refusal
 * @typedef {{kind: "pass", rules: string[], context: string}} Passed
 * @typedef {{isRouted: (line: string) => boolean, record: (line: string) => boolean}} RouteRecord
 */

// guess (workflow-core#7536): 16 hex digits make two of one session's dispatch identities clash 1 in ~1.8e19
const ROUTE_KEY_LENGTH = 16;

/**
 * @param {Record<string, unknown>} call
 * @param {{burn: boolean, inherited: string}} at
 * @param {Record<string, unknown>} target
 */
function buildRouteLine(call, { burn, inherited }, target) {
	const key = crypto
		.createHash("sha256")
		.update(
			JSON.stringify([
				agentTypeOf(call),
				String(call.description ?? "").trim(),
				burn,
				inherited,
			]),
		)
		.digest("hex")
		.slice(0, ROUTE_KEY_LENGTH);
	const field = (/** @type {unknown} */ v) => String(v ?? "").trim() || "-";
	return `${key} ${field(target.model)} ${field(target.effort)}`;
}

/**
 * @param {Record<string, unknown>} target
 * @returns {string}
 */
function buildTargetFields(target) {
	return ["model", "effort"]
		.flatMap((k) =>
			typeof target[k] === "string" && target[k] !== ""
				? [`${k}: ${JSON.stringify(target[k])}`]
				: [],
		)
		.join("\n");
}

/**
 * @param {Record<string, unknown>} target
 * @param {string} reason
 * @param {Refusal | null} prompt
 * @returns {Refusal}
 */
function buildModelRefusal(target, reason, prompt) {
	const fields = buildTargetFields(target);
	const these = fields.includes("\n") ? "these fields" : "this field";
	const model = `${prompt ? "Also refused" : "Refused"}: the routing file runs this dispatch on other settings. ${reason} Re-send the same call with ${these} as written; a re-send naming them passes unchanged:\n\n\`\`\`\n${fields}\n\`\`\`\n`;
	return {
		kind: "deny",
		artefact: prompt?.artefact ?? null,
		deny: prompt ? `${prompt.deny}\n${model}` : model,
	};
}

// workflow-core#7369
/**
 * @param {Record<string, unknown>} call
 * @param {{file: string, stem: string | null, ownStem: string | null, paths: (text: string) => string, taken?: boolean}} opts
 * @returns {Refusal | null}
 */
function buildRefusal(call, { file, stem, ownStem, paths, taken = false }) {
	const artefact = missingArtefact(call, file);
	const stemText =
		stem !== null && ownStem === null && takesStem(call)
			? stemLine(stem, paths)
			: null;
	const missing = [
		...(artefact
			? [
					{
						lacks: "its `Artefact:` line",
						text: artefact.lines,
						placed: artefact.unfilled
							? `the \`Artefact:\` block in place of \`${artefact.unfilled}\``
							: "the `Artefact:` block at the end",
					},
				]
			: []),
		...(stemText
			? [
					{
						lacks: taken
							? "a scratch stem of its own: an earlier send this session claimed its stem, this same call's included where another check refused it"
							: "a scratch stem of its own",
						text: stemText,
						placed: carriesStemLine(String(call.prompt))
							? "the `Scratch stem:` line in place of every one it carries"
							: "the `Scratch stem:` line at the end",
					},
				]
			: []),
	];
	if (missing.length === 0) return null;
	const lacks = missing.map((m) => m.lacks).join(" or ");
	const placed = missing.map((m) => m.placed).join("; ");
	const text = missing.map((m) => m.text).join("\n");
	return {
		kind: "deny",
		artefact: artefact ? file : null,
		deny: `Refused: this dispatch's prompt lacks ${lacks}. Re-send the same call with ${text.includes("\n") ? "these lines" : "this line"} in its prompt, as written — ${placed}:\n\n\`\`\`\n${text}\n\`\`\`\n`,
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
const HOLD_TURN = `This session is a background job: hold the turn on \`${watchCommand(null, true)}\`, its \`<output_file>\` the one the launch result names, until it exits \`DONE\`. ${JOB_WAIT}`;

/**
 * @param {unknown} input
 * @param {{file: string, burn: boolean, home?: string, inherited?: string, job?: boolean, stem?: string | null, ownStem: string | null, claim: (stem: string) => boolean, routes: RouteRecord, paths?: (text: string) => string, table: ModelTable | null}} opts
 * @returns {null | Refusal | Passed}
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
		ownStem,
		claim,
		routes,
		paths = (text) => text,
		table,
	},
) {
	if (input === null || typeof input !== "object") return null;
	const asked = /** @type {Record<string, unknown>} */ (input);
	/** @type {string[]} */
	const notes = [];
	/** @type {string[]} */
	const rules = [];

	const refusal = buildRefusal(asked, { file, stem, ownStem, paths });
	const tier = tierDeparture(asked);
	const remapped = table ? table.remapModel(asked, burn, inherited) : null;
	const at = { burn, inherited };
	if (
		remapped &&
		!routes.isRouted(buildRouteLine(asked, at, asked)) &&
		routes.record(buildRouteLine(asked, at, remapped.input))
	) {
		const reason = tier ? `${remapped.note} ${tier}` : remapped.note;
		return buildModelRefusal(remapped.input, reason, refusal);
	}
	if (refusal) return refusal;
	const taken =
		ownStem !== null && takesStem(asked) && !claim(ownStem)
			? buildRefusal(asked, { file, stem, ownStem: null, paths, taken: true })
			: null;
	if (taken) return taken;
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

/**
 * @param {RewriteContext} ctx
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

// workflow-core#7432
/**
 * @param {RewriteContext} ctx
 * @param {string} stem
 * @returns {boolean}
 */
function claimStemOrLog(ctx, stem) {
	try {
		return ctx.claimStem(ctx.session, stem);
	} catch (e) {
		ctx.log(
			`scratch stem not recorded — a prompt copied from this dispatch may share its stem: ${caught(e).message}`,
		);
		return true;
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
		out = rewrite(ctx.input, {
			file: ctx.artefactFile(ctx.input.description),
			burn,
			home: ctx.env.HOME,
			inherited,
			job: isBackgroundJob(ctx.env),
			stem: scratchStem(ctx.session),
			ownStem:
				typeof ctx.input.prompt === "string"
					? namedStem(ctx.input.prompt, ctx.session)
					: null,
			claim: (stem) => claimStemOrLog(ctx, stem),
			routes: routeRecordOf(ctx),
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

module.exports = { decide, field: "prompt", noun: "agent dispatch" };
