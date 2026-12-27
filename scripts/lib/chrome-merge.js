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
 * @typedef {import("./shell-parse.js").Parsed} Parsed
 * @typedef {import("./shell-parse.js").Redirect} Redirect
 */

const LAUNCHER = "claude-child.js";

const REASON =
	"Read the launcher's stdout alone: it is exactly one JSON line on every end path, and its `claude-child:` notes are mirrored inside that line under `notes`, so stderr need not be merged (workflow-core#5381). Merged, the notes reach the JSON reader as extra lines and the parse fails. Run it again without the `2>&1`, `&>` or `|&`.";

/**
 * @typedef {{ merged: Set<number>, sites: Map<number, Command>, isMerged: (segIdx: number) => boolean }} Frame
 */

/**
 * @param {string} command
 * @param {ChromeMergeContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	if (!command.includes(LAUNCHER)) return null;
	const parsed = parseCommand(command, ctx.vars);
	/** @type {Map<Parsed, Frame>} */
	const frames = new Map();
	/** @param {Command} cmd */
	const frameOf = (cmd) => {
		const at = cmd.nest?.script.parsed ?? parsed;
		const known = frames.get(at);
		if (known) return known;
		const frame = buildFrame(at);
		frames.set(at, frame);
		return frame;
	};
	/** @type {Command[]} */
	const launches = [];
	const refused = walkCommands(
		parsed,
		(cmd) => {
			launches.push(cmd);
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
			judged: (cmd) => isChromeLaunch(cmd, cmd.spans),
			observe: (cmd) => {
				const { sites, merged } = frameOf(cmd);
				if (!sites.has(cmd.segIdx)) sites.set(cmd.segIdx, cmd);
				if (cmd.redirects().some(isStderrMerge)) merged.add(cmd.segIdx);
			},
			descend: {},
		},
	);
	if (refused !== null) return fallbackDeny(ctx, refused);
	for (const launch of launches) {
		const found = mergeAbove(launch, frameOf);
		if (found === null) continue;
		const { cmd, at } = found;
		const call = at === cmd.segIdx ? undefined : frameOf(cmd).sites.get(at);
		const opening = openingOf(launch, cmd, call);
		return {
			deny: denyText(ctx, call ?? cmd, `${opening}: @CMD@\n\n${REASON}`),
		};
	}
	return null;
}

/**
 * @param {Command} launch
 * @param {Command} merged
 * @param {Command | undefined} call
 */
function openingOf(launch, merged, call) {
	if (call)
		return `This calls \`${literal(call.words[0] ?? "", call.spans).text}\`, a function that launches a Chrome child, with its stderr merged into stdout`;
	if (merged === launch)
		return "This launches a Chrome child with its stderr merged into stdout";
	return "This runs a script that launches a Chrome child, with its stderr merged into stdout";
}

/**
 * workflow-core#7780
 * @param {Command} launch
 * @param {(cmd: Command) => Frame} frameOf
 * @returns {{ cmd: Command, at: number } | null}
 */
function mergeAbove(launch, frameOf) {
	for (let cmd = launch; ; ) {
		const { isMerged } = frameOf(cmd);
		const at = [cmd.segIdx, ...cmd.callers.toReversed()].find(isMerged);
		if (at !== undefined) return { cmd, at };
		const by = cmd.nest?.script.by;
		if (!by) return null;
		cmd = by;
	}
}

/**
 * @param {Parsed} parsed
 * @returns {Frame}
 */
function buildFrame(parsed) {
	const places = typedPlaces(parsed);
	/** @type {Set<number>} */
	const merged = new Set();
	/** @param {number} segIdx */
	const isMerged = (segIdx) =>
		[segIdx, ...enclosingTails(parsed, segIdx)].some(
			(at) =>
				merged.has(at) ||
				operatorAfter(parsed.subject, places[chainAt(parsed, at).to])?.op ===
					"|&",
		);
	return { merged, sites: new Map(), isMerged };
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
