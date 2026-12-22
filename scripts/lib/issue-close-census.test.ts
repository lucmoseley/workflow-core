// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { denyOf } from "./decision-testkit.ts";
import {
	commit,
	GUARD_REL,
	git,
	LINED,
	reword,
	setUpCensus,
} from "./issue-close-census-testkit.ts";
import {
	buildNewest,
	decideOn,
	faults,
	host,
	readDenyReason,
	run,
	shared,
	verdict,
} from "./issue-close-testkit.ts";

setUpCensus();

describe("the census rows it reads", () => {
	it("denies a close whose commit expired an un-re-anchored row, naming it and its re-anchor", () => {
		reword();
		const reason = readDenyReason("gh issue close 12", LINED);
		expect(reason).toContain(
			"The census check refuses this close: gh issue close 12\n\n#12's commits changed",
		);
		expect(reason).toContain(`  ${GUARD_REL}\n`);
		expect(reason).toContain(`--rebaseline --only ${GUARD_REL}`);
		expect(reason).toContain('--reason "not planned"');
		expect(faults).toEqual([]);
	});

	it("denies a close over an expired row where its --comment cannot be read, and allows one over none (#8301)", () => {
		const close = 'gh issue close 12 --comment "$(cat close.md)"';
		expect(verdict(close)).toBe("allow");
		reword();
		expect(readDenyReason(close)).toContain(
			"The census check refuses this close: gh issue close 12",
		);
	});

	it('keeps the rows of "denies a close whose commit expired an un-re-anchored row" project paths where the core runs from another tree (#6310)', () => {
		reword();
		const reason = denyOf(
			run("gh issue close 12", LINED, {
				corePaths: (text: string) =>
					text.replaceAll("scripts/", "/core/scripts/"),
			}),
		);
		expect(reason).toContain(`\n  ${GUARD_REL}\n`);
		expect(reason).toContain(`--rebaseline --only ${GUARD_REL} `);
		expect(reason).not.toContain(`/core/${GUARD_REL}`);
	});

	it("allows a close whose commit only cut comments, or cited another tracker", () => {
		commit("#!/bin/sh\n# why\necho rule one\n", "Explain the guard (#12)");
		commit("#!/bin/sh\necho rule two\n", "Reword the guard (gadgets#12)");
		expect(verdict("gh issue close 12", LINED)).toBe("allow");
		expect(faults).toEqual([]);
	});

	it("walks only the commits since the issue was created, missing one dated before it (#5947)", () => {
		reword();
		expect(
			verdict(
				"gh issue close 12",
				buildNewest("Done.\n**Outstanding:** none.", {
					issue: { createdAt: "2050-01-01T00:00:00Z" },
				}),
			),
		).toBe("allow");
		expect(faults).toEqual([]);
	});

	it("misses a commit dated after the issue but reached only through one dated before it (#5947)", () => {
		fs.writeFileSync(
			path.join(shared, GUARD_REL),
			"#!/bin/sh\necho reworded\n",
		);
		git("add", "-A");
		execFileSync(
			"git",
			[
				"-c",
				"user.email=t@t",
				"-c",
				"user.name=t",
				"commit",
				"-qm",
				"Reword the guard (#12)",
			],
			{
				cwd: shared,
				env: { ...process.env, GIT_COMMITTER_DATE: "2060-01-01T00:00:00Z" },
			},
		);
		execFileSync(
			"git",
			[
				"-c",
				"user.email=t@t",
				"-c",
				"user.name=t",
				"commit",
				"-q",
				"--allow-empty",
				"-m",
				"skewed",
			],
			{
				cwd: shared,
				env: { ...process.env, GIT_COMMITTER_DATE: "2001-01-01T00:00:00Z" },
			},
		);
		git("update-ref", "refs/remotes/origin/main", "HEAD");
		expect(
			verdict(
				"gh issue close 12",
				buildNewest("Done.\n**Outstanding:** none.", {
					issue: { createdAt: "2050-01-01T00:00:00Z" },
				}),
			),
		).toBe("allow");
		expect(faults).toEqual([]);
	});

	it("fails open, recorded, where the issue gives no creation time to bound the walk (#5947)", () => {
		reword();
		expect(
			verdict(
				"gh issue close 12",
				buildNewest("Done.\n**Outstanding:** none.", {
					issue: { createdAt: "" },
				}),
			),
		).toBe("allow");
		expect(faults).toEqual([
			"the census reader gave no verdict on #12 — census rows unchecked: #12 gives no creation time to bound its commit walk (none)",
		]);
	});

	it("allows a close naming another repo, whose #12 these commits do not cite", () => {
		reword();
		expect(verdict("gh issue close 12 --repo other/repo", LINED)).toBe("allow");
	});

	it("allows a not-planned close over an expired row", () => {
		reword();
		expect(verdict('gh issue close 12 --reason "not planned"')).toBe("allow");
	});

	it("returns the census's pass step, unrun, only where the whole close passes (#8253)", () => {
		const passed: number[] = [];
		const buildCensus = (n: number) => ({
			refusal: "",
			onPass: () => passed.push(n),
		});
		const decideWith = (landing: string) =>
			decideOn("gh issue close 12", LINED, {
				census: buildCensus,
				landing: () => ({ refusal: landing }),
			});
		const refused = decideWith("#12's commit is not on origin/main.");
		expect(Object.keys(refused ?? {})).toEqual(["deny"]);
		const allowed = decideWith("");
		expect(passed).toEqual([]);
		if (!allowed || !("passSteps" in allowed)) throw new Error("no pass steps");
		for (const step of allowed.passSteps) step();
		expect(passed).toEqual([12]);
	});

	it("fails open, recorded, where the census read runs out of the budget", () => {
		reword();
		expect(
			verdict("gh issue close 12", LINED, {
				census: (n: number, since: string) =>
					host().census(n, since, 0, shared),
			}),
		).toBe("allow");
		expect(faults).toEqual([
			"the census reader ran out of the guard's time budget on #12 — census rows unchecked",
		]);
	});

	it("fails open, recorded, where the issue is unread", () => {
		reword();
		expect(
			verdict('gh issue close 12 --comment "**Outstanding:** none."', {
				fail: true,
			}),
		).toBe("allow");
		expect(faults).toEqual([
			"could not read #12's issue — census rows unchecked",
			"could not read #12 — acceptance criteria unchecked",
		]);
	});
});
