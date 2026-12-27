const path = require("node:path");
const { parseCommand, walkCommands, normAbs } = require("./shell-parse.js");
const { literal } = require("./shell-words.js");
const { SCRATCH_DIR } = require("./scratch-dir.js");
const { isJobDir, jobRel } = require("./job-dir.js");
const { readJobDir } = require("./job-paths.js");
const { remedyKind } = require("./scratch-remedy.js");
const { fallbackDeny, ruleOrFallback } = require("./guard-verdict.js");
const { treeOr } = require("./tree-or.js");
const { realKey } = require("./deref.js");
const { isUnder } = require("./is-under.mts");

/**
 * @typedef {import("./core-contract.js").CoreContext} CoreContext
 * @typedef {import("./guard-entry.js").Decision} Decision
 * @typedef {{ flat: string, flatName: string, stray: string }} Found
 */

const JOB_DIR_STANDIN = "/CLAUDE_JOB_DIR";

const RULE = "job-dir-scratch";

const STANDS_ALONE_RE = /^[/$~]/;

// workflow-core#5600
/** @param {string} lit @param {string} cwd */
const landingOf = (lit, cwd) => {
	if (STANDS_ALONE_RE.test(lit)) return lit;
	return cwd ? path.posix.join(cwd, lit) : "";
};

/** @param {string | null} rel */
function flatName(rel) {
	if (rel === null || !rel.startsWith("tmp/")) return null;
	const name = rel.slice(4);
	return name && !name.includes("/") ? name : null;
}

const CHECKOUT_SCRATCH_RE = /^tmp\/[^/]+\/(?:.*\/)?\.claude\/tmp\/./s;

/** @param {string | null} rel */
function inCheckoutScratch(rel) {
	return rel !== null && CHECKOUT_SCRATCH_RE.test(rel);
}

/**
 * @param {string} subject
 * @param {CoreContext} ctx
 * @returns {Decision | null}
 */
function decide(subject, ctx) {
	/** @type {Found} */
	const found = { flat: "", flatName: "", stray: "" };
	const live = readJobDir(ctx.env);
	/** @param {string} p @param {string | null} jobDir */
	const relOf = (p, jobDir) => {
		const raw = jobRel(p, { pwd: ctx.fallbackCwd, jobDir });
		return raw === null ? null : path.posix.normalize(raw);
	};
	/** @param {string} shown @param {string} p @param {string | null} jobDir */
	const classify = (shown, p, jobDir) => {
		const rel = relOf(p, jobDir);
		if (inCheckoutScratch(rel)) return;
		const name = found.flat ? null : flatName(rel);
		if (name !== null) {
			found.flat = shown;
			found.flatName = name;
		} else if (!found.stray) found.stray = shown;
	};
	if (ctx.tool === "Bash") {
		const jobDir = live ?? JOB_DIR_STANDIN;
		const vars = { ...ctx.vars, CLAUDE_JOB_DIR: jobDir };
		const parsed = parseCommand(subject, vars);
		const where = { pwd: ctx.fallbackCwd, jobDir };
		const at = { spans: parsed.spans, where };
		/** @param {import("./shell-parse.js").Command} cmd */
		const writesJobDir = (cmd) =>
			[...writesFromEveryDir(cmd)].some(({ target, cwd }) => {
				const l = landing(target, cwd, at);
				return l !== null && !inCheckoutScratch(relOf(l.p, jobDir));
			});
		const refused = walkCommands(
			parsed,
			(cmd) => {
				for (const { target, cwd } of writesFromEveryDir(cmd)) {
					const l = found.flat ? null : landing(target, cwd, at);
					if (l !== null) classify(l.shown, l.p, jobDir);
				}
			},
			{
				...ctx,
				bareRedirects: true,
				judged: writesJobDir,
			},
		);
		if (refused !== null) return fallbackDeny(ctx, refused);
	} else {
		const p = subject.startsWith("/") ? normAbs(subject) : subject;
		if (isJobDir(p, { pwd: ctx.fallbackCwd, jobDir: live }))
			classify(subject, p, live);
	}
	if (!found.flat && !found.stray) return null;
	const rule = ruleOrFallback(
		ctx,
		"job-dir-scratch",
		"Session scratch goes in .claude/tmp/, never under $CLAUDE_JOB_DIR",
	);
	if (found.flat) return { deny: ctx.corePaths(refusal(found, rule, ctx)) };
	if (ctx.told(RULE)) return null;
	return {
		injectRules: [],
		prelude: ctx.corePaths(
			`Warn only, nothing refused: this writes session scratch under the job directory — ${found.stray}\n\n${rule}\n`,
		),
		latchAfter: RULE,
	};
}

/** @param {import("./shell-parse.js").Command} cmd */
function* writesFromEveryDir(cmd) {
	for (const run of cmd.runs()) {
		const [first, ...rest] = run.dirs();
		for (const cwd of [first, ...rest.filter(Boolean)])
			for (const t of cmd.writeTargets(run.words, cwd))
				if (t.mode === "write") yield { target: t, cwd };
	}
}

/**
 * @param {import("./shell-parse.js").WriteTarget} target
 * @param {string} cwd
 * @param {{ spans: string[], where: import("./job-dir.js").Where }} at
 * @returns {{ shown: string, p: string } | null}
 */
function landing({ target: word, path: resolved }, cwd, { spans, where }) {
	const lit = literal(word, spans).text;
	if (!lit) return null;
	const p = resolved || landingOf(lit, cwd);
	if (!p || !isJobDir(p, where)) return null;
	const typed = shownPath(lit);
	const landed = shownPath(p);
	return {
		shown: landed === typed ? typed : `${typed} (lands at ${landed})`,
		p,
	};
}

/** workflow-core#6827 @param {string} p */
const shownPath = (p) =>
	isUnder(p, [JOB_DIR_STANDIN])
		? `$CLAUDE_JOB_DIR${p.slice(JOB_DIR_STANDIN.length)}`
		: p;

/** @type {Record<import("./scratch-remedy.js").RemedyKind, (sanctioned: string) => string>} */
const REMEDY = {
	write: (s) => `Same write, sanctioned path: ${s}`,
	move: (s) => `Move it to ${s}, then edit it there.`,
	command: (s) => `Same command, sanctioned target: ${s}`,
};

/**
 * @param {CoreContext} ctx
 * @returns {string}
 */
function scratchRoot(ctx) {
	const tree = treeOr(ctx, null);
	if (tree) return tree.root;
	const declared = ctx.env.CLAUDE_PROJECT_DIR;
	return declared ? realKey(declared) : ctx.root;
}

/**
 * @param {Found} found
 * @param {string} rule
 * @param {CoreContext} ctx
 */
function refusal(found, rule, ctx) {
	const sanctioned = `${scratchRoot(ctx)}/${SCRATCH_DIR}${found.flatName}`;
	return `Refused: this writes a file straight into the job directory's own tmp folder — ${found.flat}

Session scratch goes in \`.claude/tmp/\`. ${REMEDY[remedyKind(ctx.tool)](sanctioned)}

A fixture, or a child session's directory, that must sit outside the repo goes in a subfolder of its own under the job directory (\`<job dir>/tmp/<name>/<file>\`), which is warned once a session and never refused (workflow-core#1139).

${rule}`;
}

module.exports = {
	field: ["command", "file_path", "notebook_path"],
	noun: "write",
	decide,
};
