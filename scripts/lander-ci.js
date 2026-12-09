#!/usr/bin/env node
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { parseOrCode } = require("./lib/cli-args.js");
const { readText } = require("./lib/file-read.js");
const { hostRoot } = require("./lib/host-root.js");
const {
	GROUP_STEP,
	RETRY_HANDOFF,
	RETRY_STEP,
} = require("./lib/lander-job-names.js");
const { readRunsAt } = require("./lib/local-tester.js");
const { requiredGroup } = require("./lib/regex-group.mts");
const { coreRoot, scriptPath } = require("./lib/script-path.js");
const {
	CLEARED,
	noVerdictWhy,
	parseFailingFiles,
	STILL_FAILING,
} = require("./lib/suite-output.js");
const { writeFd } = require("./lib/write-fd.js");

const SHARD = /^(\d+)\/(\d+)$/;

/** @typedef {import("./lib/local-tester.js").Run} Run */
/** @typedef {{run: Run, title: string, code: number | null, out: string}} Ran */

const pytestPath = () => path.join(coreRoot(), "scripts", "run-pytest.js");

/**
 * @param {import("node:stream").Readable} stream
 * @param {number} fd
 * @param {{out: string}} kept
 */
function tee(stream, fd, kept) {
	stream.setEncoding("utf8");
	stream.on("data", (/** @type {string} */ chunk) => {
		kept.out += chunk;
		writeFd(fd, chunk);
	});
}

/**
 * @param {Run} run
 * @param {string} root
 * @returns {Promise<Ran>}
 */
const runOne = (run, root) =>
	new Promise((resolve) => {
		const title = run.label ?? run.command;
		writeFd(1, `::group::${title}\n`);
		const child = spawn(
			"sh",
			["-c", `${run.command} "$@"`, "lander-ci", ...run.args],
			{
				cwd: root,
				stdio: ["inherit", "pipe", "pipe"],
				env: { ...process.env, ...run.env },
			},
		);
		const kept = { out: "" };
		tee(child.stdout, 1, kept);
		tee(child.stderr, 2, kept);
		let settled = false;
		/** @param {number | null} code */
		const settle = (code) => {
			if (settled) return;
			settled = true;
			writeFd(1, "::endgroup::\n");
			resolve({ run, title, code, out: kept.out });
		};
		child.on("error", (err) => {
			writeFd(2, `${title}: ${err.message}\n`);
			settle(null);
		});
		child.on("close", (code) => settle(code));
	});

/**
 * @param {Run[]} runs
 * @param {string} root
 * @returns {Promise<Ran[]>}
 */
async function runAll(runs, root) {
	/** @type {Ran[]} */
	const ran = [];
	for (const run of runs) ran.push(await runOne(run, root));
	return ran;
}

/**
 * @param {string} root
 * @returns {(f: string) => boolean}
 */
const inTree = (root) => (f) => fs.existsSync(path.join(root, f));

/**
 * @param {string} root
 * @param {string[]} files
 * @returns {Run[] | string}
 */
function planNamed(root, files) {
	const plan = readRunsAt(root, pytestPath(), files, () => null);
	return typeof plan === "string" ? plan : plan.flat();
}

/**
 * @param {string} root
 * @param {string[]} files
 * @returns {Run[] | string}
 */
function planRerun(root, files) {
	const runs = planNamed(root, files);
	if (typeof runs === "string") return runs;
	return runs.length > 0 ? runs : "no listed file is in the tree";
}

/**
 * @param {string} root
 * @param {"group" | "files"} command
 * @param {string[]} positionals
 * @returns {Run[] | string}
 */
function readRuns(root, command, positionals) {
	if (command === "files") return planNamed(root, positionals);
	const m = SHARD.exec(positionals[0] ?? "");
	const bad = `"${positionals[0]}" is no group k/n with 1 <= k <= n`;
	if (!m) return bad;
	const k = Number(requiredGroup(m, 1, SHARD));
	const n = Number(requiredGroup(m, 2, SHARD));
	if (k < 1 || k > n) return bad;
	const plan = readRunsAt(root, pytestPath(), [], () => null);
	if (typeof plan === "string") return plan;
	if (plan.length === 0) return [];
	if (plan.length !== n)
		return `the workflow runs ${n} group(s), but the config here plans ${plan.length} — the next workflow-core upgrade rewrites the workflow to match`;
	return plan.slice(k - 1, k).flat();
}

/**
 * @param {Ran[]} failed
 * @param {string} root
 * @returns {{files: string[]} | {why: string}}
 */
function readRetryable(failed, root) {
	/** @type {Set<string>} */
	const files = new Set();
	for (const r of failed) {
		const noVerdict = noVerdictWhy(r.code);
		if (noVerdict !== null) return { why: `${r.title} ${noVerdict}` };
		const named = parseFailingFiles(r.out).filter(inTree(root));
		if (named.length === 0)
			return { why: `${r.title} named no failing file in the tree` };
		for (const f of named) files.add(f);
	}
	const plan = planRerun(root, [...files]);
	if (typeof plan === "string")
		return { why: `the rerun cannot be planned: ${plan}` };
	return { files: [...files] };
}

/**
 * @param {string[]} files
 * @returns {string | null}
 */
