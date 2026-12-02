const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { readRunReach, readVisit } = require("./code-edges.js");
const { isScript } = require("./file-reach.js");
const { isUnder } = require("./is-under.mts");

const MANIFEST = "scripts/lib/helper-surface.json";

/**
 * @param {string} manifest
 * @returns {Map<string, string>}
 */
function readSurfaceRoots(manifest) {
	const surface = asObject(JSON.parse(fs.readFileSync(manifest, "utf8")));
	if (!surface) throw new Error(`${manifest} is not a JSON object`);
	const roots = new Map();
	for (const rel of Object.keys(asObject(surface.entryPoints) ?? {}))
		roots.set(rel, "entry point");
	for (const rel of Object.keys(asObject(surface.commands) ?? {}))
		roots.set(rel, "command");
	return roots;
}

/**
 * @param {string} root
 * @param {string} out
 * @returns {string[]}
 */
function surfaceClosureFaults(root, out) {
	const manifest = path.join(root, MANIFEST);
	if (!fs.existsSync(manifest)) return [];
	const roots = readSurfaceRoots(manifest);
	const runReach = readRunReach(out);
	/** @type {Set<string>} */
	const faults = new Set();
	for (const [start, kind] of roots) {
		let reach;
		try {
			reach = runReach(start, (file, msg) =>
				faults.add(`helper surface: ${file} ${msg}`),
			);
		} catch (err) {
			faults.add(
				`helper surface: ${start} goes unjudged — ${caught(err).message}`,
			);
			continue;
		}
		for (const { file, from } of reach.outside)
			faults.add(
				`helper surface: ${file}, reached from ${from}, lies outside the render`,
			);
		for (const { file, from } of reach.missing)
			faults.add(
				from === null
					? `helper surface: ${kind} ${file} is missing from the render`
					: `helper surface: ${file}, reached from ${from}, is missing from the render`,
			);
	}
	return [...faults];
}

/**
 * @param {string} out
 * @param {readonly string[]} copied
 * @returns {string[]}
 */
function unshippedReachFaults(out, copied) {
	/** @type {string[]} */
	const faults = [];
	for (const rel of listScripts(out))
		for (const file of readVisit(out, rel, null).missing)
			if (!isUnder(file, copied))
				faults.push(
					`${rel} reaches ${file}, which the plugin never ships, so it breaks once installed`,
				);
	return faults;
}

/**
 * @param {string} out
 * @returns {string[]}
 */
function listScripts(out) {
	/** @type {string[]} */
	const found = [];
	const walk = (/** @type {string} */ rel) => {
		for (const entry of fs.readdirSync(path.join(out, rel), {
			withFileTypes: true,
		})) {
			const child = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(child);
			else if (isScript(path.join(out, child))) found.push(child);
		}
	};
	walk("");
	return found;
}

module.exports = { surfaceClosureFaults, unshippedReachFaults };
