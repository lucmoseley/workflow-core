// @vitest-environment node
// #8184

import { describe, expect, it } from "vitest";
import { buildDropEvidence } from "./lib/drop-evidence.js";
import {
	ADDED,
	buildEnv,
	changeSideSameLine,
	firstLineChangedOnMain,
	GUARD,
	LIB_A,
	LIB_A_BODY,
	lines,
	REMEDY,
	repoFrom,
	resolveByHand,
	sideAddsGuard,
} from "./lib/guard-registry-carry-testkit.ts";
import { ANCHORS, readAnchors, run } from "./lib/guard-registry-testkit.ts";
import { parseGateRefusal } from "./lib/lander-git.js";

describe("a merge carries a row whose sides changed different files of its closure (#4514), or one file git merged cleanly (#6784)", () => {
	it("refuses a merge where both sides changed one library and git conflicted on it, resolved by hand, naming the row and the file, in lines the queue lander's fix ticket keeps (#4800)", () => {
		const repo = repoFrom(firstLineChangedOnMain);
		const { root, git, tryGit, change, hooks } = repo;
		changeSideSameLine(change);
		const before = readAnchors(root)[GUARD];
		hooks();

		resolveByHand(repo);
		const r = tryGit("commit", "--no-edit");

		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
		expect(r.stderr).toContain(`STALE-PROSE  ${GUARD}`);
		expect(JSON.parse(git("show", `:${ANCHORS}`))[GUARD]).toBe(before);
		const kept = parseGateRefusal([r.stderr, ...REMEDY].join("\n"));
		expect(kept).not.toMatch(/^remedy 0$/m);
		expect(kept).toContain(
			`not carried ${GUARD} — both sides changed ${LIB_A}`,
		);
		expect(kept).toMatch(/\nThe fault\(s\) below are NOT in .+:\n {2}\S.+\n/);
		expect(kept).toMatch(/\nFAIL: /);
		expect(
			buildDropEvidence({
				sha: "a".repeat(40),
				onto: "f".repeat(40),
				cause: { kind: "refused", name: "side", reason: kept },
			}),
		).toContain(`land --review ${"f".repeat(40)} ${GUARD}`);
	});

	it("carries a row HEAD holds none of, a guard the merged-in side added, where only HEAD changed its library (#4801)", () => {
		const repo = repoFrom(firstLineChangedOnMain);
		const { root, git } = repo;
		sideAddsGuard(repo);

		git("merge", "--no-ff", "--no-commit", "side");
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code, r.report).toBe(0);
		expect(r.json).toHaveProperty("carried", [ADDED]);
		expect(run(root).json.warnings.map((w) => w.guard)).not.toContain(ADDED);
	});

	it("never carries a row the merged-in side added where both sides changed its library and the merge resolved it by hand, naming the file (#4801)", () => {
		const repo = repoFrom(firstLineChangedOnMain);
		const { root } = repo;
		const [, ...rest] = LIB_A_BODY;
		sideAddsGuard(repo, lines("a1() { exit 2; }", ...rest));

		resolveByHand(repo);
		const r = run(root, ["--against", "HEAD"], { env: buildEnv(root) });

		expect(r.code).toBe(1);
		expect(r.report).toContain(
			`not carried ${ADDED} — both sides changed ${LIB_A}`,
		);
		expect(r.json).toHaveProperty("carried", []);
	});
});
