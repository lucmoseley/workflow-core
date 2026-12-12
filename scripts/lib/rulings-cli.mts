import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { flagValue } from "./cli-args.js";
import { coreRoot } from "./script-path.js";

export type Flags = Record<string, string | true>;

export const flagText = (flags: Flags, name: string) =>
	(flagValue(flags, name) ?? "").trim();

export const flagList = (flags: Flags, name: string) =>
	flagText(flags, name)
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);

export const bulleted = (lines: readonly string[]) =>
	lines.map((l) => `  - ${l}`).join("\n");

export interface Failed {
	ok: false;
	why: string;
	paths: readonly string[];
}
export type Committed = { ok: true } | Failed;

export function commitRulings(
	root: string,
	subject: string,
	paths: readonly string[],
): Committed {
	const r = spawnRaw(
		process.execPath,
		[`${coreRoot()}/scripts/commit-paths.js`, "-m", subject, "--", ...paths],
		{
			cwd: root,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: NO_TIMEOUT,
		},
	);
	if (r.status === 0) return { ok: true };
	return {
		ok: false,
		why: `${r.error ? `${r.error.message}\n` : ""}${r.stdout}${r.stderr}`,
		paths,
	};
}

export const halfDone = (written: string, f: Failed, cite: string) =>
	`HALF DONE: ${written} is written but not committed — commit-paths.js said:\n${f.why}\nCommit ${f.paths.join(" and ")} by hand, citing ${cite}.`;
