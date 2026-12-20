// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	gitConfig,
	MAINTENANCE_OFF,
	newRepoSuite,
	statusOf,
	useWorlds,
} from "./new-repo-testkit.ts";

newRepoSuite();

describe("new-repo.js --resume after a part-way stop", () => {
	const held = useWorlds(false);

	it("keeps the suite's maintenance switch-off as a world's hooks go off and back on (#1655)", () => {
		const s = held.world.at("clone");
		expect(gitConfig(s.env)).toEqual({
			...MAINTENANCE_OFF,
			"core.hooksPath": "/dev/null",
		});
		held.world.at("clone", { hooks: true });
		expect(gitConfig(s.env)).toEqual({
			...MAINTENANCE_OFF,
			"core.hooksPath": "",
		});
	});

	it("stops, exit 2, where git add refuses the skeleton paths, printing git's message and the manual step", () => {
		const s = held.world.at("plugin reads");
		const lock = path.join(s.clone, ".git/index.lock");
		fs.writeFileSync(lock, "");
		const r = s.resume();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toMatch(
			/^commit {9}STOPPED — git add refused the skeleton paths$/m,
		);
		expect(r.stdout).toContain("index.lock");
		expect(r.stdout).toContain(
			"Manual step: open a new tab, run `td1`, fix it in that session, then re-run from workflow-core: node .claude/skills/new-repo/scripts/new-repo.js --resume tides --no-plugin-install\n",
		);
		fs.rmSync(lock);
		const again = s.resume();
		expect(again.status, again.stdout).toBe(0);
		expect(statusOf(again.stdout, "commit")).toBe("done");
	}, 340_000);

	it("stops, exit 2, on a rejected push, naming the manual step and the --resume command", () => {
		const s = held.world.at("commit");
		fs.writeFileSync(
			path.join(s.sb, "github/lucmoseley/tides.git/hooks/pre-receive"),
			'#!/bin/sh\necho "tides server: main is closed to pushes" >&2\nexit 1\n',
			{ mode: 0o755 },
		);
		const r = s.resume();
		expect(r.status, r.stdout).toBe(2);
		expect(r.stdout).toMatch(/^push {11}STOPPED — the push was rejected$/m);
		expect(r.stdout).toContain("tides server: main is closed to pushes");
		expect(r.stdout).toContain(
			"Manual step: read the rejection above and settle it in ~/tides\nThen re-run: node .claude/skills/new-repo/scripts/new-repo.js --resume tides --no-plugin-install\n",
		);
		expect(() => s.git("rev-parse", "--verify", "-q", "origin/main")).toThrow();
	}, 170_000);
});
