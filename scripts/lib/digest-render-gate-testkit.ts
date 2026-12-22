import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	cutGateScript,
	registerTempCleanup,
	stagedRepo,
	type TempRepo,
} from "./precommit-gate-harness.js";

export const CHECKER = "scripts/check-digest-render.js";

export const ROADMAP = "docs/reference-roadmap.html";

export const DIGEST = "docs/roadmap-digest.md";

export const GEN = ".claude/skills/roadmap-edit/scripts/gen-roadmap-digest.js";

export const STUB_MARKER = "STUB-RENDER-CHECK-RAN";

export const temps = registerTempCleanup();

export function write(root: string, rel: string, body: string): void {
	const abs = path.join(root, rel);
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, body);
}

export const TRIPLE = {
	[ROADMAP]: "html committed\n",
	[DIGEST]: "digest committed\n",
	[GEN]: "generator committed\n",
};

export function fixture(opts: {
	checkerExit: number;
	committed?: Record<string, string>;
	staged?: Record<string, string>;
	deleted?: string[];
	dirty?: Record<string, string>;
}): TempRepo {
	const checker = `console.log("${STUB_MARKER}");
const fs = require("node:fs");
for (const a of process.argv.slice(2)) {
	if (fs.existsSync(a) && fs.statSync(a).isFile())
		console.log("ARG " + fs.readFileSync(a, "utf8").trim());
}
process.exit(${opts.checkerExit});
`;
	const repo = stagedRepo(
		"digest-render-gate-",
		temps,
		{ [CHECKER]: checker, ...opts.committed },
		opts.staged ?? {},
	);
	const { root, git } = repo;
	for (const rel of opts.deleted ?? []) git("rm", "-q", "--", rel);
	for (const [rel, body] of Object.entries(opts.dirty ?? {}))
		write(root, rel, body);
	return repo;
}

export function runGate(
	cwd: string,
	fragment: string = cutGateScript(CHECKER),
	pluginRoot?: string,
): { code: number; output: string } {
	const env = { ...process.env };
	delete env.WFC_PLUGIN_ROOT;
	if (pluginRoot !== undefined) env.WFC_PLUGIN_ROOT = pluginRoot;
	try {
		const out = execFileSync("sh", ["-ec", `{\n${fragment}\n:\n} 2>&1\n`], {
			cwd,
			encoding: "utf8",
			env,
			stdio: ["ignore", "pipe", "pipe"],
		});
		return { code: 0, output: out };
	} catch (e) {
		const err = e as { status?: number; stdout?: string; stderr?: string };
		return {
			code: err.status ?? 1,
			output: `${err.stdout ?? ""}${err.stderr ?? ""}`,
		};
	}
}
