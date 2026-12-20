// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	attempt,
	diverge,
	gitLog,
	HAS_GITLEAKS,
	type Probe,
	probe,
	SCAN,
	SECRET,
	sideBranch,
} from "./lib/prepare-commit-msg-gate-testkit.ts";

describe("the routes that still run the whole stack", () => {
	const ready = (p: Probe) => {
		sideBranch(p, "side", { "side.txt": "side\n" });
		diverge(p);
		p.precommitExits(1);
		p.reset();
	};

	it("DOES gate a revert — git leaves nothing to tell one from a commit", () => {
		const p = probe();
		ready(p);
		const r = attempt(p.root, "revert", "--no-edit", "HEAD");
		expect(r.code).not.toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});

	it.skipIf(!HAS_GITLEAKS)(
		"aborts a `git revert` that reintroduces a removed secret",
		() => {
			const p = probe();
			fs.writeFileSync(path.join(p.root, "creds.txt"), `${SECRET}\n`);
			p.git("add", "--", "creds.txt");
			p.git("commit", "-qm", "creds");
			fs.rmSync(path.join(p.root, "creds.txt"));
			p.git("commit", "-qm", "drop creds", "--", "creds.txt");
			p.precommitBody(`${SCAN} || exit 1\n`);
			const before = gitLog(p, "--format=%H", "-1").trim();

			const r = attempt(p.root, "revert", "--no-edit", "HEAD");
			expect(r.code).not.toBe(0);
			expect(gitLog(p, "--format=%H", "-1").trim()).toBe(before);
		},
	);

	it("runs the whole stack once per commit of a multi-commit revert", () => {
		const p = probe();
		diverge(p);
		fs.writeFileSync(path.join(p.root, "second.txt"), "second\n");
		p.git("add", "--", "second.txt");
		p.git("commit", "-qm", "second");
		p.reset();
		expect(attempt(p.root, "revert", "--no-edit", "HEAD", "HEAD~1").code).toBe(
			0,
		);
		expect(p.fired()).toEqual(["pre-commit", "pre-commit"]);

		p.precommitExits(1);
		p.reset();
		const r = attempt(p.root, "revert", "--no-edit", "HEAD", "HEAD~1");
		expect(r.code).not.toBe(0);
		expect(r.output).toContain("git revert --abort");
		expect(fs.existsSync(path.join(p.gitDir(), "sequencer"))).toBe(true);
	});

	it("lets a clean revert through, so the gating is not a wedge", () => {
		const p = probe();
		sideBranch(p, "side", { "side.txt": "side\n" });
		diverge(p);
		p.reset();
		expect(attempt(p.root, "revert", "--no-edit", "HEAD").code).toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});

	it("gates a merge rather than standing it down — it sets none of the three", () => {
		const p = probe();
		ready(p);
		const r = attempt(p.root, "merge", "--no-verify", "side", "-m", "m");
		expect(r.code).not.toBe(0);
		expect(p.fired()).toEqual(["pre-commit"]);
	});
});
