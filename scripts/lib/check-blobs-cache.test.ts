// @vitest-environment node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	configureIdentity,
	dir,
	REPO,
	registerScratchDir,
} from "./check-testkit.ts";
import { defineTemplate } from "./git-fixture.ts";
import { copyRequireClosure } from "./require-closure-testkit.ts";
import { runInProcess } from "./run-in-process.js";

registerScratchDir();

describe("--against with the blobs materialisation", () => {
	describe("the baseline cache (#6226)", () => {
		const seededCacheRepo = defineTemplate((root) => {
			configureIdentity(root);
			const put = (rel: string, text: string) => {
				fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
				fs.writeFileSync(path.join(root, rel), text);
			};
			put(
				"scripts/fixture-check.js",
				`const fs = require("node:fs");
const p = require("node:path");
const { runCheck } = require("./lib/check.js");
runCheck({
  name: "fixture",
  usage: "node fixture-check.js [--against <rev>]",
  valueFlags: ["--root"],
  against: {
    profile: process.env.FIXTURE_PROFILE || "guard-test-isolation",
    materialise: "blobs",
    baseline: process.env.FIXTURE_LAZY ? "lazy" : "always",
    baselineCode: "rev",
    pathspecs: () => [process.env.FIXTURE_PATHSPEC || "wanted"],
    baselineInputs: () => ({}),
  },
  run(ctx) {
    if (ctx.isBaselineSide() && process.env.FIXTURE_UNREADABLE_BASELINE)
      ctx.broken("BASELINE-READ");
    if (process.env.FIXTURE_FAULT) ctx.fail("FIXTURE-FAULT", "a fault both sides carry");
    const root = ctx.value("--root", process.cwd());
    const read = (d) => fs.existsSync(p.join(root, d))
      ? fs.readdirSync(p.join(root, d)).map((n) => d + "/" + n + "=" + fs.readFileSync(p.join(root, d, n), "utf8"))
      : [];
    return { okLine: "SEEN " + [...read("wanted"), ...read("other")].join(" ") };
  },
});
`,
			);
			copyRequireClosure(root, REPO, ["scripts/lib/check.js"]);
			put("wanted/a.txt", "one");
			put("other/b.txt", "two");
			execFileSync("git", ["add", "-A"], { cwd: root });
			execFileSync("git", ["commit", "-qm", "seed"], { cwd: root });
		});

		const buildCacheRepo = () => {
			const root = seededCacheRepo.instantiate(
				fs.mkdtempSync(path.join(dir, "cacherepo-")),
			);
			const git = (...args: string[]) =>
				spawnSync("git", args, { cwd: root, encoding: "utf8" });
			const put = (rel: string, text: string) =>
				fs.writeFileSync(path.join(root, rel), text);
			const runAgainstHead = (env: Record<string, string> = {}) => {
				const r = runInProcess(
					path.join(root, "scripts", "fixture-check.js"),
					["--against", "HEAD", "--json"],
					{ cwd: root, env: { ...process.env, GITHUB_ACTIONS: "", ...env } },
				);
				return {
					status: r.status,
					out: `${r.stdout}${r.stderr}`,
					stdout: r.stdout,
				};
			};
			return { root, git, put, runAgainstHead };
		};

		const unreadable = { FIXTURE_UNREADABLE_BASELINE: "1" };

		it("gives a second run on the same HEAD tree the identical envelope, without re-reading the baseline", () => {
			const { runAgainstHead } = buildCacheRepo();
			const first = runAgainstHead();
			expect(first.status).toBe(0);
			expect(JSON.parse(first.stdout).baselineSummary).toBe(
				"OK: SEEN wanted/a.txt=one",
			);
			const second = runAgainstHead(unreadable);
			expect(second.status).toBe(0);
			expect(JSON.parse(second.stdout)).toEqual(JSON.parse(first.stdout));
		});

		it("misses on a changed profile, pathspec or HEAD tree", () => {
			const { git, put, runAgainstHead } = buildCacheRepo();
			expect(runAgainstHead().status).toBe(0);
			const misses = (env: Record<string, string>) => {
				const r = runAgainstHead({ ...env, ...unreadable });
				expect(r.status).toBe(2);
				expect(r.out).toContain("BASELINE-READ");
			};
			misses({ FIXTURE_PROFILE: "context-budget" });
			misses({ FIXTURE_PATHSPEC: "other" });
			put("wanted/a.txt", "uno");
			git("commit", "-qam", "change");
			misses({});
		});

		it("caches a lazy spec that names its inputs, once the index carries a gating fault (#7315)", () => {
			const { runAgainstHead } = buildCacheRepo();
			const lazyFault = { FIXTURE_LAZY: "1", FIXTURE_FAULT: "1" };
			const first = runAgainstHead(lazyFault);
			expect(JSON.parse(first.stdout).baselineSummary).toMatch(/^WARN|^FAIL/);
			const second = runAgainstHead({ ...lazyFault, ...unreadable });
			expect(second.status).toBe(first.status);
			expect(JSON.parse(second.stdout)).toEqual(JSON.parse(first.stdout));
		});

		it("reads no baseline for a lazy spec whose index carries no gating fault (#7315)", () => {
			const { runAgainstHead } = buildCacheRepo();
			const r = runAgainstHead({ FIXTURE_LAZY: "1", ...unreadable });
			expect(r.status).toBe(0);
			expect(JSON.parse(r.stdout).baselineSummary).toMatch(/^unread/);
		});

		it("reads an unreadable entry as a miss, never an error", () => {
			const { root, runAgainstHead } = buildCacheRepo();
			const first = runAgainstHead();
			const store = path.join(root, ".git", "workflow-core", "baseline-cache");
			for (const name of fs.readdirSync(store))
				fs.writeFileSync(path.join(store, name), "{ not json");
			const again = runAgainstHead();
			expect(again.status).toBe(0);
			expect(JSON.parse(again.stdout)).toEqual(JSON.parse(first.stdout));
			expect(runAgainstHead(unreadable).status).toBe(0);
		});
	});
});
