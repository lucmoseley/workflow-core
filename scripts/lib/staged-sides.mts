import type { Ctx } from "./check.js";
import { GIT_TIMEOUT_MS, spawnGitSync } from "./git.js";

export interface Sides {
	before: string | null;
	after: string | null;
}
export interface Change {
	path: string;
	from: string | null;
	deleted: boolean;
}

export function git(ctx: Ctx, args: readonly string[]): string {
	const r = spawnGitSync(["-c", "core.quotePath=false", ...args], {
		encoding: "utf8",
		timeout: GIT_TIMEOUT_MS,
	});
	if (r.status !== 0)
		ctx.broken(
			`git ${args.join(" ")} would not answer — ${String(r.stderr ?? r.error?.message ?? "").trim()}`,
		);
	return String(r.stdout);
}

export function readStagedChanges(ctx: Ctx): Change[] {
	const fields = git(ctx, [
		"diff",
		"--cached",
		"--name-status",
		"-M",
		"-z",
		"HEAD",
	]).split("\0");
	const out: Change[] = [];
	const field = (i: number): string => {
		const f = fields[i];
		if (f === undefined)
			return ctx.broken("git diff --name-status -z ended mid-record");
		return f;
	};
	for (let i = 0; i < fields.length - 1; ) {
		const status = field(i);
		const first = field(i + 1);
		if (status.startsWith("R") || status.startsWith("C")) {
			out.push({
				path: field(i + 2),
				from: status.startsWith("R") ? first : null,
				deleted: false,
			});
			i += 3;
			continue;
		}
		out.push({
			path: first,
			from: status === "A" ? null : first,
			deleted: status === "D",
		});
		i += 2;
	}
	return out;
}

export function readSides(ctx: Ctx, change: Change): Sides {
	return {
		before:
			change.from === null ? null : git(ctx, ["show", `HEAD:${change.from}`]),
		after: change.deleted ? null : git(ctx, ["show", `:${change.path}`]),
	};
}
