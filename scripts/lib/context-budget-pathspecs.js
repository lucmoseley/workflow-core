const path = require("node:path");
const { caught } = require("./caught.js");
const { brokenError, envInputs } = require("./check");
const { listTree, readObjectBatch } = require("./git-objects");
const { requiredGroup } = require("./regex-group.mts");
const { JS_TEST_FILE, isJsPath } = require("./test-kind.mts");
const { CONFIG_PATH } = require("./workflow-core-config");
const { getPoolFiles } = require("./always-loaded-pool");
const { SELF_PLUGIN_HOOKS, readOwnHooks } = require("./core-hooks.js");
const { AFTER_EVENTS } = require("./hook-events.js");
const { gitTopLevel } = require("./host-root.js");
const { TRACKER_TEXT } = require("./load-text-module.js");
const { MANIFEST_REL, parseManifest } = require("./guard-cores.js");
const {
	CAP_SOURCE,
	WIRED_SCRIPT_RE,
	EVENT,
	registrationsOn,
	readSourcedClosures,
} = require("./rule-emission");

/** @typedef {import("./check").Ctx} Ctx */
/** @typedef {import("./core-hooks.js").Hooks} Hooks */

const SETTINGS_FILE = ".claude/settings.json";

const PLUGIN_COST_TABLE = ".claude/plugin-context-cost.json";

const TRACKER_TEXT_FILE =
	process.env.WFC_TRACKER_TEXT_FILE ||
	path.join(__dirname, "tracker-inject-text.js");

const CAPPED_PATHSPECS = [
	".claude/skills",
	".claude/commands",
	".claude/agents",
	SETTINGS_FILE,
	CONFIG_PATH,
	SELF_PLUGIN_HOOKS,
	TRACKER_TEXT,
	"docs/agents",
];

const VENDORED_SOURCE = ".agents/skills";

const MEASURED_ONLY = [VENDORED_SOURCE, PLUGIN_COST_TABLE];

const { LEDGER_PATH } = require("./pool-admission.js");

const SHED_REGISTERS = {
	pool: "docs/research/always-loaded-shed-candidates.md",
	injection: "docs/research/injected-tracker-docs-shed-candidates.md",
};

/**
 * @param {string} root
 * @param {string} rev
 * @returns {string[]}
 */
function readRuleSourcePathspecs(root, rev) {
	const specs = new Set([CAP_SOURCE]);
	/** @type {RegExpMatchArray[]} */
	const matches = [];
	/** @type {{ hooks: Hooks }} */
	let settings;
	/** @type {import("./guard-cores.js").Manifest | undefined} */
	let manifest;
	try {
		settings = { hooks: readOwnHooks(root, { rev }) ?? {} };
		manifest = readManifestAtRev(rev);
	} catch (e) {
		throw brokenError(
			`cannot read the hooks ${rev} registers or its ${MANIFEST_REL}, so its guard scripts cannot be materialised: ${caught(e).message}`,
			{ cause: e },
		);
	}
	if (manifest) specs.add(MANIFEST_REL);
	for (const event of [EVENT, ...AFTER_EVENTS])
		for (const { commandLine } of registrationsOn(settings, event, manifest))
			matches.push(...commandLine.matchAll(WIRED_SCRIPT_RE));
	const guards = [
		...new Set(matches.map((m) => requiredGroup(m, 1, WIRED_SCRIPT_RE))),
	];
	for (const rel of guards) specs.add(rel);
	for (const libs of readSourcedClosures(guards, sourceReader(root, rev)))
		for (const lib of libs.keys()) specs.add(lib);
	return [...specs];
}

/**
 * @param {string} rev
 * @returns {import("./guard-cores.js").Manifest | undefined}
 */
function readManifestAtRev(rev) {
	const [rows] = readBlobsAt(rev, [MANIFEST_REL]);
	return rows ? parseManifest(JSON.parse(rows)) : undefined;
}

/**
 * @param {string} rev
 * @param {string[]} rels
 * @returns {(string | null)[]}
 */
const readBlobsAt = (rev, rels) =>
	readObjectBatch(
		rels.map((rel) => `${rev}:${rel}`),
		`${rev}'s guard sources`,
	).map((r) => (r === null ? null : r.body.toString("utf8")));

/** @type {Map<string, string>} */
const textBySha = new Map();

const isLibSource = (/** @type {string} */ rel) =>
	rel.startsWith("scripts/lib/") && isJsPath(rel) && !JS_TEST_FILE.test(rel);

/**
 * @param {string} root
 * @param {string} rev
 * @returns {(rels: string[]) => (string | null)[]}
 */
function sourceReader(root, rev) {
	const shaAt = new Map(
		listTree(rev, [], { cwd: root }).map((e) => [e.path, e.sha]),
	);
	/** @param {string[]} rels */
	const read = (rels) => {
		const wanted = rels.flatMap((rel) => shaAt.get(rel) ?? []);
		const unread = [...new Set(wanted)].filter((sha) => !textBySha.has(sha));
		const blobs = readObjectBatch(unread, `${rev}'s guard sources`);
		for (const [i, sha] of unread.entries()) {
			const blob = blobs[i];
			if (!blob)
				throw brokenError(`${rev} lists ${sha}, which git cannot read`);
			textBySha.set(sha, blob.body.toString("utf8"));
		}
	};
	read([...shaAt.keys()].filter(isLibSource));
	return (rels) => {
		read(rels);
		return rels.map((rel) => textBySha.get(shaAt.get(rel) ?? "") ?? null);
	};
}

/**
 * @param {Ctx} _ctx
 * @param {string} rev
 * @returns {string[]}
 */
const materialisePathspecs = (_ctx, rev) => {
	const root = gitTopLevel(process.cwd());
	return [
		...getPoolFiles({ root, rev }),
		...CAPPED_PATHSPECS,
		...MEASURED_ONLY,
		LEDGER_PATH,
		...Object.values(SHED_REGISTERS),
		...readRuleSourcePathspecs(root, rev),
	];
};

const KEYED_ENV = [
	"WFC_MODULES",
	"WFC_OUTPUT_STYLE",
	"WFC_ALWAYS_LOADED",
	"WFC_GIT",
	"GITHUB_ACTIONS",
];

const UNKEYED_ENV = [
	"WFC_CAP_FILE",
	"WFC_RULES_DIR",
	"WFC_RULES_FALLBACK_DIR",
	"WFC_TRACKER_TEXT_FILE",
];

// workflow-core#6237
const OWN_TREE_MARKERS = [
	"scripts/lib/tree-listing.js",
	"scripts/lib/tree-listing.mts",
];

// workflow-core#6226
/**
 * @param {Ctx} ctx
 * @param {string} rev
 * @returns {Record<string, unknown> | undefined}
 */
function baselineInputs(ctx, rev) {
	if (listTree(rev, OWN_TREE_MARKERS, { recursive: false }).length === 0)
		return;
	return envInputs(ctx, { unkeyed: UNKEYED_ENV, keyed: KEYED_ENV });
}

module.exports = {
	SETTINGS_FILE,
	PLUGIN_COST_TABLE,
	SHED_REGISTERS,
	TRACKER_TEXT,
	TRACKER_TEXT_FILE,
	baselineInputs,
	materialisePathspecs,
};
