// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	defineTemplate,
	initGitRepo,
	mkScratchDir,
	setIdentity,
} from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.join(__dirname, "review-standards-sections.mts");
const BASE = path.join(__dirname, "..", "docs", "code-standards-base.md");

const fixture = defineTemplate((root) => {
	const work = path.join(root, "work");
	initGitRepo(work, path.join(root, "no-hooks"));
	setIdentity(work);
});

let dir: string;
let work: string;
beforeEach(() => {
	dir = fs.realpathSync(mkScratchDir("standards-sections-"));
	fixture.instantiate(dir);
	work = path.join(dir, "work");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function git(...args: string[]): string {
	return execFileSync("git", args, { cwd: work, encoding: "utf8" }).trim();
}

function commit(file: string, text: string): void {
	fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true });
	fs.writeFileSync(path.join(work, file), text);
	git("add", file);
	git("commit", "-qm", `touch ${file}`);
}

const run = (args: string[]) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: work,
		encoding: "utf8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: "", WFC_SCRIPT_ROOT: "" },
	});

describe("the sections printed in an adopting repo (#8741)", () => {
	it("reads the plugin's base and the adopter's local file, for the named paths alone", () => {
		const start = git("rev-parse", "HEAD");
		commit(
			"docs/code-standards.md",
			"## Route rows\n\n| Path | Code kind |\n|---|---|\n| `tools/**` | program: tools |\n",
		);
		commit("tools/x.js", "1;\n");
		commit("other.sh", "true\n");

		const r = run([start, "--", "tools/x.js"]);

		expect(r.status).toBe(0);
		expect(r.stdout).toContain(`\`${BASE}\``);
		expect(r.stdout).toContain("`tools/x.js`: program");
		expect(r.stdout).not.toContain("other.sh");
	});

	it("prints nothing and says why where the range will not read", () => {
		const r = run(["no-such-ref"]);

		expect(r.status).toBe(1);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain("No standards sections printed:");
		expect(r.stderr).toContain("no-such-ref");
	});

	it("reads a tree as start or end, and a deleted file from the start", () => {
		commit("scripts/gone", "#!/bin/sh\ntrue\n");
		const before = git("rev-parse", "HEAD^{tree}");
		git("rm", "-q", "scripts/gone");
		git("commit", "-qm", "drop");
		const after = git("rev-parse", "HEAD^{tree}");

		for (const args of [[before], [before, after]]) {
			const r = run(args);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("`scripts/gone`: shell");
		}
	});

	it("exits 2 on an invocation with no start point", () => {
		expect(run([]).status).toBe(2);
	});
});
