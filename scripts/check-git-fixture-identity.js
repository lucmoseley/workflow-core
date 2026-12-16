#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { readTrackedScripts } = require("./lib/tracked-scripts.js");
const { isJsTestFile } = require("./lib/test-kind.mts");

const { runCheck, errMessage } = require("./lib/check.js");
const { exemptHint, exemptMarker } = require("./lib/exempt-markers.js");
const { escapeRe, requiredGroup } = require("./lib/regex-group.mts");

const EXEMPT = exemptMarker("git-identity");

const QUOTE = `["'\`]`;
const REPO_VAR = "[A-Za-z_$][\\w.]*";

const INLINE_CONFIGS = `(?:${QUOTE}-c${QUOTE}\\s*,\\s*${QUOTE}[^"'\`]*${QUOTE}\\s*,\\s*)*`;
const VERBS = "init|commit|clone";
const WRAPPER_CALL = new RegExp(
	`\\bgit\\w*\\(\\s*(?:(${REPO_VAR})\\s*,\\s*)?\\[?\\s*` +
		INLINE_CONFIGS +
		`(${QUOTE})(${VERBS})\\2(?=\\s*[,)\\]])([^)\\]]*)`,
	"g",
);
const EXEC_ARRAY_CALL = new RegExp(
	`\\b(?:execFileSync|execFile|spawnSync|spawn)\\(\\s*${QUOTE}git${QUOTE}\\s*,\\s*\\[\\s*` +
		INLINE_CONFIGS +
		`(?:${QUOTE}-C${QUOTE}\\s*,\\s*(${REPO_VAR})\\s*,\\s*)?` +
		INLINE_CONFIGS +
		`(${QUOTE})(${VERBS})\\2([^\\]]*)`,
	"g",
);
const CWD_VAR = new RegExp(`\\bcwd:\\s*(${REPO_VAR})`);
const PATH_ARG_VAR = new RegExp(`,\\s*(${REPO_VAR})\\s*(?:,\\s*)?$`);
const CLONE_VERB = new RegExp(`${QUOTE}clone${QUOTE}`);

function statements(/** @type {string} */ text) {
	return text.replace(/\s+/g, " ").split(";");
}

function* callSites(/** @type {string} */ text) {
	for (const stmt of statements(text)) yield* statementCallSites(stmt);
}

function* madeAndCommitted(
	/** @type {string} */ stmt,
	/** @type {string} */ verb,
	/** @type {string} */ runKey,
	/** @type {string} */ tail,
) {
	if (verb !== "clone") yield { key: runKey, verb, stmt };
	if (verb === "commit") return;
	const target = tail.match(PATH_ARG_VAR)?.[1];
	if (target) yield { key: target, verb, stmt };
}

function* statementCallSites(/** @type {string} */ stmt) {
	for (const m of stmt.matchAll(WRAPPER_CALL)) {
		const verb = requiredGroup(m, 3, WRAPPER_CALL);
		const tail = requiredGroup(m, 4, WRAPPER_CALL);
		yield* madeAndCommitted(stmt, verb, m[1] ?? "__default__", tail);
	}
	for (const m of stmt.matchAll(EXEC_ARRAY_CALL)) {
		const verb = requiredGroup(m, 3, EXEC_ARRAY_CALL);
		const tail = requiredGroup(m, 4, EXEC_ARRAY_CALL);
		const runKey = m[1] ?? stmt.match(CWD_VAR)?.[1] ?? "__default__";
		yield* madeAndCommitted(stmt, verb, runKey, tail);
	}
}

function configArgs(/** @type {string} */ stmt) {
	const clone = stmt.match(CLONE_VERB);
	return clone?.index === undefined ? stmt : stmt.slice(clone.index);
}

function hasKeyedTokenEvidence(
	/** @type {string} */ text,
	/** @type {string} */ key,
	/** @type {RegExp} */ token,
) {
	if (key === "__default__") return token.test(text);
	const re = new RegExp(`\\b${escapeRe(key)}\\b`);
	return statements(text).some(
		(stmt) => re.test(stmt) && token.test(configArgs(stmt)),
	);
}

const EMAIL_TOKEN = /user\.email/;
const NAME_TOKEN = /user\.name/;

function hasSetIdentityCall(
	/** @type {string} */ text,
	/** @type {string} */ key,
) {
	const arg = key === "__default__" ? REPO_VAR : escapeRe(key);
	return new RegExp(`\\bsetIdentity\\(\\s*${arg}\\s*\\)`).test(text);
}

function hasKeyedIdentityEvidence(
	/** @type {string} */ text,
	/** @type {string} */ key,
) {
	return (
		hasSetIdentityCall(text, key) ||
		(hasKeyedTokenEvidence(text, key, EMAIL_TOKEN) &&
			hasKeyedTokenEvidence(text, key, NAME_TOKEN))
	);
}

const ENV_IDENTITY = [
	/\bGIT_AUTHOR_NAME\b/,
	/\bGIT_AUTHOR_EMAIL\b/,
	/\bGIT_COMMITTER_NAME\b/,
	/\bGIT_COMMITTER_EMAIL\b/,
];

