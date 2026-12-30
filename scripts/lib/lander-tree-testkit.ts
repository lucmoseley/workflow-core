import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";

const LANDER_GIT = path.resolve(__dirname, "lander-git.js");

/**
 * A lander that makes its throwaway tree, merges `branch` into it uncommitted
 * and is killed there, so no `finally` runs. Returns the tree it left.
 */
export function killedLander(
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
	const r = spawnSync(process.execPath, ["-e", program], {
		encoding: "utf8",
		env: { ...process.env, TMPDIR: tmp },
	});
	if (r.signal !== "SIGKILL")
		throw new Error(`the lander survived: ${r.stderr}`);
	return r.stdout;
}

export function branchWith(root: string, name: string, file: string): void {
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.email=t@t", "-c", "user.name=t", ...args],
			{
				cwd: root,
			},
		);
	const home = execFileSync("git", ["rev-parse", "HEAD"], {
		cwd: root,
		encoding: "utf8",
	}).trim();
	git("checkout", "-q", "--detach");
	execFileSync("sh", ["-c", 'echo landed > "$1"', "sh", file], { cwd: root });
	git("add", file);
	git("commit", "-qm", name);
	git("branch", "-f", name, "HEAD");
	git("reset", "-q", "--hard", home);
	git("checkout", "-q", "-");
}
