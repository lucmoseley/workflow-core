const fs = require("node:fs");
const path = require("node:path");

const args = process.argv.slice(2);
const to = args[args.indexOf("--to") + 1] ?? "";
const fail = process.env.WFC_STUB_FAIL_ARM;
if (fail === "*" || (fail && to.endsWith(`-${fail}`))) {
	process.stderr.write("stub build failure\n");
	process.exit(1);
}
fs.mkdirSync(path.join(to, "repo"), { recursive: true });
fs.mkdirSync(path.join(to, "bin"), { recursive: true });
fs.mkdirSync(path.join(to, "repo", "scripts"));
fs.writeFileSync(
	path.join(to, "repo", "scripts", "session-checkout.js"),
	process.env.WFC_STUB_FAIL_CUT
		? 'process.stderr.write("stub cut failure\\n"); process.exit(1);'
		: `const dir = require("node:path").join(process.cwd(), ".claude", "worktrees", "stub");
require("node:fs").mkdirSync(dir, { recursive: true });
process.stdout.write(dir + "\\n");`,
);
const hook = process.env.WFC_STUB_HOOK;
if (hook) {
	const settings = path.join(to, "repo", ".claude", "settings.json");
	fs.mkdirSync(path.dirname(settings), { recursive: true });
	fs.writeFileSync(
		settings,
		JSON.stringify({
			hooks: { PreToolUse: [{ hooks: [{ command: hook }] }] },
		}),
	);
}
const neighbour = Number(process.env.WFC_STUB_NEIGHBOUR);
if (neighbour)
	fs.writeFileSync(
		path.join(to, "task.json"),
		JSON.stringify({ neighbour: { pid: neighbour } }),
	);
process.stdout.write(
	JSON.stringify({
		prompt: "/implement 1",
		sandbox: { repo: path.join(to, "repo"), root: to },
	}),
);
