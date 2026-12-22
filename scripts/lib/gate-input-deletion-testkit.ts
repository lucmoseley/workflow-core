import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
	buildTempRepo,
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
export const buildStubCheckers = (checkers: string[]): Record<string, string> =>
	Object.fromEntries(
		checkers.map((c) => [
			c,
			`console.log("${STUB_MARKER}");\nprocess.exit(1);\n`,
		]),
	);
export function fixture(opts: {
	checkers: string[];
	committed: Record<string, string>;
	staged?: Record<string, string>;
	deleted?: string[];
	retirementLib?: boolean;
}): TempRepo {
	const repo = stagedRepo(
		"gate-input-deletion-",
		temps,
		{
			...buildStubCheckers(opts.checkers),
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
export function buildConflictedRepo(
	conflicting: string,
	committed: Record<string, string>,
): TempRepo {
	const { root, git } = buildTempRepo("gate-input-deletion-merge-", temps);
	for (const [rel, body] of Object.entries(committed)) write(root, rel, body);
	write(root, conflicting, "base\n");
	git("add", "--", ".");
	git("commit", "-qm", "seed");
	git("checkout", "-q", "-b", "other");
	write(root, conflicting, "theirs\n");
	git("commit", "-qm", "theirs", "--", conflicting);
	git("checkout", "-q", "-");
	write(root, conflicting, "ours\n");
	git("commit", "-qm", "ours", "--", conflicting);
	try {
		git("merge", "--no-edit", "other");
		throw new Error("the fixture's merge was expected to conflict");
	} catch (e) {
		if ((e as Error).message.includes("expected to conflict")) throw e;
	}
	return { root, git };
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
