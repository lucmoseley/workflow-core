import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { buildTree } from "./plugin-tree.js";

const CORE = path.resolve(__dirname, "../..");
export const PLUGIN_ROOT = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
export const HOST_CONTRACT = "types/index.d.ts";

export const readFiles = (root: string) =>
	fs
		.readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => path.relative(root, path.join(e.parentPath, e.name)))
		.sort();

export let tmp: string;
beforeEach(() => {
	tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plugin-tree-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const setWriteBit = (root: string, writable: boolean) => {
	for (const rel of ["", ...fs.readdirSync(root, { recursive: true })]) {
		const at = path.join(root, String(rel));
		const stat = fs.lstatSync(at);
		if (!stat.isSymbolicLink())
			fs.chmodSync(at, writable ? stat.mode | 0o200 : stat.mode & ~0o222);
	}
};
export let coreTreeDir: string;
export const renderCoreTree = () => {
	beforeAll(() => {
		coreTreeDir = path.join(
			fs.mkdtempSync(path.join(os.tmpdir(), "plugin-tree-core-")),
			"out",
		);
		buildTree(CORE, coreTreeDir);
		setWriteBit(coreTreeDir, false);
	});
	afterAll(() => {
		if (!coreTreeDir) return;
		if (fs.existsSync(coreTreeDir)) setWriteBit(coreTreeDir, true);
		fs.rmSync(path.dirname(coreTreeDir), { recursive: true, force: true });
	});
};
