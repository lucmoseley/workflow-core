import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const AREA_FILES = [
	"scripts/lib/shell-parse.js",
	"scripts/guard-branch-publish.js",
	"scripts/hook-escape.js",
];

export function trackFiles(dir: string, files = AREA_FILES) {
	if (!fs.existsSync(path.join(dir, ".git")))
		execFileSync("git", ["init", "-q"], { cwd: dir });
	for (const f of files) {
		fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		fs.writeFileSync(path.join(dir, f), "");
	}
	execFileSync("git", ["add", "--", ...files], { cwd: dir });
}
