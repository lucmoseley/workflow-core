const fs = require("node:fs");
const path = require("node:path");
const { caught } = require("./caught.js");
const { asObject } = require("./json-shape.mts");
const { frontmatterValue } = require("./frontmatter.mts");

const CORE_STYLE = "Core voice";

const BUILT_IN_STYLES = [
	"default",
	"Concise",
	"Proactive",
	"Explanatory",
	"Learning",
];

/**
 * @param {string} dir
 * @returns {string[]}
 */
function readStylesIn(dir) {
	let names;
	try {
		names = fs.readdirSync(dir);
	} catch (err) {
		if (caught(err).code === "ENOENT") return [];
		throw err;
	}
	return names
		.filter((n) => n.endsWith(".md"))
		.map((n) => {
			const text = fs.readFileSync(path.join(dir, n), "utf8");
			return frontmatterValue(text, "name") || n.slice(0, -3);
		});
}

/**
 * @param {string} plugin
 * @param {string} style
 */
const namespaced = (plugin, style) => `${plugin}:${style}`;

/**
 * @param {string} name
 * @returns {string|null}
 */
const pluginOf = (name) => {
	const at = name.indexOf(":");
	return at < 0 ? null : name.slice(0, at);
};

/**
 * @param {string} pluginRoot
 * @returns {{plugin: string, styles: string[]}}
 */
function readPluginStyles(pluginRoot) {
	const file = path.join(pluginRoot, ".claude-plugin", "plugin.json");
	const plugin = asObject(JSON.parse(fs.readFileSync(file, "utf8")))?.name;
	if (typeof plugin !== "string") throw new Error(`${file} names no plugin`);
	return {
		plugin,
		styles: readStylesIn(path.join(pluginRoot, ".claude", "output-styles")).map(
			(s) => namespaced(plugin, s),
		),
	};
}

module.exports = {
	CORE_STYLE,
	BUILT_IN_STYLES,
	readStylesIn,
	namespaced,
	pluginOf,
	readPluginStyles,
};
