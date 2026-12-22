import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";
import { readText } from "./file-read.js";
import { initGitRepo, mkScratchDir } from "./git-fixture.ts";
import {
	buildEntry,
	type Row,
	writeDelegated,
	writeRegister,
} from "./rulings-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

const CHECK = path.join(__dirname, "..", "check-ruling-anchors.mts");
export const anchor = (id: string) => ["ruling", id].join(":");

export let dir: string;
let hooks: string;
let home: string;

export function installAnchorRepo() {
	beforeEach(() => {
		dir = mkScratchDir("ruling-anchors-");
		hooks = mkScratchDir("ruling-anchors-hooks-");
		home = mkScratchDir("ruling-anchors-home-");
		initGitRepo(dir, hooks);
		fs.writeFileSync(
			path.join(hooks, "commit-msg"),
			`#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(CHECK)} "$1"\n`,
			{ mode: 0o755 },
		);
	});
	afterEach(() => {
		for (const d of [dir, hooks, home])
			fs.rmSync(d, { recursive: true, force: true });
	});
}

export const git = (args: string[], env: Record<string, string> = {}) => {
	const r = spawnSync("git", args, {
		cwd: dir,
		encoding: "utf8",
		env: {
			...process.env,
			HOME: home,
			CLAUDE_PROJECT_DIR: dir,
			WFC_PLUGIN_ROOT: path.join(__dirname, "..", ".."),
			WFC_RULING_EDIT: "",
			...env,
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

export const write = (rel: string, text: string) => {
	fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), text);
};
export const commit = (message: string, env: Record<string, string> = {}) => {
	git(["add", "-A"]);
	return git(["commit", "-q", "-m", message], env);
};
export const logged = () => {
	const read = readText(path.join(home, ".claude", "ruling-checks.jsonl"));
	return read.state === "read"
		? read.data
				.trim()
				.split("\n")
				.map((l) => {
					const { check, ids, outcome } = JSON.parse(l);
					return { check, ids, outcome };
				})
		: [];
};

export const LEDGER = ".claude/rulings/delegated.jsonl";
export const ledger = (...rows: string[]) => writeDelegated(dir, rows);
export const DOSE = (n: number, id = "R1") =>
	`const DOSE = ${n}; // ${anchor(id)}\n`;

export function seed(rows: Row[], files: Record<string, string>) {
	writeRegister(dir, rows, {});
	for (const [rel, text] of Object.entries(files)) write(rel, text);
	expect(commit("Seed").status).toBe(0);
}

export const seedDose = (rows: Row[] = [buildEntry("R1")]) =>
	seed(rows, { "a.js": `const A = 1;\n${DOSE(20)}const B = 2;\n` });
