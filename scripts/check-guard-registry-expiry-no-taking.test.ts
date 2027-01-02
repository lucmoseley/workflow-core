// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	anchorExpiryKit,
	buildLock,
	reviewIn,
} from "./lib/guard-registry-testkit.ts";

describe("--against HEAD refuses the commit that expires an anchor (#2617)", () => {
	const {
		stagingRepo,
		hookedRepo,
		buildClaimsEnv,
		gate,
		hookCommitter,
		readPrintedReview,
	} = anchorExpiryKit();

	const hookRel = ".husky/prepare-commit-msg";

	it("prints no --taking for a hook staged in part, whose pathspec commit then does (#3738)", () => {
		const { root, git, hook } = hookedRepo(hookRel);
		fs.appendFileSync(hook, "# staged\n");
		git("add", "--", hookRel);
		fs.appendFileSync(hook, "# unstaged\n");
		const refused = gate(root);
		expect(refused.code).toBe(1);
		const printed = readPrintedReview(refused.report);
		expect(printed).toEqual([hookRel]);
		expect(reviewIn(root, printed, buildClaimsEnv())).toContain(
			"commit it by pathspec and re-run the --review line that commit's refusal prints",
		);
		expect(readPrintedReview(hookCommitter(root)(hookRel).stderr)).toEqual([
			hookRel,
			"--taking",
			hookRel,
		]);
	});

	it("prints no --taking for a file this session's own claim already covers (#3738)", () => {
		const { root } = stagingRepo();
		const rel = "scripts/guard-amend.sh";
		fs.writeFileSync(path.join(root, rel), "#!/bin/sh\nexit 1\n");
		const own = [{ ...buildLock(rel), sessionId: "self-session" }];
		const refused = hookCommitter(root, own)(rel);
		expect(refused.status).not.toBe(0);
		expect(readPrintedReview(refused.stderr)).toEqual([rel]);
	});
});
