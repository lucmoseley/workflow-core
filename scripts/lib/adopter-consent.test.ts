// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	base,
	clearDischargedConsents,
	decline,
	isDeclined,
	readPendingConsent,
	setPendingConsent,
} from "./adopter-consent.js";
import {
	committedRepoTemplate,
	cutWorktree,
	defineTemplate,
} from "./git-fixture.ts";

const repos = defineTemplate(committedRepoTemplate);

let dir = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-consent-"));
	vi.stubEnv("CLAUDE_CONFIG_DIR", path.join(dir, "claude"));
	vi.stubEnv("WFC_CLAUDE_CONFIG_A", undefined);
	vi.stubEnv("WFC_CLAUDE_CONFIG_B", undefined);
	vi.stubEnv("WFC_CLAUDE_CONFIG_C", undefined);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const REPO = "/home/founder/fantasy-books";

describe("decline", () => {
	it("is unset until written", () => {
		expect(isDeclined(REPO, "v1.1.11")).toBe(false);
	});

	it("silences only the declined tag, never a different tag in the same repo", () => {
		expect(decline(REPO, "v1.1.11")).toBe(true);
		expect(isDeclined(REPO, "v1.1.11")).toBe(true);
		expect(isDeclined(REPO, "v1.1.12")).toBe(false);
	});

	it("never silences a different repo pinned to the same tag", () => {
		decline(REPO, "v1.1.11");
		expect(isDeclined("/home/founder/other-repo", "v1.1.11")).toBe(false);
	});

	it("reads a decline file holding a JSON array as no decline", () => {
		decline(REPO, "v1.1.11");
		for (const name of fs.readdirSync(base()))
			if (name.endsWith(".decline.json"))
				fs.writeFileSync(path.join(base(), name), "[]");
		expect(isDeclined(REPO, "v1.1.11")).toBe(false);
	});

	it("is permanent — a second read still sees it", () => {
		decline(REPO, "v1.1.11");
		expect(isDeclined(REPO, "v1.1.11")).toBe(true);
		expect(isDeclined(REPO, "v1.1.11")).toBe(true);
	});
});

describe("pending consent", () => {
	it("is absent until a yes is written", () => {
		expect(readPendingConsent(REPO, "v1.1.11")).toBeNull();
	});

	it("is readable by a separate process once written on a yes", () => {
		expect(setPendingConsent(REPO, "v1.1.11")).toBe(true);
		const read = readPendingConsent(REPO, "v1.1.11");
		expect(read).not.toBeNull();
		expect(read?.repo).toBe(REPO);
		expect(read?.tag).toBe("v1.1.11");
		expect(typeof read?.acceptedAt).toBe("string");
	});

	it("clears on a successful materialise and stays cleared", () => {
		setPendingConsent(REPO, "v1.1.11");
		expect(clearDischargedConsents(REPO, "v1.1.11")).toBe(1);
		expect(readPendingConsent(REPO, "v1.1.11")).toBeNull();
		expect(clearDischargedConsents(REPO, "v1.1.11")).toBe(0);
	});

	it("clears the walk's earlier tags and its vanished worktrees' records, nothing newer or elsewhere — the sweep beside the clear on a successful materialise, #6023", () => {
		const tree = `${REPO}/.claude/worktrees/implement-12-c3d26a`;
		const other = `${REPO}-other`;
		setPendingConsent(REPO, "v1.1.9");
		setPendingConsent(tree, "v1.1.11");
		setPendingConsent(REPO, "v1.2.0");
		setPendingConsent(other, "v1.1.9");
		expect(clearDischargedConsents(REPO, "v1.1.11")).toBe(2);
		expect(readPendingConsent(REPO, "v1.1.9")).toBeNull();
		expect(readPendingConsent(tree, "v1.1.11")).toBeNull();
		expect(readPendingConsent(REPO, "v1.2.0")).not.toBeNull();
		expect(readPendingConsent(other, "v1.1.9")).not.toBeNull();
	});

	it("tells a live worktree from a distinct repo by owning checkout, not by path — the sweep beside the clear on a successful materialise, #6023", () => {
		const root = fs.realpathSync(repos.instantiate(path.join(dir, "adopter")));
		const outside = cutWorktree(root);
		const moved = path.join(dir, "outside-wt");
		fs.renameSync(outside, moved);
		execFileSync("git", ["worktree", "repair", moved], { cwd: root });
		const nested = path.join(root, "vendor", "other");
		fs.mkdirSync(nested, { recursive: true });
		execFileSync("git", ["init", "-q"], { cwd: nested });
		setPendingConsent(moved, "v1.1.11");
		setPendingConsent(nested, "v1.1.11");
		expect(clearDischargedConsents(root, "v1.1.11")).toBe(1);
		expect(readPendingConsent(moved, "v1.1.11")).toBeNull();
		expect(readPendingConsent(nested, "v1.1.11")).not.toBeNull();
	});

	it("survives a failed materialise — nothing clears it but clearDischargedConsents", () => {
		setPendingConsent(REPO, "v1.1.11");
		expect(readPendingConsent(REPO, "v1.1.11")).not.toBeNull();
	});
});

describe("nothing expresses an accepted-and-completed state", () => {
	it('clearing pending leaves no residue readable as "done"', () => {
		setPendingConsent(REPO, "v1.1.11");
		clearDischargedConsents(REPO, "v1.1.11");
		expect(readPendingConsent(REPO, "v1.1.11")).toBeNull();
		expect(isDeclined(REPO, "v1.1.11")).toBe(false);
	});
});

describe("storage location", () => {
	it("lives under the sandbox's config-dir set, never a hard-coded ~/.claude", () => {
		decline(REPO, "v1.1.11");
		expect(base().startsWith(dir)).toBe(true);
		expect(base()).not.toContain(os.homedir());
	});

	it("honours an explicit configDir override, touching CLAUDE_CONFIG_DIR not at all", () => {
		const other = fs.mkdtempSync(path.join(dir, "explicit-"));
		vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
		expect(decline(REPO, "v1.1.11", { configDir: other })).toBe(true);
		expect(isDeclined(REPO, "v1.1.11", { configDir: other })).toBe(true);
		expect(fs.existsSync(path.join(other, "adopter-upgrade"))).toBe(true);
	});
});
