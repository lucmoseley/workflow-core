import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { dataOrThrow, readText } from "./file-read.js";
import { defineTemplate, initGitRepo } from "./git-fixture.ts";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

const SCRIPT = path.join(__dirname, "..", "report-arch-scan-due.js");
export const { issuesPage } = require(
	path.join(__dirname, "gh-issues-fake.js"),
);
export const IN = "2026-10-01T12:00:00Z";
export const TITLE = "Architecture scan due";
export const STAMP = ".arch-scan-read";
export const LOCK = ".arch-scan-read.lock";
export const NOW = "2026-10-12T06:00:00Z";
export const DAY = 24 * 3_600_000;

const fixture = defineTemplate((at) => {
	const hooks = path.join(at, "hooks");
	fs.mkdirSync(hooks);
	initGitRepo(path.join(at, "repo"), hooks);
	fs.mkdirSync(path.join(at, "repo", ".claude"));
});

let base: string;
export function installArchScanRepo() {
	beforeEach(() => {
		base = fs.mkdtempSync(path.join(os.tmpdir(), "arch-scan-"));
		fixture.instantiate(base);
	});
	afterEach(() => {
		fs.rmSync(base, { recursive: true, force: true });
	});
}

export function repo(
	opts: { archScan?: unknown; record?: object[]; tracker?: string } = {},
) {
	const root = path.join(base, "repo");
	fs.writeFileSync(
		path.join(root, ".claude", "workflow-core.json"),
		JSON.stringify({
			contract: 1,
			founder: "F",
			...(opts.archScan === undefined ? {} : { archScan: opts.archScan }),
			...(opts.tracker === undefined ? {} : { tracker: opts.tracker }),
		}),
	);
	if (opts.record) writeRecord(root, opts.record);
	const argvLog = path.join(base, "gh-argv.log");
	const ghStub = path.join(base, "gh");
	const builds = path.join(base, "builds.json");
	const open = path.join(base, "open.json");
	fs.writeFileSync(builds, "[[]]");
	fs.writeFileSync(open, "[]");
	fs.writeFileSync(
		ghStub,
		[
			"#!/bin/sh",
			`printf '%s\\n' "$*" >> ${shellQuote(argvLog)}`,
			'case "$1 $2" in',
			`  "issue list") cat ${shellQuote(open)} ;;`,
			`  api\\ repos/*/issues) cat ${shellQuote(builds)} ;;`,
			"  \"issue view\") echo 'an older body' ;;",
			'  "issue create") echo https://github.com/o/r/issues/999 ;;',
			"esac",
		].join("\n"),
	);
	fs.chmodSync(ghStub, 0o755);
	const bodyLog = path.join(base, "issue-body-argv.log");
	const bodyScript = path.join(base, "issue-body.js");
	fs.writeFileSync(
		bodyScript,
		`require("node:fs").appendFileSync(${JSON.stringify(bodyLog)}, process.argv.slice(2).join(" ") + "\\n");`,
	);
	return {
		base,
		root,
		ghStub,
		argvLog,
		builds,
		open,
		bodyScript,
		bodyLog,
		config: path.join(base, "config"),
	};
}
export type Repo = ReturnType<typeof repo>;

interface Row {
	number: number;
	title: string;
	labels?: string[];
	closedAt?: string | null;
}

export function seedTracker(r: Repo, rows: Row[]) {
	const full = rows.map((row) => ({
		labels: [],
		createdAt: "2026-09-01T00:00:00Z",
		closedAt: null,
		...row,
	}));
	fs.writeFileSync(
		r.builds,
		issuesPage(full, { state: "all", label: ARCH_SCAN }),
	);
	fs.writeFileSync(
		r.open,
		JSON.stringify(full.filter((row) => row.closedAt === null)),
	);
}

export const BUILD = "Architecture scan build: deepen the thing";
export const ARCH_SCAN = "origin:architecture-scan";
export const buildRow = (
	number: number,
	closedAt: string | null = null,
): Row => ({
	number,
	title: BUILD,
	labels: [ARCH_SCAN],
	closedAt,
});

export function writeRecord(root: string, rows: object[]) {
	fs.mkdirSync(path.join(root, "docs", "data"), { recursive: true });
	fs.writeFileSync(
		path.join(root, "docs", "data", "arch-scan-runs.jsonl"),
		rows.map((r) => `${JSON.stringify(r)}\n`).join(""),
	);
}

export const git = (root: string, args: string[], date = IN) =>
	execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
	}).trim();

export const lines = (n: number, tag = "x") =>
	Array.from({ length: n }, (_, i) => `${tag}${i}\n`).join("");

export function commit(
	r: Repo,
	add: Record<string, number>,
	date = IN,
	message = "c",
): string {
	for (const [p, n] of Object.entries(add)) {
		const file = path.join(r.root, p);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.appendFileSync(file, lines(n, `${p}:${Date.now()}:`));
	}
	git(r.root, ["add", "--", ...Object.keys(add)]);
	git(r.root, ["commit", "-qm", message], date);
	return git(r.root, ["rev-parse", "HEAD"]);
}

export function run(r: Repo, args: string[], at = NOW, dir = r.root) {
	const out = runInProcess(SCRIPT, args, {
		cwd: dir,
		env: {
			...process.env,
			WFC_GH: r.ghStub,
			WFC_ISSUE_BODY: r.bodyScript,
			CLAUDE_PROJECT_DIR: dir,
			CLAUDE_CONFIG_DIR: r.config,
			WFC_CLAUDE_CONFIG_A: r.config,
			WFC_CLAUDE_CONFIG_B: r.config,
			WFC_CLAUDE_CONFIG_C: r.config,
			WFC_NOW: at,
		},
	});
	return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

export const read = (f: string) => dataOrThrow(readText(f)) ?? "";
export const readGhCalls = (r: Repo) => read(r.argvLog);
export const readCreates = (r: Repo) =>
	readGhCalls(r)
		.split(/\n(?=issue (?:list|view|create|edit) )/)
		.filter((l) => l.startsWith("issue create"));

export const parseHotRows = (stdout: string) =>
	[...stdout.matchAll(/^ +(\d+) commits +([+-]\d+) {2}(.+)$/gm)].map(
		(m) => `${m[1]} ${m[2]} ${m[3]}`,
	);
export const parseQualifying = (stdout: string) =>
	/^Qualifying commit: (\S+)/m.exec(stdout)?.[1];
export const readGhWrites = (r: Repo) =>
	readGhCalls(r)
		.split("\n")
		.filter((l) => /^issue (?:create|edit|close|comment)/.test(l));