function handOff(files) {
	const temp = process.env.RUNNER_TEMP;
	const output = process.env.GITHUB_OUTPUT;
	if (!temp || !output)
		return "RUNNER_TEMP or GITHUB_OUTPUT is unset, so the retry step cannot run";
	fs.writeFileSync(
		path.join(temp, RETRY_HANDOFF.list),
		`${files.join("\n")}\n`,
	);
	fs.appendFileSync(output, `${RETRY_HANDOFF.output}=true\n`);
	writeFd(
		1,
		`::warning title=${GROUP_STEP}::${files.length} failed file(s) handed to "${RETRY_STEP}": ${files.join(", ")}\n`,
	);
	return null;
}

/**
 * @param {Run[]} runs
 * @param {string} root
 * @returns {Promise<Ran[]>}
 */
async function runFailing(runs, root) {
	const failed = (await runAll(runs, root)).filter((r) => r.code !== 0);
	if (failed.length > 0)
		writeFd(2, `lander-ci: ${failed.map((r) => r.title).join(", ")} failed\n`);
	return failed;
}

/**
 * @param {Run[]} runs
 * @param {string} root
 * @returns {Promise<number>}
 */
async function runGroup(runs, root) {
	const failed = await runFailing(runs, root);
	if (failed.length === 0) return 0;
	if (process.env[RETRY_HANDOFF.env] !== "true") return 1;
	const read = readRetryable(failed, root);
	const why = "why" in read ? read.why : handOff(read.files);
	if (why === null) return 0;
	writeFd(2, `lander-ci: no retry: ${why}\n`);
	return 1;
}

/** @param {string[]} files */
const buildFileList = (files) => (files.length > 0 ? files.join(", ") : "none");

/**
 * @param {string[]} cleared
 * @param {string[]} still
 */
const writeRetryLines = (cleared, still) =>
	writeFd(
		1,
		`${CLEARED} ${buildFileList(cleared)}\n${STILL_FAILING} ${buildFileList(still)}\n`,
	);

/**
 * @param {string} file
 * @returns {string[] | string}
 */
function readList(file) {
	const read = readText(file);
	if (read.state === "absent") return `no retry list at ${file}`;
	if (read.state === "unreadable")
		return `the retry list at ${file} cannot be read: ${read.message}`;
	const files = read.data.split("\n").filter((l) => l.trim() !== "");
	return files.length > 0 ? files : `the retry list at ${file} is empty`;
}

/**
 * @param {Ran} r
 * @param {string[]} listed
 * @param {string} root
 * @returns {string[]}
 */
function readStillFailing(r, listed, root) {
	if (r.code === 0) return [];
	const own = r.run.args.filter((a) => listed.includes(a));
	if (noVerdictWhy(r.code) !== null) return own;
	const named = parseFailingFiles(r.out)
		.filter(inTree(root))
		.filter((f) => own.includes(f));
	return named.length > 0 ? named : own;
}

/**
 * @param {string} listFile
 * @param {string} root
 * @returns {Promise<number>}
 */
async function runRetry(listFile, root) {
	const files = readList(listFile);
	const plan = typeof files === "string" ? files : planRerun(root, files);
	if (typeof plan === "string" || typeof files === "string") {
		writeFd(2, `lander-ci: ${plan}: nothing to re-run.\n`);
		writeRetryLines([], typeof files === "string" ? [] : files);
		return 1;
	}
	writeFd(
		1,
		`retry-failed-files: re-running ${files.length} failed file(s) once: ${files.join(", ")}\n`,
	);
	const ran = await runAll(plan, root);
	const rerun = new Set(plan.flatMap((r) => r.args));
	const still = new Set([
		...files.filter((f) => !rerun.has(f)),
		...ran.flatMap((r) => readStillFailing(r, files, root)),
	]);
	writeRetryLines(
		files.filter((f) => !still.has(f)),
		files.filter((f) => still.has(f)),
	);
	return still.size === 0 ? 0 : 1;
}

/** @param {string[]} [argv] @returns {Promise<number>} */
async function main(argv = process.argv.slice(2)) {
	const usage = `usage: node ${scriptPath("lander-ci.js")} group <k>/<n>
       node ${scriptPath("lander-ci.js")} files <file>…
       node ${scriptPath("lander-ci.js")} retry <list file>`;
	const parsed = parseOrCode(argv, {
		usage,
		commands: {
			group: { usage, min: 1 },
			files: { usage, min: 1, max: Number.POSITIVE_INFINITY },
			retry: { usage, min: 1, max: 1 },
		},
	});
	if (typeof parsed === "number") return parsed;
	const root = hostRoot();
	if (parsed.command === "retry")
		return runRetry(parsed.positionals[0] ?? "", root);
	const runs = readRuns(
		root,
		/** @type {"group" | "files"} */ (parsed.command),
		parsed.positionals,
	);
	if (typeof runs === "string") {
		writeFd(2, `lander-ci: ${runs}\n`);
		return 1;
	}
	if (runs.length === 0) {
		writeFd(2, "lander-ci: nothing to run here\n");
		return 0;
	}
	if (parsed.command === "group") return runGroup(runs, root);
	return (await runFailing(runs, root)).length === 0 ? 0 : 1;
}

main().then(
	(code) => {
		process.exitCode = code;
	},
	(/** @type {unknown} */ e) => {
		writeFd(2, `lander-ci: ${e instanceof Error ? e.stack : String(e)}\n`);
		process.exitCode = 1;
	},
);
