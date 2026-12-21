// @vitest-environment node
// #7986

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { commitAll, gitRepo } from "./lib/arbiter-testkit.ts";
import {
	anchored,
	digestAt,
	GUARD_REL,
	readSnapshot,
	run,
	sb,
	setUp,
	untouched,
	writeAnchors,
	writeGuard,
} from "./lib/resolve-ticket-commits-testkit.ts";
import { COMMENT } from "./lib/resolve-ticket-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	it("refuses a close whose commit changed what a measured guard prints, naming the row and the re-anchor", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${GUARD_REL}\n`);
		expect(r.stderr).toContain(`--rebaseline --only ${GUARD_REL}`);
		untouched();
	});

	it("refuses a close whose commit renamed a measured guard and left its row behind (#8299)", () => {
		setUp({ parentLabels: null });
		anchored();
		fs.renameSync(
			path.join(sb.repo, GUARD_REL),
			path.join(sb.repo, "scripts/guard-renamed.sh"),
		);
		commitAll(sb, "Rename the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${GUARD_REL}\n`);
		untouched();
	});

	it("passes where the session's worktree holds the re-anchor the host checkout lacks (#5965; pair: refuses a close whose commit changed what a measured guard prints)", () => {
		setUp({ parentLabels: null });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const wt = path.join(sb.repo, ".claude", "worktrees", "q");
		execFileSync("git", ["worktree", "add", "-q", "--detach", wt], {
			cwd: sb.repo,
		});
		writeAnchors(wt);
		execFileSync("git", ["commit", "-qam", "Re-anchor the guard (#534)"], {
			cwd: wt,
		});
		const r = run([], COMMENT, wt);
		expect(r.status).toBe(0);
	});

	it("passes a close whose only expiring commit is dated before the issue was created (#5947)", () => {
		setUp({ parentLabels: null, createdAt: "2050-01-01T00:00:00Z" });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(0);
	});

	it("skips the census check, saying so, where the issue gives no creation time (#5947)", () => {
		setUp({ parentLabels: null, createdAt: "" });
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		commitAll(sb, "Reword the guard (#534)");
		const r = run([]);
		expect(r.status).toBe(0);
		expect(r.stdout).toContain(
			"#534: census check skipped — #534 gives no creation time to bound its commit walk (none).",
		);
	});

	const malformAnchors = (anchors: string) => {
		anchored();
		writeGuard("#!/bin/sh\necho rule one, reworded\n");
		fs.writeFileSync(
			path.join(sb.repo, "scripts/instruction-surface-anchors.json"),
			anchors,
		);
		commitAll(sb, "Reword the guard and malform the anchors (#534)");
	};

	it.each([
		["{ not json", "scripts/instruction-surface-anchors.json will not parse: "],
		[
			'{"guards": []}',
			"scripts/instruction-surface-anchors.json's guards is not a JSON object",
		],
	])(
		"refuses a close over the committed anchors %s, naming the fault (#7998)",
		(anchors, why) => {
			setUp({ parentLabels: null });
			malformAnchors(anchors);
			const r = run([]);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("#534's census check cannot run");
			expect(r.stderr).toContain(why);
			untouched();
		},
	);

	it("refuses a close whose commit reworded a rule file a measured guard prints (#1914)", () => {
		setUp({ parentLabels: null });
		const rule = path.join(sb.repo, "docs/agents/rules/one.txt");
		fs.mkdirSync(path.dirname(rule), { recursive: true });
		fs.writeFileSync(rule, "Rule one.\n");
		gitRepo(sb);
		writeGuard("#!/bin/sh\nrule_text one\n");
		commitAll(sb, "seed");
		fs.writeFileSync(
			path.join(sb.repo, "scripts/instruction-surface-anchors.json"),
			JSON.stringify({
				guards: {
					[GUARD_REL]: {
						digest: digestAt(readSnapshot(sb.repo, "HEAD"), GUARD_REL),
						verdict: "v",
					},
				},
			}),
		);
		commitAll(sb, "anchor");
		fs.writeFileSync(rule, "Rule one, reworded.\n");
		commitAll(sb, "Reword the rule (#534)");
		const r = run([]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(`  ${GUARD_REL}\n`);
		untouched();
	});
});
