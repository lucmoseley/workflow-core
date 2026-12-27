const fs = require("node:fs");
const path = require("node:path");
const { orFallback } = require("./caught.js");
const { compareVersions, parseTag } = require("./compare-versions.js");
const { configDir: defaultConfigDir } = require("./config-dir.js");
const { dataOrNull, readJson } = require("./file-read.js");
const { gitAnswer, gitOrNull, HOOK_GIT_TIMEOUT_MS } = require("./git.js");
const { asObject, isOptionalString } = require("./json-shape.mts");

/**
 * @typedef {{source?: string, ref?: string, url?: string, path?: string}} MarketplaceSource
 * @typedef {{enabledPlugins?: Record<string, boolean>,
 *   extraKnownMarketplaces?: Record<string, {source?: MarketplaceSource}>}} AdopterSettings
 * @typedef {Record<string, {source?: MarketplaceSource, installLocation?: string}>} KnownMarketplaces
 * @typedef {{plugins?: Record<string, {projectPath?: string, installPath?: string,
 *   version?: string, gitCommitSha?: string}[]>}} InstalledPlugins
 * @typedef {{name?: string, version?: string}} PluginManifest
 */

/**
 * @param {string} root
 * @returns {boolean}
 */
const shipsPlugin = (root) =>
	fs.existsSync(path.join(root, ".claude-plugin", "plugin.json"));

/**
 * @param {string} root
 * @returns {boolean}
 */
function isCoreHost(root) {
	const manifest = /** @type {PluginManifest|null} */ (
		dataOrNull(readJson(path.join(root, ".claude-plugin", "plugin.json")))
	);
	return manifest?.name === "workflow-core";
}

/** @param {string} [configDir] */
function resolveConfigDir(configDir) {
	return configDir ?? defaultConfigDir();
}

/** @param {string|null|undefined} ref @returns {boolean} */
function isTagRef(ref) {
	return typeof ref === "string" && parseTag(ref) !== null;
}

/**
 * @param {string|null|undefined} a
 * @param {string|null|undefined} b
 * @returns {boolean}
 */
function sameRelease(a, b) {
	if (typeof a !== "string" || typeof b !== "string") return false;
	return a.replace(/^v/, "") === b.replace(/^v/, "");
}

/**
 * @param {unknown} v
 * @returns {v is MarketplaceSource}
 */
function isMarketplaceSource(v) {
	const o = asObject(v);
	return (
		o !== null &&
		["source", "ref", "url", "path"].every((k) => isOptionalString(o[k]))
	);
}

/**
 * @param {unknown} settings
 * @param {string|null} pluginName
 * @returns {{marketplace: string|null, ref: string|null, source: MarketplaceSource|null}}
 */
function findPin(settings, pluginName) {
	const read = asObject(settings);
	const enabled = asObject(read?.enabledPlugins) ?? {};
	const known = asObject(read?.extraKnownMarketplaces) ?? {};
	for (const key of Object.keys(enabled)) {
		const [name, marketplace] = key.split("@");
		if (
			name === pluginName &&
			marketplace &&
			Object.hasOwn(known, marketplace)
		) {
			const listed = asObject(known[marketplace])?.source;
			const source = isMarketplaceSource(listed) ? listed : {};
			return { marketplace, ref: source.ref ?? null, source };
		}
	}
	return { marketplace: null, ref: null, source: null };
}

/**
 * @param {string} pluginsDir
 * @param {string|null} marketplace
 * @returns {{dir: string|null, sourceType: "directory"|"git"|"unknown"}}
 */
function resolveMarketplace(pluginsDir, marketplace) {
	if (!marketplace) return { dir: null, sourceType: "unknown" };
	const fallback = path.join(pluginsDir, "marketplaces", marketplace);
	const doc = /** @type {KnownMarketplaces|null} */ (
		dataOrNull(readJson(path.join(pluginsDir, "known_marketplaces.json")))
	);
	const entry = doc?.[marketplace];
	const src = entry?.source;
	if (src?.source === "directory")
		return {
			dir: entry?.installLocation || src.path || fallback,
			sourceType: "directory",
		};
	return { dir: entry?.installLocation || fallback, sourceType: "git" };
}

/**
 * @param {string|null} dir
 * @returns {{ref: string, kind: "tag"|"branch"}|null}
 */
