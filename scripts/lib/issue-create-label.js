const { WRITE_BOUND_MS, readGateWrite } = require("./gate-judge.js");
const {
	MAP_LABEL,
	MISMATCH_FIX,
	openMapsArgs,
	secondMapVerdict,
	selfReviewRefusal,
} = require("./issue-gate.js");
const { addedCheckVerdict } = require("./gate-check.js");
const { isFinding } = require("./finding-route.mts");
const {
	defaultsToPost,
	endpointRepo,
	isBodyField,
	isGraphql,
	isIssueCollection,
	mutationArgs,
	scanApi,
	scanGraphql,
} = require("./gh-api-call.js");
const {
	SPACE,
	bodyFlag,
	bodyWord,
	captured,
	newBody,
} = require("./gh-body.js");
const { ISSUE_VALUE_FLAGS, issueWord } = require("./gh-issue-ref.js");
const { shellQuote } = require("./sh-quote.mts");
const {
	deny,
	open,
	ruleOrFallback,
	shown,
	walkVerdict,
} = require("./guard-verdict.js");
const { ghRuns, parseCommand } = require("./shell-parse.js");
const { literal, scanFlags } = require("./shell-words.js");
const {
	CLOSE_WHEN_LINE,
	TAKES_VALUES,
	TRIED_MIN,
	TRIED_WAY,
	COMMAND_STEP_FAULT,
	isUntriedFault,
	outsideLineFault,
	takesRefusal,
	UNTRIED_FAULTS,
} = require("./takes-label.js");
const { scratchStepRefusal } = require("./scratch-step.mts");
const { trimEndRun } = require("./trim-run.mts");
const {
	NEW_ISSUE,
	PAIR_FIX,
	contradictionsIn,
	describePair,
	pairsIn,
	hasPairLabel,
} = require("./label-contradictions.js");

/**
 * @typedef {object} LabelPorts
 * @property {(path: string) => string | undefined} readFile
 * @property {(args: string[], cwd: string) => string} gh
 * @property {() => number} now
 * @typedef {import("./kit-context.js").KitContext & LabelPorts} LabelContext
 * @typedef {import("./shell-parse.js").Command} Command
 * @typedef {import("./guard-verdict.js").Echoed} Echoed
 * @typedef {import("./guard-entry.js").Decision} Decision
 * @typedef {import("./gh-body.js").Body} Body
 * @typedef {import("./gh-body.js").BodyEnv} BodyEnv
 */

const HUMAN_MARKER = "Outside Claude Code:";

// guess, #2796
const FETCH_CAP = 2;

/** @param {LabelContext} ctx */
const labelRule = (ctx) =>
	ruleOrFallback(
		ctx,
		"issue-takes-label",
		"Every gh issue create carries a takes: label",
	);

/** @param {LabelContext} ctx */
const deliverableRule = (ctx) =>
	ruleOrFallback(
		ctx,
		"founder-deliverable",
		"A founder-facing item lives in an open issue, filed the moment it exists: `takes:human` for an act outside Claude Code, with a `**Close when:**` line; `takes:wayfinder` with a `## Question` body for a check by eye or an unanswered decision",
	);

const DELIVERABLE_POINTER_LEAD =
	"This applies takes:human. The issue body is the hand-over's source: the act, why, the deliverable verbatim or each step, then **Close when:**. The full rule:";

const GRAPHQL_FIX =
	'gh issue create --title "…" --body "…" --label takes:triage';

const ASK_OF_WINDOW =
	"Ask of the window: what data sets it, and does anything shorter hold? Where the answer is a round figure, cut the window to what the data defends.";

/** @type {{[K in RefusedKind]: {head: string, next: string}}} */
const GATE_LEADS = {
	"no-basis": {
		head: "whose body sets a wait with nothing behind it",
		next: ASK_OF_WINDOW,
	},
	"unnamed-window": {
		head: "whose body sets a wait its `**Gate basis:**` line does not name",
		next: ASK_OF_WINDOW,
	},
	"no-warrant": {
		head: "whose `**Gate basis:**` carries no warrant for its wait",
		next: ASK_OF_WINDOW,
	},
	"window-mismatch": {
		head: "whose `**Gate basis:**` figures give a different window from the one it states",
		next: `${MISMATCH_FIX.charAt(0).toUpperCase()}${MISMATCH_FIX.slice(1)}.`,
	},
	"early-lapse": {
		head: "whose gate date opens before what it waits for is there",
		next: "",
	},
	"waiver-undated": {
		head: "whose gate holds a waived acceptance check but names no date it runs anyway",
		next: "",
	},
	"waiver-late": {
		head: "whose gate holds a waived acceptance check past the one-week bound",
		next: "",
	},
};

/** @typedef {import("./gate-judge.js").RefusedKind} RefusedKind */

/** @param {[RefusedKind, ...RefusedKind[]]} kinds */
function gateHead(kinds) {
	if (kinds.includes("no-basis")) return GATE_LEADS["no-basis"].head;
	if (kinds.length === 1) return GATE_LEADS[kinds[0]].head;
	return "whose gate does not hold up as written";
}

