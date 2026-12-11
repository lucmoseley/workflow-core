import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { flagValue } from "./cli-args.js";
import { REGISTER_PATHS, type Written } from "./rulings-write.mts";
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

export type Committed = { ok: true } | { ok: false; why: string };

export function commitRegister(root: string, subject: string): Committed {
	const r = spawnRaw(
		process.execPath,
		[
			`${coreRoot()}/scripts/commit-paths.js`,
			"-m",
			subject,
			"--",
			...REGISTER_PATHS,
		],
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
	};
}

export const halfDone = (w: Written, what: string, why: string, cite: string) =>
	`HALF DONE: the register is written (${w.ids.join(", ") || what}) but not committed — commit-paths.js said:\n${why}\nCommit ${REGISTER_PATHS.join(" and ")} by hand, citing ${cite}.`;
