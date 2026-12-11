#!/usr/bin/env node
const { parseOrCode } = require("./lib/cli-args.js");
const { spawnGitSync, GIT_TIMEOUT_MS } = require("./lib/git.js");
const { worktreeRoot } = require("./lib/host-root.js");
const {
	describe,
	entriesNamed,
	isInert,
	loadRegister,
	match,
	parseRulings,
	watermarkLine,
} = require("./lib/rulings.js");
const { readTouches } = require("./lib/rulings-touches.js");
const { scriptPath } = require("./lib/script-path.js");
const { writeFd } = require("./lib/write-fd.js");

const USAGE = `usage: node ${scriptPath("rulings-review.js")} <start point> [<tree>]`;

/**
 * @param {string} root
 * @param {string} base
 * @returns {string}
 */
function readMessages(root, base) {
	const r = spawnGitSync(["log", "--format=%B", `${base}..HEAD`], {
		cwd: root,
		encoding: "utf8",
		timeout: GIT_TIMEOUT_MS,
	});
	if (r.status !== 0)
		throw new Error(
			`git log ${base}..HEAD would not answer — ${(r.stderr ?? "").trim()}`,
		);
	return r.stdout;
}

/** @returns {number} */
function main() {
	const parsed = parseOrCode(process.argv.slice(2), {
		usage: USAGE,
		flags: {},
		min: 1,
		max: 2,
	});
	if (typeof parsed === "number") return parsed;
	const [base = "", tree = "HEAD"] = parsed.positionals;
	const root = worktreeRoot();
	const reg = loadRegister(root);
	if (isInert(reg)) {
		writeFd(
			1,
			"The rulings register holds no in-force entry, so the Spec axis has no ruling to check the diff against.\n",
		);
		return 0;
	}
	if (reg.faults.length > 0) {
		writeFd(
			2,
			`The rulings register is malformed, so no entry can be handed to review:\n${reg.faults.map((f) => `  ${f}`).join("\n")}\n`,
		);
		return 1;
	}
	const touched = readTouches(reg, root, { from: base, to: tree });
	const line = parseRulings(readMessages(root, base));
	const cited = line
		? [...line.honoured.map((h) => h.id), ...line.departed.map((d) => d.id)]
		: [];
	const m = match(reg, { cited, touches: touched, keys: [], body: "" });
	const entries = [...new Set([...m.required, ...entriesNamed(reg, cited)])];
	if (entries.length === 0) {
		writeFd(
			1,
			"No rulings-register entry governs the paths this diff touches, and no commit's Rulings: trailer names one.\n",
		);
		return 0;
	}
	const mark = watermarkLine(reg);
	writeFd(
		1,
		[
			"The rulings-register entries this diff's Rulings: trailer names or must name:",
			...entries.map(
				(e) =>
					`  ${describe(e)}${e.status === "in-force" ? "" : ` [${e.status}]`}`,
			),
			...(line?.departed ?? []).map(
				(d) => `  Departs from ${d.id} (${d.effect}): ${d.reason}`,
			),
			...(mark ? [mark] : []),
			"",
		].join("\n"),
	);
	return 0;
}

process.exitCode = main();
