const {
	apiPath,
	defaultsToPost,
	isGraphql,
	scanApi,
	scanGraphql,
} = require("./gh-api-call.js");
const {
	deny,
	fallbackDeny,
	open,
	ruleOrFallback,
	walkVerdict,
} = require("./guard-verdict.js");
const { parseCommand, runScripts, walkCommands } = require("./shell-parse.js");
const {
	literal,
	oneField,
	possibleGhCalls,
	wordsAfterClear,
} = require("./shell-words.js");
const { requiredGroup } = require("./regex-group.mts");
const { repoSlug } = require("./workflow-core-config.js");
const { trimEndRun } = require("./trim-run.mts");

/**
 * @typedef {object} ReportPorts
 * @property {(cwd: string) => string} remotes
 * @typedef {import("./kit-context.js").KitContext & ReportPorts} ReportContext
 * @typedef {import("./shell-parse.js").Command} Command
 * @typedef {import("./shell-parse.js").CommandRun} CommandRun
 * @typedef {import("./guard-verdict.js").Echoed} Echoed
 * @typedef {import("./shell-parse.js").Parsed} Parsed
 * @typedef {import("./shell-words.js").GhRepo} GhRepo
 * @typedef {import("./shell-words.js").GhCall} GhCall
 * @typedef {import("./guard-entry.js").Decision} Decision
 */

const TEXT_FLAGS = new Set(
	"-b --body -t --title -F --body-file -l --label --add-label --remove-label -a --assignee --add-assignee --remove-assignee -m --milestone -p --project --add-project --remove-project -B --base -H --head -r --reviewer --add-reviewer --remove-reviewer -T --template -c --comment --reason".split(
		" ",
	),
);

const READS = new Set([
	"issue:list",
	"issue:view",
	"issue:status",
	"pr:list",
	"pr:view",
	"pr:status",
	"pr:checks",
	"pr:diff",
	"pr:checkout",
]);

const WRITES = new Set([
	..."close comment create delete develop edit lock pin reopen transfer unlock unpin"
		.split(" ")
		.map((sub) => `issue:${sub}`),
	..."close comment create edit lock merge ready reopen revert review unlock update-branch"
		.split(" ")
		.map((sub) => `pr:${sub}`),
]);

const WRITE_FLAGS = new Set([
	"--fill",
	...[...TEXT_FLAGS].filter((f) => f.startsWith("--")),
]);

const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

/**
 * @typedef {object} Run
 * @property {Parsed} parsed
 * @property {ReportContext} ctx
 * @property {boolean} unsettled
 * @property {import("./shell-parse.js").RefusedCommand | null} fell
 */

const UNSETTLED =
	"could not tell which directory a gh write runs in — its clone's remotes unchecked for an Anthropic repo";

/**
 * @param {string} command
 * @param {ReportContext} ctx
 * @returns {Decision | null}
 */
function decide(command, ctx) {
	/** @type {Run} */
	const run = {
		parsed: parseCommand(command, ctx.vars),
		ctx,
		unsettled: false,
		fell: null,
	};
	const verdict = walkVerdict(run.parsed, (cmd) => judge(run, cmd), {
		...ctx,
		judged: (cmd) => isJudged(run, cmd),
		descend: {},
	});
	if (run.fell !== null) return fallbackDeny(ctx, run.fell);
	if (verdict === undefined && run.unsettled) ctx.log(UNSETTLED);
	return verdict ?? null;
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} repo
 * @returns {never}
 */
function refuseRepo(run, echoed, repo) {
	const rule = ruleOrFallback(
		run.ctx,
		"anthropic-report",
		"Nothing is reported or requested to Anthropic",
	);
	return deny(
		run.ctx,
		echoed,
		`This writes to an Anthropic repo (${repo}): @CMD@\n\n${rule}`,
	);
}

/**
 * @param {Run} run
 * @param {string} word
 */
