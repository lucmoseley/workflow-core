// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main as cliMain } from "./adopter-consent.js";
import {
	decline,
	isDeclined,
	readPendingConsent,
} from "./lib/adopter-consent.js";

let dir = "";

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "adopter-consent-cli-"));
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
	it("writes a decline record the lib can read back", () => {
		expect(cliMain(["decline", REPO, "v1.1.11"])).toBe(0);
		expect(isDeclined(REPO, "v1.1.11")).toBe(true);
	});
});

const realWriteSync = fs.writeSync;
const spyWrites = () =>
	vi
		.spyOn(fs, "writeSync")
		.mockImplementation((fd, data, ...rest) =>
			fd === 1 || fd === 2
				? Buffer.byteLength(data as string | Buffer)
				: Reflect.apply(realWriteSync, fs, [fd, data, ...rest]),
		);

describe("accept", () => {
	it("writes a pending consent and tells the founder this session stays as-is", () => {
		const spy = spyWrites();
		expect(cliMain(["accept", REPO, "v1.1.11"])).toBe(0);
		const printed = spy.mock.calls.find(([fd]) => fd === 1)?.[1];
		spy.mockRestore();
		expect(readPendingConsent(REPO, "v1.1.11")).not.toBeNull();
		expect(String(printed)).toMatch(/keeps the plugin it started with/);
	});
});

describe("status", () => {
	it("reports both flags as JSON", () => {
		decline(REPO, "v1.1.11");
		const spy = spyWrites();
		expect(cliMain(["status", REPO, "v1.1.11"])).toBe(0);
		const [[fd, raw]] = spy.mock.calls.filter(([f]) => f === 1 || f === 2);
		spy.mockRestore();
		expect(fd).toBe(1);
		const printed = JSON.parse(String(raw));
		expect(printed.declined).toBe(true);
		expect(printed.pending).toBeNull();
	});
});

describe("bad usage", () => {
	it("refuses an unknown command and prints the usage line to stderr", () => {
		const spy = spyWrites();
		expect(cliMain(["frobnicate", REPO, "v1.1.11"])).toBe(2);
		const [[fd, printed]] = spy.mock.calls;
		spy.mockRestore();
		expect(fd).toBe(2);
		expect(String(printed)).toMatch(/usage: adopter-consent\.js/);
	});

	it("refuses a missing tag", () => {
		const spy = spyWrites();
		expect(cliMain(["decline", REPO])).toBe(2);
		spy.mockRestore();
	});
});

describe("a linked worktree", () => {
	it("keys its accept on the owning checkout, where the reconciler reads it", () => {
		const main = path.join(dir, "adopter");
		const tree = path.join(dir, "adopter-wt");
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: main, stdio: "ignore" });
		fs.mkdirSync(main);
		git("init", "-q");
		git(
			"-c",
			"user.name=t",
			"-c",
			"user.email=t@t",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			"root",
		);
		git("worktree", "add", "-q", tree);
		const spy = spyWrites();
		expect(cliMain(["accept", tree, "v1.1.11"])).toBe(0);
		spy.mockRestore();
		const owner = fs.realpathSync(main);
		expect(readPendingConsent(owner, "v1.1.11")).not.toBeNull();
		expect(readPendingConsent(fs.realpathSync(tree), "v1.1.11")).toBeNull();
	});
});
