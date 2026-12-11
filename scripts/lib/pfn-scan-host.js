// workflow-core#5804
const fs = require("node:fs");
const { writeFileAtomic } = require("./atomic-write.js");
const { gh } = require("./gh.js");
const { requireKey } = require("./workflow-core-config.js");
const path = require("node:path");
const { NO_TIMEOUT, spawnRaw } = require("./child-spawn.js");
const { asObject } = require("./json-shape.mts");
const { curlBin } = require("./registry-call.js");
const { readSize } = require("./file-size.js");
const { readJson } = require("./file-read.js");
const { openBitmapDump } = require("./kernel-dump.mts");
const { runCommand } = require("./run-command.js");
const scan = require("./pfn-scan.js");
const { writeFd } = require("./write-fd.js");
const { powershellBin, toWin } = require("./windows-host.js");

const diagDir = () => process.env.WFC_DIAG_DIR || "/mnt/c/diag/5743";
const SYMBOL_SERVER = "https://msdl.microsoft.com/download/symbols";
/**
 * @param {string} dump
 * @param {string} symbolDir
 * @param {string[]} commands
 * @param {string} work
 */
function spawnCdb(dump, symbolDir, commands, work) {
	const file = path.join(work, "commands.txt");
	fs.writeFileSync(file, `${commands.join("\r\n")}\r\n`);
	const cdb = process.env.WFC_CDB || "cdbARM64.exe";
	const r = spawnRaw(
		powershellBin(),
		[
			"-NoProfile",
			"-Command",
			`& '${cdb}' -z '${toWin(dump)}' -y '${toWin(symbolDir)}' -cf '${toWin(file)}'`,
		],
		{ timeout: NO_TIMEOUT },
	);
	if (r.error) throw new Error(`cdb: ${r.error.message}`);
	return {
		status: r.status,
		stdout: r.stdout.replace(/\r/g, ""),
		stderr: r.stderr.replace(/\r/g, ""),
	};
}

/**
 * @param {string} dump
 * @param {string} symbolDir
 * @param {string[]} commands
 * @param {string} work
 */
function runCdb(dump, symbolDir, commands, work) {
	const r = spawnCdb(dump, symbolDir, commands, work);
	if (r.status !== 0)
		throw new Error(`cdb exited ${r.status}: ${cdbFailure(r)}`);
	return r.stdout;
}

/**
 * @param {{stdout: string, stderr: string}} r
 */
const cdbFailure = (r) =>
	r.stderr.trim() || (r.stdout.trim().split("\n").at(-1) ?? "");

/**
 * @param {{pdb: string, key: string}} id
 * @returns {string}
 */
function fetchSymbols({ pdb, key }) {
	const dir = path.join(diagDir(), "sym", pdb, key);
	const file = path.join(dir, pdb);
	if (fs.existsSync(file)) return dir;
	fs.mkdirSync(dir, { recursive: true });
	const r = runCommand(curlBin(), [
		"-fsSL",
		"-o",
		`${file}.part`,
		`${SYMBOL_SERVER}/${pdb}/${key}/${pdb}`,
	]);
	if (r.error !== null)
		throw new Error(`symbols for ${pdb} ${key}: ${r.error}`);
	fs.renameSync(`${file}.part`, file);
	return dir;
}

/**
 * @param {string} dump
 * @returns {import("./pfn-scan.js").Scan}
 */
function scanDump(dump) {
	const work = path.join(diagDir(), `scan-${process.pid}`);
	const symbols = path.join(diagDir(), "sym");
	fs.mkdirSync(work, { recursive: true });
	try {
		fs.mkdirSync(symbols, { recursive: true });
		const id = scan.parseIdentity(
			runCdb(dump, symbols, scan.IDENTITY_COMMANDS, work),
		);
		if ("why" in id) throw new Error(id.why);
		const symbolDir = fetchSymbols(id);
		const layout = scan.parseLayout(
			runCdb(dump, symbolDir, scan.LAYOUT_COMMANDS, work),
		);
		if ("why" in layout) throw new Error(layout.why);
		const parts = scan.chunks(layout).map((c, i) => ({
			...c,
			file: path.join(work, `c${i}.bin`),
			bytes: Number(c.count) * layout.entrySize,
		}));
		runCdb(
			dump,
			symbolDir,
			[
				...parts.map(
					(p) =>
						`.writemem ${toWin(p.file)} 0x${p.address.toString(16)} L?0x${p.bytes.toString(16)}`,
				),
				"q",
			],
			work,
		);
		const read = parts.filter((p) => readSize(p.file) === p.bytes);
		const physical = openBitmapDump(dump);
		const result = scan.emptyScan(layout, physical);
		try {
			for (const p of read)
				scan.scanInto(result, layout, p.first, fs.readFileSync(p.file));
			for (const p of read)
				scan.revisitInto(result, layout, p.first, fs.readFileSync(p.file));
			if (!("why" in physical)) scan.checkPtes(result, layout, physical);
		} finally {
			if (!("why" in physical)) physical.close();
		}
		if (result.read === BigInt(0))
			throw new Error("no PFN entry could be read from the dump");
		return result;
	} finally {
		fs.rmSync(work, { recursive: true, force: true });
	}
}

/**
 * @param {string} file
 * @returns {string[] | null}
 */
function readFlagged(file) {
	const r = readJson(file);
	if (r.state !== "read") return null;
	const flagged = asObject(r.data)?.flagged;
	if (!Array.isArray(flagged)) return null;
	return flagged.flatMap((f) => {
		const pfn = asObject(f)?.pfn;
		return typeof pfn === "string" ? [pfn] : [];
	});
}

/**
 * @param {string} dump
 * @returns {Set<string>}
 */
function earlierFlagged(dump) {
	const dir = path.dirname(dump);
	const own = `${path.basename(dump)}.pfnscan.json`;
	/** @type {Set<string>} */
	const seen = new Set();
	for (const name of fs.readdirSync(dir)) {
		if (!name.endsWith(".pfnscan.json") || name === own) continue;
		const flagged = readFlagged(path.join(dir, name));
		if (flagged === null)
			writeFd(2, `pfn-scan: skipped ${name}, which did not parse\n`);
		for (const pfn of flagged ?? []) seen.add(pfn);
	}
	return seen;
}

/**
 * @param {number} issue
 * @param {string} body
 */
function postComment(issue, body) {
	gh(
		[
			"issue",
			"comment",
			String(issue),
			"--repo",
			requireKey("tracker"),
			"--body-file",
			"-",
		],
		{ input: body, stdio: ["pipe", "pipe", "pipe"] },
	);
}

/**
 * @param {string} dump
 * @param {number | undefined} post
 * @returns {{report: string, flagged: number}}
 */
function scanAndReport(dump, post) {
	const earlier = earlierFlagged(dump);
	const result = scanDump(dump);
	writeFileAtomic(
		`${dump}.pfnscan.json`,
		`${JSON.stringify(scan.toJson(result), null, "\t")}\n`,
	);
	const report = scan.formatReport(result, {
		dump: dump.split("/").pop() ?? dump,
		earlier,
	});
	if (post !== undefined) postComment(post, report);
	return { report, flagged: result.flagged.length };
}

module.exports = {
	diagDir,
	fetchSymbols,
	postComment,
	readFlagged,
	scanAndReport,
	spawnCdb,
};
