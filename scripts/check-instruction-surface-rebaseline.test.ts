// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	BASELINE,
	dir,
	run,
	settings,
	skill,
	startFrom,
	surfaceDirFixture,
	treeWith,
	write,
	writeBaseline,
	writeBaselineIn,
} from "./lib/check-instruction-surface-testkit.ts";

const baselinedTree = treeWith((at) => writeBaselineIn(at));

surfaceDirFixture();

describe("re-baselining", () => {
	it("re-anchors the digests and keeps the authored verdicts", () => {
		startFrom(baselinedTree);
		write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
		expect(run().out).toMatch(/GUARD-CHANGED/);

		const r = run("--rebaseline", "--no-claim");
		expect(r.status).toBe(0);
		const next = JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8"));
		expect(next.guards["scripts/guard-two.sh"].verdict).toBe("too late");
		expect(run().out).toMatch(/OK/);
	});

	it("re-anchors the counts too", () => {
		startFrom(baselinedTree);
		skill("gamma");
		run("--rebaseline", "--no-claim");
		expect(run().out).not.toMatch(/SKILL-COUNT/);
	});

	describe("--only (mantahostels#2105)", () => {
		it("re-anchors a named guard and leaves an unnamed one still expired", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
			const before = run().out;
			expect(before).toMatch(/guard-one\.sh/);
			expect(before).toMatch(/guard-two\.sh/);

			run("--rebaseline", "--no-claim", "--only", "scripts/guard-one.sh");

			const after = run().out;
			expect(after).not.toMatch(/guard-one\.sh/);
			expect(after).toMatch(/GUARD-CHANGED/);
			expect(after).toMatch(/guard-two\.sh/);
		});

		it("leaves the counts untouched even where they have also drifted", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			skill("gamma");
			run("--rebaseline", "--no-claim", "--only", "scripts/guard-one.sh");

			const after = run().out;
			expect(after).not.toMatch(/guard-one\.sh/);
			expect(after).toMatch(/SKILL-COUNT/);
		});

		it("re-counts the hook entries alone when named as `hooks` (#1879)", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			skill("gamma");
			const before = run().out;
			expect(before).toMatch(/HOOK-COUNT/);
			expect(before).toContain("re-anchors with --only hooks");
			expect(before).toContain("re-anchor with --only skills");

			const r = run("--rebaseline", "--no-claim", "--only", "hooks");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row\(s\) \(hooks\)/);

			const after = run().out;
			expect(after).not.toMatch(/HOOK-COUNT/);
			expect(after).toMatch(/guard-one\.sh/);
			expect(after).toMatch(/SKILL-COUNT/);
		});

		it("re-counts the skill directories alone when named as `skills` (#1879)", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
			skill("gamma");

			const r = run("--rebaseline", "--no-claim", "--only", "skills");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row\(s\) \(skills\)/);

			const after = run().out;
			expect(after).not.toMatch(/SKILL-COUNT/);
			expect(after).toMatch(/HOOK-COUNT/);
		});

		it("re-anchors a named hookCommands key and leaves an unnamed one still expired", () => {
			writeBaseline({
				hookCommands: {
					"PreToolUse scripts/h0.sh": "stale",
					"Stop scripts/h0.sh": "also stale",
				},
			});
			const before = run().out;
			expect(before).toMatch(/PreToolUse scripts\/h0\.sh/);
			expect(before).toMatch(/Stop scripts\/h0\.sh/);

			run("--rebaseline", "--no-claim", "--only", "PreToolUse scripts/h0.sh");

			const after = run().out;
			expect(after).not.toMatch(/PreToolUse scripts\/h0\.sh/);
			expect(after).toMatch(/HOOK-COMMAND/);
			expect(after).toMatch(/Stop scripts\/h0\.sh/);
		});

		it("anchors a HOOK-COMMAND-NEW key, which has no baseline row to name (mantahostels#2648)", () => {
			writeBaseline({
				hookCommands: {
					"PreToolUse scripts/h0.sh": "stale",
					"Stop scripts/h0.sh": "scripts/h0.sh",
				},
			});
			expect(run().out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h1\.sh/,
			);

			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"PreToolUse scripts/h1.sh",
			);
			expect(r.status).toBe(0);

			const after = run().out;
			expect(after).not.toMatch(/HOOK-COMMAND-NEW/);
			expect(after).toMatch(/HOOK-COMMAND\s+PreToolUse scripts\/h0\.sh/);
		});

		it("re-anchors a named poolFiles row and leaves an unnamed one still drifted", () => {
			startFrom(baselinedTree);
			write("CLAUDE.md", "x".repeat(1200));
			write("AGENTS.md", "y".repeat(700));
			const before = run().out;
			expect(before).toMatch(/CLAUDE\.md is/);
			expect(before).toMatch(/AGENTS\.md is/);

			run("--rebaseline", "--no-claim", "--only", "CLAUDE.md");

			const after = run().out;
			expect(after).not.toMatch(/CLAUDE\.md is/);
			expect(after).toMatch(/POOL-DRIFT/);
			expect(after).toMatch(/AGENTS\.md is/);
		});

		it("takes a comma-separated list of keys", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho one, reworded\n");
			write("scripts/guard-two.sh", "#!/bin/sh\necho two, reworded\n");
			run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"scripts/guard-one.sh,scripts/guard-two.sh",
			);
			expect(run().out).toMatch(/OK/);
		});

		it("is BROKEN on an empty --only", () => {
			startFrom(baselinedTree);
			const r = run("--rebaseline", "--no-claim", "--only", "");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/--only named no key/);
		});

		it("is BROKEN on a key naming no row, rather than silently re-anchoring nothing", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"scripts/guard-onee.sh",
			);
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/no row in the baseline/);
			expect(r.out).toMatch(/scripts\/guard-onee\.sh/);
			expect(run().out).toMatch(/guard-one\.sh/);
		});
	});
});
