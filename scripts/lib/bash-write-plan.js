const { perCommand } = require("./per-command.mts");
const { normAbs, parseCommand, walkCommands } = require("./shell-parse.js");
const {
	decodedWords,
	gitRunWords,
	literal,
	programSource,
} = require("./shell-words.js");
const { treeOrHost } = require("./tree-or.js");
const { isScratch } = require("./scratch-dir.js");
const { relativeUnder } = require("./is-under.mts");

const CODE_EXT = ["js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "sh"];
const CODE_DIR = ".husky/";

const CODE_RE = new RegExp(`\\.(${CODE_EXT.join("|")})$`);

const TIER1 = /^(docs\/|\.claude\/|CLAUDE\.md$|AGENTS\.md$)/;

const INTERPRETER = /^(python|python[0-9].*|node|nodejs)$/;

const RESTORE_ROUTES = ["cp", "mv", "git restore", "git checkout"];

/**
 * @typedef {import("./core-contract.js").CoreContext} Ctx
 * @typedef {import("./guard-host-ports.js").TreePorts} Tree
 * @typedef {{ targets: string[], credit: string[], select: string[],
 *   deleted: string[], restored: string[] }} Writes
 * @typedef {import("./shell-parse.js").Fell} Fell
 */

/** @returns {Writes} */
const noWrites = () => ({
	targets: [],
	credit: [],
	select: [],
	deleted: [],
	restored: [],
});

/**
 * @param {string} abs
 * @param {string} root
 */
function relPath(abs, root) {
	if (/(^|\/)\.\.(\/|$)/.test(abs)) return null;
	return relativeUnder(root, abs) || null;
}

/** @param {string} text */
function quotedTokens(text) {
	/** @type {Set<string>} */
	const seen = new Set();
	for (const q of ["'", '"', "`"])
		for (const m of text.matchAll(new RegExp(`${q}[^${q}\\s]+${q}`, "g")))
			seen.add(m[0].slice(1, -1));
	return [...seen];
}

/**
 * @param {string} prog
 * @param {string[]} args
 * @param {() => import("./shell-parse.js").Redirect[]} redirects
 */
function inlineInterp(prog, args, redirects) {
	const source = programSource(prog, args)?.source;
	return (
		source === "inline" ||
		(source === "stdin" &&
			redirects().some((r) => r.kind === "heredoc" || r.kind === "here-string"))
	);
}

/**
 * @typedef {{ abs: string, rel: string }} Place
 * @typedef {{ spans: string[], tree: () => Tree, out: Writes }} Reading
 */

/**
 * @param {Pick<import("./shell-parse.js").WriteTarget, "target" | "path">} at
 * @param {Reading} rd
 * @returns {Place | null}
 */
function place({ target, path }, rd) {
	const lit = literal(target, rd.spans);
	if (!lit.known || !lit.text || lit.text.startsWith("-") || !path) return null;
	const abs = normAbs(path);
	const rel = relPath(abs, rd.tree().root);
	return rel === null ? null : { abs, rel };
}

/**
 * @param {Place | null} at
 * @param {"write" | "candidate" | "delete"} mode
 * @param {Writes} out
 */
function addTarget(at, mode, out) {
	if (!at) return;
	if (mode === "delete") {
		out.deleted.push(at.rel);
		return;
	}
	if (TIER1.test(at.rel) && !isScratch(at.rel)) out.targets.push(at.abs);
	if (mode === "candidate") {
		if (/^[A-Za-z0-9._@+/-]+$/.test(at.rel) && /[./]/.test(at.rel))
			out.select.push(at.rel);
		return;
	}
	if (CODE_RE.test(at.rel) || at.rel.startsWith(CODE_DIR))
		out.credit.push(at.rel);
}

/**
 * @param {string} word
 * @param {string[]} spans
 */
function commandName(word, spans) {
	const text = literal(word, spans).text;
	return text.slice(text.lastIndexOf("/") + 1);
}

/**
 * @param {Iterable<string>} dirs
 * @returns {string}
 */
function onlyDir(dirs) {
	const all = [...dirs];
	return all.length === 1 ? (all[0] ?? "") : "";
}

/**
 * #7678
 * @param {import("./shell-parse.js").Command} cmd
 * @param {Reading} rd
 * @returns {boolean}
 */
function readCommand(cmd, rd) {
	let inline = false;
	/** @type {Set<string>} */
	const seen = new Set();
	for (const run of cmd.runs()) {
		const dir = onlyDir(run.dirs());
		const rows = cmd
			.writeTargets(run.words, dir)
			.filter((t) => !seen.has(rowKey(t)));
		for (const t of rows) {
			seen.add(rowKey(t));
			addTarget(place(t, rd), t.mode === "delete" ? "delete" : "write", rd.out);
		}
		noteRestores(run.words, rows, { cmd, rd, dir });
		const prog = commandName(run.words[0] ?? "", rd.spans);
		inline ||=
			INTERPRETER.test(prog) &&
			inlineInterp(
				prog,
				decodedWords(run.words.slice(1), rd.spans),
				cmd.redirects,
			);
	}
	return inline;
}

/** @param {import("./shell-parse.js").WriteTarget} t */
const rowKey = (t) => `${t.mode}\0${t.route}\0${t.target}\0${t.path}`;

/**
 * @param {string} subject
 * @param {Ctx} ctx
 * @param {() => Tree} tree
 * @returns {Writes | Fell}
 */
function writes(subject, ctx, tree) {
	const parsed = parseCommand(subject, ctx.vars);
	/** @type {Reading} */
	const rd = { spans: parsed.spans, tree, out: noWrites() };
	/** @type {Set<string>} */
	const inlineDirs = new Set();
	const readOf = perCommand(
		(/** @type {import("./shell-parse.js").Command} */ cmd) => {
			const probe = { ...rd, out: noWrites() };
			return { inline: readCommand(cmd, probe), out: probe.out };
		},
	);
	const fell = walkCommands(
		parsed,
		(cmd) => {
			const { inline, out } = readOf(cmd);
			for (const key of /** @type {(keyof Writes)[]} */ (Object.keys(out)))
				rd.out[key].push(...out[key]);
			if (inline) inlineDirs.add(onlyDir(cmd.cwds));
		},
		{
			...ctx,
			bareRedirects: true,
			judged: (cmd) => {
				const { inline, out } = readOf(cmd);
				return inline || Object.values(out).some((rows) => rows.length > 0);
			},
		},
	);
	if (fell !== null) return { fell };
	if (inlineDirs.size > 0) {
		const raw = { ...rd, spans: [] };
		const dir = onlyDir(inlineDirs);
		for (const tok of quotedTokens(subject))
			addTarget(
				place({ target: tok, path: underDir(tok, dir) }, raw),
				"candidate",
				rd.out,
			);
	}
	return rd.out;
}

/** @param {string} word @param {string} dir */
function underDir(word, dir) {
	const text = word.replace(/^\.\//, "");
	if (text.startsWith("/")) return text;
	return dir ? `${normAbs(dir)}/${text}` : "";
}

/**
 * @param {string[]} words
 * @param {import("./shell-parse.js").WriteTarget[]} rows
 * @param {{ cmd: import("./shell-parse.js").Command, rd: Reading, dir: string }} at
 */
function noteRestores(words, rows, { cmd, rd, dir }) {
	/** @param {import("./shell-parse.js").WriteTarget} t */
	const note = (t) => {
		const at = place(t, rd);
		if (at) rd.out.restored.push(at.rel);
	};
	for (const t of rows)
		if (t.mode === "write" && RESTORE_ROUTES.includes(t.route)) note(t);
	const git = gitRunWords(words, rd.spans);
	if (git?.sub !== "checkout" || git.args.includes("--")) return;
	const head = words.slice(0, words.length - git.args.length);
	const asPaths = [...head, "--", ...checkoutOperands(git.args)];
	for (const t of cmd.writeTargets(asPaths, dir))
		if (t.route === "git checkout") note(t);
}

/** @param {string[]} args */
function checkoutOperands(args) {
	/** @type {string[]} */
	const operands = [];
	let value = false;
	for (const word of args) {
		if (value) value = false;
		else if (["-b", "-B", "--orphan"].includes(word)) value = true;
		else if (!word.startsWith("-")) operands.push(word);
	}
	return operands;
}

/**
 * @param {string[]} deleted
 * @param {Ctx} ctx
 * @param {() => Tree} tree
 * @returns {string[]}
 */
function readTrackedDeletions(deleted, ctx, tree) {
	if (deleted.length === 0) return [];
	const r = tree().git(
		["--literal-pathspecs", "ls-files", "-z", "--", ...deleted],
		[],
	);
	if (!r.ok) {
		ctx.log(
			`git ls-files failed (${r.why}) — a deletion's tracked files went unnoted in the selection ledger`,
		);
		return [];
	}
	return r.out.split("\0").filter(Boolean);
}

/** @param {() => Tree} tree */
function isSelectionReader(tree) {
	const got = tree().read("package.json");
	return got.state === "read" && /"test": *"[^"]*run-vitest\.js/.test(got.data);
}

/**
 * @param {string[]} restored
 * @param {Ctx} ctx
 * @param {() => Tree} tree
 */
function restoreOwed(restored, ctx, tree) {
	if (restored.length === 0) return false;
	const { git } = tree();
	const head = git(["rev-parse", "--verify", "--quiet", "HEAD"], [1]);
	if (!head.ok || !head.out.trim()) {
		ctx.log("HEAD did not resolve — a whole-file restore went unjudged");
		return false;
	}
	const diff = git(
		["--literal-pathspecs", "diff", "--name-only", "HEAD", "--", ...restored],
		[],
	);
	if (!diff.ok) {
		ctx.log(
			`git diff failed (${diff.why}) — a whole-file restore went unjudged`,
		);
		return false;
	}
	return diff.out.trim() !== "";
}

/**
 * @param {string} subject
 * @param {Ctx} ctx
 * @returns {(Writes & { owed: boolean }) | Fell}
 */
function plan(subject, ctx) {
	const tree = lazyTreeOrHost(ctx);
	const w = writes(subject, ctx, tree);
	if ("fell" in w) return w;
	w.select.push(...readTrackedDeletions(w.deleted, ctx, tree));
	if (w.select.length > 0 && !isSelectionReader(tree)) w.select = [];
	return { ...w, owed: restoreOwed(w.restored, ctx, tree) };
}

/**
 * @param {Ctx} ctx
 * @returns {() => Tree}
 */
function lazyTreeOrHost(ctx) {
	/** @type {Tree | undefined} */
	let tree;
	return () => {
		tree ??= treeOrHost(ctx);
		return tree;
	};
}

module.exports = { plan };