function readGitRef(dir) {
	if (!dir || !fs.existsSync(path.join(dir, ".git"))) return null;
	const run = (/** @type {string[]} */ args) =>
		gitOrNull(args, {
			cwd: dir,
			// guess, workflow-core#243
			timeout: 10_000,
		})?.trim() ?? null;
	const tag = run(["describe", "--tags", "--exact-match"]);
	if (tag) return { ref: tag, kind: "tag" };
	const branch = run(["rev-parse", "--abbrev-ref", "HEAD"]);
	return branch ? { ref: branch, kind: "branch" } : null;
}

/**
 * @param {string} pluginsDir
 * @param {string|null} pluginName
 * @param {string|null} marketplace
 */
function installRows(pluginsDir, pluginName, marketplace) {
	if (!pluginName || !marketplace) return [];
	const doc = /** @type {InstalledPlugins|null} */ (
		dataOrNull(readJson(path.join(pluginsDir, "installed_plugins.json")))
	);
	const entries = doc?.plugins?.[`${pluginName}@${marketplace}`];
	return Array.isArray(entries) ? entries : [];
}

/**
 * @param {string} pluginsDir
 * @param {string|null} pluginName
 * @param {string|null} marketplace
 * @param {string} root
 * @returns {{installPath: string, version: string|null, gitCommitSha: string|null}|null}
 */
function findInstallRecord(pluginsDir, pluginName, marketplace, root) {
	const row = installRows(pluginsDir, pluginName, marketplace)
		.filter((e) => e?.projectPath === root)
		.at(-1);
	if (!row?.installPath) return null;
	return {
		installPath: row.installPath,
		version: row.version ?? null,
		gitCommitSha: row.gitCommitSha ?? null,
	};
}

/**
 * workflow-core#5826
 * @param {string} pluginsDir
 * @param {string|null} pluginName
 * @param {string|null} marketplace
 * @param {string} version
 * @returns {string|null}
 */
function releaseSha(pluginsDir, pluginName, marketplace, version) {
	const shas = new Set(
		installRows(pluginsDir, pluginName, marketplace)
			.filter((e) => sameRelease(e?.version, version))
			.flatMap((e) => (e?.gitCommitSha ? [e.gitCommitSha] : [])),
	);
	const [only] = shas;
	return shas.size === 1 && only ? only : null;
}

/**
 * @param {string|null} installPath
 * @returns {{version: string}|null}
 */
function readRunningPlugin(installPath) {
	if (!installPath) return null;
	const doc = /** @type {PluginManifest|null} */ (
		dataOrNull(
			readJson(path.join(installPath, ".claude-plugin", "plugin.json")),
		)
	);
	return typeof doc?.version === "string" ? { version: doc.version } : null;
}

const SETTINGS_REL = ".claude/settings.json";
const PIN_REF_KEY = '"ref"';

/**
 * @param {string} root
 * @param {string|null} pluginName
 * @returns {{
 *   marketplace: string|null,
 *   pinRefKind: "tag"|"unfixed"|null,
 *   directorySourced: boolean,
 *   pin: {marketplace: string, ref: string, url: string|null}|null,
 * }}
 */
function readPin(root, pluginName) {
	const {
		marketplace,
		ref: pinRef,
		source: pinSource,
	} = findPin(dataOrNull(readJson(path.join(root, SETTINGS_REL))), pluginName);
	const directorySourced = pinSource?.source === "directory";
	/** @type {"tag" | "unfixed" | null} */
	let pinRefKind = null;
	if (pinRef !== null) pinRefKind = isTagRef(pinRef) ? "tag" : "unfixed";
	const pin =
		marketplace && pinRef && !directorySourced && pinRefKind === "tag"
			? {
					marketplace,
					ref: pinRef,
					url: typeof pinSource?.url === "string" ? pinSource.url : null,
				}
			: null;
	return { marketplace, pinRefKind, directorySourced, pin };
}

/**
 * @param {string} sha
 * @param {string|null} pluginName
 * @param {{cwd: string, timeout: number}} opts
 * @returns {{timedOut: true} | {timedOut: false, ref: string|null|undefined}}
 */
function pinRefAt(sha, pluginName, opts) {
	const { out, timedOut } = gitAnswer(["show", `${sha}:${SETTINGS_REL}`], opts);
	if (timedOut) return { timedOut };
	if (out === null) return { timedOut, ref: undefined };
	const settings = orFallback(
		() => /** @type {unknown} */ (JSON.parse(out)),
		undefined,
	);
	return {
		timedOut,
		ref: settings === undefined ? undefined : findPin(settings, pluginName).ref,
	};
}

/**
 * @param {string} root
 * @param {string|null} pluginName
 * @param {string} currentRef
 * @returns {string|null}
 */
