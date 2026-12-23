// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox, ledger } from "./lib/arbiter-testkit.ts";
import { cutWorktree } from "./lib/git-fixture.ts";
import { launchRootEnv } from "./lib/launch-snapshot.mts";
import {
	BARE,
	buildScope,
	fakePytest,
	pyRepo,
	runPytestSandbox,
	wrap,
} from "./lib/run-pytest-testkit.ts";

runPytestSandbox();

describe("a bare run", () => {
	describe("with a session id, in the shared tree", () => {
		const sb = freshSandbox();
		const Own = { ...BARE, CLAUDE_CODE_SESSION_ID: "me" };

		function sharedTree() {
			const root = pyRepo(fs.realpathSync(sb.repo));
			fs.appendFileSync(path.join(root, "scripts/scan.py"), "Y = 2\n");
			ledger.recordWrite(path.join(root, "scripts/scan.py"), "me");
			fs.appendFileSync(path.join(root, "scripts/test_other.py"), "X = 1\n");
			fs.writeFileSync(path.join(root, "scripts/test_new.py"), "import os\n");
			return root;
		}

		it("selects neither a neighbour's uncommitted edit nor its untracked test (#2958)", async () => {
			const root = sharedTree();
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			const r = await wrap(python, root, [], Own);

			expect(r.status).toBe(0);
			expect(readCalls()[0]?.args.slice(6)).toEqual(["scripts/test_scan.py"]);
			expect(r.stderr).toContain(
				"\n  scripts/test_new.py\n  scripts/test_other.py\n",
			);
		});

		it("selects an unrecorded edit's test in the session's own linked worktree (#8432)", async () => {
			const tree = cutWorktree(pyRepo(fs.realpathSync(sb.repo)));
			fs.appendFileSync(path.join(tree, "scripts/scan.py"), "Y = 2\n");
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			const r = await wrap(python, tree, [], Own);

			expect(r.status).toBe(0);
			expect(readCalls()[0]?.args.slice(6)).toEqual(["scripts/test_scan.py"]);
		});

		it("selects its own work inside a launch snapshot of the tree (#8402)", async () => {
			const root = sharedTree();
			const dir = path.join(root, ".claude/worktrees/isolated-1-0");
			execFileSync("git", ["worktree", "add", "-q", "--detach", dir], {
				cwd: root,
			});
			fs.appendFileSync(path.join(dir, "scripts/scan.py"), "Y = 2\n");
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			await wrap(python, dir, [], {
				...Own,
				...launchRootEnv(root),
				CLAUDE_PROJECT_DIR: root,
			});

			expect(readCalls()[0]?.args.slice(6)).toEqual(["scripts/test_scan.py"]);
		});

		it("still selects an untracked test of its own", async () => {
			const root = sharedTree();
			fs.writeFileSync(path.join(root, "scripts/test_mine.py"), "import os\n");
			ledger.recordWrite(path.join(root, "scripts/test_mine.py"), "me");
			const [python, readCalls] = fakePytest(
				{ passed: true, scope: buildScope() },
				0,
			);
			await wrap(python, root, [], Own);

			expect(readCalls()[0]?.args.slice(6)).toEqual([
				"scripts/test_mine.py",
				"scripts/test_scan.py",
			]);
		});
	});
});
