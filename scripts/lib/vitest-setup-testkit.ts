import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";

export const REPO_ROOT = path.resolve(__dirname, "..", "..");

export const runNestedVitest = (
	dir: string,
	env: NodeJS.ProcessEnv,
	outFile: string,
	{ withSetup = true, globalSetup = [] as string[] } = {},
): unknown => {
	const out = fs.mkdtempSync(path.join(dir, "out-"));
	const config = path.join(dir, "probe.config.mts");
	fs.writeFileSync(
		config,
		`export default ${JSON.stringify({
			test: {
				root: dir,
				include: ["probe.test.ts"],
				globals: true,
				environment: "node",
				setupFiles: withSetup ? [path.join(REPO_ROOT, "vitest.setup.ts")] : [],
				globalSetup,
			},
		})};\n`,
	);
	const r = spawnSync(
		process.execPath,
		[
			path.join(REPO_ROOT, "node_modules/vitest/vitest.mjs"),
			"run",
			"--config",
			config,
		],
		{ cwd: dir, encoding: "utf8", env: { ...env, PROBE_OUT: out } },
	);
	expect(r.status, r.stdout + r.stderr).toBe(0);
	return JSON.parse(fs.readFileSync(path.join(out, outFile), "utf8"));
};
