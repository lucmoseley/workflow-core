import type { SpawnSyncOptions } from "node:child_process";
import { spawnRaw } from "./child-spawn.js";
import { claudeBin } from "./claude-bin.js";
import { parseOrExit } from "./cli-args.js";
import { now as clockNow } from "./clock.js";
import { configDir } from "./config-dir.js";
import { scriptPath } from "./script-path.js";
import { buildSeatEnv } from "./seat-claude.js";
import { readRefreshableExpiry } from "./seat-credentials.mts";
import { writeFd } from "./write-fd.js";

// measured on CLI 2.1.355: refreshes at 300.1 s left, not at 300.6 s, workflow-core#8421
const REFRESH_WINDOW_MS = 300_000;
// guess, workflow-core#8421
const LISTING_LAG_MS = 1000;
// guess, workflow-core#8421
const INSIDE_MS = 100;
// guess, workflow-core#8421
const REFRESH_START_MS = 1000;
// guess, workflow-core#8421
const SETTLE_TIMEOUT_MS = 30_000;

const REFRESH_EVERY_DIR = `
bin=$1
shift
while [ $# -gt 0 ]; do
	(
		[ "$2" = 0 ] || sleep "$2"
		CLAUDE_CONFIG_DIR=$1 exec "$bin" auth status --json
	) &
	shift 2
done
wait
`;

interface SettleOpts {
	bin?: string;
	env?: NodeJS.ProcessEnv;
	timeoutMs?: number;
	spawn?: typeof spawnRaw;
	now?: () => number;
}

interface Settled {
	unstarted: string[];
	stillDue: string[];
}

function readRefreshDelayMs(dir: string, at: number): number | null {
	const expiresAt = readRefreshableExpiry(dir);
	if (expiresAt === null) return null;
	const untilWindow = expiresAt - at - REFRESH_WINDOW_MS;
	if (untilWindow > LISTING_LAG_MS) return null;
	return untilWindow > -INSIDE_MS ? untilWindow + INSIDE_MS : 0;
}

export function settleSeatTokens(
	dirs: string[],
	{
		env = process.env,
		bin = claudeBin(env),
		timeoutMs = SETTLE_TIMEOUT_MS,
		spawn = spawnRaw,
		now = clockNow,
	}: SettleOpts = {},
): Settled {
	const readDue = (among: string[]) =>
		among.flatMap((dir) => {
			const delayMs = readRefreshDelayMs(dir, now());
			return delayMs === null ? [] : [{ dir, delayMs }];
		});
	const endsAt = now() + timeoutMs;
	const started: string[] = [];
	let unstarted: string[] = [];
	while (true) {
		const due = readDue(dirs.filter((dir) => !started.includes(dir)));
		if (due.length === 0) break;
		const dueDirs = due.map((d) => d.dir);
		const leftMs = endsAt - now();
		if (leftMs < Math.max(...due.map((d) => d.delayMs)) + REFRESH_START_MS) {
			unstarted = dueDirs;
			break;
		}
		const opts: SpawnSyncOptions & { timeout: number; detached: boolean } = {
			detached: true,
			timeout: Math.ceil(leftMs),
			stdio: "ignore",
			env: buildSeatEnv(env, dueDirs[0]),
		};
		spawn(
			"/bin/sh",
			[
				"-c",
				REFRESH_EVERY_DIR,
				"sh",
				bin,
				...due.flatMap((d) => [d.dir, String(d.delayMs / 1000)]),
			],
			opts,
		);
		started.push(...dueDirs);
	}
	return { unstarted, stillDue: readDue(started).map((d) => d.dir) };
}

if (import.meta.main) {
	parseOrExit(process.argv.slice(2), {
		usage: `usage: node ${scriptPath("lib/seat-token.mts")}`,
	});
	const { unstarted, stillDue } = settleSeatTokens([configDir()]);
	for (const dir of [...unstarted, ...stillDue]) {
		writeFd(
			2,
			`the token of ${dir} is still due: \`claude auth status\` did not refresh it\n`,
		);
		process.exitCode = 1;
	}
}
