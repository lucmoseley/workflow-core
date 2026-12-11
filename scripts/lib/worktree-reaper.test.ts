import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type FaultyGit, writeFaultyGit } from "./git-fault-fake.ts";
import { RestoreError, restoreStranded } from "./worktree-reaper.js";

describe("restoreStranded (#7622, #7785)", () => {
	const apply = ["-C", "/tree", "apply", "/saved.patch"];
	let fake: FaultyGit;

	const gitAnswering = (exit: number) => {
		fake = writeFaultyGit({ every: apply }, { exit });
		vi.stubEnv("WFC_GIT", fake.git);
	};

	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(fake.dir, { recursive: true, force: true });
	});

	it("applies the saved patch through the git at WFC_GIT", () => {
		gitAnswering(0);

		restoreStranded("/tree", { patch: "/saved.patch", untracked: null });

		expect(fake.hits()).toBe(1);
	});

	it("throws a RestoreError carrying every step left when the patch will not apply", () => {
		gitAnswering(1);
		const saved = { patch: "/saved.patch", untracked: "/untracked.tar" };

		expect(() => restoreStranded("/tree", saved)).toThrow(
			expect.objectContaining({
				constructor: RestoreError,
				unrestored: [
					{ program: "git", args: apply },
					{ program: "tar", args: ["-xf", "/untracked.tar", "-C", "/tree"] },
				],
			}),
		);
		expect(fake.hits()).toBe(1);
	});
});
