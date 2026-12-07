const { denyText, fallbackDeny } = require("./guard-verdict.js");
const {
	chainAt,
	enclosingTails,
	operatorAfter,
	parseCommand,
	typedPlaces,
	walkCommands,
} = require("./shell-parse.js");
const { literal, nodeScriptArgs } = require("./shell-words.js");

/**
 * @typedef {import("./kit-context.js").KitContext} ChromeMergeContext
 * @typedef {import("./shell-parse.js").Command} Command
 * @typedef {import("./shell-parse.js").Redirect} Redirect
 */

const LAUNCHER = "claude-child.js";

const REASON =
	"Read the launcher's stdout alone: it is exactly one JSON line on every end path, and its `claude-child:` notes are mirrored inside that line under `notes`, so stderr need not be merged (#5381). Merged, the notes reach the JSON reader as extra lines and the parse fails. Run it again without the `2>&1`, `&>` or `|&`.";

/**
 * @param {string} command
 * @param {ChromeMergeContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	if (!command.includes(LAUNCHER)) return null;
	const parsed = parseCommand(command);
	const places = typedPlaces(parsed);
	/** @type {Set<number>} */
	const merged = new Set();
	/** @type {Map<number, Command>} */
	const sites = new Map();
	/** @type {Command[]} */
	const launches = [];
	const refused = walkCommands(
		parsed,
		(cmd) => {
			if (!sites.has(cmd.segIdx)) sites.set(cmd.segIdx, cmd);
			if (cmd.redirects().some(isStderrMerge)) merged.add(cmd.segIdx);
			if (isChromeLaunch(cmd, parsed.spans)) launches.push(cmd);
		},
		{
			...ctx,
			bareRedirects: true,
			everyPass: {
				onSpent: () =>
					ctx.log(
						"chrome-merge: a loop or function body ran past the replay budget — its later calls went unjudged",
						command,
					),
			},
			judged: (cmd) => isChromeLaunch(cmd, parsed.spans),
		},
	);
	if (refused !== null) return fallbackDeny(ctx, refused);
	/** @param {number} segIdx */
	const isMerged = (segIdx) =>
		[segIdx, ...enclosingTails(parsed, segIdx)].some(
			(at) =>
				merged.has(at) ||
				operatorAfter(parsed.subject, places[chainAt(parsed, at).end])?.op ===
					"|&",
		);
	for (const launch of launches) {
		const at = [launch.segIdx, ...launch.callers.toReversed()].find(isMerged);
		if (at === undefined) continue;
		const call = at === launch.segIdx ? undefined : sites.get(at);
		if (call === undefined)
			return {
				deny: denyText(
					ctx,
					launch,
					`This launches a Chrome child with its stderr merged into stdout: @CMD@\n\n${REASON}`,
				),
			};
		const name = literal(call.words[0] ?? "", parsed.spans).text;
		return {
			deny: denyText(
				ctx,
				call,
				`This calls \`${name}\`, a function that launches a Chrome child, with its stderr merged into stdout: @CMD@\n\n${REASON}`,
			),
		};
	}
	return null;
}

/**
 * @param {Command} cmd
 * @param {string[]} spans
 */
function isChromeLaunch(cmd, spans) {
	return cmd.runs().some(({ words }) => {
		const [head] = words;
		if (head === undefined) return false;
		const args = isLauncher(head, spans)
			? words.slice(1)
			: nodeScriptArgs(words, spans, LAUNCHER);
		return args?.[0] !== undefined && literal(args[0], spans).text === "chrome";
	});
}

/** @param {string} word @param {string[]} spans */
const isLauncher = (word, spans) => {
	const text = literal(word, spans).text;
	return text.slice(text.lastIndexOf("/") + 1) === LAUNCHER;
};

/** @param {Redirect} r */
const isStderrMerge = (r) =>
	r.fd === "&" || (r.fd === "2" && r.kind === "copy" && /^1-?$/.test(r.target));

module.exports = { field: "command", noun: "command", decide };
