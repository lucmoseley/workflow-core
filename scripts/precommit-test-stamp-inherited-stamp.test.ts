// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

it("keeps a stamp variable commit-paths inherited from its caller out of its pre-lock run", () => {
	const f = fixture();
	f.edit("a.txt", "changed\n");
	const r = f.commitPaths({
		inherited: path.join(f.gitDir, "a-caller.test-stamp"),
	});
	expect(r.code, r.out).toBe(0);
	expect(r.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
});

it("keeps an inherited stamp out of the commit where the pre-lock run defers to the hook, though it matches what lands", () => {
	const f = fixture();
	f.edit("a.txt", "edited mid-run\n");
	f.git("add", "a.txt");
	const inherited = f.stamp(path.join(f.gitDir, "a-caller.test-stamp"));
	f.git("reset", "-q", "--", "a.txt");
	f.edit("a.txt", "changed\n");
	fs.writeFileSync(
		path.join(f.root, "stub-mid.sh"),
		"printf 'edited mid-run\\n' > a.txt\n",
	);
	const r = f.commitPaths({ inherited });
	expect(r.code, r.out).toBe(0);
	expect(r.runs).toEqual([
		"lock=0 stamp=unset staged=a.txt",
		"lock=1 stamp=unset staged=a.txt",
	]);
});
