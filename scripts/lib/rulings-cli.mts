import { NO_TIMEOUT, spawnRaw } from "./child-spawn.js";
import { flagValue } from "./cli-args.js";
import { governingEntries, loadRegister, opensPath } from "./rulings.mts";
import { ID, ID_FORM } from "./rulings-paths.mts";
import { coreRoot } from "./script-path.js";

export type Flags = Record<string, string | true>;

export const flagText = (flags: Flags, name: string) =>
	(flagValue(flags, name) ?? "").trim();

const commaList = (text: string) =>
	text
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);

export const flagList = (flags: Flags, name: string) =>
	commaList(flagText(flags, name));

export const parseGoverns = (text: string) =>
	commaList(text).reduce<string[]>((out, part) => {
		if (out.length > 0 && out.at(-1)?.includes("#") && !opensPath(part))
			out[out.length - 1] += `, ${part}`;
		else out.push(part);
		return out;
	}, []);

export const governsList = (flags: Flags) =>
	parseGoverns(flagText(flags, "--governs"));

export function entryIds(flags: Flags, name: string, faults: string[]) {
	const ids = [...new Set(flagList(flags, name))];
	if (flagText(flags, name) && ids.length === 0)
		faults.push(`${name} names no rulings-register entry id, ${ID_FORM}`);
	for (const id of ids)
		if (!ID.test(id))
			faults.push(
				`${name} names rulings-register entry ids, ${ID_FORM}; ${id} is not one`,
			);
	return ids;
}

export const bulleted = (lines: readonly string[]) =>
	lines.map((l) => `  - ${l}`).join("\n");

interface Failed {
	ok: false;
	why: string;
	paths: readonly string[];
}
export type Committed = { ok: true } | Failed;

function governingIds(root: string, paths: readonly string[]): string[] {
	const touched = paths.map((p) => ({ path: p, headings: null }));
	return governingEntries(loadRegister(root), touched).map((e) => e.id);
}

export function commitRulings(
	root: string,
	subject: string,
	paths: readonly string[],
): Committed {
	const ids = governingIds(root, paths);
	const message =
		ids.length > 0 ? `${subject}\n\nRulings: ${ids.join(", ")}` : subject;
	const r = spawnRaw(
		process.execPath,
		[`${coreRoot()}/scripts/commit-paths.js`, "-m", message, "--", ...paths],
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
