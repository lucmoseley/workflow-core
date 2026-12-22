// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	fixture,
	GATES_END,
	PUSH,
} from "./lib/precommit-test-stamp-testkit.ts";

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

it("runs the gates in the lock alone where the hook has no line ending them, saying so, and the suite still runs before the lock (#1763)", () => {
	const f = fixture();
	const hook = path.join(f.root, ".husky/pre-commit");
	fs.writeFileSync(
		hook,
		fs.readFileSync(hook, "utf8").replace(`${GATES_END}\n`, ""),
	);
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths();
	expect(r.code, r.out).toBe(0);
	expect(r.gateRuns).toEqual(["lock=1 staged=a.txt"]);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	expect(r.out).toContain(
		`no early gate run — ${hook} has no line marking where its gates end, an older hook than this script. The commit's hook runs its gates after 'sh stub.sh', in the lock.`,
	);
});

it("runs the gates once, in the lock, on a plain git commit (#1763)", () => {
	const f = fixture();
	f.stage("a.txt", "changed\n");
	const r = f.commit();
	expect(r.code, r.out).toBe(0);
	expect(r.gateRuns).toEqual(["lock=1 staged=a.txt"]);
	expect(r.runs).toEqual(["lock=1 stamp=unset staged=a.txt"]);
});
