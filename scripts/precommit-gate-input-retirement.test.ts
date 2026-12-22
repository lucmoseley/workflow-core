// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	DIGEST,
	fixture,
	MAP,
	NEEDLES,
	PAIR,
	ROADMAP,
	runGate,
	STUB_MARKER,
	SUPERSEDED_CHECKERS,
	supersededGate,
	temps,
	VERSION_CHECKERS,
	versionGate,
	write,
} from "./lib/gate-input-deletion-testkit.ts";
import {
	buildTempRepo,
	cutGateScript,
	type TempRepo,
} from "./lib/precommit-gate-harness.js";

function conflicted(): TempRepo {
	const { root, git } = buildTempRepo("gate-input-deletion-merge-", temps);
	for (const c of VERSION_CHECKERS)
		write(root, c, `console.log("${STUB_MARKER}");\nprocess.exit(1);\n`);
	write(root, ROADMAP, "html\n");
	write(root, DIGEST, "base\n");
	git("add", "--", ".");
	git("commit", "-qm", "seed");
	git("checkout", "-q", "-b", "other");
	write(root, DIGEST, "theirs\n");
	git("commit", "-qm", "theirs", "--", DIGEST);
	git("checkout", "-q", "-");
	write(root, DIGEST, "ours\n");
	git("commit", "-qm", "ours", "--", DIGEST);
	try {
		git("merge", "--no-edit", "other");
		throw new Error("the fixture's merge was expected to conflict");
	} catch (e) {
		if ((e as Error).message.includes("expected to conflict")) throw e;
	}
	return { root, git };
}

describe("a commit retiring the roadmap module (#5405)", () => {
	const config = ".claude/workflow-core.json";
	const on = '{ "modules": ["roadmap"] }\n';
	const off = '{ "modules": [] }\n';

	it("stands the digest-version gate down, saying so, when the staged config drops the module", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { ...PAIR, [config]: on },
			staged: { [config]: off },
			deleted: [ROADMAP, DIGEST],
		});

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(0);
		expect(output).toContain(
			"drops the roadmap module from .claude/workflow-core.json — the digest-version check stands down",
		);
		expect(output).not.toContain("DELETES");
		expect(output).not.toContain(STUB_MARKER);
	});

	it("stands the digest-render gate down too", () => {
		const { root } = fixture({
			checkers: ["scripts/check-digest-render.js"],
			committed: { ...PAIR, [config]: on },
			staged: { [config]: off },
			deleted: [ROADMAP, DIGEST],
		});

		const { code, output } = runGate(
			root,
			cutGateScript("scripts/check-digest-render.js"),
		);
		expect(code).toBe(0);
		expect(output).toContain("the digest-render check stands down");
		expect(output).not.toContain("DELETES");
	});

	it("still refuses where the staged config keeps the module", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { ...PAIR, [config]: on },
			staged: { [config]: '{ "modules": ["roadmap", "landing"] }\n' },
			deleted: [ROADMAP, DIGEST],
		});

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain("DELETES");
	});

	it("still refuses where the retirement check cannot run", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { ...PAIR, [config]: on },
			staged: { [config]: off },
			deleted: [ROADMAP, DIGEST],
			retirementLib: false,
		});

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain("DELETES");
	});

	it("still refuses where HEAD's config never listed the module", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { ...PAIR, [config]: off },
			staged: { [config]: '{ "modules": [], "x": 1 }\n' },
			deleted: [ROADMAP, DIGEST],
		});

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain("DELETES");
	});
});

describe("apparatus genuinely missing is unchanged", () => {
	it("skips and passes when the path was never in the index", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: { [ROADMAP]: "html\n" },
			staged: { [ROADMAP]: "html edited\n" },
		});

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(0);
		expect(output).toContain("skipped the digest-version check");
		expect(output).toContain(DIGEST);
		expect(output).not.toContain("DELETES");
	});

	it("still runs the checker when an opt: path is deleted", () => {
		const { root } = fixture({
			checkers: SUPERSEDED_CHECKERS,
			committed: { [MAP]: "map\n", [NEEDLES]: "{}\n" },
			staged: { [MAP]: "map edited\n" },
			deleted: [NEEDLES],
		});

		const { code, output } = runGate(root, supersededGate());
		expect(code).toBe(1);
		expect(output).toContain(STUB_MARKER);
		expect(output).not.toContain("DELETES");
	});

	it("skips and passes on an unmerged path mid-conflict", () => {
		const { root } = conflicted();

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(0);
		expect(output).toContain("skipped the digest-version check");
		expect(output).not.toContain("DELETES");
	});

	it("skips and passes on the first commit of a fresh repo", () => {
		const { root, git } = buildTempRepo("gate-input-deletion-fresh-", temps);
		for (const c of VERSION_CHECKERS)
			write(root, c, `console.log("${STUB_MARKER}");\nprocess.exit(1);\n`);
		write(root, ROADMAP, "html\n");
		git("add", "--", ".");

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(0);
		expect(output).toContain("skipped the digest-version check");
		expect(output).not.toContain("DELETES");
	});

	it("runs the checker normally when nothing is deleted", () => {
		const { root } = fixture({
			checkers: VERSION_CHECKERS,
			committed: PAIR,
			staged: { [DIGEST]: "digest edited\n" },
		});

		const { code, output } = runGate(root, versionGate());
		expect(code).toBe(1);
		expect(output).toContain(STUB_MARKER);
		expect(output).not.toContain("DELETES");
	});
});
