#!/usr/bin/env node
const { issuesIn } = require("./dispatch-ledger.js");
const { gh, parseErrLine } = require("./gh.js");
const { asObject } = require("./json-shape.mts");
const { writeFd } = require("./write-fd.js");

const DESIGN_PLUGIN = "impeccable@impeccable";
const DESIGN_PASS_LABEL = "design-pass";

const designSettings = () => ({ enabledPlugins: { [DESIGN_PLUGIN]: true } });

/**
 * @param {string | undefined} settings
 * @returns {string}
 */
function withDesignPlugin(settings) {
	const base =
		settings === undefined ? {} : (asObject(JSON.parse(settings)) ?? {});
	const plugins = asObject(base.enabledPlugins) ?? {};
	return JSON.stringify({
		...base,
		enabledPlugins: { ...plugins, [DESIGN_PLUGIN]: true },
	});
}

/** @param {number} n */
function readLabels(n) {
	const view = asObject(
		JSON.parse(gh(["issue", "view", String(n), "--json", "labels"])),
	);
	const labels = Array.isArray(view?.labels) ? view.labels : [];
	return labels
		.map((l) => asObject(l)?.name)
		.filter((x) => typeof x === "string");
}

/**
 * @param {string} prompt
 * @returns {{design: boolean, unread: {n: number, why: string}[]}}
 */
function readDesignPass(prompt) {
	/** @type {{n: number, why: string}[]} */
	const unread = [];
	for (const n of issuesIn(prompt)) {
		try {
			if (readLabels(n).includes(DESIGN_PASS_LABEL))
				return { design: true, unread };
		} catch (e) {
			unread.push({ n, why: parseErrLine(e) || String(e) });
		}
	}
	return { design: false, unread };
}

const USAGE =
	"usage: node design-pass.js plugin | settings -- <prompt>\n" +
	"  settings prints the --settings value that starts a design-pass ticket's session with impeccable on, or nothing\n";

/** @param {string[]} argv */
function main(argv) {
	const [cmd, sep, prompt] = argv;
	if (cmd === "plugin" && argv.length === 1) {
		writeFd(1, `${DESIGN_PLUGIN}\n`);
		return 0;
	}
	if (cmd !== "settings" || sep !== "--" || prompt === undefined) {
		writeFd(2, USAGE);
		return 2;
	}
	const { design, unread } = readDesignPass(prompt);
	for (const { n, why } of unread)
		writeFd(
			2,
			`note: #${n}'s labels could not be read (${why}), so a ${DESIGN_PASS_LABEL} label on it would not start impeccable.\n`,
		);
	if (design) writeFd(1, `${JSON.stringify(designSettings())}\n`);
	return 0;
}

module.exports = {
	DESIGN_PLUGIN,
	DESIGN_PASS_LABEL,
	designSettings,
	withDesignPlugin,
	readDesignPass,
};

if (require.main === module) process.exitCode = main(process.argv.slice(2));
