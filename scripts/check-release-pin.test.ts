// @vitest-environment node

import fs from "node:fs";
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
	it("passes when the pinned tag is on the remote, naming tag and remote", () => {
		git(repo, "tag", "v1.2.3");
		git(repo, "push", "-q", "origin", "v1.2.3");
		const out = check().out;
		expect(out).toContain("OK");
		expect(out).toContain("v1.2.3");
		expect(out).toContain("origin");
	});

	it("fails TAG-UNPUSHED when the tag exists locally but not on the remote, offering git push origin <tag> as the way out", () => {
		git(repo, "tag", "v1.2.3");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["TAG-UNPUSHED"]);
		expect(r.out).toContain("git push origin v1.2.3");
	});

	it("fails TAG-UNCUT when the tag exists nowhere, and names the release command", () => {
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["TAG-UNCUT"]);
		expect(r.out).toContain("release-plugin.js");
	});

	it("fails TAG-UNRESOLVED, not TAG-UNPUSHED, under GITHUB_ACTIONS even when the tag exists locally, naming both ways out: the push and release-plugin.js", () => {
		git(repo, "tag", "v1.2.3");
		overrideEnv({ GITHUB_ACTIONS: "true" });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["TAG-UNRESOLVED"]);
		expect(r.out).toContain("git push origin v1.2.3");
		expect(r.out).toContain("release-plugin.js");
	});

	it("fails TAG-UNRESOLVED, not TAG-UNCUT, under GITHUB_ACTIONS when the tag exists nowhere, naming both ways out: the push and release-plugin.js", () => {
		overrideEnv({ GITHUB_ACTIONS: "true" });
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["TAG-UNRESOLVED"]);
		expect(r.out).toContain("git push origin v1.2.3");
		expect(r.out).toContain("release-plugin.js");
	});

	it("fails PIN-MISMATCH when the ref and plugin.json disagree, naming both versions", () => {
		writeMarketplace(buildUrlSource("v1.2.2"));
		git(repo, "tag", "v1.2.2");
		git(repo, "push", "-q", "origin", "v1.2.2");
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["PIN-MISMATCH"]);
		expect(r.out).toContain("v1.2.2");
		expect(r.out).toContain("1.2.3");
	});

	it("fails NO-ENTRY when the marketplace lists no entry for the plugin", () => {
		writeMarketplace(null);
		const r = check();
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["NO-ENTRY"]);
		expect(r.out).toContain("demo");
	});

	it("skips rather than failing when the remote cannot be reached", () => {
		git(repo, "tag", "v1.2.3");
		const r = check("--remote", path.join(dir, "absent"));
		expect(r.status).toBe(0);
		expect(r.out).toContain("SKIP");
		expect(r.out).toContain("proves nothing");
		expect(r.tags()).toEqual([]);
	});

	it("fails REMOTE-UNREACHABLE under --require-remote, naming persist-credentials and source.url as what to check", () => {
		git(repo, "tag", "v1.2.3");
		const r = check("--remote", path.join(dir, "absent"), "--require-remote");
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["REMOTE-UNREACHABLE"]);
		expect(r.out).toContain("persist-credentials");
		expect(r.out).toContain("source.url");
		expect(r.messages()[0]).toContain("is published");
	});

	it("fails REMOTE-UNREACHABLE under --require-remote on a branch-pinned entry, saying the newest cut tag could not be found", () => {
		writeMarketplace({ source: "url", url: `file://${remote}`, ref: "main" });
		const r = check("--remote", path.join(dir, "absent"), "--require-remote");
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["REMOTE-UNREACHABLE"]);
		expect(r.messages()[0]).toContain("newest cut tag");
	});

	it("does not gate on an unreachable remote under --require-remote --warn", () => {
		git(repo, "tag", "v1.2.3");
		const r = check(
			"--remote",
			path.join(dir, "absent"),
			"--require-remote",
			"--warn",
		);
		expect(r.status).toBe(0);
		expect(r.tags()).toEqual(["REMOTE-UNREACHABLE"]);
		expect(r.out).toContain("could not be reached");
	});

	it("is BROKEN when git cannot be run at all", () => {
		fs.mkdirSync(path.join(dir, "empty-path"));
		overrideEnv({ PATH: path.join(dir, "empty-path") });
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("cannot list this repo's remotes");
	});

	it("--warn reports the fault without gating", () => {
		const r = check("--warn");
		expect(r.status).toBe(0);
		expect(r.out).toContain("never cut");
	});

	it("skips where the repo has no .claude-plugin files", () => {
		fs.rmSync(path.join(repo, ".claude-plugin"), { recursive: true });
		const out = check().out;
		expect(out).toContain("SKIP");
		expect(out).toContain("publishes no plugin");
	});

	it("is BROKEN when marketplace.json will not parse", () => {
		fs.writeFileSync(
			path.join(repo, ".claude-plugin", "marketplace.json"),
			"{ not json",
		);
		const r = check();
		expect(r.status).toBe(2);
		expect(r.out).toContain("marketplace.json");
	});

	it("matches the marketplace URL to a configured remote despite a .git suffix", () => {
		writeMarketplace({
			source: "url",
			url: `file://${remote}.git`,
			ref: "v1.2.3",
		});
		git(repo, "tag", "v1.2.3");
		const r = check();
		expect(r.out).toContain("not on origin");
	});
});

describe("--pin-only (#4002)", () => {
	it("adds --pin-only on a push run alone", () => {
		const step = fs
			.readFileSync(
				path.resolve(__dirname, "../.github/workflows/document-guards.yml"),
				"utf8",
			)
			.split("\n")
			.find((l) => l.includes("run: node scripts/check-release-pin.js"));
		expect(step).toContain("github.event_name == 'push' && '--pin-only' || ''");
	});

	it("passes a pin whose tag is on no remote, under --require-remote", () => {
		const r = check("--pin-only", "--require-remote");
		expect(r.status).toBe(0);
		expect(r.tags()).toEqual([]);
		expect(r.out).toContain("pins v1.2.3, matching plugin.json");
	});

	it("never reaches the remote", () => {
		const r = check(
			"--pin-only",
			"--require-remote",
			"--remote",
			path.join(dir, "absent"),
		);
		expect(r.status).toBe(0);
		expect(r.tags()).toEqual([]);
	});

	it("still fails PIN-MISMATCH", () => {
		writePlugin("1.2.4");
		const r = check("--pin-only");
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["PIN-MISMATCH"]);
	});

	it("still fails NO-ENTRY", () => {
		writeMarketplace(null);
		const r = check("--pin-only");
		expect(r.status).toBe(1);
		expect(r.tags()).toEqual(["NO-ENTRY"]);
	});
});

describe("the sweep step's --require-remote flag", () => {
	const root = path.resolve(__dirname, "..");
	const read = (at: string) => fs.readFileSync(path.join(root, at), "utf8");

	it("is spelled on the step that runs this checker", () => {
		const step = read(".github/workflows/document-guards.yml")
			.split("\n")
			.filter((l) => !l.trimStart().startsWith("#"))
			.find((l) => l.includes("check-release-pin.js"));
		expect(step).toBeDefined();
		expect(step).toContain("--require-remote");
	});

	it("is the spelling the checker reads", () => {
		expect(read("scripts/check-release-pin.js")).toContain(
			'ctx.has("--require-remote")',
		);
	});
});
