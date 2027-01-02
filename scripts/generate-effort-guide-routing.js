#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const { worktreeRoot } = require("./lib/host-root.js");
const { scriptPath } = require("./lib/script-path.js");
const { flagValue, parseOrExit } = require("./lib/cli-args.js");
const {
	buildSessionRow,
	loadRouting,
	launchSpelling,
	RAISE,
	modelId,
	readDispatch,
	readHarnessAudit,
	remapModel,
	routedModels,
	routingPath,
	rowOf,
	settingsEffort,
} = require("./lib/model-table.js");
const { claimDataFile } = require("./lib/doc-map-generator");
const { caught } = require("./lib/caught.js");
const { capture } = require("./lib/check-sink.js");
const { shellQuote } = require("./lib/sh-quote.mts");
const { writeFd } = require("./lib/write-fd.js");
const { COPY_DRAFT_LABEL } = require("./lib/launch-labels.mts");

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

/** @param {boolean} burn */
function buildLaunchedCell(burn) {
	const row = buildSessionRow(burn);
	return row ? buildCell(row.to, code(row.effort)) : buildSessionCell(burn);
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
		{
			label: `a launched \`/implement\` session, a ${code(COPY_DRAFT_LABEL)} ticket's excepted`,
			cell: buildLaunchedCell,
		},
		{ label: "every other session", cell: buildSessionCell },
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

/** @param {string[]} ids */
const listIds = (ids) => ids.map(code).join(", ");

/**
 * @param {string[]} routed
 * @param {import("./lib/model-table.js").HarnessAudit} audit
 * @returns {string}
 */
function buildAuditFiling(routed, { models, issue }) {
	const args = [
		"--title",
		`Audit the harness for code written for older models, now that work routes to ${routed.join(", ")}`,
		"--label",
		"takes:wayfinder",
		"--standalone",
		"a change of routed models starts it",
		"--origin",
		"audit",
		"--no-fault",
		"--body-file",
		"-",
	];
	return [
		`cat <<'BODY' | node ${scriptPath("file-issue.js")} ${args.map(shellQuote).join(" ")}`,
		"Keys: cost-and-models, guards, docs-and-instructions, adopters",
		"Paths: scripts/lib/model-routing.json, hooks/hooks.json, .claude/skills, .claude/settings.json",
		"",
		"## Question",
		"",
		`Which parts of this repo's harness were written round a weakness of an older model, now that work routes to ${listIds(routed)}? The last audit, #${issue}, covered ${listIds(models)}.`,
		"",
		"## Method",
		"",
		`Run \`/claude-api harness-audit\` by the method on #${issue}: the same brief, arms and scoring.`,
		"",
		"## Adopting repos",
		"",
		`For each adopting repo that \`node ${scriptPath("check-release-lag.js")}\` lists: do the hooks, skills, prompts and model callers it holds itself need an audit now that work routes to ${listIds(routed)}? Judge each by the test on the ticket that asked which adopting repos need an audit (workflow-core#8509). Where they do, file one in that repo's own tracker, to run by that ticket's method: plain agents, not the skill, and two blind judges on each finding.`,
		"BODY",
	].join("\n");
}

/** @returns {string} */
function buildAuditFault() {
	const audit = readHarnessAudit();
	if (!audit)
		return `${routingPath()} records no harness audit: \`harnessAudit\` must be {"models": [<full model ids>], "issue": <number>}. Restore it from git.\n`;
	const routed = routedModels();
	if (routed.join() === audit.models.join()) return "";
	return [
		`${routingPath()} routes work to ${listIds(routed)}, but the last harness audit, #${audit.issue}, covered ${listIds(audit.models)}. File the next audit:`,
		"",
		buildAuditFiling(routed, audit),
		"",
		"Where it lists similar open issues instead of filing: an audit already open for these models is the one to name below; under an open audit map, give `--parent <map>` in place of `--standalone`; otherwise add the `--distinct-from` it prints.",
		"",
		"Then set `harnessAudit` in that file, with the new ticket's number as `issue`:",
		`  "harnessAudit": { "models": ${JSON.stringify(routed)}, "issue": <number> }`,
		"",
	].join("\n");
}

/**
 * @param {string} guide
 * @param {import("./lib/write-fd.js").Write} write
 */
const reportMatch = (guide, write) =>
	write(1, `${guide}'s routing block already matches ${routingPath()}.\n`);

/**
 * @param {string} guide
 * @param {boolean} matches
 * @param {import("./lib/write-fd.js").Write} write
 * @returns {number}
 */
function reportCheck(guide, matches, write) {
	const auditFault = buildAuditFault();
	if (auditFault) write(2, auditFault);
	if (matches) reportMatch(guide, write);
	else
		write(
			2,
			`${guide}'s routing block does not match ${routingPath()}. Regenerate it:\n` +
				`  node ${scriptPath("generate-effort-guide-routing.js")}\n`,
		);
	return matches && !auditFault ? 0 : 1;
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
	if (check) return reportCheck(guide, rendered === text, write);
	if (rendered === text) {
		reportMatch(guide, write);
		return 0;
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
