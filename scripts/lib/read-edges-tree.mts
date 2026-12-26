import fs from "node:fs";
import path from "node:path";
import { execGit, GIT_TIMEOUT_MS } from "./git.js";

export interface WorkingTree {
	tracked: Set<string>;
	read: (p: string) => string;
}

export const gitList = (root: string, args: string[]): string[] =>
	execGit(args, { cwd: root, timeout: GIT_TIMEOUT_MS })
		.toString("utf8")
		.split("\0")
		.filter(Boolean);

export function readWorkingTree(root: string): WorkingTree {
	const gone = new Set(gitList(root, ["ls-files", "-z", "--deleted"]));
	return {
		tracked: new Set(
			gitList(root, ["ls-files", "-z"]).filter((p) => !gone.has(p)),
		),
		read: (p) => fs.readFileSync(path.join(root, p), "utf8"),
	};
}
