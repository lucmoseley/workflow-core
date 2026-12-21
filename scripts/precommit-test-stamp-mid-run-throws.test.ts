// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import {
	cutPatch,
	fixture,
	waitLeftCleared,
} from "./lib/precommit-test-stamp-testkit.ts";

it.each([
	["a plain commit", false],
	["a --patch commit", true],
] as const)(
	"leaves no file of its own in the git directory where %s throws after writing its stamp (#1680)",
	async (_kind, underPatch) => {
		const f = fixture();
		const patch = underPatch ? cutPatch(f) : undefined;
		if (!underPatch) f.edit("a.txt", "changed\n");
		const preload = path.join(f.root, "stub-throw.js");
		fs.writeFileSync(
			preload,
			`const cp = require("node:child_process");
const fs = require("node:fs");
const real = cp.spawnSync;
let stamp;
cp.spawnSync = (cmd, args, opts) => {
	const r = real(cmd, args, opts);
	stamp = opts?.env?.WFC_TEST_STAMP ?? stamp;
	if (cmd === "git" && (args[0] === "commit" || args[0] === "update-ref")) {
		throw new Error(\`thrown after the commit, its stamp \${stamp && fs.existsSync(stamp) ? "written" : "missing"}\`);
	}
	return r;
};
`,
		);
		const run = f.spawnCommitPaths({ nodeArgs: ["--require", preload], patch });
		const out = await run.closed;
		expect(await run.exited, out).toEqual({ code: 1, signal: null });
		expect(out).toContain("thrown after the commit, its stamp written");
		await waitLeftCleared(() => f.readLeftInGitDir());
	},
);
