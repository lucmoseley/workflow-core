// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	attempt,
	diverge,
	gitLog,
	HAS_GITLEAKS,
	probe,
	SCAN,
	SECRET,
	sideBranch,
} from "./lib/prepare-commit-msg-gate-testkit.ts";

describe("the premise: what --no-verify does and does not skip", () => {
	it("skips pre-commit but NOT prepare-commit-msg on `git commit`", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "c.txt"), "c\n");
		p.git("add", "--", "c.txt");
		p.precommitExits(1);
		p.reset();

		const r = attempt(p.root, "commit", "--no-verify", "-m", "c");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("--no-verify cannot turn it off");
		expect(p.fired()).toEqual(["pre-commit"]);
	});

	it("skips pre-merge-commit but NOT prepare-commit-msg on `git merge`", () => {
		const p = probe();
		sideBranch(p, "side", { "side.txt": "side\n" });
		diverge(p);
		p.precommitExits(1);
		p.reset();

		const r = attempt(
			p.root,
			"merge",
			"--no-verify",
			"side",
			"-m",
			"unverified",
		);
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("--no-verify cannot turn it off");
		expect(p.fired()).toEqual(["pre-commit"]);
	});
});

describe("what a refusal under --no-verify actually stops", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"aborts `git commit --no-verify` with a secret staged, through real gitleaks",
		() => {
			const p = probe();
			p.precommitBody(`${SCAN} || exit 1\n`);
			fs.writeFileSync(path.join(p.root, "creds.txt"), `${SECRET}\n`);
			p.git("add", "--", "creds.txt");
			const before = gitLog(p, "--format=%H", "-1").trim();

			const r = attempt(p.root, "commit", "--no-verify", "-m", "creds");
			expect(r.code).not.toBe(0);
			expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
			expect(gitLog(p, "-p", "--all")).not.toContain(SECRET);
		},
	);

	it.skipIf(!HAS_GITLEAKS)(
		"aborts `git merge --no-verify` bringing a secret, through real gitleaks",
		() => {
			const p = probe();
			sideBranch(p, "side", { "creds.txt": `${SECRET}\n` });
			diverge(p);
			p.precommitBody(`${SCAN} || exit 1\n`);
			const before = gitLog(p, "--format=%H", "-1").trim();

			const r = attempt(p.root, "merge", "--no-verify", "side", "-m", "merged");
			expect(r.code).not.toBe(0);
			expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
			expect(gitLog(p, "-p", "HEAD")).not.toContain(SECRET);
			expect(fs.existsSync(path.join(p.gitDir(), "MERGE_HEAD"))).toBe(true);
		},
	);

	it("lets a clean `git commit --no-verify` through", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "ok.txt"), "ok\n");
		p.git("add", "--", "ok.txt");
		expect(attempt(p.root, "commit", "--no-verify", "-m", "ok").code).toBe(0);
		expect(gitLog(p, "--format=%s", "-1").trim()).toBe("ok");
	});

	it("lets a clean `git merge --no-verify` through", () => {
		const p = probe();
		sideBranch(p, "side", { "side.txt": "side\n" });
		diverge(p);
		expect(
			attempt(p.root, "merge", "--no-verify", "side", "-m", "merged").code,
		).toBe(0);
		expect(gitLog(p, "--format=%s", "-1").trim()).toBe("merged");
	});

	it("passes pre-commit's exit code through, which git then discards", () => {
		const p = probe();
		fs.writeFileSync(path.join(p.root, "c.txt"), "c\n");
		p.git("add", "--", "c.txt");
		p.precommitExits(2);
		let direct = 0;
		try {
			execFileSync(
				"sh",
				["-e", path.join(p.root, ".husky", "prepare-commit-msg")],
				{
					cwd: p.root,
					stdio: ["ignore", "pipe", "pipe"],
				},
			);
		} catch (e) {
			direct = (e as { status?: number }).status ?? 0;
		}
		expect(direct).toBe(2);
		expect(attempt(p.root, "commit", "--no-verify", "-m", "c").code).toBe(1);
	});
});
