// @vitest-environment node
// #4297

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	HOOKS,
	renderHookShim,
} from "../../../../scripts/lib/adopter-skeleton.js";
import { isCutOver } from "../../../../scripts/lib/cutover.js";
import { parseSeatAliases } from "../../../../scripts/lib/seat-aliases.js";
import { shellQuote } from "../../../../scripts/lib/sh-quote.mts";
import {
	BASHRC,
	cleanRun,
	HAS_GITLEAKS,
	IDEA,
	IGNORE_BLOCK,
	newRepoSuite,
	pinned,
	RUN_TIMEOUT_MS,
	readEndState,
	readIgnoredScratch,
	sandbox,
	statusOf,
	TIDES_APPENDED,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js on an empty project", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"takes it from nothing to a pushed, adopted private repo holding one unassigned map (#2460)",
		() => {
			const s = sandbox({ seedLabels: false });
			const r = s.run();
			expect(r.stderr).toBe("");
			expect(r.status, r.stdout).toBe(0);
			expect(readEndState(s)).toEqual(
				cleanRun(false, { hooks: false }).goldenEnd,
			);

			for (const step of [
				"preflight",
				"github repo",
				"clone",
				"bashrc",
				"hook packages",
				"init-adopter",
				"first map",
				"project",
				"plugin reads",
				"commit",
				"push",
			])
				expect(statusOf(r.stdout, step), step).toBe("done");
			expect(r.stdout).toContain("core v1.10.0");
			expect(
				r.stdout.slice(
					r.stdout.indexOf("init-adopter   done — pinned to v1.10.0"),
					r.stdout.indexOf("first map "),
				),
			).toContain(
				[
					"  probe    sub-issues, dependencies: not probed — the tracker has no issue yet",
					"  probe    repos/lucmoseley/tides/actions/runs?per_page=1: reachable",
					"  probe    repos/lucmoseley/tides/pulls?per_page=1: reachable",
					"",
				].join("\n"),
			);
			const pin = pinned(s.home, "v1.10.0");
			expect(
				fs.readFileSync(path.join(s.clone, ".claude/workflow-core.md"), "utf8"),
			).toContain(`node ${shellQuote(pin)}/scripts/`);
			for (const hook of HOOKS)
				expect(
					fs.readFileSync(path.join(s.clone, ".husky", hook), "utf8"),
				).toBe(renderHookShim(hook));

			expect(fs.readFileSync(s.rc, "utf8")).toBe(
				`${BASHRC}\n${TIDES_APPENDED}\n`,
			);
			expect(
				parseSeatAliases(fs.readFileSync(s.rc, "utf8"), s.home).map(
					(a) => a.alias,
				),
			).toEqual(["td1", "td2", "td3"]);
			expect(
				JSON.parse(
					fs.readFileSync(
						path.join(s.clone, ".claude/workflow-core.json"),
						"utf8",
					),
				).refillPanel,
			).toBe(true);
			const start = `${BASHRC}\n`.split("\n").length;
			const [backup] = s.readBackups();
			expect(s.readBackups()).toHaveLength(1);
			expect(fs.readFileSync(path.join(s.home, backup), "utf8")).toBe(BASHRC);
			expect(r.stdout).toContain(
				`bashrc         done — ${s.rc} lines ${start}-${start + 6}, backed up to ${path.join(s.home, backup)}\n${TIDES_APPENDED.replace(/^/gm, "  ")}\n`,
			);
			expect(r.stdout).not.toContain("warning:");

			const gh = s.readState();
			expect(gh.private).toBe(true);
			expect(gh.issues).toHaveLength(1);
			const [map] = gh.issues;
			expect(map.number).toBe(1);
			expect(map.title).toBe("tides: a tide-table app");
			expect(map.labels.sort()).toEqual([
				"origin:wayfinder",
				"takes:wayfinder",
				"wayfinder:map",
			]);
			expect(map.assignees).toEqual([]);
			expect(map.body).toMatch(
				/## Destination\n\nNot named yet — the first session grills it\n/,
			);
			expect(map.body).toContain(IDEA);
			expect(map.body).toContain(
				"/wayfinder Chart the map on #1. It holds my idea and no destination yet: fill that issue as the map rather than creating a new one.",
			);
			expect(map.body).not.toContain("commands.test");
			expect(map.body).toMatch(/^Standalone: /m);

			const tail = r.stdout.trimEnd().split("\n").slice(-4);
			expect(tail[0]).toBe("Open a new terminal tab and run: td2");
			expect(r.stdout).not.toContain("Once per machine");
			expect(tail[3]).toBe(
				"/wayfinder Chart the map on #1. It holds my idea and no destination yet: fill that issue as the map rather than creating a new one.",
			);

			expect(s.git("config", "--get", "remote.origin.url")).toBe(
				"https://github.com/lucmoseley/tides.git",
			);
			expect(s.git("rev-parse", "origin/main")).toBe(
				s.git("rev-parse", "HEAD"),
			);
			expect(s.git("status", "--porcelain", "--untracked-files=all")).toBe(
				"?? .claude/settings.local.json",
			);
			expect(readIgnoredScratch(s)).toBe(
				"private/x\n.claude/tmp/x\n.claude/worktrees/x\n",
			);
			expect(s.git("show", "HEAD:.gitignore")).toBe(
				`/node_modules\n${IGNORE_BLOCK}`.trimEnd(),
			);

			const config = JSON.parse(
				fs.readFileSync(
					path.join(s.clone, ".claude/workflow-core.json"),
					"utf8",
				),
			);
			expect(config.modules ?? []).toEqual([]);
			expect(isCutOver(s.clone)).toBe(true);
			expect(config.commands ?? {}).toEqual({});
			const claude = fs.readFileSync(path.join(s.clone, "CLAUDE.md"), "utf8");
			expect(claude).toContain(
				"tides — A tide-table app for surfers, for the founder's own surf trips. Founder: Test Founder.",
			);
			expect(claude).toContain(
				"State: pre-launch — the way is being charted on #1 (tides: a tide-table app).",
			);

			expect(s.git("show", "HEAD:docs/code-standards.md")).toBe(
				[
					"# Code standards — tides",
					"",
					"This repo's own choices beside the plugin's standards base, which holds every rule and its §-id. `/code-review`'s Standards axis reads both.",
					"",
					"## Primitives",
					"",
					"This repo's own primitives, beside the base's table.",
					"",
					"| Job | Primitive | Exemplar | Rule | Enforcing check |",
					"|---|---|---|---|---|",
				].join("\n"),
			);

			const local = JSON.parse(
				fs.readFileSync(
					path.join(s.clone, ".claude/settings.local.json"),
					"utf8",
				),
			);
			expect(local.permissions.allow).toEqual(
				[".claude", ".claude2", ".claude3"].map(
					(d) => `Read(/${s.home}/${d}/plugins/cache/**)`,
				),
			);
			expect(s.git("ls-files", ".claude/settings.local.json")).toBe("");
			const saved = JSON.parse(
				fs.readFileSync(path.join(s.clone, ".git/new-repo.json"), "utf8"),
			);
			expect(saved.repo).toBe("lucmoseley/tides");
			expect(saved.idea).toBe(IDEA);
			expect(s.git("ls-files", ".git")).toBe("");
		},
		4 * RUN_TIMEOUT_MS,
	);
});
