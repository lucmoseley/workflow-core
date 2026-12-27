const { readImportedFiles } = require("./pool-imports.js");
const { entryAt } = require("./list-entry.mts");
const { readConfig } = require("./workflow-core-config.js");
const { cutAt } = require("./cut-at.js");
const { pooledSize } = require("./pooled-size.mts");
const { readObjectBatch } = require("./git-objects.js");

const DEFAULT_POOL_FILES = ["CLAUDE.md", "AGENTS.md"];

/** @type {Map<string, string[]>} */
const poolFiles = new Map();

/**
 * @param {import("./workflow-core-config.js").ConfigOpts} [at]
 * @returns {string[]}
 */
function getPoolFiles(at = {}) {
	const key = `${at.root ?? ""}\0${at.rev ?? ""}`;
	let files = poolFiles.get(key);
	if (!files) {
		files = readConfig(at).alwaysLoaded ?? DEFAULT_POOL_FILES;
		poolFiles.set(key, files);
	}
	return files;
}

/** @param {string} [root] @returns {string | null} */
const readDeclaredStyle = (root) =>
	readConfig(root === undefined ? {} : { root }).overrides.output_style || null;

/**
 * @param {string} root
 * @returns {Set<string>}
 */
function getDoubleLoadedFiles(root) {
	const style = readDeclaredStyle(root);
	if (!style) return new Set();
	const others = getPoolFiles({ root }).filter((f) => f !== style);
	const imported = readImportedFiles(root, others).some(
		(f) => f.path === style,
	);
	return new Set(imported ? [style] : []);
}

const TRIGGER_VERDICT_MARKER = "**Trigger:**";

// guess, workflow-core#5529
const TRIGGER_VERDICT_MIN_WORDS = 3;

/**
 * @param {string[]} revs
 * @returns {(number | null)[]}
 */
function readPoolBytesIn(revs) {
	const files = getPoolFiles();
	const style = readDeclaredStyle();
	const groups = revs.map((t) => ({
		commit: t ? `${t}^{commit}` : null,
		files: files.map((rel) => ({ rel, spec: `${t}:${rel}` })),
	}));
	const specs = groups.flatMap((g) => [
		...(g.commit === null ? [] : [g.commit]),
		...g.files.map((f) => f.spec),
	]);
	const objects = readObjectBatch(specs, "the pool's files");
	const bySpec = new Map(specs.map((spec, i) => [spec, objects[i] ?? null]));
	return groups.map((g) =>
		g.commit !== null && bySpec.get(g.commit) === null
			? null
			: g.files.reduce((sum, { rel, spec }) => {
					const body = bySpec.get(spec)?.body;
					return body
						? sum + pooledSize(rel, body.toString("utf8"), style).pooled
						: sum;
				}, 0),
	);
}

/**
 * @param {string[]} revs
 * @returns {number | null}
 */
function stagedPoolDelta(revs) {
	const [staged, ...bases] = readPoolBytesIn(["", ...revs]);
	if (staged === undefined || staged === null)
		throw new Error("readPoolBytesIn returned no size for the index");
	const committed = bases.filter((b) => b !== null);
	return committed.length === 0 ? null : staged - Math.max(...committed);
}

/**
 * @param {string[]} entry
 * @returns {string}
 */
const entryIssue = (entry) => {
	const head = entryAt(entry, 0, "shed-ledger entry line");
	return (head.match(/#\d+/) || ["(unnumbered)"])[0];
};

/**
 * @param {string[]} entry
 * @returns {string}
 */
const entryLabel = (entry) => {
	const head = entryAt(entry, 0, "shed-ledger entry line");
	return (head.match(/#\d+(?: [a-z]+(?=[\s,.*]|$))?/) || ["(unnumbered)"])[0];
};

/**
 * @param {string[][]} entries
 * @param {string[][][]} committedEntries
 * @returns {{ label: string, fault: string }[]}
 */
function triggerVerdictFaults(entries, committedEntries) {
	const newest = entries[0];
	if (newest === undefined)
		return [
			{
				label: "(no entry)",
				fault:
					"the ledger holds no entry at all, so this commit's pool bytes " +
					"name no shed and carry no trigger verdict",
			},
		];
	const label = entryLabel(newest);
	const known = new Set();
	for (const list of committedEntries)
		for (const entry of list) known.add(entryLabel(entry));
	if (known.has(label))
		return [
			{
				label,
				fault:
					"the ledger's newest entry is the one HEAD already held, so this " +
					"commit adds pool bytes and writes no tranche entry of its own",
			},
		];

	const text = newest.join("\n");
	const at = text.indexOf(TRIGGER_VERDICT_MARKER);
	if (at === -1)
		return [
			{
				label,
				fault: `the newest ledger entry carries no \`${TRIGGER_VERDICT_MARKER}\` verdict`,
			},
		];
	const [rest] = cutAt(text.slice(at + TRIGGER_VERDICT_MARKER.length), "\n");
	const n = rest.split(/\s+/).filter(Boolean).length;
	if (n < TRIGGER_VERDICT_MIN_WORDS)
		return [
			{
				label,
				fault:
					`its \`${TRIGGER_VERDICT_MARKER}\` verdict is ${n} word(s); ` +
					`${TRIGGER_VERDICT_MIN_WORDS} is the floor`,
			},
		];
	return [];
}

if (require.main === module) {
	process.stdout.write(`${getPoolFiles().join("\n")}\n`);
}

module.exports = {
	getPoolFiles,
	readDeclaredStyle,
	getDoubleLoadedFiles,
	TRIGGER_VERDICT_MARKER,
	TRIGGER_VERDICT_MIN_WORDS,
	entryIssue,
	entryLabel,
	stagedPoolDelta,
	triggerVerdictFaults,
};
