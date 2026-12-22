import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PROGRAM } from "./doc-map-gate-program.js";
import { defineTemplate, mkScratchDir } from "./git-fixture.ts";
import { dispatch } from "./precommit-dispatch.js";
import {
	registerTempCleanup,
	type TempRepo,
} from "./precommit-gate-harness.js";
import { buildRepoPorts } from "./precommit-gate-testkit.ts";
import { GATES, type PrecommitGate } from "./precommit-gates.js";

export const ROW = GATES.find((g) => g.id === "doc-map") as PrecommitGate;

export const STUBBED = [
	"scripts/check-doc-map.js",
	"scripts/checker-new-faults.js",
];

// code-edges loads: ../check-doc-map.js
// code-edges loads: ../checker-new-faults.js
export const realCheckerNames = () =>
	STUBBED.map((s) => s.replace(/^scripts\//, ""));

const bareRepoTemplate = defineTemplate((root) => {
	execFileSync("git", ["init", "-q", "."], { cwd: root });
	execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
	execFileSync("git", ["config", "user.name", "t"], { cwd: root });
});

export function buildTemplatedRepo(
	prefix: string,
	tempDirs: string[],
): TempRepo {
	const root = mkScratchDir(prefix);
	tempDirs.push(root);
	try {
		bareRepoTemplate.instantiate(root);
	} catch (err) {
		fs.rmSync(root, { recursive: true, force: true });
		throw err;
	}
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
	return { root, git };
}

export const DOC_MAP_FILES = [
	"doc-map.md",
	"doc-map-restatements.json",
	"doc-map-superseded.json",
	"doc-map-retired-vocabulary.json",
	"doc-map-restatement-allowlist.json",
	"doc-map-high-water.json",
	"doc-map-classes.json",
];

const seededRepoTemplate = defineTemplate((root) => {
	execFileSync("git", ["init", "-q", "."], { cwd: root });
	execFileSync("git", ["config", "user.email", "t@t"], { cwd: root });
	execFileSync("git", ["config", "user.name", "t"], { cwd: root });
	fs.writeFileSync(path.join(root, "seed.txt"), "seed\n");
	fs.mkdirSync(path.join(root, "docs"), { recursive: true });
	for (const name of DOC_MAP_FILES)
		fs.writeFileSync(path.join(root, "docs", name), `committed ${name}\n`);
	execFileSync("git", ["add", "--", "seed.txt", "docs"], { cwd: root });
	execFileSync("git", ["commit", "-qm", "seed"], { cwd: root });
});

export function buildSeededRepo(tempDirs: string[]): TempRepo {
	const root = mkScratchDir("doc-map-gate-");
	tempDirs.push(root);
	try {
		seededRepoTemplate.instantiate(root);
	} catch (err) {
		fs.rmSync(root, { recursive: true, force: true });
		throw err;
	}
	const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
	return { root, git };
}

export const temps = registerTempCleanup();

export const STUB_MARKER = "STUB-CHECK-RAN";

export const CALL_LOG = "stub-calls.log";

interface FixtureOpts {
	staged: Record<string, string>;
	checkerExit: number;
	docMapFiles?: string[];
	docMapInHead?: boolean;
	checkerStdout?: string;
	headMap?: string;
	newFaultsExit?: number;
	scriptsDir?: string;
}

function writeStubs(dir: string, opts: FixtureOpts) {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "check-doc-map.js"), checkerStub(opts));
	fs.writeFileSync(
		path.join(dir, "checker-new-faults.js"),
		`if (process.argv[2] !== "doc-map") {\n` +
			`  console.error("stub: profile " + process.argv[2]);\n` +
			"  process.exit(2);\n" +
			"}\n" +
			`console.log("dead: stub-new-fault.md");\n` +
			`process.exit(${opts.newFaultsExit ?? 1});\n`,
	);
}

export function buildFixture(opts: FixtureOpts): string {
	const usesDefaultSeed =
		opts.docMapFiles === undefined &&
		opts.docMapInHead !== false &&
		opts.headMap === undefined;
	const { root, git } = usesDefaultSeed
		? buildSeededRepo(temps)
		: buildTemplatedRepo("doc-map-gate-", temps);

	writeStubs(opts.scriptsDir ?? path.join(root, "scripts"), opts);
	if (!usesDefaultSeed) seedByHand(root, git, opts);

	for (const [rel, body] of Object.entries(opts.staged)) {
		const abs = path.join(root, rel);
		fs.mkdirSync(path.dirname(abs), { recursive: true });
		fs.writeFileSync(abs, body);
		git("add", "--", rel);
	}
	return root;
}

function checkerStub(opts: FixtureOpts): string {
	return opts.checkerStdout === undefined
		? `const fs = require("node:fs");\n` +
				`const root = process.argv[process.argv.indexOf("--root") + 1];\n` +
				`fs.appendFileSync(${JSON.stringify(CALL_LOG)}, (process.env.GIT_INDEX_FILE ?? "-") + " " + process.argv.slice(2).join(" ") + "\\n");\n` +
				`console.log("${STUB_MARKER}");\n` +
				`console.log(process.argv.slice(2).join(" "));\n` +
				`console.log(fs.readFileSync(root + "/docs/doc-map.md", "utf8"));\n` +
				`console.log("DIR:" + fs.readdirSync(root + "/docs").sort().join(","));\n` +
				`console.log(fs.readFileSync(root + "/docs/doc-map-high-water.json", "utf8"));\n` +
				`process.exit(${opts.checkerExit});\n`
		: `console.log(${JSON.stringify(opts.checkerStdout)});\n` +
				`process.exit(${opts.checkerExit});\n`;
}

function seedByHand(root: string, git: TempRepo["git"], opts: FixtureOpts) {
	fs.writeFileSync(path.join(root, "seed.txt"), "seed\n");
	fs.mkdirSync(path.join(root, "docs"), { recursive: true });
	const docMapPaths = (opts.docMapFiles ?? DOC_MAP_FILES).map(
		(n) => `docs/${n}`,
	);
	for (const name of opts.docMapFiles ?? DOC_MAP_FILES)
		fs.writeFileSync(
			path.join(root, "docs", name),
			name === "doc-map.md" && opts.headMap !== undefined
				? opts.headMap
				: `committed ${name}\n`,
		);
	git("add", "--", "seed.txt");
	if (opts.docMapInHead !== false && docMapPaths.length > 0)
		git("add", "--", ...docMapPaths);
	git("commit", "-qm", "seed");
	if (opts.docMapInHead === false && docMapPaths.length > 0)
		git("add", "--", ...docMapPaths);
}

export const NO_ANNOTATIONS = { ...process.env, GITHUB_ACTIONS: "" };

export async function runGate(
	cwd: string,
	row: PrecommitGate = ROW,
): Promise<{ code: number; output: string }> {
	let output = "";
	const code = await dispatch({
		rows: [row],
		gates: "batch",
		ports: buildRepoPorts(cwd, {
			load: () => () => PROGRAM({ cwd, env: NO_ANNOTATIONS }),
			write: (_fd: number, text: string) => {
				output += text;
			},
		}),
	});
	return { code, output };
}

export function runProgram(
	cwd: string,
	env: Record<string, string> = {},
): { code: number; output: string } {
	const run = PROGRAM({ cwd, env: { ...NO_ANNOTATIONS, ...env } });
	return { code: run.exit, output: `${run.stdout}${run.stderr}` };
}
