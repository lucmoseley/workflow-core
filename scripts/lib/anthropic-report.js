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
const { chainAt, parseCommand, walkCommands } = require("./shell-parse.js");
const {
	literal,
	oneField,
	possibleGhCalls,
	settledText,
} = require("./shell-words.js");
const { requiredGroup } = require("./regex-group.mts");
const { repoSlug } = require("./workflow-core-config.js");
const { trimEndRun } = require("./trim-run.mts");

/**
 * @typedef {object} ReportPorts
 * @property {(cwd: string) => string} remotes
 * @typedef {import("./kit-context.js").KitContext & ReportPorts} ReportContext
 * @typedef {import("./shell-parse.js").Command} Command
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
 * @property {string | null} exported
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
		parsed: parseCommand(command),
		ctx,
		exported: "",
		unsettled: false,
		fell: null,
	};
	const verdict = walkVerdict(
		run.parsed,
		(cmd) => judge(run, cmd, run.parsed),
		{
			...ctx,
			judged: (cmd) => isJudged(run, cmd),
			observe: (cmd) => noteExport(run, cmd.words),
		},
	);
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
 * @param {string} head
 */
const isEval = (run, head) => literal(head, run.parsed.spans).text === "eval";

/**
 * @param {Run} run
 * @param {Command} cmd
 */
const isJudged = (run, cmd) =>
	cmd
		.runs()
		.some(
			({ words }) =>
				(words[0] !== undefined && isEval(run, words[0])) ||
				possibleGhCalls(words, run.parsed.spans, cmd.settleWord).some((gh) =>
					["issue", "pr", "api"].includes(
						captured(run, gh.args[0] ?? "") ?? "",
					),
				),
		);

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {Parsed} parsed
 */
function judge(run, cmd, parsed) {
	for (const { words, wrapperWords, dirs } of cmd.runs()) {
		const [head, ...args] = words;
		if (head !== undefined && isEval(run, head))
			judgeText(
				run,
				cmd,
				args.map(
					(w) =>
						settledText(cmd.settleScriptWord(w, "eval")) ??
						literal(w, run.parsed.spans).text,
				),
			);
		for (const gh of possibleGhCalls(words, run.parsed.spans, cmd.settleWord))
			judgeGh(run, cmd, gh, { wrapperWords, dirs });
	}
	judgeGluedAt(run, cmd, parsed);
	for (const script of scriptTexts(cmd)) judgeScript(run, cmd, script);
}

const EMPTYABLE_EXPANSION = "{_}";

/**
 * #5980
 * @param {Run} run
 * @param {Command} cmd
 * @param {Parsed} parsed
 */
function judgeGluedAt(run, cmd, parsed) {
	const { members } = chainAt(parsed, cmd.segIdx);
	if (members.length < 2) return;
	const glued = members
		.map((m) => parsed.segments[m])
		.join(EMPTYABLE_EXPANSION);
	judgeText(run, cmd, [glued]);
}

/** @param {Command} cmd */
function scriptTexts(cmd) {
	const texts = cmd
		.runs()
		.flatMap(({ scriptText }) => (scriptText === null ? [] : [scriptText]));
	return [...new Set(texts)];
}

/**
 * #5980, #6047
 * @param {Run} run
 * @param {Command} cmd
 * @param {string} script
 */
function judgeScript(run, cmd, script) {
	const parsed = parseCommand(script, run.parsed.spans);
	run.fell ??= walkCommands(
		parsed,
		(inner) => {
			judgeGluedAt(run, inner, parsed);
			for (const nested of scriptTexts(inner)) judgeScript(run, inner, nested);
		},
		{
			...run.ctx,
			cwd: cmd.cwd,
			fallback: cmd.fallback,
			judged: (inner) => isJudged(run, inner),
		},
	);
}

/**
 * #5980
 * @param {Run} run
 * @param {Command} cmd
 * @param {string[]} words
 */
function judgeText(run, cmd, words) {
	const parsed = parseCommand(words.join(" "), run.parsed.spans);
	run.fell ??= walkCommands(parsed, (inner) => judge(run, inner, parsed), {
		...run.ctx,
		cwd: cmd.cwd,
		callerScope: cmd.evalScope(),
		fallback: cmd.fallback,
		judged: (inner) => isJudged(run, inner),
		observe: (inner) => noteExport(run, inner.words),
	});
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {GhCall} gh
 * @param {{ wrapperWords: string[], dirs: () => import("./shell-dirs.js").Dirs }} at
 */
function judgeGh(run, cmd, gh, { wrapperWords, dirs }) {
	const cwds = dirs();
	const at = {
		...cmd,
		leading: [...cmd.leading, ...wrapperWords],
		cwd: cwds[0],
		cwds,
	};
	const group = captured(run, gh.args[0] ?? "");
	if (group === "issue" || group === "pr") judgeFlagForm(run, at, group, gh);
	else if (group === "api") judgeApi(run, at, gh);
}

/**
 * @param {Run} run
 * @param {string[]} words
 */
function noteExport(run, words) {
	if (words[0] !== "export") return;
	for (const w of words.slice(1))
		if (w.startsWith("GH_REPO="))
			run.exported = captured(run, w.slice("GH_REPO=".length));
}

/**
 * @param {Run} run
 * @param {Command} cmd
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
 * @property {Command} cmd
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
 * @param {Command} cmd
 * @param {OnRepo} onRepo
 */
function judgeUnnamed(run, cmd, onRepo) {
	const env = ghRepoEnv(run, cmd);
	if (env === null)
		return open(
			run.ctx,
			"could not read GH_REPO on a gh write — allowed unchecked for an Anthropic repo",
		);
	if (env !== "") {
		if (anthropicRepo(env)) onRepo(run, cmd, env);
		return;
	}
	const repo = cloneRepo(run, cmd);
	if (repo) onRepo(run, cmd, repo);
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

/**
 * @param {Run} run
 * @param {Command} cmd
 */
function ghRepoEnv(run, cmd) {
	const set = cmd.leading.findLast((w) => w.startsWith("GH_REPO="));
	if (set !== undefined) return captured(run, set.slice("GH_REPO=".length));
	if (run.exported !== "") return run.exported;
	return cmd.resolveWord("$GH_REPO") ?? "";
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
 * @param {Command} cmd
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
