// @vitest-environment node
// #8625

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trialAdopters } from "./adopter-trial.mts";
import { defineTemplate, identityRepoTemplate } from "./git-fixture.ts";
import { readAdopterCheckouts } from "./refill-repos.js";
import {
	buildAdopter,
	buildHome,
	publishAdopter,
} from "./release-walk-testkit.ts";

let tmp: string;

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

const write = (root: string, files: Record<string, string>) => {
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

const buildCoreReader = (wants: string) =>
	`const path = require("node:path");
if (require(path.join(process.env.WORKFLOW_CORE_DIR, "answer.js")) !== ${JSON.stringify(wants)}) process.exit(1);
`;

const RUNS_TESTS = {
	contract: 1,
	commands: { test: "node run.js", testCanary: "canary.test.js" },
};

const publish = (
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

const trial = (note: string | null = null) =>
	trialAdopters({
		adopters: readAdopterCheckouts(buildHome(tmp)),
		coreRepo: path.join(tmp, "core"),
		pluginName: "p",
		candidate: { dir: path.join(tmp, "candidate"), version: "2.0.0" },
		note,
		tmp: path.join(tmp, "trial"),
	});

const buildSteps = (...bullets: string[]) =>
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

describe("a trial of the release candidate on an adopter", () => {
	it("runs the tests that reach the core, by name or through what they load, and no other", () => {
		publish({
			"named.test.js": buildCoreReader("new"),
			"kit.js": buildCoreReader("new"),
			"loads.test.js": 'require("./kit.js");',
			"mid.js": 'require("./kit.js");',
			"deep.test.js": 'require("./mid.js");',
			"apart.test.js": "process.exit(1);",
		});
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toMatch(/^adopter trial: shop, \d+ s\n/);
		expect(text).toContain("ran 3 core-touching test file(s) (`node run.js`)");
		expect(text).toContain("no helper_check ran: the adopter declares none");
	});

	it("refuses a test the current pin passes and the candidate fails, naming the repo, the file and the token that covers it", () => {
		publish({
			"a.test.js": buildCoreReader("old"),
			"b.test.js": buildCoreReader("new"),
		});
		const { refusals } = trial();
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toMatch(/^shop: a\.test\.js passed on v1\.0\.0 /);
		expect(refusals[0]).toContain("`shop:a.test.js`");
		expect(refusals[0]).toContain("FAIL a.test.js");
	});

	it("lets a failure through where an [act] step carries its token, and reports it", () => {
		publish({ "a.test.js": buildCoreReader("old") });
		const { text, refusals } = trial(
			buildSteps("- [act] Expect the new answer in", "  `shop:a.test.js`."),
		);
		expect(refusals).toEqual([]);
		expect(text).toContain("a.test.js fails, and an [act] step covers it");
	});

	it("still refuses where a [notice] or another repo's [act] step names the file", () => {
		publish({ "a.test.js": buildCoreReader("old") });
		expect(
			trial(
				buildSteps(
					"- [notice] See `shop:a.test.js`.",
					"- [act] Mend `other:a.test.js`.",
				),
			).refusals,
		).toHaveLength(1);
	});

	it("lets a test already red on the current pin through, and reports it", () => {
		publish({ "a.test.js": buildCoreReader("neither") });
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toContain(
			"a.test.js is already red on v1.0.0, and its output names no single test",
		);
	});

	it("reruns a red once, and reports one that then passes", () => {
		publish({
			"a.test.js": `// WORKFLOW_CORE_DIR
const fs = require("node:fs");
if (fs.existsSync("ran")) process.exit(0);
fs.writeFileSync("ran", "");
process.exit(1);`,
		});
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toContain("a.test.js failed once, then passed");
	});

	it("runs a command with no declared canary whole, naming no file to it, and tells a new red from one outside the core already red on the pin", () => {
		publish(
			{
				"a.test.js": buildCoreReader("old"),
				"apart.test.js": "process.exit(1);",
				"whole.js": `if (process.argv.length > 2) process.exit(2);
const red = ["a.test.js", "apart.test.js"].filter((f) =>
	require("node:child_process").spawnSync(process.execPath, [f]).status);
for (const f of red) console.log(f + ": red-suite\\n    FAIL  the-count drifted");
process.exit(red.length ? 1 : 0);`,
			},
			{ config: { contract: 1, commands: { test: "node whole.js" } } },
		);
		const { text, refusals } = trial();
		expect(refusals).toHaveLength(1);
		expect(refusals[0]).toMatch(/^shop: a\.test\.js passed on v1/);
		expect(text).toContain("apart.test.js is already red on v1.0.0");
	});

	it("tries the upgrade and a commit where no test reaches the core, and says no test ran", () => {
		publish({ "apart.test.js": "process.exit(1);" });
		const { text, refusals } = trial();
		expect(refusals).toEqual([]);
		expect(text).toContain("ran commit\n  no test ran: none reaches the core");
	});

	it("refuses a commit the adopter's own hooks refuse on the candidate alone", () => {
		publish({
			".husky/pre-commit": `#!/bin/sh
grep -q old "$WORKFLOW_CORE_DIR/answer.js" || { echo "hook says no"; exit 1; }
`,
		});
		const { refusals } = trial();
		expect(refusals[0]).toMatch(/^shop: commit passed on v1\.0\.0 /);
		expect(refusals[0]).toContain("hook says no");
	});

	it("refuses a declared helper check that fails on the candidate alone, carrying its output (#464)", () => {
		publish(
			{ "check.js": `console.log("check says no");${buildCoreReader("old")}` },
			{ config: { contract: 1, commands: { helper_check: "node check.js" } } },
		);
		const { refusals } = trial();
		expect(refusals[0]).toMatch(/^shop: helper_check passed on v1\.0\.0 /);
		expect(refusals[0]).toContain("check says no");
	});

	it("tries every adopter past a failed one, and names each that failed", () => {
		publish({ "a.test.js": buildCoreReader("old") }, { name: "one" });
		publish({ "b.test.js": buildCoreReader("old") }, { name: "two" });
		publish({ "c.test.js": buildCoreReader("new") }, { name: "well" });
		const { text, refusals } = trial();
		expect(refusals.map((r) => r.split(" ")[0])).toEqual(["one:", "two:"]);
		expect(text).toContain("adopter trial: well, ");
	});

	it("leaves out a linked worktree, naming it, and the core's own checkout", () => {
		const linked = buildAdopter(tmp, "v1.0.0", "linked");
		fs.writeFileSync(path.join(linked, ".git"), "gitdir: elsewhere\n");
		publish(
			{
				".claude-plugin/plugin.json": JSON.stringify({ name: "workflow-core" }),
			},
			{ name: "core-host" },
		);
		expect(trial()).toEqual({
			text: `adopter trial: left out ${linked} (not a main checkout)\nadopter trial: none, since no adopter checkout was found\n`,
			refusals: [],
		});
	});
});

describe("a trial that could not run refuses, never passing for one that did", () => {
	it("where the test command refuses to start", () => {
		publish({ "a.test.js": "process.exit(75); // WORKFLOW_CORE_DIR" });
		expect(trial().refusals[0]).toMatch(
			/^shop: the trial could not run: `node run\.js` exited 75/,
		);
	});

	it("where the adopter's origin cannot be fetched", () => {
		const root = publish({});
		git(root, "remote", "set-url", "origin", path.join(tmp, "gone.git"));
		expect(trial().refusals[0]).toMatch(/^shop: the trial could not run: /);
	});

	it("where the settings pin no release", () => {
		publish({}, { ref: "main" });
		expect(trial().refusals[0]).toContain("pins no p release tag");
	});

	it("where a red has no current pin to compare with", () => {
		publish({ "a.test.js": buildCoreReader("old") }, { ref: "v0.9.0" });
		expect(trial().refusals[0]).toMatch(/could not run: [\s\S]*v0\.9\.0/);
	});

	it("where tests reach the core and no command runs them", () => {
		publish(
			{ "a.test.js": buildCoreReader("new") },
			{ config: { contract: 1 } },
		);
		expect(trial().refusals[0]).toContain("declares no commands.test");
	});

	it("where there is no pre-commit hook to commit through", () => {
		const root = buildAdopter(tmp, "v1.0.0", "shop");
		fs.rmSync(path.join(root, ".husky"), { recursive: true });
		publishAdopter(tmp, root);
		expect(trial().refusals[0]).toContain("no .husky/pre-commit");
	});

	it("where the upgrade fails, quoting it", () => {
		write(path.join(tmp, "candidate"), {
			"scripts/lib/resolve-core.js":
				'console.error("walk broke"); process.exit(1);',
		});
		publish({});
		expect(trial().refusals[0]).toContain(
			"the upgrade failed (exit 1): walk broke",
		);
	});
});

describe("what a trial leaves alone", () => {
	it("changes nothing in the checkout or its origin, a push by its hook included", () => {
		const root = publish({
			".husky/pre-commit":
				"#!/bin/sh\ngit push -q origin HEAD:refs/heads/leak 2>/dev/null\nexit 0\n",
		});
		git(
			root,
			"remote",
			"set-url",
			"--push",
			"origin",
			"https://example.invalid/x",
		);
		fs.writeFileSync(path.join(root, "run.js"), "edited");
		const read = () => [
			git(root, "for-each-ref"),
			git(root, "status", "--porcelain"),
			git(root, "worktree", "list"),
			fs.readFileSync(path.join(root, ".git/config"), "utf8"),
		];
		const before = read();
		expect(trial().refusals).toEqual([]);
		expect(read()).toEqual(before);
	});

	it("hands a check none of the caller's session or tracker variables, and an empty gh config", () => {
		const seen = path.join(tmp, "env.json");
		publish(
			{
				"check.js": `require("node:fs").writeFileSync(${JSON.stringify(seen)}, JSON.stringify(process.env));`,
			},
			{ config: { contract: 1, commands: { helper_check: "node check.js" } } },
		);
		vi.stubEnv("GH_TOKEN", "t");
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", "s");
		vi.stubEnv("WFC_PLUGIN_ROOT", "/elsewhere");
		expect(trial().refusals).toEqual([]);
		const env = JSON.parse(fs.readFileSync(seen, "utf8"));
		expect(env).not.toHaveProperty("GH_TOKEN");
		expect(env).not.toHaveProperty("CLAUDE_CODE_SESSION_ID");
		expect(env).not.toHaveProperty("WFC_PLUGIN_ROOT");
		expect(env.GH_CONFIG_DIR).toContain(path.join(tmp, "trial"));
		expect(env.GIT_ALLOW_PROTOCOL).toBe("file");
	});
});
