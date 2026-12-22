// @vitest-environment node

import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildUrlSource,
	check,
	dir,
	git,
	overrideEnv,
	remote,
	repo,
	setUpReleasePin,
	writeMarketplace,
	writePlugin,
} from "./lib/release-pin-testkit.ts";

setUpReleasePin();

describe("check-release-pin", () => {
	it("skips a pin that names a branch rather than a release tag, when the version is not ahead", () => {
		git(repo, "tag", "v1.2.3");
		git(repo, "push", "-q", "origin", "v1.2.3");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		const out = check().out;
		expect(out).toContain("SKIP");
		expect(out).toContain("not a release tag");
	});

	it("fails VERSION-AHEAD when a branch-pinned plugin.json is ahead of every cut tag, naming both versions and offering a ref repoint or release-plugin.js, never a tag push", () => {
		git(repo, "tag", "v1.2.2");
		git(repo, "push", "-q", "origin", "v1.2.2");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["VERSION-AHEAD"]);
		expect(r.out).toContain("1.2.3");
		expect(r.out).toContain("v1.2.2");
		expect(r.out).toContain("point the ref at v1.2.3");
		expect(r.out).toContain("release-plugin.js");
		expect(r.out).not.toContain("git push origin v1.2.3");
	});

	it("fails VERSION-AHEAD when a SHA-pinned plugin.json is ahead of every cut tag, naming both versions", () => {
		git(repo, "tag", "v1.2.2");
		git(repo, "push", "-q", "origin", "v1.2.2");
		const sha = git(repo, "rev-parse", "HEAD");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: sha });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["VERSION-AHEAD"]);
		expect(r.out).toContain("1.2.3");
		expect(r.out).toContain("v1.2.2");
	});

	it("fails VERSION-AHEAD with a push remedy when the ahead-of tag was already cut here", () => {
		git(repo, "tag", "v1.2.2");
		git(repo, "push", "-q", "origin", "v1.2.2");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		git(repo, "tag", "v1.2.3");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["VERSION-AHEAD"]);
		expect(r.out).toContain("git push origin v1.2.3");
	});

	it("fails VERSION-AHEAD with both remedies under GITHUB_ACTIONS", () => {
		git(repo, "tag", "v1.2.2");
		git(repo, "push", "-q", "origin", "v1.2.2");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		overrideEnv({ GITHUB_ACTIONS: "true" });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["VERSION-AHEAD"]);
		expect(r.out).toContain("git push origin v1.2.3");
		expect(r.out).toContain("point the ref at v1.2.3");
		expect(r.out).toContain("release-plugin.js");
	});

	it("selects the numerically newest of several cut tags, not the lexically last", () => {
		for (const t of ["v1.2.9", "v1.2.10", "v1.1.0"]) {
			git(repo, "tag", t);
			git(repo, "push", "-q", "origin", t);
		}
		writePlugin("1.2.10");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		git(repo, "add", "-A");
		git(repo, "commit", "-qm", "bump");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.tags()).toEqual([]);
	});

	it("fails VERSION-AHEAD naming the true newest of several cut tags", () => {
		for (const t of ["v1.2.9", "v1.2.10", "v1.1.0"]) {
			git(repo, "tag", t);
			git(repo, "push", "-q", "origin", t);
		}
		writePlugin("1.2.11");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		git(repo, "add", "-A");
		git(repo, "commit", "-qm", "bump");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["VERSION-AHEAD"]);
		expect(r.out).toContain("v1.2.10");
	});

	it("skips rather than VERSION-AHEAD when a branch-pinned plugin.json is behind the newest cut tag", () => {
		git(repo, "tag", "v1.2.3");
		git(repo, "push", "-q", "origin", "v1.2.3");
		writePlugin("1.2.0");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		git(repo, "add", "-A");
		git(repo, "commit", "-qm", "downgrade");
		const r = check();
		expect(r.status).toBe(0);
		expect(r.tags()).toEqual([]);
		expect(r.out).toContain("SKIP");
	});

	it("is BROKEN when a branch-pinned plugin.json's version is not X.Y.Z", () => {
		git(repo, "tag", "v1.2.2");
		git(repo, "push", "-q", "origin", "v1.2.2");
		writePlugin("1.3.0-rc.1");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		git(repo, "add", "-A");
		git(repo, "commit", "-qm", "prerelease");
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("not X.Y.Z");
	});

	it("skips a branch-pinned entry when the remote cannot be reached to find the newest cut tag", () => {
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		const r = check("--remote", path.join(dir, "absent"));
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
		expect(r.tags()).toEqual([]);
	});

	it("skips, not VERSION-AHEAD, when a branch-pinned plugin.json matches the newest cut tag", () => {
		git(repo, "tag", "v1.2.3");
		git(repo, "push", "-q", "origin", "v1.2.3");
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		const r = check();
		expect(r.status).toBe(0);
		expect(r.tags()).toEqual([]);
		expect(r.out).toContain("SKIP");
	});

	it("skips a branch-pinned entry when the remote has cut no release tag yet", () => {
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		const out = check().out;
		expect(out).toContain("SKIP");
		expect(out).toContain("not a release tag");
	});

	it("skips a directory-sourced plugin, which pins no tag", () => {
		writeMarketplace({ source: "directory", path: "." });
		const out = check().out;
		expect(out).toContain("SKIP");
		expect(out).toContain("rather than a URL");
	});
});

describe("--pin-only (#4002)", () => {
	it("skips a branch pin, whose only question needs the remote", () => {
		writeMarketplace(buildUrlSource("main"));
		const r = check("--pin-only", "--remote", path.join(dir, "absent"));
		expect(r.status).toBe(0);
		expect(r.out).toContain("which only the remote can judge");
	});
});
