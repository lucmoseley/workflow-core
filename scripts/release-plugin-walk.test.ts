// @vitest-environment node
// full-sweep-only: #6300

import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stubGhScript } from "./lib/gh-stub.ts";
import {
	buildAdopter,
	publishAdopter,
	releaseRepoFixture,
	withHelperCheck,
} from "./lib/release-walk-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";

const repo = releaseRepoFixture();

const readSnapshot = (root: string) =>
	fs
		.readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile() || e.isSymbolicLink())
		.map((e) => path.relative(root, path.join(e.parentPath, e.name)))
		.sort()
		.map((rel) => {
			const at = path.join(root, rel);
			return [
				rel,
				fs.lstatSync(at).isSymbolicLink()
					? `-> ${fs.readlinkSync(at)}`
					: fs.readFileSync(at, "utf8"),
			];
		});

describe("a release's trial run from the render (#6300)", () => {
	let tmp: string;
	let adopter: string;
	let r: ReturnType<typeof repo.release>;
	let before: string[][];
	let cwds: string[];
	let ghCalls: string;
	let claudeLog: string;
	const registries = ["known_marketplaces.json", "installed_plugins.json"];
	let callerConfig: string;

	beforeAll(() => {
		const log = (at: string) => path.join(at, "verify-cwds.log");
		tmp = repo.setUp({
			verify: (at) =>
				`node -e ${shellQuote(`require("node:fs").appendFileSync(${JSON.stringify(log(at))}, process.cwd() + "\\n")`)} && git check-ignore -q notes/x`,
			residue: '{"labels": true}',
		});

		adopter = buildAdopter(tmp, "v1.0.0");
		fs.writeFileSync(
			path.join(adopter, ".claude/workflow-core.json"),
			JSON.stringify({
				contract: 1,
				founder: "F",
				tracker: "someone/their-real-repo",
				commands: { helper_check: "node check.js" },
			}),
		);
		withHelperCheck(adopter, "process.exit(0);");
		fs.writeFileSync(path.join(adopter, ".gitignore"), "notes/\n");
		fs.mkdirSync(path.join(adopter, "hooks"));
		fs.writeFileSync(
			path.join(adopter, "hooks/pre-commit"),
			"#!/bin/sh\nWFC_PLUGIN_ROOT=/some/old/checkout\nexit 0\n",
			{ mode: 0o755 },
		);
		fs.rmSync(path.join(adopter, ".husky/pre-commit"));
		fs.symlinkSync(
			"../hooks/pre-commit",
			path.join(adopter, ".husky/pre-commit"),
		);

		callerConfig = path.join(tmp, "caller-claude");
		fs.mkdirSync(path.join(callerConfig, "plugins"), { recursive: true });
		for (const f of registries)
			fs.writeFileSync(
				path.join(callerConfig, "plugins", f),
				JSON.stringify({ untouched: true }),
			);
		claudeLog = path.join(tmp, "claude-calls.log");
		const claude = path.join(tmp, "claude");
		fs.writeFileSync(
			claude,
			`#!/bin/sh\necho "$*" >> ${shellQuote(claudeLog)}\nexit 0\n`,
			{ mode: 0o755 },
		);
		const ghRecord = path.join(tmp, "gh-calls.txt");
		const stub = stubGhScript(
			tmp,
			`#!/bin/sh\nprintf '%s\\n' "$*" >> ${shellQuote(ghRecord)}\nexit 0\n`,
		);

		publishAdopter(tmp, adopter);
		fs.writeFileSync(path.join(adopter, "check.js"), "process.exit(1);");
		before = readSnapshot(adopter);
		r = repo.release({
			CLAUDE_CONFIG_DIR: callerConfig,
			WFC_CLAUDE_BIN: claude,
			PATH: `${path.dirname(stub.gh)}:${process.env.PATH}`,
		});
		cwds = fs.readFileSync(log(tmp), "utf8").trim().split("\n");
		ghCalls = fs.existsSync(ghRecord) ? fs.readFileSync(ghRecord, "utf8") : "";
	});
	afterAll(() => repo.tearDown());

	it("passes, reporting the walk's own output under its line", () => {
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		const walk = r.stdout.slice(r.stdout.indexOf("adopter trial: "));
		expect(walk).toMatch(/^adopter trial: adopter, \d+ s\n/);
		expect(walk).toContain("  verified v2.0.0");
		expect(repo.git("tag", "--list", "v2.0.0")).toBe("v2.0.0");
	});

	it("runs the note's Verify in the core, then in a copy of the adopter (#296, #780)", () => {
		expect(cwds).toHaveLength(2);
		expect(cwds[0]).toBe(fs.realpathSync(repo.at.dir));
		expect(cwds[1]).toMatch(/plugin-release-[^/]+\/trial\/adopter$/);
	});

	it("leaves the adopter's own tree and git history, its symlinks included, byte-identical (#291, #296)", () => {
		expect(r.stdout).toMatch(/rewrote\s+\.husky\/pre-commit/);
		expect(readSnapshot(adopter)).toEqual(before);
	});

	it("makes no gh label call and shells out to claude not at all, leaving the caller's registry alone (#117, #1501)", () => {
		expect(ghCalls).not.toMatch(/\blabel\b/);
		expect(r.stdout).toContain(
			"skipped the labels — --offline syncs no labels",
		);
		expect(fs.existsSync(claudeLog)).toBe(false);
		for (const f of registries)
			expect(
				fs.readFileSync(path.join(callerConfig, "plugins", f), "utf8"),
			).toBe(JSON.stringify({ untouched: true }));
	});

	it("tries what origin/main holds, not the checkout's uncommitted edit: a helper check importing through the resolver passes (#464)", () => {
		expect(r.stdout).toContain("ran helper_check, commit");
	});
});