function captured(run, word) {
	return capturedRead(literal(word, run.parsed.spans));
}

/** @param {GhRepo} read */
const capturedRead = ({ text, known }) =>
	known ? trimEndRun(text, "\n") : null;

/** @param {string} spec */
const anthropicRepo = (spec) =>
	spec !== "" && /^anthropics\/[^/]+$/.test(repoSlug(spec));

const URL_RE =
	/^(https?:\/\/)?(www\.)?github\.com\/(anthropics\/[^/]+)\/(issues|pull)\/[0-9]+\/?(#\S*)?$/;

/** @param {string} word */
function urlRepo(word) {
	const m = URL_RE.exec(word.toLowerCase());
	return m ? requiredGroup(m, 3, URL_RE) : null;
}

/**
 * @param {Run} run
 * @param {Command} cmd
 */
const isJudged = (run, cmd) =>
	cmd
		.runs()
		.some((cmdRun) =>
			possibleGhCalls(cmdRun.words, run.parsed.spans, cmd.settleWord).some(
				(gh) =>
					["issue", "pr", "api"].includes(
						captured(run, gh.args[0] ?? "") ?? "",
					),
			),
		);

/**
 * #7344
 * @param {Run} run
 * @param {Command} cmd
 */
function judge(run, cmd) {
	for (const cmdRun of cmd.runs()) {
		if (descendsInto(cmdRun, cmd)) continue;
		const at = {
			ghEnv: ghEnvReadings(cmd.leading, cmdRun),
			dirs: cmdRun.dirs,
		};
		for (const gh of possibleGhCalls(
			cmdRun.words,
			run.parsed.spans,
			cmd.settleWord,
		))
			judgeGh(run, cmd, gh, at);
	}
	judgeGluedAt(run, cmd);
}

/**
 * #7525
 * @param {string[]} leading
 * @param {Pick<CommandRun, "wrapperWords" | "envClears">} cmdRun
 * @returns {GhEnvWords[]}
 */
function ghEnvReadings(leading, cmdRun) {
	const last = wordsAfterClear("GH_REPO", leading, cmdRun);
	const sure = wordsAfterClear("GH_REPO", leading, cmdRun, { sure: true });
	return last.cleared === sure.cleared &&
		last.words.length === sure.words.length
		? [sure]
		: [last, sure];
}

/** @typedef {{ words: string[], cleared: boolean }} GhEnvWords */

/** @typedef {Command & { ghEnv: GhEnvWords[] }} GhAt */

/**
 * #7527
 * @param {CommandRun} cmdRun
 * @param {Command} cmd
 */
const descendsInto = (cmdRun, cmd) =>
	cmdRun.launched !== null &&
	cmdRun.opensScript &&
	runScripts(cmdRun, cmd).some((script) => script.text !== null);

const EMPTYABLE_EXPANSION = "{_}";

/**
 * #5980
 * @param {Run} run
 * @param {Command} cmd
 */
function judgeGluedAt(run, cmd) {
	const members = cmd.chained();
	if (members.length < 2) return;
	const parsed = parseCommand(
		members.join(EMPTYABLE_EXPANSION),
		run.ctx.vars,
		run.parsed.spans,
	);
	run.fell ??= walkCommands(parsed, (inner) => judge(run, inner), {
		...run.ctx,
		cwd: cmd.cwd,
		callerScope: cmd.evalScope(),
		fallback: cmd.fallback,
		judged: (inner) => isJudged(run, inner),
		descend: {},
	});
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {GhCall} gh
 * @param {{ ghEnv: GhEnvWords[], dirs: () => import("./shell-dirs.js").Dirs }} at
 */
function judgeGh(run, cmd, gh, { ghEnv, dirs }) {
	const cwds = dirs();
	/** @type {GhAt} */
	const at = {
		...cmd,
		ghEnv,
		cwd: cwds[0],
		cwds,
	};
	const group = captured(run, gh.args[0] ?? "");
	if (group === "issue" || group === "pr") judgeFlagForm(run, at, group, gh);
	else if (group === "api") judgeApi(run, at, gh);
}

/**
 * @param {Run} run
 * @param {GhAt} cmd
 * @param {string} group
 * @param {GhCall} gh
 */
function judgeFlagForm(
	run,
	cmd,
	group,
	{ args: words, repo: before, presumed },
) {
	const args = words.slice(1);
	/** @type {Scan} */
	const scan = {
		run,
		cmd,
		args,
		policy: POLICIES[presumed ?? "plain"],
		named: before !== null,
		repo: (before && capturedRead(before)) ?? "",
		hidden: before !== null && !before.known,
	};
	const write = writeAt(scan, group, presumed);
	if (write === null) return;
	scan.policy = POLICIES[write.presumed ?? "plain"];
	for (let i = write.from; i < args.length; ) {
		const step = readArg(scan, i);
		if (step === 0) break;
		i += step;
	}
	if (!scan.named) return judgeUnnamedWrite(scan, write);
	if (scan.hidden || scan.repo.includes("$"))
		return open(
			run.ctx,
			`could not read the --repo of a gh ${write.sub === null ? group : `${group} ${write.sub}`} — allowed unchecked for an Anthropic repo`,
		);
	if (anthropicRepo(scan.repo)) scan.policy.named(run, cmd, scan.repo);
}

/**
 * #6006
 * @param {Scan} scan
 * @param {Write} write
 */
function judgeUnnamedWrite(scan, { sub, presumed }) {
	const { run, cmd, args, policy } = scan;
	if (sub !== null || presumed === "after-gh")
		return judgeUnnamed(run, cmd, policy.unnamed);
	const lead = argAt(scan, 0);
	if (anthropicRepo(lead)) return policy.named(run, cmd, lead);
	const flagged = args.some((_, i) =>
		WRITE_FLAGS.has(argAt(scan, i).split("=")[0] ?? ""),
	);
	if (flagged) judgeUnnamed(run, cmd, policy.unnamed);
}

/**
 * @typedef {object} Scan
 * @property {Run} run
 * @property {GhAt} cmd
 * @property {string[]} args
 * @property {Policy} policy
 * @property {boolean} named
 * @property {string} repo
 * @property {boolean} hidden
 */

/**
 * @param {Scan} scan
 * @param {number} i
 */
function readArg(scan, i) {
	const word = argAt(scan, i);
	if (word === "--") return 0;
	const repoStep = readRepoFlag(scan, i, word);
	if (repoStep !== null) return repoStep;
	if (TEXT_FLAGS.has(word)) return i + 1 < scan.args.length ? 2 : 0;
	const url = word.startsWith("-") ? null : urlRepo(word);
	if (url) scan.policy.named(scan.run, scan.cmd, url);
	return 1;
}

/**
 * #5981
 * @param {Scan} scan
 * @param {number} i
 */
const subcommandRepoStep = (scan, i) => readRepoFlag(scan, i, argAt(scan, i));

/**
 * #6006
 * @param {Scan} scan
 * @param {string} group
 * @param {GhCall["presumed"]} presumed
 * @returns {Write | null}
 */
function writeAt(scan, group, presumed) {
	const at = subcommandAt(scan);
	const word = scan.args[at] ?? "";
	const sub = captured(scan.run, word) ?? oneField(scan.cmd.settleWord(word));
	const key = `${group}:${sub}`;
	if (presumesWrite(presumed))
		return READS.has(key) || WRITES.has(key)
			? null
			: { sub: null, from: at, presumed };
	if (sub === null)
		return {
			sub: null,
			from: at,
			presumed: presumed === "group" ? "write" : "after-gh",
		};
	if (!sub || READS.has(key)) return null;
	if (presumed && !WRITES.has(key)) return null;
	return { sub, from: at + 1, presumed };
}

/** @typedef {{ sub: string | null, from: number, presumed: GhCall["presumed"] }} Write */

/** @param {GhCall["presumed"]} presumed */
const presumesWrite = (presumed) =>
	presumed === "write" || presumed === "after-gh";

/** @param {Scan} scan */
function subcommandAt(scan) {
	let at = 0;
	while (true) {
		const step = subcommandRepoStep(scan, at);
		if (!step) return at;
		at += step;
	}
}

/** @param {Scan} scan @param {number} i */
const argAt = (scan, i) => captured(scan.run, scan.args[i] ?? "") ?? "";

const LONG_REPO_RE = /^--repo=(.*)$/s;
const SHORT_REPO_RE = /^-R(.+)$/s;

/**
 * @param {Scan} scan
 * @param {number} i
 * @param {string} word
 */
function readRepoFlag(scan, i, word) {
	if (word === "-R" || word === "--repo") {
		const next = captured(scan.run, scan.args[i + 1] ?? "");
		if (next === null) scan.hidden = true;
		else scan.repo = next;
		scan.named = scan.repo !== "" || scan.hidden;
		return i + 1 < scan.args.length ? 2 : 0;
	}
	const long = LONG_REPO_RE.exec(word);
	const short = long ? null : SHORT_REPO_RE.exec(word);
	if (long) scan.repo = requiredGroup(long, 1, LONG_REPO_RE);
	else if (short) scan.repo = requiredGroup(short, 1, SHORT_REPO_RE);
	else return null;
	scan.named = scan.repo !== "" || scan.hidden;
	return 1;
}

/**
 * @param {Run} run
 * @param {GhAt} cmd
 * @param {OnRepo} onRepo
 */
function judgeUnnamed(run, cmd, onRepo) {
	const envs = cmd.ghEnv.map((words) => ghRepoEnv(run, cmd, words));
	for (const env of envs)
		if (env.kind === "set" && anthropicRepo(env.repo))
			onRepo(run, cmd, env.repo);
	if (envs.every((env) => env.kind === "set" && env.exported)) return;
	const repo = cloneRepo(run, cmd);
	if (repo) onRepo(run, cmd, repo);
	if (envs.some((env) => env.kind === "unread"))
		open(
			run.ctx,
			"could not read GH_REPO on a gh write — allowed unchecked for an Anthropic repo",
		);
}

/** @typedef {(run: Run, echoed: Echoed, repo: string) => never} OnRepo */

/** @typedef {{ named: OnRepo, unnamed: OnRepo }} Policy */

/**
 * @param {Run} run
 * @param {Echoed} _echoed
 * @param {string} repo
 * @returns {never}
 */
function logPresumed(run, _echoed, repo) {
	return open(
		run.ctx,
		`could not read whether an unsettled word supplies a gh group or subcommand — allowed unchecked for ${repo}`,
	);
}

const PRESUMED_WRITE = { named: logPresumed, unnamed: logPresumed };

/** #6006 @type {Record<"plain" | NonNullable<GhCall["presumed"]>, Policy>} */
const POLICIES = {
	plain: { named: refuseRepo, unnamed: refuseRepo },
	group: { named: refuseRepo, unnamed: logPresumed },
	write: PRESUMED_WRITE,
	"after-gh": PRESUMED_WRITE,
};

/** @typedef {{ kind: "unset" } | { kind: "unread" } | { kind: "set", repo: string, exported: boolean }} GhRepoEnv */

/** @type {GhRepoEnv} */
const UNSET = { kind: "unset" };
/** @type {GhRepoEnv} */
const UNREAD = { kind: "unread" };

/**
 * @param {string | null} repo
 * @param {boolean} exported
 * @returns {GhRepoEnv}
 */
const readGhRepo = (repo, exported) => {
	if (repo === null) return UNREAD;
	return repo === "" ? UNSET : { kind: "set", repo, exported };
};

/**
 * #7355
 * @param {Run} run
 * @param {Command} cmd
 * @param {GhEnvWords} env
 * @returns {GhRepoEnv}
 */
function ghRepoEnv(run, cmd, { words, cleared }) {
	const set = words.findLast((w) => w.startsWith("GH_REPO="));
	if (set !== undefined)
		return readGhRepo(captured(run, set.slice("GH_REPO=".length)), true);
	if (cleared) return UNSET;
	const { locals, dead, exported } = cmd.evalScope();
	const value = cmd.settleWord("$GH_REPO");
	if (value !== null)
		return readGhRepo(value, exported.has("GH_REPO") || !locals.has("GH_REPO"));
	return locals.has("GH_REPO") || dead.has("GH_REPO") ? UNREAD : UNSET;
}

/**
 * @param {Run} run
 * @param {Command} cmd
 */
function cloneRepo(run, cmd) {
	for (const cwd of cmd.cwds) {
		if (!cwd) continue;
		for (const line of run.ctx.remotes(cwd).split("\n")) {
			const url = line.trim().split(/[ \t]+/)[1] ?? "";
			if (anthropicRepo(url)) return repoSlug(url);
		}
	}
	if (cmd.cwds.includes("")) run.unsettled = true;
	return null;
}

const REPOS_PATH_RE = /^repos\/([^/]+)\/([^/]+)(\/|$)/;

/**
 * @param {Run} run
 * @param {GhAt} cmd
 * @param {GhCall} gh
 */
function judgeApi(run, cmd, { args: words, presumed }) {
	const args = words.slice(1);
	const policy = POLICIES[presumed ?? "plain"];
	const call = scanApi(args, run.parsed.spans);
	if (!presumesWrite(presumed) && !writesByMethod(run, call)) return;
	const endpoint = captured(run, call.endpoint);
	if (endpoint === null)
		return open(
			run.ctx,
			"could not read a gh api endpoint — allowed unchecked for an Anthropic repo",
		);
	if (isGraphql(endpoint))
		return presumesWrite(presumed)
			? undefined
			: judgeGraphql(run, cmd, args, call);
	const m = REPOS_PATH_RE.exec(apiPath(endpoint));
	if (!m) return;
	const owner = requiredGroup(m, 1, REPOS_PATH_RE);
	const name = requiredGroup(m, 2, REPOS_PATH_RE);
	if (/^(\{owner\}|:owner)$/.test(owner))
		return judgeUnnamed(run, cmd, policy.unnamed);
	if (anthropicRepo(`${owner}/${name}`))
		policy.named(run, cmd, `${owner}/${name}`);
}

/**
 * @param {Run} run
 * @param {import("./gh-api-call.js").ApiCall} call
 */
function writesByMethod(run, call) {
	const method = captured(run, call.method);
	if (method === "") return defaultsToPost(call);
	return !method || WRITE_METHODS.includes(method.toUpperCase());
}

const NAMES_ANTHROPICS_RE =
	/(^|[^a-z0-9-])(anthropics\/[a-z0-9._-]+|anthropics)/;

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {string[]} args
 * @param {import("./gh-api-call.js").ApiCall} call
 */
function judgeGraphql(run, cmd, args, call) {
	const { query, hidden } = scanGraphql(call.fields, run.parsed.spans);
	const mutation = query.includes("mutation");
	if (!mutation && !hidden) return;
	const text = args
		.map((w) => ` ${trimEndRun(literal(w, run.parsed.spans).text, "\n")}`)
		.join("");
	const m = NAMES_ANTHROPICS_RE.exec(text.toLowerCase());
	if (!m) return;
	if (mutation) refuseRepo(run, cmd, requiredGroup(m, 2, NAMES_ANTHROPICS_RE));
	return open(
		run.ctx,
		"a gh api graphql call naming anthropics carries a query the guard cannot read — allowed unchecked",
	);
}

module.exports = { field: "command", noun: "command", decide };
