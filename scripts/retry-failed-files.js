#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const { scriptPath } = require("./lib/script-path.js");
const fs = require("node:fs");
const { asObject, objectsIn } = require("./lib/json-shape.mts");
const path = require("node:path");
const { parseOrCode } = require("./lib/cli-args.js");
const { readText } = require("./lib/file-read.js");
const { buildRerunLine, buildRetryLines } = require("./lib/retry-lines.mts");
const { childStatus } = require("./lib/signal-status.js");
const { noVerdictWhy } = require("./lib/suite-output.js");
const { reportRoot } = require("./lib/suite-timings.js");
const { writeFd } = require("./lib/write-fd.js");

/**
 * @param {string} file
 * @param {string} root
 * @returns {{files: string[]} | {why: string}}
 */
function readFailedFiles(file, root) {
	const read = readText(file);
	if (read.state === "absent") return { why: `no report at ${file}` };
	if (read.state === "unreadable")
		return { why: `the report at ${file} cannot be read: ${read.message}` };
	let parsed;
	try {
		parsed = asObject(JSON.parse(read.data));
	} catch {
		return { why: `the report at ${file} does not parse` };
	}
	if (parsed === null)
		return { why: `the report at ${file} holds no JSON object` };
	const under = reportRoot(parsed, root, (rel) =>
		fs.existsSync(path.join(root, rel)),
	);
	return {
		files: objectsIn(parsed.testResults).flatMap((r) =>
			r.status === "failed" && typeof r.name === "string"
				? [path.relative(under, r.name)]
				: [],
		),
	};
}

/** @param {string[]} [argv] @returns {number} */
function main(argv = process.argv.slice(2)) {
	const parsed = parseOrCode(argv, {
		usage: `usage: node ${scriptPath("retry-failed-files.js")} <report.json>`,
		min: 1,
	});
	if (typeof parsed === "number") return parsed;
	const [report = ""] = parsed.positionals;
	const root = process.cwd();
	const first = readFailedFiles(report, root);
	if ("why" in first || first.files.length === 0) {
		const why = "why" in first ? first.why : "the report marks no file failed";
		writeFd(2, `retry-failed-files: ${why}: nothing to re-run.\n`);
		return 1;
	}
	writeFd(1, buildRerunLine(first.files));
	const retryReport = report.replace(/(\.json)?$/, ".retry.json");
	const r = spawnSync("npm", ["run", "test", "--", ...first.files], {
		cwd: root,
		stdio: "inherit",
		env: { ...process.env, WFC_VITEST_JSON: retryReport },
	});
	const code = childStatus(r.status, r.signal, 1);
	const noVerdict = noVerdictWhy(code);
	if (noVerdict !== null) {
		writeFd(
			2,
			`retry-failed-files: the retry ${noVerdict}, so it judged no file.\n`,
		);
		return code;
	}
	const again = readFailedFiles(retryReport, root);
	let still = code === 0 ? [] : first.files;
	if (code !== 0 && !("why" in again) && again.files.length > 0)
		still = again.files;
	const cleared = first.files.filter((f) => !still.includes(f));
	writeFd(1, buildRetryLines(cleared, still));
	return code;
}

if (require.main === module) process.exit(main());

module.exports = { main };
