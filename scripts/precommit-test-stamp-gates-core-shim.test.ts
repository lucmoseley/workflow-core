// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

it("runs the core's gates before the pre-lock suite where the repo's hook is the core's shim, reaching the core as the shim does (#5288)", () => {
	const f = fixture({ adopter: true });
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.landed).toBe(true);
	expect(r.gateRuns).toEqual(["lock=0 staged=a.txt", "lock=1 staged=a.txt"]);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(
		"running the pre-commit hook's gates but its slow ones, before 'sh stub.sh'",
	);
	expect(r.out).not.toContain("no early gate run");
});

it("refuses a red gate before the pre-lock suite where the repo's hook is the core's shim (#5288)", () => {
	const f = fixture({ adopter: true });
	fs.writeFileSync(path.join(f.root, "stub-gate-red"), "");
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.gateRuns).toEqual(["lock=0 staged=a.txt"]);
	expect(r.runs).toEqual([]);
});

it("refuses before the pre-lock suite where the repo's hook is the core's shim and no core resolves for it (#5288)", () => {
	const f = fixture({ adopter: true });
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths({ unsetCore: true });
	expect(r.code).toBe(3);
	expect(r.landed).toBe(false);
	expect(r.gateRuns).toEqual([]);
	expect(r.runs).toEqual([]);
	expect(r.out).toContain(
		"this repo's pre-commit hook is workflow-core's shim, and no core resolves for it to run (resolve-core: no workflow-core directory",
	);
	expect(r.out).toContain("'sh stub.sh' never started. Nothing written.");
});
