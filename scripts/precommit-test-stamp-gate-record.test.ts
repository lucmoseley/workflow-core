// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture } from "./lib/precommit-test-stamp-testkit.ts";

const readGateRunRecord = (root: string) => {
	const file = path.join(root, ".claude/tmp/markers/.gate-runs.jsonl");
	return fs.existsSync(file)
		? fs
				.readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
};

it("runs the pre-lock and the in-lock test as commit gates, each one gate-run record line naming the tree its commit holds (#5274, #5448)", () => {
	const f = fixture();
	const headTree = () => f.git("rev-parse", "HEAD^{tree}").trim();
	f.edit("a.txt", "changed\n");
	const pre = f.commitPaths();
	expect(pre.code, pre.out).toBe(0);
	expect(pre.runs).toEqual(["lock=0 stamp=unset staged=a.txt"]);
	const preTree = headTree();
	expect(readGateRunRecord(f.root)).toEqual([
		expect.objectContaining({
			command: "sh stub.sh",
			outcome: "pass",
			tree: preTree,
		}),
	]);
	f.stage("b.txt", "changed too\n");
	const inLock = f.commit();
	expect(inLock.code, inLock.out).toBe(0);
	expect(inLock.runs.at(-1)).toBe("lock=1 stamp=unset staged=b.txt");
	expect(readGateRunRecord(f.root)).toEqual([
		expect.objectContaining({ outcome: "pass", tree: preTree }),
		expect.objectContaining({
			command: "sh stub.sh",
			outcome: "pass",
			tree: headTree(),
		}),
	]);
});
