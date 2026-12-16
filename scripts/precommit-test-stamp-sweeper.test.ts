// @vitest-environment node
// #5569

import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { fixture, PUSH } from "./lib/precommit-test-stamp-testkit.ts";

it.each([
	["gated at push", PUSH, false],
	["with no test command", JSON.stringify({ commands: {} }), false],
	["gated at commit", undefined, true],
] as const)(
	"starts the sweeper on a plain commit %s only where a pre-lock run is due (#1639 story 14)",
	async (_kind, config, swept) => {
		const f = fixture(config === undefined ? {} : { config });
		f.edit("a.txt", "changed\n");
		const preload = path.join(f.root, "stub-spawn.js");
		fs.writeFileSync(
			preload,
			`const cp = require("node:child_process");
const real = cp.spawn;
cp.spawn = (cmd, args, opts) => {
	if (cmd === "sh" && String(args[1]).startsWith("trap")) process.stderr.write("sweeper started\\n");
	return real(cmd, args, opts);
};
`,
		);
		const run = f.spawnCommitPaths({ nodeArgs: ["--require", preload] });
		const out = await run.closed;
		expect(await run.exited, out).toEqual({ code: 0, signal: null });
		expect(out.includes("sweeper started"), out).toBe(swept);
	},
);
