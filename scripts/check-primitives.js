#!/usr/bin/env node

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { worktreeRoot } = require("./lib/host-root.js");
const { coreRoot, scriptPath } = require("./lib/script-path.js");
const { isCoreRoot } = require("./lib/core-hooks.js");
const { caught } = require("./lib/caught.js");
const { ghJson } = require("./lib/gh.js");
const { findTrackingIssue } = require("./lib/tracking-issue.js");
const { pool } = require("./lib/pool.js");
const { shellQuote } = require("./lib/sh-quote.js");
const { noVerdictWhy } = require("./lib/suite-output.js");
const { buildNoProofReason, proofState } = require("./lib/verdict-probe.js");
const { readConfig } = require("./lib/workflow-core-config.js");
const {
	STANDARDS_DOCS: DOCS,
	countPrimitives,
	judgePrimitives,
	parseBreaches,
	primitivesOutcome,
	buildFindingReports,
} = require("./lib/primitives-table.js");
const { SWEEP_TITLE, parseFiledHeresies } = require("./lib/heresy-sweep.js");

/** @typedef {import("./lib/check").Ctx} Ctx */
/** @typedef {import("./lib/primitives-table.js").Count} Count */
/** @typedef {import("./lib/primitives-table.js").Side} Side */
/** @typedef {import("./lib/primitives-table.js").Check} Check */
const { runCheck } = require("./lib/check");

// guess, #4311
const COUNT_WIDTH = 4;

/** @param {string} root */
const childEnv = (root) => ({
	...process.env,
	CLAUDE_PROJECT_DIR: root,
	GITHUB_ACTIONS: "",
});

/**
 * @param {string} script
 * @param {string} root
 * @returns {Promise<Count>}
 */
function countBreaches(script, root) {
	return new Promise((resolve) => {
		const child = spawn(process.execPath, [script, "--json", "--warn"], {
			cwd: root,
			env: childEnv(root),
			stdio: ["ignore", "pipe", "ignore"],
		});
		let out = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (d) => {
			out += d;
		});
		child.on("error", (e) =>
			resolve({ unknown: `it did not run (${e.message})` }),
		);
		child.on("close", (status) => resolve(parseBreaches(out, status)));
	});
}

/**
 * @param {string} root
 * @returns {{ command: string | null, canary: string | null }}
 */
function readTestCommand(root) {
	try {
		const cfg = readConfig({ root, quiet: true });
		return { command: cfg.commands.test, canary: cfg.testCanary };
	} catch {
		return { command: null, canary: null };
	}
}

/**
 * @param {string} file
 * @param {string} root
 * @param {{ command: string | null, canary: string | null }} test
 * @returns {Promise<Count>}
 */
function countTestBreaches(file, root, { command, canary }) {
	const rel = path.relative(root, file);
	if (command === null)
		return Promise.resolve({ unknown: "no `commands.test` is declared" });
	if (rel.startsWith("..") || path.isAbsolute(rel))
		return Promise.resolve({
			unknown: "it sits outside the host repo, where `commands.test` runs",
		});
	const proof = proofState({ root, command, canary });
	if (proof.state !== "fresh")
		return Promise.resolve({
			unknown: `\`commands.test\` gives no verdict yet: ${buildNoProofReason(proof)}`,
		});
	const line = `${command} ${shellQuote(rel)}`;
	return new Promise((resolve) => {
		const child = spawn("sh", ["-c", line], {
			cwd: root,
			env: childEnv(root),
			stdio: "ignore",
		});
		child.on("error", (e) =>
			resolve({ unknown: `\`${line}\` did not run (${e.message})` }),
		);
		child.on("close", (status) => {
			const why = noVerdictWhy(status);
			if (why !== null) resolve({ unknown: `\`${line}\` ${why}` });
			else if (status === 0) resolve({ count: 0 });
			else resolve({ unknown: `\`${line}\` went red (exit ${status})` });
		});
	});
}

