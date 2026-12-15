// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defineTemplate, emptyRepoTemplate } from "./lib/git-fixture.ts";
import { keptSpawn } from "./lib/kept-spawn.js";

const SCRIPT = path.join(__dirname, "findings-log.mts");
const emptyRepo = defineTemplate(emptyRepoTemplate);

let repo: string;
beforeEach(() => {
	repo = emptyRepo.instantiate(
		fs.mkdtempSync(path.join(os.tmpdir(), "findings-log-")),
	);
	fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(repo, ".claude", "workflow-core.json"),
		JSON.stringify({ contract: 1, founder: "T", tracker: "acme/widgets" }),
	);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

const run = (...args: string[]) =>
	keptSpawn("boundary").spawnSync(process.execPath, [SCRIPT, ...args], {
		cwd: repo,
		encoding: "utf8",
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: undefined,
			WFC_REPO_ROOT: undefined,
			GIT_CEILING_DIRECTORIES: path.dirname(repo),
		},
	});

describe("findings-log.mts as a program", () => {
	it.each([
		["an unknown subcommand", ["tally"]],
		["an unknown flag", ["digest", "--loud"]],
	])("exits 2 on %s, with its usage on stderr", (_what, args) => {
		const r = run(...args);
		expect(r.status).toBe(2);
		expect(r.stdout).toBe("");
		expect(r.stderr).toContain("usage: node ");
		expect(r.stderr).toContain("findings-log.mts digest");
	});

	it("prints its usage on stdout and exits 0 on --help", () => {
		const r = run("--help");
		expect(r.status).toBe(0);
		expect(r.stderr).toBe("");
		expect(r.stdout).toContain("usage: node ");
		expect(r.stdout).toContain("findings-log.mts adopt <issue>");
	});
});
