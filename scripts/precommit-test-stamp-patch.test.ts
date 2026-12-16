// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	cutPatch,
	fixture,
	IN_HOOK,
	recordStaged,
} from "./lib/precommit-test-stamp-testkit.ts";

it("runs the declared test once under --patch, before the commit, on the patch's private index alone, and the hook stands down", () => {
	const f = fixture();
	const patch = cutPatch(f);
	const readStaged = recordStaged(f);
	const r = f.commitPaths({ patch });
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(r.out).not.toContain(IN_HOOK);
	expect(readStaged()).toBe("mine\na.txt\nmine\na.txt\n");
	expect(f.git("show", "HEAD:a.txt")).toBe("mine\na.txt\n");
	expect(r.leftInGitDir).toEqual([]);
});

it("refuses a red pre-lock run under --patch with exit 3, writing neither the commit nor the index", () => {
	const f = fixture();
	const patch = cutPatch(f);
	fs.writeFileSync(path.join(f.root, "stub-red"), "");
	const r = f.commitPaths({ patch });
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.indexKept).toBe(true);
	expect(fs.readFileSync(path.join(f.root, "a.txt"), "utf8")).toBe(
		"mine\na.txt\ntheirs\n",
	);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(r.out).not.toContain(IN_HOOK);
	expect(r.out).toContain(
		"the declared test command is RED — 'sh stub.sh' — so this commit is refused.",
	);
	expect(r.out).toContain("Fix the failing test and commit again.");
	expect(r.leftInGitDir).toEqual([]);
	expect(r.otherWorktrees).toEqual([]);
});

it("refuses a red pre-lock gate under --patch with exit 3, starting no suite and writing neither the commit nor the index (#1763)", () => {
	const f = fixture();
	const patch = cutPatch(f);
	fs.writeFileSync(path.join(f.root, "stub-gate-red"), "");
	const r = f.commitPaths({ patch });
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.indexKept).toBe(true);
	expect(fs.readFileSync(path.join(f.root, "a.txt"), "utf8")).toBe(
		"mine\na.txt\ntheirs\n",
	);
	expect(r.gateRuns).toEqual(["lock=0 staged=a.txt"]);
	expect(r.runs).toEqual([]);
	expect(r.out).toContain("gate: a lint finding in a.txt");
	expect(r.leftInGitDir).toEqual([]);
});