/**
 * @param {Check[]} checks
 * @param {Record<Side, string>} roots
 * @param {string} root
 * @param {{ command: string | null, canary: string | null }} test
 * @returns {Promise<Count[]>}
 */
async function countAll(checks, roots, root, test) {
	/** @param {Check} c */
	const at = (c) => path.join(roots[c.side], c.rel);
	const programs = checks.filter((c) => c.kind === "program");
	const tests = checks.filter((c) => c.kind === "test");
	const programCounts = await pool(programs, COUNT_WIDTH, (c) =>
		countBreaches(at(c), root),
	);
	// #1517
	const testCounts = await pool(tests, 1, (c) =>
		countTestBreaches(at(c), root, test),
	);
	return checks.map(
		(c) =>
			(c.kind === "test"
				? testCounts[tests.indexOf(c)]
				: programCounts[programs.indexOf(c)]) ?? {
				unknown: "no count came back",
			},
	);
}

/**
 * @param {string} root
 * @returns {Count}
 */
function readNewHeresies(root) {
	try {
		const closed = findTrackingIssue({ title: SWEEP_TITLE }, "closed", {
			cwd: root,
		});
		if (!closed) return { unknown: `no *${SWEEP_TITLE}* issue has closed yet` };
		const { comments } = ghJson(
			["issue", "view", String(closed.number), "--json", "comments"],
			{ cwd: root },
		);
		return parseFiledHeresies(closed.number, comments);
	} catch (e) {
		const { message } = caught(e);
		return {
			unknown: `the tracker did not answer (${message.split("\n")[0]})`,
		};
	}
}

/** @type {import("./lib/check.js").CheckSpec} */
const SPEC = {
	name: "primitives",
	usage: `node ${scriptPath("check-primitives.js")} [--root <dir>] [--paths-only] [--json] [--warn]`,
	valueFlags: ["--root"],
	flags: ["--paths-only"],
	run(/** @type {Ctx} */ ctx) {
		const root = path.resolve(ctx.value("--root") ?? worktreeRoot());
		const plugin = coreRoot();
		/** @type {Record<Side, string>} */
		const roots = { base: plugin, local: root };
		const inAdopter = !isCoreRoot(root, { core: plugin });
		const test = readTestCommand(root);
		const result = judgePrimitives({
			declaresTest: test.command !== null,
			read: (side) => {
				const at = path.join(roots[side], DOCS[side]);
				try {
					return fs.readFileSync(at, "utf8");
				} catch (e) {
					if (caught(e).code === "ENOENT") return null;
					return ctx.broken(
						`${at} could not be read (${caught(e).message}) — nothing was judged`,
					);
				}
			},
			exists: (side, rel) => fs.existsSync(path.join(roots[side], rel)),
		});
		if (result.broken)
			return ctx.broken(
				`${result.broken} (${path.join(plugin, DOCS.base)}) — nothing was judged`,
			);
		for (const { message, file, gates } of buildFindingReports(
			result.findings,
			inAdopter,
		)) {
			ctx.say(`  ${message}`);
			if (gates) ctx.fail("PRIMITIVES", message, { file });
			else ctx.warn("PRIMITIVES", message, { file });
		}
		/** @param {string | null} countLine */
		const outcome = (countLine) => {
			const { okLine, extraLine } = primitivesOutcome({
				rows: result.rows.length,
				line: countLine,
				findings: ctx.findings.length,
			});
			if (extraLine) ctx.say(`  ${extraLine}`);
			return {
				okLine,
				noun: "primitives table fault(s)",
				count: ctx.findings.length,
				data: { rows: result.rows.length, countLine },
			};
		};
		if (ctx.has("--paths-only")) return outcome(null);
		return countPrimitives(result, {
			countBreaches: (checks) => countAll(checks, roots, root, test),
			readNewHeresies: () => readNewHeresies(root),
		}).then(outcome);
	},
};

const main = () => runCheck(SPEC);

module.exports = { main, SPEC };
if (require.main === module) main();