function readRollbackTargetRef(root, pluginName, currentRef) {
	const opts = { cwd: root, timeout: HOOK_GIT_TIMEOUT_MS };
	const log = gitOrNull(
		["log", "-z", "--format=%H", `-G${PIN_REF_KEY}`, "--", SETTINGS_REL],
		opts,
	);
	const current = parseTag(currentRef);
	let reachedCurrent = false;
	for (const sha of log?.split("\0").filter(Boolean) ?? []) {
		const read = pinRefAt(sha, pluginName, opts);
		if (read.timedOut) return null;
		if (read.ref === undefined) continue;
		if (read.ref === currentRef) {
			reachedCurrent = true;
			continue;
		}
		if (!reachedCurrent || read.ref === null) return null;
		const previous = parseTag(read.ref);
		return previous && current && compareVersions(previous, current) < 0
			? read.ref
			: null;
	}
	return null;
}

/**
 * @param {{root: string, pluginRoot: string, configDir?: string}} at
 * @returns {{
 *   pin: {marketplace: string, ref: string, url: string|null}|null,
 *   pinRefKind: "tag"|"unfixed"|null,
 *   directorySourced: boolean,
 *   supply: {dir: string|null, sourceType: "directory"|"git"|"unknown", ref: string|null, refKind: "tag"|"branch"|null},
 *   installRecord: {installPath: string, version: string|null, gitCommitSha: string|null}|null,
 *   runningPlugin: {version: string}|null,
 *   loadedVersion: string|null,
 *   installAtPin: boolean,
 *   gaps: {supplyBehindPin: boolean, installBehindSupply: boolean},
 *   materialisedNotLive: boolean,
 *   contention: string|null,
 * }}
 */
function readPluginState({ root, pluginRoot, configDir }) {
	const cfg = resolveConfigDir(configDir);
	const pluginsDir = path.join(cfg, "plugins");

	const plugin = /** @type {PluginManifest|null} */ (
		dataOrNull(readJson(path.join(pluginRoot, ".claude-plugin", "plugin.json")))
	);
	const pluginName = plugin?.name ?? null;
	const loadedVersion =
		typeof plugin?.version === "string" ? plugin.version : null;

	const { marketplace, pinRefKind, directorySourced, pin } = readPin(
		root,
		pluginName,
	);

	const marketplaceInfo = resolveMarketplace(pluginsDir, marketplace);
	const head =
		marketplaceInfo.sourceType === "git"
			? readGitRef(marketplaceInfo.dir)
			: null;
	const supplyRef = head?.ref ?? null;

	const installRecord = findInstallRecord(
		pluginsDir,
		pluginName,
		marketplace,
		root,
	);
	const runningPlugin = readRunningPlugin(installRecord?.installPath ?? null);

	const installAtPin = !!(
		pin &&
		runningPlugin &&
		sameRelease(runningPlugin.version, pin.ref)
	);

	const supplyBehindPin =
		pin && !installAtPin
			? marketplaceInfo.sourceType !== "git" || !sameRelease(supplyRef, pin.ref)
			: false;

	const installBehindSupply = !!(pin && runningPlugin && !installAtPin);

	const materialisedNotLive = !!(
		pin &&
		!supplyBehindPin &&
		!installBehindSupply &&
		loadedVersion &&
		runningPlugin &&
		!sameRelease(loadedVersion, runningPlugin.version)
	);

	const contention =
		pin &&
		!installAtPin &&
		head?.kind === "tag" &&
		!sameRelease(head.ref, pin.ref)
			? head.ref
			: null;

	return {
		pin,
		pinRefKind,
		directorySourced,
		supply: {
			dir: marketplaceInfo.dir,
			sourceType: marketplaceInfo.sourceType,
			ref: supplyRef,
			refKind: head?.kind ?? null,
		},
		installRecord,
		runningPlugin,
		loadedVersion,
		installAtPin,
		gaps: { supplyBehindPin, installBehindSupply },
		materialisedNotLive,
		contention,
	};
}

/**
 * @param {string|undefined} configDir
 * @param {string} marketplace
 * @param {string} pluginName
 * @param {string} version
 */
function installPathFor(configDir, marketplace, pluginName, version) {
	return path.join(
		resolveConfigDir(configDir),
		"plugins",
		"cache",
		marketplace,
		pluginName,
		version.replace(/^v/, ""),
	);
}

module.exports = {
	readPluginState,
	isCoreHost,
	shipsPlugin,
	findPin,
	readPin,
	readRollbackTargetRef,
	resolveMarketplace,
	findInstallRecord,
	releaseSha,
	readRunningPlugin,
	resolveConfigDir,
	isTagRef,
	sameRelease,
	installPathFor,
};
