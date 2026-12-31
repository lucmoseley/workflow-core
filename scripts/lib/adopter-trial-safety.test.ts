// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	buildCoreReader,
	git,
	publish,
	tmp,
	trial,
	write,
} from "./adopter-trial-testkit.ts";
import { buildAdopter, publishAdopter } from "./release-walk-testkit.ts";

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
