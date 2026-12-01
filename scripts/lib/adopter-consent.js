const fs = require("node:fs");
const path = require("node:path");
const { writeFileAtomic } = require("./atomic-write.js");
const { configDir: runningConfigDir } = require("./config-dir.js");
const store = require("./arbiter-store.js");
const { canHoldState } = require("./can-hold-state.js");
const { orFallback } = require("./caught.js");
const { compareVersions, parseTag } = require("./compare-versions.js");
const { hostRoot } = require("./host-root.js");
const { isUnder } = require("./is-under.mts");
const { asObject } = require("./json-shape.mts");

let baseMemo = { key: "", value: "" };

/** @param {string} [configDir] */
function base(configDir) {
	if (configDir) return path.join(configDir, "adopter-upgrade", "consent");
	let dirsKey = "";
	let scanFailed = false;
	try {
		dirsKey = store.configDirs().join("\n");
	} catch {
		scanFailed = true;
	}
	if (!scanFailed && baseMemo.key === dirsKey) return baseMemo.value;
	let value;
	try {
		const dirs = store
			.configDirs()
			.map((cfg) => path.join(cfg, "adopter-upgrade", "consent"))
			.sort();
		const first = dirs[0];
		if (first === undefined) throw new Error("configDirs() named no directory");
		value = dirs.find(canHoldState) || first;
	} catch {
		value = path.join(runningConfigDir(), "adopter-upgrade", "consent");
	}
	baseMemo = { key: dirsKey, value };
	return value;
}

/**
 * @param {string} dir
 * @returns {string}
 */
const owningCheckout = (dir) => hostRoot(path.resolve(dir), { env: {} });

/** @param {string} s */
const slug = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, "-");

/** @param {string} repo @param {string} tag */
const keyOf = (repo, tag) => `${repo}@${tag}`;

/** @param {string} repo @param {string} tag @param {string | undefined} configDir */
const declineFile = (repo, tag, configDir) =>
	path.join(base(configDir), `${slug(keyOf(repo, tag))}.decline.json`);

/** @param {string} repo @param {string} tag @param {string | undefined} configDir */
const pendingFile = (repo, tag, configDir) =>
	path.join(base(configDir), `${slug(keyOf(repo, tag))}.pending.json`);

/**
 * @param {string} file
 * @param {object} obj
 */
function atomicWriteJSON(file, obj) {
	try {
		writeFileAtomic(file, `${JSON.stringify(obj)}\n`, { mkdir: true });
		return true;
	} catch {
		return false;
	}
}

/** @param {string} file */
function readJSON(file) {
	let text;
	try {
		text = fs.readFileSync(file, "utf8");
	} catch {
		return null;
	}
	try {
		return asObject(JSON.parse(text));
	} catch {
		return null;
	}
}

/**
 * @param {string} repo
 * @param {string} tag
 * @param {{configDir?: string}} [opts]
 * @returns {boolean}
 */
function decline(repo, tag, { configDir } = {}) {
	return atomicWriteJSON(declineFile(repo, tag, configDir), {
		repo,
		tag,
		declinedAt: new Date().toISOString(),
	});
}

/**
 * @param {string} repo
 * @param {string} tag
 * @param {{configDir?: string}} [opts]
 */
function isDeclined(repo, tag, { configDir } = {}) {
	return readJSON(declineFile(repo, tag, configDir)) !== null;
}

/**
 * @param {string} repo
 * @param {string} tag
 * @param {{configDir?: string}} [opts]
 * @returns {boolean}
 */
function setPendingConsent(repo, tag, { configDir } = {}) {
	return atomicWriteJSON(pendingFile(repo, tag, configDir), {
		repo,
		tag,
		acceptedAt: new Date().toISOString(),
	});
}

/**
 * @param {string} repo
 * @param {string} tag
 * @param {{configDir?: string}} [opts]
 * @returns {{repo: string, tag: string, acceptedAt: string}|null}
 */
function readPendingConsent(repo, tag, { configDir } = {}) {
	const record = readJSON(pendingFile(repo, tag, configDir));
	if (
		!record ||
		typeof record.repo !== "string" ||
		typeof record.tag !== "string" ||
		typeof record.acceptedAt !== "string"
	)
		return null;
	return { repo: record.repo, tag: record.tag, acceptedAt: record.acceptedAt };
}

/**
 * @param {Record<string, unknown> | null} record
 * @param {string} root
 * @param {string} tag
 * @returns {boolean}
 */
function isDischarged(record, root, tag) {
	const repo = record?.repo;
	const heldTag = record?.tag;
	if (typeof repo !== "string" || typeof heldTag !== "string") return false;
	const owned =
		repo === root ||
		(fs.existsSync(repo)
			? owningCheckout(repo) === root
			: isUnder(repo, [root]));
	if (!owned) return false;
	if (heldTag === tag) return true;
	const landed = parseTag(tag);
	const held = parseTag(heldTag);
	return landed !== null && held !== null && compareVersions(held, landed) < 0;
}

/**
 * @param {string} root
 * @param {string} tag
 * @param {{configDir?: string}} [opts]
 * @returns {number}
 */
function clearDischargedConsents(root, tag, { configDir } = {}) {
	const dir = base(configDir);
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch {
		return 0;
	}
	let cleared = 0;
	for (const name of names) {
		if (!name.endsWith(".pending.json")) continue;
		const file = path.join(dir, name);
		if (!isDischarged(readJSON(file), root, tag)) continue;
		const removed = orFallback(() => {
			fs.unlinkSync(file);
			return true;
		}, false);
		if (removed) cleared++;
	}
	return cleared;
}

module.exports = {
	base,
	owningCheckout,
	decline,
	isDeclined,
	setPendingConsent,
	readPendingConsent,
	clearDischargedConsents,
};
