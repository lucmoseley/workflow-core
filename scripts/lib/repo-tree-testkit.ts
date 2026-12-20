import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OUT } from "./read-edges-out.mts";

export const writeIn = (root: string, file: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	fs.writeFileSync(path.join(root, file), body);
};

export const gitIn = (root: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: root, encoding: "utf8" });

export const gitTrimmedIn = (root: string, ...args: string[]) =>
	gitIn(root, ...args).trim();

export const openMergeIn = (
	root: string,
	{ onSide, onMain }: { onSide: () => void; onMain: () => void },
) => {
	const main = gitTrimmedIn(root, "branch", "--show-current");
	gitIn(root, "checkout", "-q", "-b", "side");
	onSide();
	gitIn(root, "checkout", "-q", main);
	onMain();
	gitIn(root, "merge", "-q", "--no-commit", "side");
};

export const buildReadGraphTree = (root: string) => {
	gitIn(root, "init", "-q");
	writeIn(root, OUT, "{}\n");
	writeIn(root, "scripts/one.test.ts", 'read("docs/a.md");\n');
	gitIn(root, "add", "-A");
};
