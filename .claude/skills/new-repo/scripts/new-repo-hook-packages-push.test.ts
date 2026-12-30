// @vitest-environment node
// full-sweep-only: #8650

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CHILD_MAX_BUFFER } from "../../../../scripts/lib/child-buffer.mts";
import {
	CHECKOUT,
	HAS_GITLEAKS,
	INSTALL_ARGS,
	newRepoSuite,
	RUN_TIMEOUT_MS,
	SOURCE_IGNORE,
	sandbox,
	statusOf,
} from "./new-repo-testkit.ts";

newRepoSuite();

const CORE_DATA = /^docs\/(?:data|research)\//;
const copies: string[] = [];
afterAll(() => {
	for (const dir of copies) fs.rmSync(dir, { recursive: true, force: true });
});

function copyCoreWithoutPackages() {
	const to = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "new-repo-core-")),
	);
	copies.push(to);
	const tracked = execFileSync("git", ["ls-files", "-z"], {
		cwd: CHECKOUT,
		encoding: "utf8",
		maxBuffer: CHILD_MAX_BUFFER,
	})
		.split("\0")
		.filter((f) => f && !CORE_DATA.test(f));
	for (const f of tracked) {
		const from = path.join(CHECKOUT, f);
		const at = path.join(to, f);
		const stat = fs.lstatSync(from, { throwIfNoEntry: false });
		if (!stat) continue;
		fs.mkdirSync(path.dirname(at), { recursive: true });
		if (stat.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), at);
		else fs.copyFileSync(from, at);
	}
	return to;
}

const readCommitted = (s: ReturnType<typeof sandbox>, ...files: string[]) =>
	s.git("ls-tree", "--name-only", "HEAD", "--", ...files).split("\n");

describe("new-repo.js committing and pushing with the hook packages it installed", () => {
	it.skipIf(!HAS_GITLEAKS)(
		"takes an empty repo through its own hooks to a push from a core holding no node_modules (#8650)",
		() => {
			const s = sandbox({ checkout: copyCoreWithoutPackages() });
			const r = s.run();
			expect(r.status, r.stdout + r.stderr).toBe(0);
			expect(statusOf(r.stdout, "push")).toBe("done");
			expect(s.readNpmCalls()).toEqual([INSTALL_ARGS]);
			expect(readCommitted(s, "package.json", "package-lock.json")).toEqual([
				"package-lock.json",
				"package.json",
			]);
			expect(s.git("ls-files", "node_modules")).toBe("");
			expect(s.git("status", "--porcelain", "--untracked-files=all")).toBe(
				"?? .claude/settings.local.json",
			);
		},
		2 * RUN_TIMEOUT_MS,
	);

	it(
		"commits the lockfile where the source repo's .gitignore hides it",
		() => {
			const s = sandbox({
				source: `${SOURCE_IGNORE}package-lock.json\n`,
				hooks: false,
			});
			const r = s.run();
			expect(r.status, r.stdout).toBe(0);
			expect(readCommitted(s, "package-lock.json")).toEqual([
				"package-lock.json",
			]);
		},
		2 * RUN_TIMEOUT_MS,
	);
});
