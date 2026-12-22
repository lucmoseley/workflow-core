import fs from "node:fs";
import { keptSpawn } from "./kept-spawn.js";
import { shellQuote } from "./sh-quote.mts";

export function runOnRealFds(
	script: string,
	args: string[],
	{
		cwd,
		env,
		configDir,
		stderrTo,
	}: {
		cwd: string;
		env: NodeJS.ProcessEnv;
		configDir: string;
		stderrTo?: string;
	},
) {
	const fd = stderrTo === undefined ? null : fs.openSync(stderrTo, "a");
	try {
		return keptSpawn("fd").spawnSync(process.execPath, [script, ...args], {
			cwd,
			env: { ...env, CLAUDE_CONFIG_DIR: configDir },
			encoding: "utf8",
			stdio: ["ignore", "pipe", fd ?? "pipe"],
		});
	} finally {
		if (fd !== null) fs.closeSync(fd);
	}
}

export const SHOWN_LIVE = "the first fault was shown while its hook ran";

export const buildLiveHook = (stderrTo: string) =>
	[
		'echo "first planted fault" >&2',
		"i=0",
		`until grep -q "first planted fault" ${shellQuote(stderrTo)} || [ "$i" -ge 50 ]; do sleep 0.1; i=$((i + 1)); done`,
		`[ "$i" -ge 50 ] || echo ${shellQuote(SHOWN_LIVE)} >&2`,
		"exit 1",
	].join("\n");
