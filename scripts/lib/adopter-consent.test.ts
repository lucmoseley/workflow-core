// @vitest-environment node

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

	it("clears the walk's earlier tags and its worktrees' records, nothing newer or elsewhere", () => {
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
