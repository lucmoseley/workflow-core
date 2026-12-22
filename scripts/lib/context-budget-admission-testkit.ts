import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { stubGhScript } from "./gh-stub.ts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { textModuleSource, writeTextModule } from "./tracker-text-fixture.ts";

export const SCRIPT = path.resolve(__dirname, "../check-context-budget.js");

export const LEDGER = "docs/pool-admission-ledger.json";

const mainRepo = defineTemplate(identityRepoTemplate);

export let dir: string;

export const CONFIG = ".claude/workflow-core.json";

export function config(on: boolean | undefined) {
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(dir, CONFIG),
		JSON.stringify({
			contract: 1,
			tracker: "o/r",
			...(on === undefined ? {} : { admissionGate: on }),
		}),
	);
}

export function write(rel: string, body: string) {
	fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
	fs.writeFileSync(path.join(dir, rel), body);
}

export function claude(...items: string[]) {
	write("CLAUDE.md", `# Fixture\n\n${items.map((i) => `- ${i}`).join("\n")}\n`);
}

interface Entry {
	headline: string;
	route?: string;
	ticket?: number;
}

export function ledger(...entries: Entry[]) {
	write(
		LEDGER,
		JSON.stringify({
			entries: entries.map(({ headline, route = "no-trigger", ticket }) => ({
				file: "CLAUDE.md",
				headline,
				claim: "A session does the wrong thing",
				route,
				...(ticket === undefined ? {} : { ticket }),
			})),
		}),
	);
}

function git(...args: string[]) {
	const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
	if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

export function baseline() {
	git("add", "-A");
	git("commit", "-q", "--no-verify", "-m", "baseline");
}

export function stage(...rels: string[]) {
	git("add", "--", ...rels);
}

export function spawnGate(...args: string[]) {
	return keptSpawn("fd").spawnSync(
		process.execPath,
		[SCRIPT, "--against", "HEAD", ...args],
		{
			cwd: dir,
			encoding: "utf8",
		},
	);
}

export function gate() {
	const r = spawnGate("--json");
	return { status: r.status, stderr: r.stderr, json: JSON.parse(r.stdout) };
}

export function expectUnadmitted(
	r: ReturnType<typeof gate>,
	line: number,
	headline: string,
) {
	expect(r.status).toBe(1);
	expect(r.json.added).toEqual([
		expect.stringContaining(
			`unadmitted: CLAUDE.md:${line} adds the pool rule "${headline}", which ${LEDGER} does not admit. Add its entry in this commit`,
		),
	]);
	expect(r.json.added[0]).toContain("A reworded headline moves its old entry.");
}

export const KEPT = "**Keep the tree on `main`.** It is shared.";

export const ADDED = "**Never push a branch.** Land on `main`.";

export function setUpAdmissionRepo(): void {
	beforeEach(() => {
		dir = mainRepo.instantiate(
			fs.mkdtempSync(path.join(os.tmpdir(), "ctxbudget-admission-")),
		);
		vi.stubEnv(
			"WFC_TRACKER_TEXT_FILE",
			writeTextModule(dir, textModuleSource("fixture")),
		);
		vi.stubEnv(
			"WFC_RULES_FALLBACK_DIR",
			fs.mkdtempSync(path.join(dir, "rules-")),
		);
		vi.stubEnv("WFC_GH", stubGhScript(dir, "#!/bin/sh\nexit 1\n").gh);
		vi.stubEnv("CLAUDE_PROJECT_DIR", undefined);
		config(true);
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
