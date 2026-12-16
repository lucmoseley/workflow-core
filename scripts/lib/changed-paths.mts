import type { Ctx } from "./check.js";
import { baselineOf } from "./check.js";
import { spawnGitSync } from "./git.js";

export function readChangedPaths(ctx: Ctx): {
	paths: string[];
	renames: Map<string, string>;
	added: Set<string>;
} {
	const rev = baselineOf(ctx.value("--against", "HEAD"));
	const head = ctx.value("--head", "");
	const args = head
		? ["diff", "-z", "--name-status", "-M", rev, head]
		: ["diff", "--cached", "-z", "--name-status", "-M", rev];
	const r = spawnGitSync(args, { encoding: "utf8" });
	if (r.status !== 0) ctx.broken(`git ${args.join(" ")} failed: ${r.stderr}`);
	const fields = r.stdout.split("\0").filter(Boolean);
	const paths: string[] = [];
	const renames = new Map<string, string>();
	const added = new Set<string>();
	for (let i = 0; i < fields.length; ) {
		const status = fields[i] ?? "";
		const moved = /^[RC]/.test(status);
		const from = fields[i + 1] ?? "";
		const to = moved ? (fields[i + 2] ?? "") : from;
		i += moved ? 3 : 2;
		if (status.startsWith("D")) continue;
		paths.push(to);
		if (status.startsWith("R")) renames.set(to, from);
		if (status === "A") added.add(to);
	}
	return { paths, renames, added };
}
