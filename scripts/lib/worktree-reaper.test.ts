import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RestoreError, restoreStranded } from "./worktree-reaper.js";

describe("restoreStranded (#7622, #7785)", () => {
	let dir: string;
	let log: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "reaper-restore-"));
		log = path.join(dir, "git.log");
		const stub = path.join(dir, "git");
		fs.writeFileSync(
			stub,
			`#!/bin/sh\necho "$*" >> ${log}\n[ -n "$STUB_FAIL" ] && exit 1\nexit 0\n`,
		);
		fs.chmodSync(stub, 0o755);
		vi.stubEnv("WFC_GIT", stub);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it("applies the saved patch through the git at WFC_GIT", () => {
		restoreStranded("/tree", { patch: "/saved.patch", untracked: null });

		expect(fs.readFileSync(log, "utf8")).toBe("-C /tree apply /saved.patch\n");
	});

	it("throws a RestoreError carrying every step left when the patch will not apply", () => {
		vi.stubEnv("STUB_FAIL", "1");
		const saved = { patch: "/saved.patch", untracked: "/untracked.tar" };

		expect(() => restoreStranded("/tree", saved)).toThrow(
			expect.objectContaining({
				constructor: RestoreError,
				unrestored: [
					{ program: "git", args: ["-C", "/tree", "apply", "/saved.patch"] },
					{ program: "tar", args: ["-xf", "/untracked.tar", "-C", "/tree"] },
				],
			}),
		);
	});
});
