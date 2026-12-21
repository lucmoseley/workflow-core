// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	dir,
	dryRunAdopter,
	git,
	manifests,
	priorRelease,
	run,
	write,
} from "./lib/release-plugin-testkit.ts";
import { buildMigrationNote } from "./lib/release-walk-testkit.ts";

describe("release-plugin", () => {
	it("runs the core's suite and a note's Verify under one throwaway CLAUDE_CONFIG_DIR, not the caller's own (#135)", () => {
		const foundersConfigRoot = fs.mkdtempSync(
			path.join(os.tmpdir(), "founder-claude-config-"),
		);
		try {
			const foundersConfig = path.join(foundersConfigRoot, ".claude");
			write(
				".claude/workflow-core.json",
				JSON.stringify({
					founder: "F",
					commands: {
						test: 'echo "$CLAUDE_CONFIG_DIR" > core-config-dir.txt',
					},
				}),
			);
			priorRelease("v1.0.0");
			manifests("2.0.0", "v2.0.0");
			write(
				"migrations/v2.0.0.md",
				buildMigrationNote('echo "$CLAUDE_CONFIG_DIR" > note-config-dir.txt'),
			);
			git("add", "--all");
			git("commit", "-qm", "capture CLAUDE_CONFIG_DIR at verify time");

			const r = run({ CLAUDE_CONFIG_DIR: foundersConfig });
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			const coreSeen = fs
				.readFileSync(path.join(dir, "core-config-dir.txt"), "utf8")
				.trim();
			const noteSeen = fs
				.readFileSync(path.join(dir, "note-config-dir.txt"), "utf8")
				.trim();
			expect(coreSeen).not.toBe(foundersConfig);
			expect(noteSeen).not.toBe(foundersConfig);
			expect(coreSeen).toBe(noteSeen);
		} finally {
			fs.rmSync(foundersConfigRoot, { recursive: true, force: true });
		}
	});

	it("refuses a major bump with no migrations note, naming the note it expects", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		git("add", "--all");
		git("commit", "-qm", "bump to a major with no note");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/2\.0\.0 is a major bump over v1\.0\.0 and ships no migrations\/v2\.0\.0\.md/,
		);
	});

	it("refuses a cut below the newest migration note, naming the release that note describes (#5276)", () => {
		priorRelease("v2.3.3");
		write("migrations/v2.5.0.md", buildMigrationNote("true"));
		git("add", "--all");
		git("commit", "-qm", "a note for a later release");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/migrations\/v2\.5\.0\.md is ahead of v2\.3\.4 — cut v2\.5\.0/,
		);
		expect(git("tag", "--list", "v2.3.4")).toBe("");
	});

	it("refuses a malformed note, naming it", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write(
			"migrations/v2.0.0.md",
			"# v2.0.0\n\n## What changed\n\nonly one section\n",
		);
		git("add", "--all");
		git("commit", "-qm", "bump with a malformed note");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/migrations\/v2\.0\.0\.md is malformed/);
	});

	it("refuses a note whose manual step carries no type, naming the bullet (#246)", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write(
			"migrations/v2.0.0.md",
			buildMigrationNote("true").replace(
				"- [notice] none",
				"- [ ] undo the thing by hand",
			),
		);
		git("add", "--all");
		git("commit", "-qm", "bump with an untyped manual step");
		const r = run();
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(/migrations\/v2\.0\.0\.md is malformed/);
		expect(r.stderr).toMatch(/undo the thing by hand/);
	});

	it("refuses where a required note's Verify fails, naming the version and tagging nothing, and passes a note through when it succeeds", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write("migrations/v2.0.0.md", buildMigrationNote("exit 1"));
		git("add", "--all");
		git("commit", "-qm", "bump with a note whose Verify fails");
		const failing = run();
		expect(failing.status).toBe(1);
		expect(failing.stderr).toMatch(/v2\.0\.0's note Verify failed/);
		expect(git("tag", "--list", "v2.0.0")).toBe("");

		write(
			"migrations/v2.0.0.md",
			fs
				.readFileSync(path.join(dir, "migrations/v2.0.0.md"), "utf8")
				.replace("exit 1", "true"),
		);
		git("commit", "-qam", "fix the note's Verify");
		expect(run().status).toBe(0);
		expect(git("tag", "--list", "v2.0.0")).toBe("v2.0.0");
	});

	it("runs a note's Verify with WFC_PLUGIN_ROOT naming the core being released, as the upgrade walk does; the failing-Verify case above is its negative (#8200)", () => {
		priorRelease("v1.0.0");
		manifests("2.0.0", "v2.0.0");
		write(
			"migrations/v2.0.0.md",
			buildMigrationNote(
				'test "$(cd "$WFC_PLUGIN_ROOT" && pwd -P)" = "$(pwd -P)"',
			),
		);
		git("add", "--all");
		git("commit", "-qm", "bump with a note whose Verify reads the plugin root");
		const r = run({ WFC_PLUGIN_ROOT: "/no/such/plugin-root" });
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(git("tag", "--list", "v2.0.0")).toBe("v2.0.0");
	});

	it("skips the dry-run adopter check by default", () => {
		const ok = run();
		expect(ok.status).toBe(0);
		expect(ok.stdout).toContain("adopter walk: SKIPPED");
	});

	it("refuses a --dry-run-adopter path that is not a directory, naming the path (#296)", () => {
		const r = dryRunAdopter("/no/such/adopter");
		expect(r.status).toBe(1);
		expect(r.stderr).toMatch(
			/--dry-run-adopter \/no\/such\/adopter is not a directory/,
		);
	});
});
