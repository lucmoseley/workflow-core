import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { git, readHead, readIndex, run, sb } from "./commit-paths-testkit.ts";

const WAY_OUT =
	/would show the commit reversed\. Cut the patch from `git diff HEAD -U0 -- <path>` \(`--binary` for a binary file\) in the tree you commit from\. Nothing written/;

export const expectNotInTree = (why: RegExp, ...runs: string[][]) => {
	const tip = readHead();
	const before = readIndex();
	for (const args of runs) {
		const r = run(args);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(why);
		expect(r.stderr).toMatch(WAY_OUT);
	}
	expect(readHead()).toBe(tip);
	expect(readIndex()).toBe(before);
};

export const cut = (name: string, ...args: string[]) => {
	const patch = path.join(sb.dir, name);
	fs.writeFileSync(patch, git("diff", "HEAD", ...args));
	return patch;
};

export const expectCommitted = (patch: string) =>
	expect(run(["-m", "x", "--patch", patch]).status).toBe(0);
