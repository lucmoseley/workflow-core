import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { trialAdopters } from "./adopter-trial.mts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { readAdopterCheckouts } from "./refill-repos.js";
import {
	buildAdopter,
	buildHome,
	publishAdopter,
} from "./release-walk-testkit.ts";

export let tmp: string;

export const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

export const write = (root: string, files: Record<string, string>) => {
	for (const [rel, body] of Object.entries(files)) {
		fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
		fs.writeFileSync(path.join(root, rel), body, { mode: 0o755 });
	}
};

const buildCoreWithNoopUpgrade = (answer: string) => ({
	"scripts/lib/resolve-core.js": "",
	"answer.js": `module.exports = ${JSON.stringify(answer)};`,
});

const VERDICT_CONTRACT_RUNNER = `const { spawnSync } = require("node:child_process");
const red = process.argv.slice(2).filter((f) => {
	const r = spawnSync(process.execPath, [f], { stdio: "inherit" });
	if (r.status === 75) process.exit(75);
	return r.status !== 0;
});
for (const f of red) console.log("FAIL " + f);
process.exit(red.length ? 1 : 0);
`;

export const buildCoreReader = (wants: string) =>
	`const path = require("node:path");
if (require(path.join(process.env.WORKFLOW_CORE_DIR, "answer.js")) !== ${JSON.stringify(wants)}) process.exit(1);
`;

const RUNS_TESTS = {
	contract: 1,
	commands: { test: "node run.js", testCanary: "canary.test.js" },
};

export const publish = (
	files: Record<string, string>,
	{ config = RUNS_TESTS as object, name = "shop", ref = "v1.0.0" } = {},
) => {
	const root = buildAdopter(tmp, ref, name);
	write(root, {
		"run.js": VERDICT_CONTRACT_RUNNER,
		"canary.test.js": "",
		".claude/workflow-core.json": JSON.stringify(config),
		...files,
	});
	publishAdopter(tmp, root);
	return root;
};

export const trial = (note: string | null = null) =>
	trialAdopters({
		adopters: readAdopterCheckouts(buildHome(tmp)),
		coreRepo: path.join(tmp, "core"),
		pluginName: "p",
		candidate: { dir: path.join(tmp, "candidate"), version: "2.0.0" },
		note,
		tmp: path.join(tmp, "trial"),
	});

export const buildSteps = (...bullets: string[]) =>
	["## Manual steps", "", ...bullets, ""].join("\n");

const coreRepo = defineTemplate((core) => {
	identityRepoTemplate(core);
	write(core, buildCoreWithNoopUpgrade("old"));
	git(core, "add", "--all");
	git(core, "commit", "-qm", "v1.0.0");
	git(core, "tag", "v1.0.0");
});

beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-trial-"));
	coreRepo.instantiate(path.join(tmp, "core"));
	write(path.join(tmp, "candidate"), buildCoreWithNoopUpgrade("new"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));
