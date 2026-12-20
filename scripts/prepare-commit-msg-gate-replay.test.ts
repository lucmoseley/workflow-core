// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	attempt,
	diverge,
	gitLog,
	HAS_GITLEAKS,
	probe,
	readBaseBranch,
	SECRET,
	sideBranch,
} from "./lib/prepare-commit-msg-gate-testkit.ts";

describe("the replay path: cherry-pick, rebase and rebase --continue", () => {
	it("runs gitleaks and not the gate stack, which is the whole design", () => {
		const p = probe();
		sideBranch(p, "side", { "side.txt": "side\n" });
		diverge(p);
		p.precommitExits(1);
		p.reset();

		const r = attempt(p.root, "cherry-pick", "side");
		expect(p.fired()).toEqual([]);
		if (HAS_GITLEAKS) expect(r.code).toBe(0);
	});

	it.skipIf(!HAS_GITLEAKS)(
		"aborts a cherry-pick replaying a secret, naming `git cherry-pick --abort`",
		() => {
			const p = probe();
			sideBranch(p, "side", { "creds.txt": `${SECRET}\n` });
			diverge(p);
			p.precommitExits(1);
			p.reset();
			const before = gitLog(p, "--format=%H", "-1").trim();

			const r = attempt(p.root, "cherry-pick", "side");
			expect(r.code).not.toBe(0);
			expect(r.output).toContain("git cherry-pick --abort");
			expect(p.fired()).toEqual([]);
			expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
			expect(gitLog(p, "-p", "HEAD")).not.toContain(SECRET);
			expect(fs.existsSync(path.join(p.gitDir(), "CHERRY_PICK_HEAD"))).toBe(
				true,
			);
		},
	);

	it.skipIf(!HAS_GITLEAKS)(
		"aborts a rebase replaying a secret, naming `git rebase --abort`",
		() => {
			const p = probe();
			sideBranch(p, "side", { "creds.txt": `${SECRET}\n` });
			diverge(p);
			const base = readBaseBranch(p);
			p.git("checkout", "-q", "side");
			p.precommitExits(1);
			p.reset();

			const r = attempt(p.root, "rebase", base);
			expect(r.code).not.toBe(0);
			expect(r.output).toContain("git rebase --abort");
			expect(r.output).not.toContain("git cherry-pick --abort");
			expect(p.fired()).toEqual([]);
			expect(gitLog(p, "-p", "HEAD")).not.toContain(SECRET);
		},
	);

	it("does not fire on `git am` at all, so nothing there to stand down", () => {
		const p = probe();
		sideBranch(p, "side", { "side.txt": "side\n" });
		const patches = path.join(p.root, "patches");
		p.git("format-patch", "-1", "side", "-o", patches);
		p.precommitExits(1);
		p.reset();
		const file = fs
			.readdirSync(patches)
			.map((f) => path.join(patches, f))
			.find((f) => f.endsWith(".patch")) as string;
		expect(attempt(p.root, "am", file).code).toBe(0);
		expect(p.fired()).toEqual([]);
	});
});
