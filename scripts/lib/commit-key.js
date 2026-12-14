#!/usr/bin/env node

const crypto = require("node:crypto");
const fs = require("node:fs");
const { writeFileAtomic } = require("./atomic-write.js");
const path = require("node:path");
const { writeFd } = require("./write-fd.js");
const { EMPTY_TREE, execGit } = require("./git.js");
const { byCodeUnit } = require("./by-code-unit.js");
const { orFallback } = require("./caught.js");
const { readText } = require("./file-read.js");
const { coreRoot } = require("./script-path.js");

/**
 * @param {{env?: NodeJS.ProcessEnv}} opts
 * @param {string[]} args
 */
const git = (opts, ...args) =>
	execGit(args, {
		env: opts.env ?? process.env,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});

/** @param {string} gate */
const isGate = (gate) => /^[a-z]+$/.test(gate);

/** @param {string} gate */
function checkGate(gate) {
	if (!isGate(gate))
		throw new Error(`gate name '${gate}' is not lowercase letters alone`);
	return gate;
}

/** @param {string} gate */
const stampVariable = (gate) => `WFC_${checkGate(gate).toUpperCase()}_STAMP`;

/**
 * @param {string} gate
 * @param {string} gitDir
 * @param {string} run
 */
const stampFile = (gate, gitDir, run) =>
	path.join(gitDir, `${run}.${checkGate(gate)}-stamp`);

/**
 * @param {string} file
 * @param {string} key
 */
const writeStamp = (file, key) => writeFileAtomic(file, `${key}\n`);

/**
 * @param {{env?: NodeJS.ProcessEnv}} opts
 * @returns {string}
 */
const readHeadTree = (opts) =>
	orFallback(
		() => git(opts, "rev-parse", "--verify", "-q", "HEAD^{tree}").trim(),
		EMPTY_TREE,
	);

/**
 * @param {string} gate
 * @param {{env?: NodeJS.ProcessEnv}} [opts]
 * @returns {string}
 */
function commitKey(gate, opts = {}) {
	checkGate(gate);
	const base = readHeadTree(opts);
	const fields = git(
		opts,
		"diff-index",
		"--cached",
		"--no-renames",
		"-z",
		base,
	).split("\0");
	const entries = [];
	for (let i = 0; ; i += 2) {
		const meta = fields[i];
		const file = fields[i + 1];
		if (meta === undefined || file === undefined) break;
		const [, newMode, , newBlob] = meta.split(" ");
		entries.push(`${newMode} ${newBlob}\t${file}`);
	}
	entries.sort();
	return crypto
		.createHash("sha256")
		.update([gate, ...entries].join("\0"))
		.digest("hex");
}

const GATES = "gates";

const HOOK_CODE = ["scripts", ".husky"];

const NOT_CODE = new Set(["node_modules", "__pycache__", ".pytest_cache"]);

/**
 * @param {string} core
 * @returns {string}
 */
function hookCodeIdentity(core) {
	const hash = crypto.createHash("sha256");
	/** @param {string} rel */
	const walk = (rel) => {
		const entries = fs
			.readdirSync(path.join(core, rel), { withFileTypes: true })
			.sort((a, b) => byCodeUnit(a.name, b.name));
		for (const e of entries) {
			if (NOT_CODE.has(e.name)) continue;
			const child = `${rel}/${e.name}`;
			if (e.isDirectory()) walk(child);
			else if (e.isFile()) {
				const body = fs.readFileSync(path.join(core, child));
				hash.update(`${child}\0${body.length}\0`).update(body);
			}
		}
	};
	for (const dir of HOOK_CODE)
		if (fs.existsSync(path.join(core, dir))) walk(dir);
	return hash.digest("hex");
}

/**
 * @param {{env?: NodeJS.ProcessEnv, core?: string}} [opts]
 * @returns {string}
 */
function gatesKey(opts = {}) {
	const mergeHead = git(
		opts,
		"rev-parse",
		"--path-format=absolute",
		"--git-path",
		"MERGE_HEAD",
	).trim();
	if (fs.existsSync(mergeHead))
		throw new Error("a merge is in progress, and its readings judge refs too");
	const index = git(opts, "write-tree").trim();
	const head = readHeadTree(opts);
	const code = hookCodeIdentity(opts.core ?? coreRoot(opts.env));
	return crypto
		.createHash("sha256")
		.update([GATES, index, head, code].join("\0"))
		.digest("hex");
}

/** @param {string} gitDir */
const gatesStampAt = (gitDir) => stampFile(GATES, gitDir, "wfc");

/**
 * @param {{env?: NodeJS.ProcessEnv}} [opts]
 * @returns {string}
 */
const gatesStampFile = (opts = {}) =>
	gatesStampAt(git(opts, "rev-parse", "--absolute-git-dir").trim());

/**
 * @param {string} file
 * @param {string} key
 * @param {string[]} ids
 */
const writeGatesStamp = (file, key, ids) =>
	writeFileAtomic(file, [key, ...ids].map((l) => `${l}\n`).join(""));

/**
 * @param {string} file
 * @param {() => string | null} keyNow
 * @returns {Set<string>|null}
 */
function readGatesStamp(file, keyNow) {
	const got = readText(file);
	if (got.state !== "read") return null;
	const [recorded, ...ids] = got.data.split("\n").filter(Boolean);
	const now = keyNow();
	return now !== null && recorded === now ? new Set(ids) : null;
}

/**
 * @param {string} gate
 * @param {string} stampPath
 * @returns {string|null}
 */
function standDownRefusal(gate, stampPath) {
	if (!stampPath) return "no stamp named";
	const unreadable =
		"stamp unreadable or outside this checkout's git directory";
	let recorded;
	try {
		const gitDir = git({}, "rev-parse", "--absolute-git-dir").trim();
		const real = fs.realpathSync(stampPath);
		if (path.dirname(real) !== fs.realpathSync(gitDir)) return unreadable;
		recorded = fs.readFileSync(real, "utf8").trim();
	} catch {
		return unreadable;
	}
	let key;
	try {
		key = commitKey(gate);
	} catch {
		return "the key could not be computed";
	}
	return recorded === key ? null : "changes that do not match";
}

if (require.main === module) {
	const [verb, gate = "", stamp] = process.argv.slice(2);
	if (verb === "key" && isGate(gate)) {
		writeFd(1, `${commitKey(gate)}\n`);
	} else if (verb === "stand-down" && isGate(gate)) {
		const why = standDownRefusal(gate, stamp ?? "");
		if (why !== null) {
			writeFd(1, `${why}\n`);
			process.exit(1);
		}
	} else {
		writeFd(
			2,
			"usage: node commit-key.js key <gate> | stand-down <gate> <stamp>\n",
		);
		process.exit(2);
	}
}

module.exports = {
	commitKey,
	gatesKey,
	gatesStampAt,
	gatesStampFile,
	readGatesStamp,
	stampFile,
	stampVariable,
	writeGatesStamp,
	writeStamp,
};
