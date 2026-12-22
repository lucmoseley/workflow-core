// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildUrlSource,
	check,
	dir,
	git,
	overrideEnv,
	pointRepoAt,
	remote,
	repo,
	setUpReleasePin,
	writeMarketplace,
	writePlugin,
} from "./lib/release-pin-testkit.ts";

setUpReleasePin();

describe("check-release-pin", () => {
	describe("#4675: a bump whose tag is not yet cut, on the sweep", () => {
		const Now = Date.parse("2026-11-08T12:00:00Z");

		const commitAt = (msg: string, hours: number) => {
			const date = `${Math.floor(Now / 1000 - hours * 3600)} +0000`;
			execFileSync("git", ["commit", "-qam", msg, "--date", date], {
				cwd: repo,
				env: { ...process.env, GIT_COMMITTER_DATE: date },
			});
		};

		const bump = (hours: number) => {
			writePlugin("1.2.3");
			writeMarketplace(buildUrlSource("v1.2.3"));
			commitAt("bump", hours);
		};

		beforeEach(() => {
			writePlugin("1.2.2");
			writeMarketplace(buildUrlSource("v1.2.2"));
			commitAt("release 1.2.2", 100);
			git(repo, "tag", "v1.2.2");
			git(repo, "push", "-q", "origin", "v1.2.2");
			overrideEnv({
				GITHUB_ACTIONS: "true",
				WFC_NOW: new Date(Now).toISOString(),
			});
		});

		it("skips as pending, naming when the cut falls due and both ways out", () => {
			bump(1);
			const r = check("--require-remote");
			expect(r.status).toBe(0);
			expect(r.out).toContain("v1.2.3 is a bump whose release is pending");
			expect(r.out).toContain("falls due within 23h");
			expect(r.out).toContain("git push origin v1.2.3");
			expect(r.out).toContain("release-plugin.js");
		});

		it("fails TAG-UNRESOLVED once the bump was committed 24h ago or more", () => {
			bump(24);
			const r = check("--require-remote");
			expect(r.status).toBe(1);
			expect(r.tags()).toEqual(["TAG-UNRESOLVED"]);
			expect(r.out).toContain("git push origin v1.2.3");
			expect(r.out).not.toContain("pending");
		});

		it("dates the bump from its own commit, not a later commit over it", () => {
			bump(25);
			fs.writeFileSync(path.join(repo, "later.txt"), "x");
			git(repo, "add", "later.txt");
			commitAt("later", 1);
			const r = check("--require-remote");
			expect(r.status).toBe(1);
			expect(r.tags()).toEqual(["TAG-UNRESOLVED"]);
			expect(r.out).toContain("git push origin v1.2.3");
			expect(r.out).toContain("release-plugin.js");
		});

		it("dates the bump from its own commit, not a later reformat of the pin line", () => {
			bump(25);
			const at = path.join(repo, ".claude-plugin", "marketplace.json");
			fs.writeFileSync(
				at,
				JSON.stringify(JSON.parse(fs.readFileSync(at, "utf8")), null, "\t"),
			);
			commitAt("reformat", 1);
			const r = check("--require-remote");
			expect(r.status).toBe(1);
			expect(r.tags()).toEqual(["TAG-UNRESOLVED"]);
			expect(r.out).toContain("git push origin v1.2.3");
			expect(r.out).toContain("release-plugin.js");
		});

		it("fails TAG-UNRESOLVED on a fresh pin that is not ahead of the newest cut tag", () => {
			git(repo, "tag", "v1.3.0");
			git(repo, "push", "-q", "origin", "v1.3.0");
			bump(1);
			const r = check("--require-remote");
			expect(r.status).toBe(1);
			expect(r.tags()).toEqual(["TAG-UNRESOLVED"]);
			expect(r.out).not.toContain("pending");
			expect(r.out).toContain("git push origin v1.2.3");
			expect(r.out).toContain("release-plugin.js");
		});

		it("fails TAG-UNRESOLVED in a shallow clone, which cannot date the bump", () => {
			bump(1);
			const shallow = path.join(dir, "shallow");
			git(dir, "clone", "-q", "--depth", "1", `file://${repo}`, shallow);
			pointRepoAt(shallow);
			const r = check("--require-remote");
			expect(r.status).toBe(1);
			expect(r.tags()).toEqual(["TAG-UNRESOLVED"]);
			expect(r.out).toContain(`git push file://${remote} v1.2.3`);
			expect(r.out).toContain("release-plugin.js");
		});

		it("fails TAG-UNPUSHED at once where the tag was cut here, naming the push", () => {
			overrideEnv({ WFC_NOW: new Date(Now).toISOString() });
			bump(1);
			git(repo, "tag", "v1.2.3");
			const r = check("--require-remote");
			expect(r.status).toBe(1);
			expect(r.tags()).toEqual(["TAG-UNPUSHED"]);
			expect(r.out).toContain("git push origin v1.2.3");
		});

		it("fails TAG-UNCUT at once on a local run, which can cut", () => {
			overrideEnv({ WFC_NOW: new Date(Now).toISOString() });
			bump(1);
			const r = check();
			expect(r.status).toBe(1);
			expect(r.tags()).toEqual(["TAG-UNCUT"]);
			expect(r.out).toContain("release-plugin.js");
		});
	});
});
