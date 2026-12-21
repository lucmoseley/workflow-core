import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach } from "vitest";
import { buildTree } from "./plugin-tree.js";

export const CORE = path.resolve(__dirname, "../..");
export const PLUGIN_ROOT = ["$", "{CLAUDE_PLUGIN_ROOT}"].join("");
export const SKILL_DIR = ["$", "{CLAUDE_SKILL_DIR}"].join("");
export const REPO_RELATIVE_SCRIPT = /(?<![\w./$}-])(?:\.\/)?scripts\/[\w*.-]/;
export const REPO_RELATIVE_SKILL_SCRIPT =
	/(?<![\w./$}-])\.claude\/skills\/[^\s/`]+\/scripts\//;
export const LIVENESS_MODULE = ".claude/skills/wfc-liveness/hooks/register.tsx";
export const LIVENESS_CONTRACT = ".claude/skills/wfc-liveness/types/index.d.ts";
export const DELIVERY_CONTRACT = ".claude/skills/wfc-delivery/types/index.d.ts";
export const HOST_CONTRACT = "types/index.d.ts";
export const VITEST_LOADED = [
	"scripts/vitest-pass-reporter.ts",
	"scripts/vitest-inflight-reporter.ts",
	"scripts/vitest-tree-watch.ts",
];
export const ENTRY = "hooks/register.ts";
export const SHIPPED_MOD_TS = [
	".claude/skills/wfc-delivery/hooks/register.ts",
	LIVENESS_MODULE,
	LIVENESS_CONTRACT,
	DELIVERY_CONTRACT,
];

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
/** Renders the core into a read-only coreTreeDir once for the calling file. */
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
