#!/usr/bin/env node

const fs = require("node:fs");
const { writeFd } = require("./lib/write-fd.js");
const path = require("node:path");
const { flagValue, parseOrCode } = require("./lib/cli-args.js");
const { execGit, GIT_TIMEOUT_MS } = require("./lib/git.js");
const { gitTopLevel } = require("./lib/host-root.js");
const { OUT } = require("./lib/read-edges-out.mts");
const {
	buildCostLine,
	isCostOver,
	render,
} = require("./lib/read-edges-render.js");
const { scriptPath } = require("./lib/script-path.js");

/**
 * @param {string} root
 * @param {Set<string>} read
 * @returns {string[]}
 */
function readDirtyContributors(root, read) {
	let changed;
	try {
		changed = execGit(["diff", "--name-only", "-z", "HEAD"], {
			cwd: root,
			encoding: "utf8",
			timeout: GIT_TIMEOUT_MS,
			stdio: ["ignore", "pipe", "ignore"],
		})
			.split("\0")
			.filter(Boolean);
	} catch {
		return [];
	}
	const used = new Set([
		"scripts/generate-test-read-edges.js",
		"scripts/lib/test-read-edges.js",
		"scripts/lib/read-edges-manifest.mts",
		"scripts/lib/read-edges-tree.mts",
		"scripts/lib/read-edges-render.js",
		...read,
	]);
	return changed.filter((f) => used.has(f)).sort();
}

const WAYS_OUT =
	"Name the path as a literal the test or a helper it imports spells, so a " +
	"change to that file selects the test, or add a `full-sweep-only: #N` " +
	"line, the issue saying why, to the test's header, leaving the reads the selector cannot see to the full run.";

/**
 * @param {string} root
 * @returns {number}
 */
function listUnseen(root) {
	const lines = Object.entries(render(root, { sites: true }).unseen).flatMap(
		([file, sites]) =>
			sites.map((s) =>
				"in" in s
					? `${s.in}:${s.line}: ${s.shape}, in a module ${file} imports`
					: `${file}:${s.line}: ${s.shape}`,
			),
	);
	writeFd(
		1,
		lines.map((l) => `${l}\n`).join("") +
			`${lines.length} read(s) the diff selector cannot attribute.\n` +
			(lines.length > 0 ? `${WAYS_OUT}\n` : ""),
	);
	return 0;
}

/** @type {import("./lib/cli-args.js").CliSpec} */
const CLI = {
	usage: `usage: node ${scriptPath("generate-test-read-edges.js")} [--unseen] [--root <dir>]`,
	flags: {
		"--root": "value",
		"--unseen": "boolean",
	},
};

function main(argv = process.argv.slice(2)) {
	const parsed = parseOrCode(argv, CLI);
	if (typeof parsed === "number") return parsed === 0 ? 0 : 1;
	const { flags } = parsed;
	const given = flagValue(flags, "--root");
	let root;
	try {
		root = path.resolve(given ?? gitTopLevel(process.cwd(), GIT_TIMEOUT_MS));
	} catch {
		writeFd(
			2,
			`${OUT}: ${process.cwd()} is in no git work tree; pass --root <dir>\n`,
		);
		return 1;
	}
	if (flags["--unseen"]) return listUnseen(root);
	const { text, edges, anchored, tests, read, cost, warnings } = render(root);
	for (const w of warnings) writeFd(2, `${OUT}: warning: ${w}\n`);
	fs.writeFileSync(path.join(root, OUT), text);
	writeFd(
		1,
		`${OUT}: ${Object.keys(edges).length} file(s) read by ${anchored} of ${tests} test file(s)\n` +
			`${OUT}: ${isCostOver(cost) ? "warning: " : ""}${buildCostLine(cost)}\n`,
	);
	const dirty = readDirtyContributors(root, read);
	if (dirty.length > 0)
		writeFd(
			2,
			`${OUT}: ${dirty.length} file(s) this render used are uncommitted right now — ` +
				"this write may have read a neighbour's in-progress edit (mantahostels#2270). " +
				"Re-run once the tree is still:\n" +
				dirty.map((f) => `  ${f}\n`).join(""),
		);
	return 0;
}

if (require.main === module) process.exit(main());

module.exports = { main };
