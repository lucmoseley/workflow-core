// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildEnv,
	committedRepo,
	dirtyGuard,
	mint,
	twoGuards,
} from "./lib/guard-registry-stale-testkit.ts";
import {
	buildLock,
	readAnchors,
	region,
	reviewEnv,
	reviewIn,
	TWO_GUARDS,
} from "./lib/guard-registry-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("stale prose — has the guard moved since anyone confirmed the sentence", () => {
	it("--own is refused where the claims went unread, so a neighbour's hold is unknown (#4078)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const r = runInProcess(
			path.join(root, "scripts", "check-guard-registry.js"),
			["--review", "scripts/guard-a.sh", "--own", "scripts/guard-a.sh"],
			{ env: reviewEnv(root, { ...buildEnv([]), WFC_ANCHOR_LOCKS: "null" }) },
		);
		expect(r.status).toBe(2);
		expect(r.stdout).toContain(
			"--own refused — the claim store would not be read",
		);
		expect(readAnchors(root)).toEqual(before);
	});

	it("offers no claim for a dirty input the arbiter does not watch, as under .husky/ (#4078)", () => {
		const root = committedRepo({
			claude: region("- Hook. **Unenforceable**: `.husky/pre-commit`."),
			files: { ".husky/pre-commit": "#!/bin/sh\nexit 0\n" },
		});
		reviewIn(root, [], buildEnv([]));
		fs.writeFileSync(
			path.join(root, ".husky/pre-commit"),
			"#!/bin/sh\nexit 1\n",
		);
		const out = reviewIn(root, [".husky/pre-commit"], buildEnv([]));
		expect(out).toContain(
			"no claim can name .husky/pre-commit, which the arbiter does not watch",
		);
		expect(out).not.toContain("claim .husky/pre-commit if yours");
	});

	it("--sole-writer is refused where another session holds a live claim, or the claims went unread (#3339)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const soleWriter = (claimsEnv: Record<string, string>) =>
			runInProcess(
				path.join(root, "scripts", "check-guard-registry.js"),
				["--review", "--sole-writer"],
				{ env: reviewEnv(root, claimsEnv) },
			);
		const held = soleWriter(buildEnv([buildLock("scripts/guard-b.sh")]));
		expect(held.status).toBe(2);
		expect(held.stdout).toContain(
			"--sole-writer refused — another session holds a claim in this tree",
		);
		const unidentified = soleWriter({
			CLAUDE_CODE_SESSION_ID: "",
			WFC_ANCHOR_LOCKS: JSON.stringify([buildLock("scripts/guard-b.sh")]),
		});
		expect(unidentified.status).toBe(2);
		expect(unidentified.stdout).toContain(
			"--sole-writer refused — another session holds a claim in this tree",
		);
		const unread = soleWriter({ ...buildEnv([]), WFC_ANCHOR_LOCKS: "null" });
		expect(unread.status).toBe(2);
		expect(unread.stdout).toContain(
			"--sole-writer refused — the claim store would not be read",
		);
		expect(readAnchors(root)).toEqual(before);
	});

	it("--sole-writer anchors for an unidentified caller where no other session holds a claim, as init run from a terminal needs (#3474)", () => {
		const root = twoGuards.instantiate(mint("repo-"));
		reviewIn(root);
		const before = readAnchors(root);
		dirtyGuard(root, "guard-a.sh");
		const out = reviewIn(root, ["--sole-writer"], {
			CLAUDE_CODE_SESSION_ID: "",
			WFC_ANCHOR_LOCKS: "[]",
		});
		expect(out).toContain("anchored scripts/guard-a.sh @");
		expect(out).not.toContain("claim check skipped");
		expect(readAnchors(root)["scripts/guard-a.sh"]).not.toBe(
			before["scripts/guard-a.sh"],
		);
	});

	it("reads a staged rename's old name as a dirty input (#3339)", () => {
		const root = committedRepo(TWO_GUARDS, (r) => reviewIn(r));
		const before = readAnchors(root);
		execFileSync(
			"git",
			["mv", "scripts/lib/deny.sh", "scripts/lib/deny-moved.sh"],
			{ cwd: root },
		);
		const out = reviewIn(root, ["scripts/guard-branch.sh"], buildEnv([]));
		expect(out).toContain(
			"scripts/lib/deny.sh is dirty and not claimed by this session",
		);
		expect(readAnchors(root)).toEqual(before);
	});
});
