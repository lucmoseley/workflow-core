const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execGit } = require("./git.js");
const { withoutGitRedirects } = require("./git-local-env.js");
const { requiredGroup } = require("./regex-group.mts");
const { NODE_OPTIONS_PATTERN } = require("./node-options-pattern.js");

const ROOT = path.join(__dirname, "..", "..");

const HOOK = fs.readFileSync(path.join(ROOT, ".husky", "pre-commit"), "utf8");

const LANDER_SKIP = "(?:! commit_set && )?(?:! lander_batch && )?";
const GATE_HEAD = new RegExp(
	`^if ${LANDER_SKIP}(armed |armed_shell;|git diff --cached)`,
);

/**
 * The `if armed … fi` block containing `anchor`, verbatim.
 *
 * Anchored on the line that CALLS the checker — comment lines naming it are
 * skipped — then walked back to its `if`, because the hook holds several such
 * blocks, and matching the first would silently return whichever sits highest.
 * The closing `fi` is the next one at column zero, so a gate nesting its own
 * `if … fi` is not ended early by the inner one.
 *
 * `anchor` is an arbitrary substring, not a script path: the superseded gate is
 * identified by its `--broken-only` flag. `hook` defaults to the live file, and
 * is overridden to exercise the throws a well-formed hook cannot reach.
 * @param {string} anchor
 * @param {string} [hook] an adopter's own hook text; left out, this
 *   checkout's `.husky/pre-commit`
 * @returns {string}
 */
function cutGateFragment(anchor, hook = HOOK) {
	const lines = hook.split("\n");
	const body = lines.findIndex(
		(l) => l.includes(anchor) && !l.trimStart().startsWith("#"),
	);
	if (body === -1)
		throw new Error(`no ${anchor} gate found in .husky/pre-commit`);
	const start = lines
		.slice(0, body + 1)
		.findLastIndex((l) => GATE_HEAD.test(l));
	const end = lines.findIndex((l, i) => i > start && l === "fi");
	const strays = lines.slice(body + 1, end).some((l) => GATE_HEAD.test(l));
	if (start < 0 || (end !== -1 && (end < body || strays)))
		throw new Error(`${anchor} in .husky/pre-commit sits outside any gate`);
	if (end === -1)
		throw new Error(`the ${anchor} gate in .husky/pre-commit is unclosed`);
	return lines.slice(start, end + 1).join("\n");
}

/**
 * @param {string} anchor
 * @param {string} [hook]
 * @returns {string}
 */
function gateHead(anchor, hook = HOOK) {
	const head = /^[\s\S]*?\bthen[ \t]*(?:#[^\n]*)?\n/.exec(
		cutGateFragment(anchor, hook),
	);
	if (!head)
		throw new Error(
			`the ${anchor} gate in .husky/pre-commit has no \`then\` closing its head`,
		);
	return head[0];
}

/**
 * @param {string} anchor
 * @param {string} [hook]
 * @returns {string}
 */
function armingPattern(anchor, hook = HOOK) {
	const re = /\barmed '([^']*)'/;
	const m = re.exec(gateHead(anchor, hook));
	if (!m)
		throw new Error(
			`the ${anchor} gate in .husky/pre-commit passes \`armed\` no single-quoted pattern`,
		);
	return requiredGroup(m, 1, re);
}

const LIB = fs.readFileSync(
	path.join(ROOT, "scripts", "lib", "precommit-gate.sh"),
	"utf8",
);

/**
 * A gate as a RUNNABLE script: the shared library, then the `if armed … fi`
 * block (mantahostels#1793).
 *
 * The hook sources the library by path, which a case cannot: the fragment runs
 * with a throwaway repo as its cwd, where scripts/lib does not exist. Inlining
 * the real bytes runs the real functions, and a fragment WITHOUT them aborts on
 * an undefined command — which under `sh -e` is indistinguishable from the gate
 * refusing, so every case asserting a refusal would pass for the wrong reason.
 *
 * cutGateFragment stays the pure cut, for a case reading the block's own text.
 * @param {string} anchor
 * @param {string} [hook] as `cutGateFragment`'s
 * @returns {string}
 */
function cutGateScript(anchor, hook = HOOK) {
	return `${LIB}\n\n${cutGateFragment(anchor, hook)}`;
}

/**
 * Registers an `afterEach` removing every directory pushed onto the array it
 * returns. Called once at a suite's top level, so one suite never removes
 * another's directories.
 *
 * `afterEach` defaults to vitest's global, set under `globals: true`; a suite
 * without globals passes the one it imports.
 * @param {(fn: () => void) => void} [afterEach]
 * @returns {string[]}
 */
function registerTempCleanup(
	afterEach = /** @type {any} */ (globalThis).afterEach,
) {
	if (typeof afterEach !== "function")
		throw new Error(
			"registerTempCleanup needs vitest's afterEach: pass it, or enable `globals`",
		);
	/** @type {string[]} */
	const temps = [];
	afterEach(() => {
		for (const t of temps.splice(0))
			fs.rmSync(t, { recursive: true, force: true });
	});
	return temps;
}

