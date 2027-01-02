// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	ANCHORS,
	anchorExpiryKit,
	readAnchors,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

describe("--against HEAD refuses the commit that expires an anchor (#2617)", () => {
	const { hookedRepo, buildClaimsEnv, hookCommitter, readPrintedReview } =
		anchorExpiryKit();

	const hookRel = ".husky/prepare-commit-msg";

	it("anchors an unwatched hook this commit stages whole, through the line its refusal prints (#3738)", () => {
		const { root, git, hook } = hookedRepo(hookRel);
		const hookCommit = hookCommitter(root);
		fs.appendFileSync(hook, "# more\n");
		expect(reviewIn(root, [hookRel], buildClaimsEnv())).toContain(
			"commit it by pathspec and re-run the --review line that commit's refusal prints",
		);
		const refused = hookCommit(hookRel);
		expect(refused.status).not.toBe(0);
		const printed = readPrintedReview(refused.stderr);
		expect(printed).toEqual([hookRel, "--taking", hookRel]);
		expect(reviewIn(root, printed, buildClaimsEnv())).toMatch(
			/^\s*anchored \.husky\/prepare-commit-msg/m,
		);
		expect(hookCommit(hookRel, ANCHORS).status).toBe(0);
		expect(git("status", "--porcelain")).toBe("");
	});

	it("refuses an unwatched hook whose working tree moved since the refusal, as bytes no commit stages (#3738)", () => {
		const { root, hook } = hookedRepo(hookRel);
		const hookCommit = hookCommitter(root);
		fs.appendFileSync(hook, "# more\n");
		const printed = readPrintedReview(hookCommit(hookRel).stderr);
		fs.appendFileSync(hook, "# and more\n");
		const before = readAnchors(root);
		const out = reviewIn(root, printed, buildClaimsEnv());
		expect(out).toContain(
			`not taking ${hookRel} — its working tree is not the copy the commit staged`,
		);
		expect(out).toContain(
			`not anchored ${hookRel} — ${hookRel} is dirty and not claimed by this session`,
		);
		expect(readAnchors(root)).toEqual(before);
	});
});
