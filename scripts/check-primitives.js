#!/usr/bin/env node

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { worktreeRoot } = require("./lib/host-root.js");
const { coreRoot, scriptPath } = require("./lib/script-path.js");
const { isCoreRoot } = require("./lib/core-hooks.js");
const { caught } = require("./lib/caught.js");
const { readText } = require("./lib/file-read.js");
const { ghJson } = require("./lib/gh.js");
const { asObject, objectsOrThrow } = require("./lib/json-shape.mts");
const { findTrackingIssue } = require("./lib/tracking-issue.js");
const { pool } = require("./lib/pool.js");
const {
	STANDARDS_DOCS: DOCS,
	countPrimitives,
	countTestRun,
	planTestRun,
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
/** @typedef {{ command: string | null, canary: string | null }} TestCommand */
const { runCheck } = require("./lib/check");

// guess, workflow-core#4311
const COUNT_WIDTH = 4;
// guess, workflow-core#6008
const TEST_TIMEOUT_MS = 600_000;

/** @param {string} root */
const buildChildEnv = (root) => ({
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
			env: buildChildEnv(root),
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
 * @param {string} file
 * @param {string} root
 * @param {TestCommand} test
 * @returns {Promise<Count>}
 */
function countTestBreaches(file, root, { command, canary }) {
	// workflow-core#6031
	const { proofState } = require("./lib/verdict-probe.js");
	const { relativeUnder } = require("./lib/is-under.mts");
	const plan = planTestRun({
		command,
		rel: relativeUnder(root, file),
		proof: proofState({ root, command, canary }),
	});
	if ("unknown" in plan) return Promise.resolve(plan);
	const { line } = plan;
	return new Promise((resolve) => {
		const child = spawn("sh", ["-c", line], {
			cwd: root,
			env: buildChildEnv(root),
			stdio: "ignore",
			timeout: TEST_TIMEOUT_MS,
		});
		child.on("error", (e) =>
			resolve({ unknown: `\`${line}\` did not run (${e.message})` }),
		);
		child.on("close", (status) => resolve(countTestRun(line, status)));
	});
}

/**
 * @param {Check[]} checks
 * @param {Record<Side, string>} roots
 * @param {string} root
 * @param {() => TestCommand} readTest
 * @returns {Promise<Count[]>}
 */
async function countAll(checks, roots, root, readTest) {
	/** @param {Check} c */
	const at = (c) => path.join(roots[c.side], c.rel);
	/** @type {[Check, Count][]} */
	const pairs = await pool(
		checks.filter((c) => c.kind === "program"),
		COUNT_WIDTH,
		async (c) => [c, await countBreaches(at(c), root)],
	);
	// workflow-core#1517
	for (const c of checks.filter((t) => t.kind === "test"))
		pairs.push([c, await countTestBreaches(at(c), root, readTest())]);
	const byCheck = new Map(pairs);
	return checks.map((c) => /** @type {Count} */ (byCheck.get(c)));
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
		const comments = objectsOrThrow(
			asObject(
				ghJson(["issue", "view", String(closed.number), "--json", "comments"], {
					cwd: root,
				}),
			)?.comments,
			`#${closed.number}'s comments`,
		).map((c) => ({ body: String(c.body ?? "") }));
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
		/** @type {TestCommand | null} */
		let test = null;
		// workflow-core#6031
		const readTest = () => {
			if (test) return test;
			const { readConfig } = require("./lib/workflow-core-config.js");
			try {
				const cfg = readConfig({ root, quiet: true });
				test = { command: cfg.commands.test, canary: cfg.testCanary };
			} catch (e) {
				return ctx.broken(
					`the config will not read (${caught(e).message}) — repair .claude/workflow-core.json; nothing was judged`,
				);
			}
			return test;
		};
		const result = judgePrimitives({
			declaresTest: () => readTest().command !== null,
			read: (side) => {
				const at = path.join(roots[side], DOCS[side]);
				const got = readText(at);
				if (got.state === "unreadable")
					return ctx.broken(
						`${at} could not be read (${got.message}) — nothing was judged`,
					);
				return got.state === "read" ? got.data : null;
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
			countBreaches: (checks) => countAll(checks, roots, root, readTest),
			readNewHeresies: () => readNewHeresies(root),
		}).then(outcome);
	},
};

const main = () => runCheck(SPEC);

module.exports = { main, SPEC };
if (require.main === module) main();