/**
 * @typedef {object} TempRepo
 * @property {string} root
 * @property {(...args: string[]) => Buffer} git
 */

/**
 * @param {string} fragment
 * @returns {string[]}
 */
function scriptsInvokedBy(fragment) {
	const stripped = fragment
		.split("\n")
		.filter((l) => !l.trimStart().startsWith("#"))
		.join("\n");
	const re = new RegExp(
		String.raw`\b(?:node|bash|sh)${NODE_OPTIONS_PATTERN}\s+(?:"\$\{WFC_PLUGIN_ROOT:-\.\}"\/)?(scripts\/[\w./-]+)`,
		"g",
	);
	const found = new Set(
		[...stripped.matchAll(re)].map((m) => requiredGroup(m, 1, re)),
	);
	return [...found].sort();
}

/**
 * Asserts that the gate anchored on `anchor` invokes exactly `supplied` —
 * set equality, not subset. The failure names the gate, each script the
 * fixture is missing and each it supplies that the gate never invokes
 * (mantahostels#2071).
 *
 * Reads `cutGateScript`, not `cutGateFragment`: a fixture RUNS the fragment
 * with `LIB` inlined ahead of it, so a script
 * `precommit-gate.sh` itself came to call would otherwise be invisible here
 * while still executing in every fixture.
 * @param {string} anchor
 * @param {string[]} supplied
 * @param {string} [hook] as `cutGateFragment`'s
 * @returns {void}
 */
function expectFixtureSupplies(anchor, supplied, hook = HOOK) {
	const invoked = scriptsInvokedBy(cutGateScript(anchor, hook));
	const want = [...supplied].sort();
	const notSupplied = invoked.filter((s) => !want.includes(s));
	const notInvoked = want.filter((s) => !invoked.includes(s));
	if (notSupplied.length > 0 || notInvoked.length > 0) {
		throw new Error(
			`the ${anchor} gate invokes [${invoked.join(", ")}], but the fixture supplies [${want.join(", ")}]` +
				(notSupplied.length > 0
					? ` — missing from the fixture: ${notSupplied.join(", ")}`
					: "") +
				(notInvoked.length > 0
					? ` — supplied but never invoked: ${notInvoked.join(", ")}`
					: ""),
		);
	}
}

/**
 * An empty throwaway repo under `prefix`, registered in `temps` for cleanup,
 * plus a `git` bound to it.
 *
 * Throwaway repos throughout — the running checkout's index must never be
 * staged into by a test (mantahostels#63).
 * @param {string} prefix
 * @param {string[]} temps accumulator: the repo's root is pushed here for cleanup
 * @returns {TempRepo}
 */
function buildTempRepo(prefix, temps) {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	temps.push(root);
	const git = gitIn(root);
	git("init", "-q", ".");
	git("config", "user.email", "t@t");
	git("config", "user.name", "t");
	return { root, git };
}

/**
 * @param {string} cwd
 * @returns {(...args: string[]) => Buffer}
 */
function gitIn(cwd) {
	return (...args) =>
		/** @type {Buffer} */ (
			execGit(args, { cwd, env: withoutGitRedirects(process.env) })
		);
}

/**
 * @param {string} root
 * @param {Record<string, string>} files
 * @returns {void}
 */
function writeFiles(root, files) {
	for (const [rel, body] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), body);
	}
}

/**
 * @param {string} prefix
 * @param {string[]} temps
 * @param {Record<string, string>} committed
 * @param {Record<string, string>} staged
 * @returns {TempRepo}
 */
function stagedRepo(prefix, temps, committed, staged) {
	const repo = buildTempRepo(prefix, temps);
	/** @param {Record<string, string>} files */
	const put = (files) => {
		const paths = Object.keys(files);
		if (paths.length === 0) return;
		writeFiles(repo.root, files);
		repo.git("add", "--", ...paths);
	};
	put({ "seed.txt": "seed\n", ...committed });
	repo.git("commit", "-qm", "seed");
	put(staged);
	return repo;
}

/**
 * @param {TempRepo} repo
 * @param {string[]} temps
 * @returns {string}
 */
function linkedWorktree(repo, temps) {
	const parent = fs.mkdtempSync(path.join(os.tmpdir(), "linked-wt-"));
	temps.push(parent);
	const root = path.join(parent, "wt");
	repo.git("worktree", "add", "-q", "--detach", root, "HEAD");
	return root;
}

/**
 * @param {string} root
 * @returns {string}
 */
function gateTmpdir(root) {
	const gitDir = String(
		execGit(["rev-parse", "--absolute-git-dir"], {
			cwd: root,
			encoding: "utf8",
		}),
	).trim();
	const dir = path.join(gitDir, "wfc-tmp");
	fs.mkdirSync(dir, { recursive: true });
	return dir;
}

module.exports = {
	gitIn,
	armingPattern,
	cutGateFragment,
	cutGateScript,
	expectFixtureSupplies,
	gateHead,
	gateTmpdir,
	linkedWorktree,
	buildTempRepo,
	registerTempCleanup,
	stagedRepo,
	writeFiles,
};