function carriesIdentity(/** @type {string} */ stmt) {
	return (
		(EMAIL_TOKEN.test(stmt) && NAME_TOKEN.test(stmt)) ||
		ENV_IDENTITY.every((re) => re.test(stmt))
	);
}

const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const DEFINITION = /\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g;

const OPEN = "([{";
const CLOSE = ")]}";

function definitionBody(/** @type {string} */ text, /** @type {number} */ at) {
	let depth = 0;
	for (let i = at; i < text.length; i++) {
		const c = text[i];
		if (OPEN.includes(c)) depth++;
		else if (CLOSE.includes(c)) depth--;
		else if (c === ";" && depth <= 0) return text.slice(at, i);
	}
	return text.slice(at);
}

function identityCarriers(/** @type {string} */ text) {
	const defs = /** @type {Map<string, string[]>} */ (new Map());
	for (const m of text.matchAll(DEFINITION)) {
		const name = requiredGroup(m, 1, DEFINITION);
		const body = definitionBody(text, m.index);
		defs.set(name, [...(defs.get(name) ?? []), body]);
	}
	const memo = /** @type {Map<string, boolean>} */ (new Map());
	/** @returns {boolean} */
	function carries(/** @type {string} */ name) {
		const known = memo.get(name);
		if (known !== undefined) return known;
		memo.set(name, false);
		const own = defs.get(name);
		const result = !!own && own.every((stmt) => identified(stmt, name));
		memo.set(name, result);
		return result;
	}
	/** @returns {boolean} */
	function identified(
		/** @type {string} */ stmt,
		/** @type {string} */ self = "",
	) {
		return (
			carriesIdentity(stmt) ||
			[...stmt.matchAll(IDENTIFIER)].some(
				([id]) => id !== self && defs.has(id) && carries(id),
			)
		);
	}
	return identified;
}

function pairedRepos(/** @type {string} */ text) {
	const made = new Set();
	const commits = /** @type {Map<string, string[]>} */ (new Map());
	for (const { key, verb, stmt } of callSites(text)) {
		if (verb === "commit")
			commits.set(key, [...(commits.get(key) ?? []), stmt]);
		else made.add(key);
	}
	const identified = identityCarriers(text);
	const clean = /** @type {string[]} */ ([]);
	const bare = /** @type {string[]} */ ([]);
	for (const key of made) {
		const into = commits.get(key);
		if (!into) continue;
		const ok =
			hasKeyedIdentityEvidence(text, key) ||
			into.every((stmt) => identified(stmt));
		(ok ? clean : bare).push(key);
	}
	return { clean: clean.sort(), bare: bare.sort() };
}

/** @type {import("./lib/check").CheckSpec} */
const SPEC = {
	name: "git-fixture-identity",
	usage:
		"node check-git-fixture-identity.js [--json] [--warn] [--root <dir>] [--against <rev>]",
	valueFlags: ["--root"],
	against: { profile: "git-fixture-identity", materialise: "tree" },
	run(/** @type {any} */ ctx) {
		const { root, files } = readTrackedScripts(ctx, isJsTestFile);
		const checked = /** @type {string[]} */ ([]);
		const exempt = /** @type {string[]} */ ([]);

		for (const rel of files) {
			let source = "";
			try {
				source = fs.readFileSync(path.join(root, rel), "utf8");
			} catch (e) {
				return ctx.broken(
					`could not read the tracked file ${rel}: ${errMessage(e)}.`,
				);
			}
			const { clean, bare } = pairedRepos(source);
			if (clean.length === 0 && bare.length === 0) continue;
			checked.push(rel);
			if (bare.length === 0) continue;
			if (EXEMPT.test(source)) {
				exempt.push(rel);
				continue;
			}
			const findings = bare;

			ctx.fail(
				"GIT-FIXTURE-IDENTITY",
				`${rel} inits or clones a raw git repo and commits in it (${findings.join(", ")}) with no identity set for it, so it fails on a runner with no global user.email/user.name (mantahostels#2310's shape, mantahostels#2355).`,
				{ file: rel, repos: findings },
			);
			ctx.say(
				`${rel} inits or clones, then commits in, ${findings.join(", ")} with no identity.`,
			);
			ctx.say(
				"  A developer machine carries a global git identity and never sees this fail; a runner with none fails every commit into that repo.",
			);
			ctx.say(
				'  Fix: after the `git(<repo>, "init", ...)` or `git(<dir>, "clone", ..., <repo>)`, call `setIdentity(<repo>)` from scripts/lib/git-fixture.ts, as its identityRepoTemplate does.',
			);
			ctx.say(
				`  Genuinely need no identity? Record why on an issue and put ${exemptHint("git-identity")} in a comment naming it; this check drops the file.`,
			);
		}

		const data = {
			rawFixtureTests: checked.length,
			exempt: exempt.length,
			scanned: files.length,
		};
		const tail =
			exempt.length > 0
				? `${exempt.length} exempt, the rest carrying an identity.`
				: "all carrying an identity.";
		return {
			okLine: `${checked.length} of ${files.length} scripts/ test files raw-init or clone a git repo and commit in it — ${tail}`,
			noun: "identity-less git fixture",
			data,
		};
	},
};

module.exports = { SPEC };
if (require.main === module) runCheck(SPEC);
