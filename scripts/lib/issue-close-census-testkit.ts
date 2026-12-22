import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach } from "vitest";
import { digestAt, readSnapshot } from "./census-digest.js";
import { buildNewest, setUpIssueClose, shared } from "./issue-close-testkit.ts";

// code-edges loads: ./census-digest.js

export const GUARD_REL = "scripts/guard-one.sh";
export const LINED = buildNewest("Done.\n**Outstanding:** none.");

export const git = (...args: string[]) =>
	execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
		cwd: shared,
	});
export const commit = (body: string, message: string) => {
	fs.writeFileSync(path.join(shared, GUARD_REL), body);
	git("add", "-A");
	git("commit", "-qm", message);
	git("update-ref", "refs/remotes/origin/main", "HEAD");
};
export const reword = () =>
	commit("#!/bin/sh\necho rule one, reworded\n", "Reword the guard (#12)");

export const anchorGuard = (rel: string) =>
	fs.writeFileSync(
		path.join(shared, "scripts/instruction-surface-anchors.json"),
		JSON.stringify({
			guards: {
				[rel]: { digest: digestAt(readSnapshot(shared, "HEAD"), rel) },
			},
		}),
	);

export function setUpCensus(): void {
	setUpIssueClose();
	beforeEach(() => {
		fs.mkdirSync(path.join(shared, "scripts"));
		commit("#!/bin/sh\necho rule one\n", "seed");
		anchorGuard(GUARD_REL);
		git("add", "-A");
		git("commit", "-qm", "anchor");
	});
}
