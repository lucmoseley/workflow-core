#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { worktreeRoot } = require("./lib/host-root.js");
const { scriptPath } = require("./lib/script-path.js");
const { flagValue, parseOrExit } = require("./lib/cli-args.js");
const {
	loadRouting,
	launchSpelling,
	RAISE,
	modelId,
	readDispatch,
	remapModel,
	routingPath,
	rowOf,
	settingsEffort,
} = require("./lib/model-table.js");
const { claimDataFile } = require("./lib/doc-map-generator");
const { caught } = require("./lib/caught.js");
const { capture } = require("./lib/check-sink.js");
const { writeFd } = require("./lib/write-fd.js");

const DEFAULT_GUIDE = "docs/effort-guide.md";
const BEGIN =
	"<!-- routing:begin — rendered from scripts/lib/model-routing.json by scripts/generate-effort-guide-routing.js; edit the file and re-run it, never this block -->";
const END = "<!-- routing:end -->";
const code = (/** @type {string} */ s) => `\`${s}\``;

/** @typedef {{label: string, cell: (burn: boolean) => string}} Job */

/**
 * @param {string} alias
 * @param {string} effort
 */
const buildCell = (alias, effort) => `${code(modelId(alias))}, ${effort}`;

/** @param {boolean} burn */
function buildSessionCell(burn) {
	const { session } = loadRouting();
	return buildCell(session, code(settingsEffort(burn, session)));
}

/**
 * @param {boolean} burn
 * @param {string} alias
 */
function buildAliasCell(burn, alias) {
	const { to, effort } = rowOf(burn, alias);
	if (effort === RAISE) return buildCell(to, "one level higher than asked");
	if (effort !== null) return buildCell(to, code(effort));
	const settled = settingsEffort(burn, to);
	return buildCell(to, `as asked${settled ? `, else ${code(settled)}` : ""}`);
}

/**
 * @param {boolean} burn
 * @param {string} type
 */
function buildTypeCell(burn, type) {
	const { model, effort } = readDispatch({ subagent_type: type }, burn);
	return buildCell(model, code(effort));
}

/** @param {boolean} burn */
function buildInheritingCell(burn) {
	const parent = launchSpelling(loadRouting().session);
	const moved = remapModel({}, burn, parent);
	if (!moved) return "its parent's";
	return buildCell(String(moved.input.model), code(String(moved.input.effort)));
}

/** @type {Record<string, string>} */
const ALIAS_WORK = {
	opus: "legal and regulatory research",
	sonnet: "the hook gate judge and every other direct call",
};

/** @returns {Job[]} */
function buildJobs() {
	const { models, modes } = loadRouting();
	return [
		{ label: "every session", cell: buildSessionCell },
		{
			label: "code review",
			cell: (burn) => buildTypeCell(burn, "code-reviewer"),
		},
		{ label: "a subagent naming no model", cell: buildInheritingCell },
		...Object.keys(modes.standard.classes).map((type) => ({
			label: `the ${code(type)} agent type`,
			cell: (/** @type {boolean} */ burn) => buildTypeCell(burn, type),
		})),
		...Object.keys(models).map((alias) => ({
			label: [ALIAS_WORK[alias], `every ${code(alias)} dispatch`]
				.filter(Boolean)
				.join(", "),
			cell: (/** @type {boolean} */ burn) => buildAliasCell(burn, alias),
		})),
	];
}

/** @returns {string} */
function renderBlock() {
	/** @type {Map<string, string[]>} */
	const rows = new Map();
	for (const { label, cell } of buildJobs()) {
		const cells = `${cell(false)} | ${cell(true)}`;
		rows.set(cells, [...(rows.get(cells) ?? []), label]);
	}
	return [
		BEGIN,
		"",
		"| Job | Burn off | Burn on |",
		"|---|---|---|",
		...[...rows].map(([cells, labels]) => {
			const job = labels.join(", ");
			return `| ${job[0]?.toUpperCase()}${job.slice(1)} | ${cells} |`;
		}),
		"",
		END,
	].join("\n");
}

/**
 * @param {string} text
 * @param {string} block
 * @returns {string | null}
 */
function renderGuide(text, block) {
	const start = text.indexOf("<!-- routing:begin");
	const end = text.indexOf(END, start);
	if (start < 0 || end < 0) return null;
	return text.slice(0, start) + block + text.slice(end + END.length);
}

/**
 * @param {string[]} argv
 * @returns {number}
 */
function main(argv) {
	const { flags } = parseOrExit(argv, {
		usage: `usage: node ${scriptPath("generate-effort-guide-routing.js")} [--check] [--guide <path>] [--no-claim]`,
		flags: {
			"--check": "boolean",
			"--guide": "value",
			"--no-claim": "boolean",
		},
	});
	const guide =
		flagValue(flags, "--guide") ?? path.join(worktreeRoot(), DEFAULT_GUIDE);
	return render(
		guide,
		{ check: flags["--check"] === true, claim: flags["--no-claim"] !== true },
		writeFd,
	);
}

/**
 * @param {string} guide
 * @param {{ check: boolean, claim: boolean }} opts
 * @param {import("./lib/write-fd.js").Write} write
 * @returns {number}
 */
function render(guide, { check, claim }, write) {
	let text;
	let block;
	try {
		text = fs.readFileSync(guide, "utf8");
		block = renderBlock();
	} catch (e) {
		write(2, `generate-effort-guide-routing: ${caught(e).message}\n`);
		return 2;
	}
	const rendered = renderGuide(text, block);
	if (rendered === null) {
		write(
			2,
			`${guide} carries no routing:begin / routing:end marker pair. Nothing was written.\n`,
		);
		return 2;
	}
	if (rendered === text) {
		write(1, `${guide}'s routing block already matches ${routingPath()}.\n`);
		return 0;
	}
	if (check) {
		write(
			2,
			`${guide}'s routing block does not match ${routingPath()}. Regenerate it:\n` +
				`  node ${scriptPath("generate-effort-guide-routing.js")}\n`,
		);
		return 1;
	}
	if (claim) claimDataFile(guide);
	try {
		fs.writeFileSync(guide, rendered);
	} catch (e) {
		write(2, `cannot write ${guide} — ${caught(e).message}\n`);
		return 2;
	}
	write(1, `rendered ${guide}'s routing block from ${routingPath()}.\n`);
	return 0;
}

/** @type {import("./lib/precommit-gates.js").Program} */
const PROGRAM = ({ cwd }) =>
	capture((write) =>
		render(path.join(cwd, DEFAULT_GUIDE), { check: true, claim: false }, write),
	);

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { main, PROGRAM };
