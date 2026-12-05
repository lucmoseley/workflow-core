import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { OUT } from "./read-edges-render.js";

export const writeIn = (root: string, file: string, body: string) => {
	fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	fs.writeFileSync(path.join(root, file), body);
};

export const gitIn = (root: string, ...args: string[]) =>
	execFileSync("git", args, { cwd: root, encoding: "utf8" });

export const gitTrimmedIn = (root: string, ...args: string[]) =>
	gitIn(root, ...args).trim();

export const buildReadGraphTree = (root: string) => {
	gitIn(root, "init", "-q");
	writeIn(root, OUT, "{}\n");
	writeIn(root, "scripts/one.test.ts", 'read("docs/a.md");\n');
	gitIn(root, "add", "-A");
};
