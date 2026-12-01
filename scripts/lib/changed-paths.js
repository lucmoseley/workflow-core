const { baselineOf } = require("./check.js");
const { spawnGitSync } = require("./git.js");

/**
 * @param {import("./check.js").Ctx} ctx
 * @returns {{ paths: string[], renames: Map<string, string> }}
 */
function readChangedPaths(ctx) {
	const rev = baselineOf(ctx.value("--against", "HEAD"));
	const head = ctx.value("--head", "");
	const args = head
		? ["diff", "-z", "--name-status", "-M", rev, head]
		: ["diff", "--cached", "-z", "--name-status", "-M", rev];
	const r = spawnGitSync(args, { encoding: "utf8" });
	if (r.status !== 0) ctx.broken(`git ${args.join(" ")} failed: ${r.stderr}`);
	const fields = r.stdout.split("\0").filter(Boolean);
	/** @type {string[]} */
	const paths = [];
	/** @type {Map<string, string>} */
	const renames = new Map();
	for (let i = 0; i < fields.length; ) {
		const status = fields[i] ?? "";
		const moved = /^[RC]/.test(status);
		const from = fields[i + 1] ?? "";
		const to = moved ? (fields[i + 2] ?? "") : from;
		i += moved ? 3 : 2;
		if (status.startsWith("D")) continue;
		paths.push(to);
		if (status.startsWith("R")) renames.set(to, from);
	}
	return { paths, renames };
}

module.exports = { readChangedPaths };
