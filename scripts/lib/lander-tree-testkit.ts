import fs from "node:fs";
import path from "node:path";
import { keptSpawn } from "./kept-spawn.js";
import { commitIn, git } from "./session-checkout-reap-testkit.ts";

const LANDER_GIT = path.resolve(__dirname, "lander-git.js");

export function buildKilledLander(
	root: string,
	use: "merge" | "registry",
	{ branch, tmp }: { branch: string | null; tmp: string },
): string {
	const program = `
		const { execFileSync } = require("node:child_process");
		const fs = require("node:fs");
		const { withThrowawayTree } = require(${JSON.stringify(LANDER_GIT)});
		withThrowawayTree(${JSON.stringify(root)}, "HEAD", { program: "queue-lander", use: ${JSON.stringify(use)} }, (dir, inTree) => {
			if (${JSON.stringify(branch)} !== null)
				inTree(["merge", "--quiet", "--no-ff", "--no-commit", ${JSON.stringify(branch)}]);
			fs.writeSync(1, fs.realpathSync(dir));
			process.kill(process.pid, "SIGKILL");
		});
	`;
	const r = keptSpawn("signal").spawnSync(process.execPath, ["-e", program], {
		encoding: "utf8",
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@t",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@t",
			TMPDIR: tmp,
		},
	});
	if (r.signal !== "SIGKILL")
		throw new Error(`the lander survived: ${r.stderr}`);
	return r.stdout;
}

export function buildBranchWith(
	root: string,
	name: string,
	file: string,
): void {
	const home = git(root, "branch", "--show-current");
	git(root, "checkout", "-q", "--detach");
	fs.writeFileSync(path.join(root, file), "landed\n");
	commitIn(root, file, name);
	git(root, "branch", "-f", name, "HEAD");
	git(root, "checkout", "-q", home);
}
