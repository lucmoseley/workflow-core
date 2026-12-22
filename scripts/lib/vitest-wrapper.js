const { fallbackDeny, ruleOrFallback, shown } = require("./guard-verdict.js");
const { parseCommand, unmask, walkCommands } = require("./shell-parse.js");
const {
	afterSlash,
	carriesVar,
	literal,
	runText,
} = require("./shell-words.js");
const { buildCallsWrapperScript } = require("./suite-launch.js");
const { SNAPSHOT_RUN_TIMEOUT_MS } = require("./wait-text.js");

/** @typedef {import("./guard-verdict.js").Echoed} Echoed */

const STANDING_LINE =
	"A vitest run outside `scripts/run-vitest.js` has no stall watchdog (`rule:vitest-wrapper`).";

const { HEAP_CAP } = require("./vitest-runner.mts");

const BARE_ESCAPE_VAR = "WFC_VITEST_BARE";
const RESEND = "Re-send as:   ";

const UNSERVABLE = new Set([
	"watch",
	"bench",
	"list",
	"related",
	"init",
	"typecheck",
	"dev",
]);

const NPX_VALUE_FLAGS = new Set(["-p", "--package", "-c", "--call"]);

/**
 * @typedef {import("./kit-context.js").KitContext
 *   & Pick<import("./suite-background.js").BackgroundPorts, "readAt">} WrapperContext
 */

/**
 * @param {string | undefined} word
 */
const isVitestWord = (word) =>
	word !== undefined && (word === "vitest" || word.endsWith("/vitest"));

/** @param {string[]} args */
const isUnservable = (args) =>
	args.some((w) => w === "--watch" || w.startsWith("--watch=")) ||
	args.slice(0, 1).some((w) => UNSERVABLE.has(w));

/** @param {string[]} words */
function npxTarget(words) {
	for (let i = 0; i < words.length; ) {
		const w = words[i];
		if (w === undefined || !w.startsWith("-")) return i;
		i += NPX_VALUE_FLAGS.has(w) ? 2 : 1;
	}
	return -1;
}

/** @param {string[]} words */
function vitestArgs(words) {
	const head = words[0];
	if (isVitestWord(head)) return words.slice(1);
	if (head !== "npx" && !head?.endsWith("/npx")) return null;
	const rest = words.slice(1);
	const at = npxTarget(rest);
	if (at < 0 || !isVitestWord(rest[at])) return null;
	return rest.slice(at + 1);
}

/**
 * @typedef {object} Hit
 * @property {Echoed} echoed
 * @property {string[]} args
 * @property {boolean} filesFedIn
 * @property {boolean} refused
 */

/**
 * @param {Hit} hit
 * @param {string} label
 * @param {string} launch
 */
function body({ echoed, args, filesFedIn }, label, launch) {
	const said = `This command: ${shown(echoed)}`;
	// workflow-core#6484
	if (filesFedIn)
		return label === RESEND
			? `${said}\n${RESEND}${launch} <each file it feeds>`
			: said;
	const forwarded =
		args[0] === "run" || args[0] === "--run" ? args.slice(1) : args;
	const tail =
		forwarded.length > 0 ? ` ${unmask(forwarded.join(" "), echoed.spans)}` : "";
	return `${said}\n${label}${launch}${tail}`;
}

/**
 * @param {Hit} hit
 * @param {WrapperContext} ctx
 */
const wrappedBody = (hit, ctx) =>
	body(
		hit,
		"Wrapped:      ",
		`${HEAP_CAP} node ${ctx.scriptPath("run-vitest.js")}`,
	);

/**
 * @param {Hit} hit
 * @param {WrapperContext} ctx
 * @returns {import("./guard-entry.js").Decision}
 */
const refusal = (hit, ctx) => ({
	deny: ctx.corePaths(
		`A bare vitest one-shot is refused where this repo's npm \`test\` script runs \`scripts/run-vitest.js\` (\`rule:vitest-wrapper\`, workflow-core#6920): it skips the wrapper's stall watchdog and its launch snapshot, so it holds the session for as long as it runs. Re-send it through the \`test\` script, in the foreground with \`timeout: ${SNAPSHOT_RUN_TIMEOUT_MS}\`:\n\n${body(hit, RESEND, "npm run test --")}\n\nNeed vitest itself, as when debugging the wrapper? Prefix the command with \`${BARE_ESCAPE_VAR}=1\`.`,
	),
});

/** @param {WrapperContext} ctx */
const wrapperRule = (ctx) =>
	ruleOrFallback(
		ctx,
		"vitest-wrapper",
		"A vitest run outside `scripts/run-vitest.js` has no stall watchdog",
		() => ctx.log("rule vitest-wrapper unreadable — its fallback sent instead"),
	);

/**
 * @param {string} command
 * @param {WrapperContext} ctx
 * @returns {import("./guard-entry.js").Decision | null}
 */
function decide(command, ctx) {
	/** @type {Hit[]} */
	const hits = [];
	const testCallsWrapper = buildCallsWrapperScript(ctx);
	const fell = walkCommands(
		parseCommand(command, ctx.vars),
		(cmd) => {
			for (const run of cmd.runs()) {
				const args = vitestArgs(run.words);
				if (args !== null && !isUnservable(args))
					hits.push({
						refused:
							!carriesVar(BARE_ESCAPE_VAR, cmd.leading, run, cmd.spans) &&
							testCallsWrapper(run)("test"),
						echoed: { segment: runText(run, cmd.segment), spans: cmd.spans },
						args,
						filesFedIn:
							args.some((w) => literal(w, cmd.spans).text === "{}") ||
							run.typedWrappers.some(
								([at]) =>
									afterSlash(
										literal(cmd.words[at ?? -1] ?? "", cmd.spans).text,
									) === "xargs",
							),
					});
			}
		},
		{
			...ctx,
			judged: (cmd) =>
				cmd.runs().some((run) => {
					const args = vitestArgs(run.words);
					return args !== null && !isUnservable(args);
				}),
		},
	);
	if (fell !== null) return fallbackDeny(ctx, fell);
	const refused = hits.find((h) => h.refused);
	if (refused !== undefined) return refusal(refused, ctx);
	const [hit] = hits;
	if (hit === undefined) return null;
	const text = wrappedBody(hit, ctx);
	if (ctx.told("vitest-wrapper"))
		return { context: `${STANDING_LINE}\n\n${text}` };
	return {
		injectRules: [],
		prelude: ctx.corePaths(`${wrapperRule(ctx)}\n\n${text}`),
		latchAfter: "vitest-wrapper",
	};
}

module.exports = { field: "command", noun: "command", decide };
