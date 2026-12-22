import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	cutGateScript,
	registerTempCleanup,
	stagedRepo,
	type TempRepo,
} from "./precommit-gate-harness.js";
import { ROOT } from "./precommit-gate-testkit.ts";

export const VERSION_ANCHOR = "scripts/check-digest-version.js";
export const SUPERSEDED_ANCHOR = "--broken-only";
export const ROADMAP = "docs/reference-roadmap.html";
export const DIGEST = "docs/roadmap-digest.md";
export const MAP = "docs/doc-map.md";
export const NEEDLES = "docs/doc-map-superseded.json";
export const STUB_MARKER = "STUB-CHECKER-RAN";
const RETIREMENT = "scripts/lib/module-retirement.js";
const RETIREMENT_SHIM = `const r = require("node:child_process").spawnSync(process.execPath, [${JSON.stringify(
	path.join(ROOT, RETIREMENT),
)}, ...process.argv.slice(2)], { stdio: "inherit" });\nprocess.exit(r.status ?? 1);\n`;
export const ESCAPE = "WFC_ALLOW_GATE_INPUT_DELETE";
export const temps = registerTempCleanup();
export function write(root: string, rel: string, body: string): void {
	const abs = path.join(root, rel);
	fs.mkdirSync(path.dirname(abs), { recursive: true });
	fs.writeFileSync(abs, body);
}
export function fixture(opts: {
	checkers: string[];
	committed: Record<string, string>;
	staged?: Record<string, string>;
	deleted?: string[];
	retirementLib?: boolean;
}): TempRepo {
	const stubs = Object.fromEntries(
		opts.checkers.map((c) => [
			c,
			`console.log("${STUB_MARKER}");\nprocess.exit(1);\n`,
		]),
	);
	const repo = stagedRepo(
		"gate-input-deletion-",
		temps,
		{
			...stubs,
			...(opts.retirementLib === false
				? {}
				: { [RETIREMENT]: RETIREMENT_SHIM }),
			...opts.committed,
		},
		opts.staged ?? {},
	);
	for (const rel of opts.deleted ?? [])
		repo.git("rm", "-q", "--cached", "--", rel);
	return repo;
}
export function runGate(
	cwd: string,
	fragment: string,
	env: Record<string, string> = {},
): { code: number; output: string } {
	try {
		const out = execFileSync("sh", ["-ec", `{\n${fragment}\n:\n} 2>&1\n`], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, ...env },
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
export const versionGate = () => cutGateScript(VERSION_ANCHOR);
export const supersededGate = () => cutGateScript(SUPERSEDED_ANCHOR);
export const PAIR = { [ROADMAP]: "html\n", [DIGEST]: "digest\n" };
export const VERSION_CHECKERS = ["scripts/check-digest-version.js"];
export const SUPERSEDED_CHECKERS = ["scripts/check-superseded-values.js"];