/** @param {[RefusedKind, ...RefusedKind[]]} kinds */
function buildGateLead(kinds) {
	const next = new Set(kinds.map((k) => GATE_LEADS[k].next).filter(Boolean));
	return [`This files an issue ${gateHead(kinds)}: @CMD@`, ...next].join(
		"\n\n",
	);
}

const FLAG_FORM_COST =
	"A `gh issue create` naming a label GitHub does not know ABORTS THE WHOLE CREATE AND STILL EXITS 0: nothing is filed, and the call reads as success.";
const FLAG_FORM_BLANK = `gh files an issue from an absent or empty body file as a blank issue, and exits 0 (mantahostels#3443).

Write the body first. Either check the call that should have written the file really ran — a denied compound command writes nothing — or feed the body in this same command:

  cat <<'BODY' | gh issue create --title "…" --label takes:… --body-file -
  <the body>
  BODY

A command that writes the file itself before creating (\`cat > <path> <<'BODY'\`, \`tee <path>\`) is let through: the file's name appearing a second time on the command reads as that write.`;
const API_FORM_BLANK = `GitHub files an issue from an empty body field as a blank issue (mantahostels#3443).

Write the body into the field, or read it from a file gh opens itself:

  gh api --method POST repos/<owner>/<repo>/issues -f title=… -f 'labels[]=takes:…' -F body=@<path>`;
const API_FORM_COST =
	"Whether GitHub creates the misspelt label or drops it, nothing downstream reads it: /pick-next shows `none` in its TAKES column, and the issue is as unroutable as one carrying no label at all.";

/**
 * @typedef {object} Run
 * @property {Parsed} parsed
 * @property {LabelContext} ctx
 * @property {string} warning
 * @property {string[]} checkNotes
 * @property {boolean} humanApplied
 * @property {number} leftMs
 * @typedef {import("./shell-parse.js").Parsed} Parsed
 * @typedef {import("./shell-words.js").GhRepo} GhRepo
 * @typedef {import("./shell-words.js").FlagWord} FlagWord
 */

/**
 * @param {string} command
 * @param {LabelContext} ctx
 * @returns {Decision | null}
 */
function decide(command, ctx) {
	/** @type {Run} */
	const run = {
		parsed: parseCommand(command, ctx.vars),
		ctx,
		warning: "",
		checkNotes: [],
		humanApplied: false,
		leftMs: WRITE_BOUND_MS,
	};
	const stopped = walkVerdict(run.parsed, (cmd) => judge(run, cmd), {
		...ctx,
		judged: (cmd) => isJudged(run, cmd),
	});
	if (stopped !== undefined) return stopped;
	// #983
	const pointer = run.humanApplied
		? `${DELIVERABLE_POINTER_LEAD} ${ctx.scriptPath("lib/rule-text.sh")} founder-deliverable`
		: "";
	const said = [run.warning, ...run.checkNotes, pointer]
		.filter(Boolean)
		.join("\n\n");
	return said ? { injectRules: [], prelude: ctx.corePaths(said) } : null;
}

const valuesLine = () => TAKES_VALUES.map((v) => `  takes:${v}`).join("\n");

/** @param {LabelContext} ctx */
const readActsLine = (ctx) =>
	ruleOrFallback(ctx, "founder-acts", "one of the founder's own acts");

/**
 * @param {Run} run
 * @param {Command} cmd
 */
const isJudged = (run, cmd) =>
	ghRuns(cmd).some(({ gh }) => {
		const [sub, verb] = gh.args;
		if (sub === "api") return isCreatingApi(run, gh.args.slice(1));
		if (sub !== "issue") return false;
		if (verb === "create") return true;
		if (verb !== "edit") return false;
		const edit = scanEdit(run, gh.args.slice(2), gh.repo);
		return (
			edit !== null &&
			(edit.addHidden || isHumanRelabel(edit) || hasPairLabel(edit.labels))
		);
	});

/**
 * @param {Run} run
 * @param {string[]} args
 */
function isCreatingApi(run, args) {
	const call = scanApi(args, run.parsed.spans);
	const method = captured(call.method, run.parsed.spans);
	const endpoint = captured(call.endpoint, run.parsed.spans);
	if (method === "" && !defaultsToPost(call)) return false;
	if (method && method.toUpperCase() !== "POST") return false;
	return (
		endpoint === null || isGraphql(endpoint) || isIssueCollection(endpoint)
	);
}

/**
 * @param {Run} run
 * @param {Command} cmd
 */
function judge(run, cmd) {
	for (const { gh, segment, cwd } of ghRuns(cmd)) {
		const [sub, verb] = gh.args;
		const ghCmd = { ...cmd, segment, cwd };
		if (sub === "issue" && verb === "create")
			judgeCreate(run, ghCmd, gh.args.slice(2), gh.repo);
		else if (sub === "issue" && verb === "edit")
			judgeEdit(run, ghCmd, gh.args.slice(2), gh.repo);
		else if (sub === "api") judgeApi(run, ghCmd, gh.args.slice(1));
	}
}

