// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readGuardErrorsLog } from "./lib/guard-errors-log-testkit.ts";
import { REPO_CHECKS } from "./lib/repo-checks-registry.js";
import {
	ALL,
	fixture,
	ids,
	job,
	ROADMAP_ONLY,
	run,
	TRACKED,
	temps,
} from "./lib/repo-checks-testkit.ts";
import { runInProcessAsync } from "./lib/run-in-process.js";

describe("repo-checks: gates and order", () => {
	it("launches every entry but the adopter-only ones once in workflow-core, one at a time in the registry's order, a check asked for its --json envelope and a reporter for nothing", () => {
		const f = fixture({ config: ALL });
		const r = run(f, { launch: "spawned" });
		expect(r.status).toBe(0);
		expect(ids(f.launched())).toEqual(
			REPO_CHECKS.filter((e) => !e.gate.adopter).map((e) => e.id),
		);
		expect(f.result().jobs.map((j: { job: string }) => j.job)).toEqual(
			REPO_CHECKS.map((e) => e.id),
		);
		const argv = Object.fromEntries(
			f.launched().map(([id, ...args]) => [id, args]),
		);
		expect(argv["roadmap-valid"]).toEqual(["--tree", "--json"]);
		expect(argv.drift).toEqual(["--json"]);
		expect(argv["manual-staleness"]).toEqual([]);
		expect(readGuardErrorsLog(f.config)).toBe("");
	});

	it("records a module-off, input-absent, key-absent or tracker-less gate SKIP with its reason and launches nothing for it", () => {
		const f = fixture({
			config: { contract: 1, founder: "F", modules: [] },
		});
		const r = run(f);
		expect(r.status).toBe(0);
		expect(f.launched()).toEqual([]);
		expect(job(f, "superseded")).toMatchObject({
			outcome: "SKIP",
			summary: expect.stringContaining('module "governance" is off'),
		});
		expect(job(f, "doc-map").summary).toContain("keeps no docs/doc-map.md");
		expect(job(f, "retro").summary).toContain('no "retro" key');
		expect(job(f, "criteria").summary).toContain("no tracker resolves");
		expect(
			f.result().jobs.every((j: { outcome: string }) => j.outcome === "SKIP"),
		).toBe(true);
	});

	it("runs the core-only re-measure reporter in workflow-core and SKIPs it in an adopter (#1625)", () => {
		const adopter = fixture({ config: ROADMAP_ONLY, core: false });
		run(adopter);
		expect(ids(adopter.launched())).not.toContain("remeasure");
		expect(job(adopter, "remeasure")).toMatchObject({
			outcome: "SKIP",
			summary: "SKIP: this repo is not workflow-core itself",
		});
		const core = fixture({ config: ROADMAP_ONLY, core: true });
		run(core);
		expect(ids(core.launched())).toContain("remeasure");
	});

	it("runs the whole-suite median reporter in a tracked adopter and SKIPs it in workflow-core (#8389)", () => {
		const adopter = fixture({ config: TRACKED, core: false });
		run(adopter);
		expect(ids(adopter.launched())).toContain("whole-suite-median");
		const core = fixture({ config: ALL });
		run(core);
		expect(ids(core.launched())).not.toContain("whole-suite-median");
		expect(job(core, "whole-suite-median")).toMatchObject({
			outcome: "SKIP",
			summary:
				"SKIP: this repo is workflow-core itself, whose suite check-suite-budget.js judges",
		});
	});

	it("runs the suite-size drift check in workflow-core and SKIPs it in an adopter", () => {
		const adopter = fixture({ config: ROADMAP_ONLY, core: false });
		run(adopter);
		expect(ids(adopter.launched())).not.toContain("suite-size");
		expect(job(adopter, "suite-size")).toMatchObject({
			outcome: "SKIP",
			summary: "SKIP: this repo is not workflow-core itself",
		});
		const core = fixture({ config: ROADMAP_ONLY, core: true });
		run(core);
		expect(ids(core.launched())).toContain("suite-size");
	});

	it("runs the red-suite reporter in an adopter tracking the shipped CI workflow, SKIPs it in one that does not, and runs it in workflow-core", () => {
		const Ci = ".github/workflows/workflow-core-ci.yml";
		const tracking = fixture({ config: ROADMAP_ONLY, tracked: [Ci] });
		run(tracking);
		expect(ids(tracking.launched())).toContain("red-suite");
		const untracked = fixture({ config: ROADMAP_ONLY, inputs: [Ci] });
		run(untracked);
		expect(ids(untracked.launched())).not.toContain("red-suite");
		expect(job(untracked, "red-suite")).toMatchObject({
			outcome: "SKIP",
			summary: `SKIP: this repo tracks no ${Ci}`,
		});
		const core = fixture({ config: ROADMAP_ONLY, core: true });
		run(core);
		expect(ids(core.launched())).toContain("red-suite");
	});

	it("launches an input-gated check in workflow-core with its input missing rather than SKIPping it, and SKIPs it in an adopter (#1722)", () => {
		const core = fixture({ config: ROADMAP_ONLY, core: true });
		run(core);
		const adopter = fixture({ config: ROADMAP_ONLY, core: false });
		run(adopter);
		for (const [id, input] of [
			["machinery", "docs/machinery-superseded.json"],
			["instruction-surface", "scripts/instruction-surface-anchors.json"],
		]) {
			expect(ids(core.launched())).toContain(id);
			expect(job(core, id).outcome).not.toBe("SKIP");
			expect(ids(adopter.launched())).not.toContain(id);
			expect(job(adopter, id)).toMatchObject({
				outcome: "SKIP",
				summary: `SKIP: this repo keeps no ${input}`,
			});
		}
	});

	it("runs the tracker checks a declared tracker opens, skipping the one that also needs the roadmap", () => {
		const f = fixture({
			config: { contract: 1, founder: "F", tracker: "o/r", modules: [] },
		});
		run(f);
		expect(ids(f.launched())).toEqual(
			REPO_CHECKS.filter(
				(e) => e.gate.tracker && !e.gate.modules?.includes("roadmap"),
			).map((e) => e.id),
		);
		expect(job(f, "drift").summary).toContain('module "roadmap" is off');
	});
});

describe("repo-checks: hand commands", () => {
	it.each(REPO_CHECKS.filter((e) => e.since).map((e) => [e.id, e.script]))(
		"knows the --all its hand route appends for %s, refusing it beside --since as a bad invocation",
		async (_id, script) => {
			const home = fs.mkdtempSync(path.join(os.tmpdir(), "repo-checks-hand-"));
			temps.push(home);
			const r = await runInProcessAsync(
				path.join(__dirname, script),
				["--all", "--since", "1"],
				{
					env: {
						...process.env,
						CLAUDE_CONFIG_DIR: home,
						CLAUDE_PROJECT_DIR: home,
						WFC_GH: path.join(home, "no-gh"),
					},
				},
			);
			expect(r.status).toBe(2);
			expect(r.stdout + r.stderr).toContain(
				"--since and --all contradict each other; pass one",
			);
		},
	);
});
