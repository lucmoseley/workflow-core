// @vitest-environment node

import { expect, it } from "vitest";
import { fixture, PUSH } from "./lib/precommit-test-stamp-testkit.ts";

it.each([
	["gated at push", PUSH],
	["with no test command", JSON.stringify({ commands: {} })],
])(
	"runs the gates in the lock alone where the test is %s (#1763)",
	(_kind, config) => {
		const f = fixture({ config });
		f.edit("a.txt", "changed\n");
		const r = f.commitPaths();
		expect(r.code, r.out).toBe(0);
		expect(r.gateRuns).toEqual(["lock=1 staged=a.txt"]);
		expect(r.out).not.toContain("running the pre-commit hook's gates");
	},
);