/** @param {GhRepo | null} repo */
const seedRepo = (repo) => ({
	repo: repo?.known ? repo.text : "",
	repoHidden: repo !== null && !repo.known,
});

/**
 * @typedef {object} Creation
 * @property {string[]} labels
 * @property {string | null} title
 * @property {Body} body
 * @property {string} repo
 * @property {boolean} repoHidden
 * @property {Route} route
 * @typedef {object} Route
 * @property {string} cost
 * @property {string} fix
 * @property {string} flag
 * @property {string} key
 * @property {string} blank
 */

/**
 * @param {Run} run
 * @param {string[]} labels
 * @param {string} word
 * @returns {boolean}
 */
function pushLabel(run, labels, word) {
	const text = captured(word, run.parsed.spans);
	if (text === null) return false;
	labels.push(...text.split(",").filter(Boolean));
	return true;
}

/**
 * @param {Run} run
 * @param {Command} cmd
 */
function bodyEnv(run, cmd) {
	return {
		spans: run.parsed.spans,
		subject: run.parsed.subject,
		subcmd: `issue${SPACE}+create`,
		what: "gh issue create",
		cwd: cmd.cwd,
		home: run.ctx.vars.HOME ?? "",
		readFile: run.ctx.readFile,
	};
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {string[]} args
 * @param {GhRepo | null} repo
 */
function judgeCreate(run, cmd, args, repo) {
	/** @type {Creation} */
	const made = {
		labels: [],
		title: null,
		body: newBody(),
		...seedRepo(repo),
		route: {
			cost: FLAG_FORM_COST,
			blank: FLAG_FORM_BLANK,
			fix: 'gh issue create --title "…" --body "…"',
			flag: "--label",
			key: "",
		},
	};
	/** @type {CreateScan} */
	const scan = { run, made, env: bodyEnv(run, cmd), unreadable: "" };
	const scanned = scanFlags(ISSUE_VALUE_FLAGS.create, args, (kind, word) =>
		createWord(scan, kind, word),
	);
	if (!scanned) return;
	if (scan.unreadable)
		open(run.ctx, `${scan.unreadable} — create allowed unchecked`);
	judgeBody(run, cmd, made);
	judgeLabels(run, cmd, made);
	judgeFinding(run, cmd, made);
	judgeSecondMap(run, cmd, made);
	if (made.body.fault)
		open(run.ctx, `${made.body.fault} — create allowed unchecked`);
}

/** @typedef {{ run: Run, made: Creation, env: BodyEnv, unreadable: string }} CreateScan */

/** @type {(scan: CreateScan, value: string) => void} */
const readLabel = (scan, value) => {
	if (!pushLabel(scan.run, scan.made.labels, value))
		scan.unreadable = "could not read a --label value on a gh issue create";
};
/** @type {(scan: CreateScan, value: string) => void} */
const readRepo = (scan, value) => {
	const repo = captured(value, scan.run.parsed.spans);
	if (repo === null) scan.made.repoHidden = true;
	else scan.made.repo = repo;
};

/** @type {(scan: CreateScan, value: string) => void} */
const readTitle = (scan, value) => {
	scan.made.title = captured(value, scan.run.parsed.spans);
};

const CREATE_READS = new Map([
	["--label", readLabel],
	["-l", readLabel],
	["--title", readTitle],
	["-t", readTitle],
	["--repo", readRepo],
	["-R", readRepo],
]);

/**
 * @param {CreateScan} scan
 * @param {string} kind
 * @param {FlagWord} word
 */
function createWord(scan, kind, word) {
	const { name, value } = word;
	if (name === "--help" || name === "-h") return false;
	if (kind === "opt") {
		if (!bodyFlag(scan.made.body, word, scan.env))
			CREATE_READS.get(name)?.(scan, value);
	} else if (kind === "dangling" && CREATE_READS.get(name) === readLabel)
		scan.unreadable = "a gh issue create ends in a --label with no value";
	else if (kind === "arg" && /[$`]/.test(value))
		scan.unreadable = "could not read the arguments of a gh issue create";
	return true;
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {Creation} made
 */
function judgeBody(run, echoed, { body, route, repo }) {
	if (body.missing)
		denyBlank(
			run,
			echoed,
			`is read from a file that does not exist: \`${body.missing}\``,
			route,
		);
	if (!body.given || body.hidden) return;
	if (!/[^ \t\n\v\f\r]/.test(body.text))
		denyBlank(run, echoed, "is empty", route);
	const selfReview = selfReviewRefusal(body.text);
	if (selfReview)
		deny(
			run.ctx,
			echoed,
			`This files an issue whose body reviews its own gate-judge override: @CMD@

It carries ${selfReview}`,
		);
	const scratch = scratchStepRefusal(body.text);
	if (scratch)
		deny(
			run.ctx,
			echoed,
			`This files an issue the founder cannot act on once the sweep runs: @CMD@

It carries ${scratch}`,
		);
	judgeBasis(run, echoed, body.text);
	judgeCheck(run, echoed, body.text, repo);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} wrong
 * @param {Route} route
 * @returns {never}
 */
function denyBlank(run, echoed, wrong, route) {
	return deny(
		run.ctx,
		echoed,
		`This files an issue whose body ${wrong}: @CMD@

${route.blank}`,
	);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} text
 */
function judgeBasis(run, echoed, text) {
	const startedAt = run.ctx.now();
	const { refusal, advice, kinds } = readGateWrite(text, {
		route: "create-guard",
		leftMs: run.leftMs,
		env: run.ctx.vars,
	});
	run.leftMs -= run.ctx.now() - startedAt;
	if (!refusal) {
		if (advice) run.checkNotes.push(advice);
		return;
	}
	deny(
		run.ctx,
		echoed,
		`${buildGateLead(kinds)}

It carries ${refusal}`,
	);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} text
 * @param {string} repo
 */
function judgeCheck(run, echoed, text, repo) {
	const { refusals, warnings } = addedCheckVerdict("", text, {
		run: false,
		repo: repo || undefined,
	});
	if (refusals.length > 0)
		deny(
			run.ctx,
			echoed,
			`This files a gate its \`check:\` refuses: @CMD@

Nothing filed: ${refusals.join(" ")}`,
		);
	run.checkNotes.push(...warnings);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {Creation} made
 */
function judgeLabels(run, echoed, made) {
	const takes = made.labels.filter((l) => l.startsWith("takes:"));
	for (const label of takes) {
		const value = label.slice("takes:".length);
		if (!TAKES_VALUES.includes(value))
			denyInvalid(run, echoed, value, made.route.cost);
	}
	const distinct = [...new Set(takes)];
	if (distinct.length > 1) denyMany(run, echoed, distinct);
	const [pair] = contradictionsIn(made.labels, NEW_ISSUE);
	if (pair) denyPair(run, echoed, "creates an issue carrying", pair);
	if (takes.includes("takes:human")) return judgeHumanBody(run, echoed, made);
	if (takes.length > 0) return;
	const { fix, flag, key } = made.route;
	const labelFlags = ["takes:triage", ...made.labels]
		.map((l) => ` ${flag} ${shellQuote(`${key}${l}`)}`)
		.join("");
	denyMissing(run, echoed, `${fix}${labelFlags}`);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string[]} takes
 * @returns {never}
 */
function denyMany(run, echoed, takes) {
	return deny(
		run.ctx,
		echoed,
		`This creates an issue with more than one \`takes:\` label: @CMD@

It carries ${takesRefusal(takes, "")}`,
	);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} verb
 * @param {import("./label-contradictions.js").Contradiction} pair
 * @returns {never}
 */
function denyPair(run, echoed, verb, pair) {
	return deny(
		run.ctx,
		echoed,
		`This ${verb} a contradicted label pair: @CMD@

${describePair(pair)}; ${PAIR_FIX}. Nothing changed.`,
	);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} fix
 * @returns {never}
 */
function denyMissing(run, echoed, fix) {
	return deny(
		run.ctx,
		echoed,
		`This creates an issue with no \`takes:\` label: @CMD@

${labelRule(run.ctx)}

Add one of:

${valuesLine()}

  ${fix}

Or file, label and place it in one checked call: node ${run.ctx.scriptPath("file-issue.js")} --title "…" --label takes:… (--parent <n> | --standalone "<why>") --origin <class> (--fault-signature <file> | --no-fault) --body-file - (#533, #4796).`,
	);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} value
 * @param {string} cost
 * @returns {never}
 */
function denyInvalid(run, echoed, value, cost) {
	return deny(
		run.ctx,
		echoed,
		`This creates an issue with a \`takes:\` label that does not exist — \`takes:${value}\`: @CMD@

${cost}

${labelRule(run.ctx)}

The seven values, in full:

${valuesLine()}`,
	);
}

/** @param {LabelContext} ctx */
const humanRule = (ctx) =>
	`\`takes:human\` means the next action happens OUTSIDE Claude Code ENTIRELY. It is picked from the next ACTION, never from the subject. Name the concrete outside act, one of the founder's own (#1077):

  ${readActsLine(ctx)}

A website job no act on that list covers adds a **Tried:** list of at least ${TRIED_MIN} methods that failed.

Add the act to the body, on its own line:

  **${HUMAN_MARKER}** <the act, in plain words>

IF YOU CANNOT WRITE THAT LINE HONESTLY, THE LABEL IS WRONG. Being barred is not the same as being impossible:

  - a skill's own scope barring THIS pass from the edit    → takes:implement
  - a repo rule barring an agent from the act              → takes:wayfinder, to rule on it
  - a command needing a password or a founder keystroke    → the founder types \`! <cmd>\` IN Claude Code; still not outside it
  - reading repo files and writing a ruling                → takes:wayfinder
  - a founder decision or confirmation                     → takes:wayfinder, where the founder makes it
  - applying a prescribed edit                             → takes:implement
  - an act that ends in a repo file                        → takes:implement; the founder's review of it is takes:wayfinder

${ruleOrFallback(ctx, "no-command-opens-shape", "No issue sits under takes:human because no command opens it")}

Rule: docs/agents/triage-labels.md §\`takes:\`, the nuances block (mantahostels#804, mantahostels#2775, mantahostels#3439, mantahostels#3555).`;

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {Creation} made
 */
function judgeHumanBody(run, echoed, made) {
	if (made.body.hidden)
		denyUnreadBody(run, echoed, {
			wrong: "creates a `takes:human` issue whose body this guard cannot read",
			cite: "(#668)",
			passing: `Re-spell it so the body is read, from a quoted heredoc:

  cat <<'BODY' | gh issue create --title "…" --label takes:human --body-file -
  <the body, with its **Outside Claude Code:** and **Close when:** lines>
  BODY`,
		});
	judgeHumanText(run, echoed, made.body.text, "creates a `takes:human` issue");
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {{ wrong: string, cite: string, passing: string }} refusal
 * @returns {never}
 */
function denyUnreadBody(run, echoed, { wrong, cite, passing }) {
	return deny(
		run.ctx,
		echoed,
		`This ${wrong}: @CMD@

A \`takes:human\` body must name its outside act, and a body the guard cannot read is one nobody checked ${cite}. ${passing}

${humanRule(run.ctx)}`,
	);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} body
 * @param {string} verb
 */
function judgeHumanText(run, echoed, body, verb) {
	const found = outsideLineFault(body);
	if (found?.fault === "NO-OUTSIDE-ACT")
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose body names no act performed outside Claude Code: @CMD@

${humanRule(run.ctx)}`,
		);
	if (found?.fault === "BARRED-NOT-IMPOSSIBLE")
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose Outside line names a prohibition rather than an act: @CMD@

  ${found.line}

BEING BARRED IS NOT BEING IMPOSSIBLE (mantahostels#2775). The Outside line names what the founder DOES outside Claude Code, one of his own acts (#1077): ${readActsLine(run.ctx)}

Before relabelling, TEST the bar rather than restating it:

  - a file you believe unwritable   → \`test -w <path>\`; a home-directory file usually is
  - a rule you believe forbids it   → read the rule; most name a surface, not a filesystem
  - a command wanting a password    → the founder types \`! <cmd>\` IN Claude Code

If the bar is real, it is a repo rule and the issue is \`takes:wayfinder\`, to rule on it. If the bar is not real, the issue is \`takes:implement\`.

Rule: docs/agents/triage-labels.md §\`takes:\`, the nuances block (mantahostels#2775, #140).`,
		);
	if (found?.fault === "REPO-FILE-ACT")
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose outside act produces a file in this repository: @CMD@

  ${found.line}

The rule (mantahostels#3503): ${ruleOrFallback(run.ctx, "repo-file-act", "An act that ends in a repo file is never an outside act")}

  - the file itself                              → takes:implement, and an agent writes it
  - the founder's taste on what the agent drew  → takes:wayfinder, a review in session

Relabel, and drop the tool and the path from the Outside line if a real outside act remains.

Rule: docs/agents/triage-labels.md §\`takes:\`, the nuances block (mantahostels#3555).`,
		);
	if (found?.fault === "COMMAND-STEP")
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose body ${COMMAND_STEP_FAULT.says}: @CMD@

  ${found.line}

${COMMAND_STEP_FAULT.fix}

Rule: docs/agents/triage-labels.md §\`takes:\`, the nuances block (#8278).`,
		);
	if (found && isUntriedFault(found.fault))
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose Outside line ${UNTRIED_FAULTS[found.fault].says}: @CMD@

  ${found.line}

${UNTRIED_FAULTS[found.fault].fix}

Rule: docs/agents/triage-labels.md §\`takes:\`, the nuances block ${UNTRIED_FAULTS[found.fault].cite}.`,
		);
	if (found?.fault === "OBSERVE-ONLY")
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose Outside line's only founder part is to observe a result: @CMD@

  ${found.line}

A place the act happens, the desktop app or his phone, is not an act. Only where every route below failed, ${TRIED_WAY}.

${ruleOrFallback(run.ctx, "observe-first", "A check by eye or ear is the session's to try first, closing on its own evidence")}`,
		);
	if (found?.fault === "NOT-A-FOUNDER-ACT")
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose Outside line names none of the founder's own acts: @CMD@

  ${found.line}

The acts are: ${readActsLine(run.ctx)}

Two ways out:

  - name the act from that list on the Outside line
  - or, for a website job no act on it covers, ${TRIED_WAY}

Neither true means an agent can do it, and the label is wrong.

Rule: docs/agents/triage-labels.md §\`takes:\`, the nuances block (#1077, #1097).`,
		);
	if (!CLOSE_WHEN_LINE.test(body))
		deny(
			run.ctx,
			echoed,
			`This ${verb} whose body has no **Close when:** line: @CMD@

Every founder errand says when it is finished (#983). Add it to the body, on its own line:

  ${ruleOrFallback(run.ctx, "close-when-line", "**Close when:** <what finishes it>")}

${deliverableRule(run.ctx)}`,
		);
	run.humanApplied = true;
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {Creation} made
 */
function judgeFinding(run, cmd, made) {
	const fileIssue = `node ${run.ctx.scriptPath("file-issue.js")} --title "…" --label takes:… (--parent <n> | --standalone "<why>") --origin <class> (--fault-signature <file> | --no-fault) --body-file -`;
	if (made.labels.includes("bug") && !made.labels.some(isOriginLabel))
		deny(
			run.ctx,
			cmd,
			`This creates a \`bug\` with no \`origin:\` label: @CMD@

An open \`bug\` ranks urgent (#2664) unless it is a finding with no reach (#7118), which only its origin tells. File it through file-issue.js, which stamps the origin:

  ${fileIssue}`,
		);
	if (isFinding(made.labels))
		deny(
			run.ctx,
			cmd,
			`This creates a found-in-passing or code-review finding by hand: @CMD@

A finding goes through file-issue.js, which logs it in the findings log, or tickets it when severe:

  node ${run.ctx.scriptPath("file-issue.js")} --title "…" --origin found-in-passing|code-review (--severe reached|fails-open|red-main | --fingerprint-file <path> --fingerprint-check <name> --fingerprint-kind <kind>) --body-file -`,
		);
}

/** @param {string} label */
const isOriginLabel = (label) => label.startsWith("origin:");

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {Creation} made
 */
function judgeSecondMap(run, cmd, made) {
	if (!made.labels.includes(MAP_LABEL)) return;
	const { ctx } = run;
	if (made.repoHidden)
		return ctx.log(
			"could not read which repo a wayfinder:map create files into — second map unchecked on this create",
		);
	if (!cmd.cwd && !made.repo)
		return ctx.log(
			"could not tell which directory a wayfinder:map create runs in — second map unchecked on this create",
		);
	const dir = cmd.cwd || ctx.fallbackCwd;
	if (!ctx.isDir(dir))
		return ctx.log(
			"could not enter the directory a wayfinder:map create runs in — second map unchecked on this create",
		);
	const v = secondMapVerdict(
		[MAP_LABEL],
		/** @returns {unknown} */ () =>
			JSON.parse(ctx.gh(openMapsArgs(made.repo), dir)),
	);
	if (v && "unreadable" in v)
		return ctx.log(
			"the open maps could not be read — second map unchecked on this create",
			v.unreadable,
		);
	if (v)
		deny(
			run.ctx,
			cmd,
			`This creates a second wayfinder map while the first is unfilled: @CMD@

${v.refusal}`,
		);
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {string[]} args
 * @param {GhRepo | null} repo
 */
function judgeEdit(run, cmd, args, repo) {
	const edit = scanEdit(run, args, repo);
	if (!edit) return;
	judgeRelabel(run, cmd, edit);
	if (edit.addHidden)
		run.ctx.log(
			"could not read an --add-label value on a gh issue edit — relabel allowed unchecked",
		);
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {Edit} edit
 */
function judgeRelabel(run, cmd, edit) {
	const human = isHumanRelabel(edit);
	if (!human && !hasPairLabel(edit.labels)) return;
	const [added] = pairsIn(edit.labels).filter((c) => !c.when);
	if (added) denyPair(run, cmd, "adds", added);
	const noun = nounOf(edit);
	if (edit.unreadable) open(run.ctx, unreadNumber(noun));
	if (edit.repoHidden)
		open(
			run.ctx,
			`could not read which repo a gh issue edit names — ${noun} allowed unchecked`,
		);
	if (human && edit.body.given) {
		if (edit.body.hidden) denyUnreadRelabel(run, cmd);
		const word = edit.numbers[0];
		const first = (word && issueWord(word, run.parsed.spans)?.number) || word;
		judgeHumanText(run, cmd, edit.body.text, `${APPLIES_HUMAN}${first ?? "?"}`);
	}
	for (const entry of edit.numbers.entries())
		judgeEditNumber(run, cmd, edit, entry);
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {Edit} edit
 * @param {[number, string]} entry
 */
function judgeEditNumber(run, cmd, edit, [i, word]) {
	const noun = nounOf(edit);
	const ref = issueWord(word, run.parsed.spans);
	if (!ref) return open(run.ctx, unreadNumber(noun));
	if (i >= FETCH_CAP)
		return open(
			run.ctx,
			`more than ${FETCH_CAP} issues on one ${noun} — #${ref.number} allowed unchecked`,
		);
	const repo = ref.repo || edit.repo;
	if (cmd.cwd === "" && !repo)
		return open(
			run.ctx,
			`could not tell which directory a gh issue edit runs in — #${ref.number}'s ${noun} allowed unchecked`,
		);
	const bodyUnread = isHumanRelabel(edit) && !edit.body.given;
	const issue = fetchIssue(run, cmd, ref.number, repo);
	if (issue === null)
		return open(
			run.ctx,
			`could not fetch #${ref.number}'s ${bodyUnread ? "body and labels" : "labels"} for a ${noun} — relabel allowed unchecked`,
		);
	if (bodyUnread)
		judgeHumanText(run, cmd, issue.body, `${APPLIES_HUMAN}${ref.number}`);
	if (edit.removeHidden)
		return open(
			run.ctx,
			`could not read a --remove-label value on a gh issue edit — #${ref.number}'s label pair allowed unchecked`,
		);
	judgeEditPair(run, cmd, edit, { ...issue, number: ref.number });
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {Edit} edit
 * @param {{ number: string, labels: string[] }} issue
 */
function judgeEditPair(run, echoed, edit, { number, labels }) {
	const after = [
		...labels.filter((l) => !edit.removed.includes(l)),
		...edit.labels,
	];
	for (const pair of pairsIn(after)) {
		if (!edit.labels.includes(pair.has) && !edit.labels.includes(pair.takes))
			continue;
		if (pair.when)
			run.ctx.log(
				`${pair.takes} with ${pair.has} on #${number} turns on its open children, which a relabel does not read — allowed unchecked`,
			);
		else denyPair(run, echoed, `leaves #${number} carrying`, pair);
	}
}

const APPLIES_HUMAN = "applies `takes:human` to #";

/** @param {Edit} edit */
const isHumanRelabel = (edit) => edit.labels.includes("takes:human");

/** @param {Edit} edit */
const nounOf = (edit) =>
	isHumanRelabel(edit) ? "takes:human relabel" : "relabel";

/** @param {string} noun */
const unreadNumber = (noun) =>
	`could not read the issue number of a gh issue edit — ${noun} allowed unchecked`;

/**
 * @typedef {object} Edit
 * @property {Run} run
 * @property {string[]} labels
 * @property {boolean} addHidden
 * @property {string[]} removed
 * @property {boolean} removeHidden
 * @property {string[]} numbers
 * @property {Body} body
 * @property {boolean} unreadable
 * @property {string} repo
 * @property {boolean} repoHidden
 */

/** @type {(edit: Edit, value: string) => void} */
const editBody = (edit, value) =>
	bodyWord(edit.body, value, edit.run.parsed.spans);
/** @type {(edit: Edit, value: string) => void} */
const editBodyFile = (edit) => {
	edit.body.given = true;
	edit.body.fromFile = true;
	edit.body.hidden = true;
};
/** @type {(edit: Edit, value: string) => void} */
const editRepo = (edit, value) => {
	const named = captured(value, edit.run.parsed.spans);
	if (named === null) edit.repoHidden = true;
	else edit.repo = named;
};

const EDIT_READS = new Map([
	[
		"--add-label",
		(/** @type {Edit} */ edit, /** @type {string} */ value) => {
			if (!pushLabel(edit.run, edit.labels, value)) edit.addHidden = true;
		},
	],
	[
		"--remove-label",
		(/** @type {Edit} */ edit, /** @type {string} */ value) => {
			if (!pushLabel(edit.run, edit.removed, value)) edit.removeHidden = true;
		},
	],
	["--body", editBody],
	["-b", editBody],
	["--body-file", editBodyFile],
	["-F", editBodyFile],
	["--repo", editRepo],
	["-R", editRepo],
]);

/**
 * @param {Run} run
 * @param {string[]} args
 * @param {GhRepo | null} repo
 * @returns {Edit | null}
 */
function scanEdit(run, args, repo) {
	/** @type {Edit} */
	const edit = {
		run,
		labels: [],
		addHidden: false,
		removed: [],
		removeHidden: false,
		numbers: [],
		body: newBody(),
		unreadable: false,
		...seedRepo(repo),
	};
	const scanned = scanFlags(
		ISSUE_VALUE_FLAGS.edit,
		args,
		(kind, { name, value }) => {
			if (name === "--help" || name === "-h") return false;
			if (kind === "opt") EDIT_READS.get(name)?.(edit, value);
			else if (kind === "arg" && /[$`]/.test(value)) edit.unreadable = true;
			else if (kind === "arg") edit.numbers.push(value);
			return true;
		},
	);
	return scanned ? edit : null;
}

/**
 * @param {unknown} n
 * @returns {n is string}
 */
const isLabelName = (n) => typeof n === "string";

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {string} number
 * @param {string} repo
 * @returns {{ body: string, labels: string[] } | null}
 */
function fetchIssue(run, cmd, number, repo) {
	const args = ["issue", "view", number];
	if (repo) args.push("--repo", repo);
	args.push("--json", "body,labels");
	const { ctx } = run;
	const dir = cmd.cwd && ctx.isDir(cmd.cwd) ? cmd.cwd : ctx.fallbackCwd;
	try {
		/** @type {unknown} */
		const got = JSON.parse(ctx.gh(args, dir));
		const { body, labels } =
			/** @type {{ body?: unknown, labels?: unknown }} */ (got ?? {});
		if (typeof body !== "string" || !Array.isArray(labels)) return null;
		/** @type {unknown[]} */
		const names = labels.map((l) => l?.name);
		if (!names.every(isLabelName)) return null;
		return { body: trimEndRun(body, "\n"), labels: names };
	} catch {
		return null;
	}
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @returns {never}
 */
function denyUnreadRelabel(run, echoed) {
	const issueBody = run.ctx.scriptPath("issue-body.js");
	return denyUnreadBody(run, echoed, {
		wrong:
			"applies `takes:human` while rewriting the body in a way this guard cannot read",
		cite: "(#669)",
		passing: `Write the line first, then relabel alone — the guard fetches the body the label lands on:

  node ${issueBody} append <n> --text "**Outside Claude Code:** <the act, in plain words>"
  node ${issueBody} append <n> --text "**Close when:** <what finishes it>"
  gh issue edit <n> --add-label takes:human`,
	});
}

/**
 * @param {Run} run
 * @param {Command} cmd
 * @param {string[]} args
 */
function judgeApi(run, cmd, args) {
	if (!isCreatingApi(run, args)) return;
	const call = scanApi(args, run.parsed.spans);
	const method = captured(call.method, run.parsed.spans);
	const endpoint = captured(call.endpoint, run.parsed.spans);
	if (endpoint !== null && isGraphql(endpoint))
		return judgeGraphql(run, cmd, call);
	if (method === null || endpoint === null || call.input)
		return open(
			run.ctx,
			"could not read a gh api issue creation — create allowed unchecked",
		);
	if (call.opaque)
		open(
			run.ctx,
			"could not read a field name on a gh api issue creation — create allowed unchecked",
		);
	if (call.fields.filter((f) => isBodyField(f, run.parsed.spans)).length > 1)
		return;
	const repo = endpointRepo(endpoint);
	/** @type {Creation} */
	const made = {
		labels: [],
		title: null,
		body: newBody(),
		repo: repo ?? "",
		repoHidden: repo === null,
		route: {
			cost: API_FORM_COST,
			blank: API_FORM_BLANK,
			fix: "gh api --method POST repos/<owner>/<repo>/issues -f title=…",
			flag: "-f",
			key: "labels[]=",
		},
	};
	readApiFields(run, call, made);
	judgeBody(run, cmd, made);
	judgeLabels(run, cmd, made);
	judgeFinding(run, cmd, made);
	judgeSecondMap(run, cmd, made);
}

/**
 * @param {Run} run
 * @param {import("./gh-api-call.js").ApiCall} call
 * @param {Creation} made
 */
function readApiFields(run, call, made) {
	for (const field of call.fields)
		readApiField(run, field, call.magicFields.has(field), made);
}

/**
 * @param {Run} run
 * @param {string} field
 * @param {boolean} magic
 * @param {Creation} made
 */
function readApiField(run, field, magic, made) {
	const { text: raw, known } = literal(field, run.parsed.spans);
	const text = trimEndRun(raw, "\n");
	if (text.startsWith("body=")) {
		const value = text.slice("body=".length);
		made.body.given = true;
		if (!known || (magic && value.startsWith("@"))) made.body.hidden = true;
		else made.body.text = magic && value === "null" ? "" : value;
		return;
	}
	if (text.startsWith("title=")) {
		if (known) made.title = text.slice("title=".length);
		return;
	}
	const label = /^labels(\[\])?=/.exec(text);
	if (!label) return;
	made.labels.push(text.slice(label[0].length));
	if (!known)
		open(
			run.ctx,
			"could not read a labels field on a gh api issue creation — create allowed unchecked",
		);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {import("./gh-api-call.js").ApiCall} call
 */
function judgeGraphql(run, echoed, call) {
	const { query, hidden } = scanGraphql(call.fields, run.parsed.spans);
	const args = mutationArgs(query, "createIssue");
	if (args === null) return;
	if (hidden || call.opaque || call.input)
		return warnOnce(
			run,
			echoed,
			"part of the query is out of sight, so the guard cannot see whether it applies a label",
		);
	if ((args.match(/"/g)?.length ?? 0) % 2)
		return warnOnce(
			run,
			echoed,
			"a bracket inside a string literal cut the mutation's arguments short, so the guard cannot see whether a label follows it",
		);
	if (args.includes("input:$"))
		return warnOnce(
			run,
			echoed,
			"the mutation's input arrives whole as a variable, so the guard can see no field names at all",
		);
	if (!args.includes("labelIds:[]") && args.includes("labelIds:"))
		return warnOnce(
			run,
			echoed,
			"GraphQL takes label NODE IDS rather than names, so nothing on the command says whether any of these `labelIds` is a `takes:` value",
		);
	denyMissing(run, echoed, GRAPHQL_FIX);
}

/**
 * @param {Run} run
 * @param {Echoed} echoed
 * @param {string} cannot
 */
function warnOnce(run, echoed, cannot) {
	if (run.warning) return;
	run.warning = `This files a GitHub issue through GraphQL, and ${cannot}:

  ${shown(echoed)}

Every open issue carries exactly one \`takes:\` value, naming the command that opens it. ${ruleOrFallback(run.ctx, "takes-label-unrouted", "Without one, /pick-next shows `none` in its TAKES column")}

Confirm one of the seven is applied, or file it through the flag form, which the guard can read in full:

${valuesLine()}
  ${GRAPHQL_FIX}

Rule: docs/agents/triage-labels.md §\`takes:\`.`;
}

module.exports = { field: "command", noun: "command", decide };
