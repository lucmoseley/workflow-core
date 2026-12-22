import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { runInProcess } from "./run-in-process.js";
import { waitUntil } from "./wait-for.ts";

export const SCRIPT = path.resolve(__dirname, "../check-self-throttling.js");
export const HOUR = 36e5;
export let dir: string;
export const home = () => path.join(dir, "home");
export const state = () => path.join(dir, "state.json");
export const stamp = () => path.join(dir, "refresh.stamp");
export const history = () => path.join(dir, "history.jsonl");
export const buildRunEnv = (env: Record<string, string> = {}) => ({
	...process.env,
	CLAUDE_PROJECT_DIR: dir,
	HOME: home(),
	CLAUDE_CONFIG_DIR: path.join(home(), ".claude"),
	WFC_CLAUDE_CONFIG_A: "",
	WFC_CLAUDE_CONFIG_B: "",
	WFC_CLAUDE_CONFIG_C: "",
	WFC_THROTTLE_STATE: state(),
	WFC_THROTTLE_REFRESH_STAMP: stamp(),
	WFC_THROTTLE_HISTORY: history(),
	WFC_THROTTLE_NOTICE: "",
	...env,
});
export const run = (args: string[], env: Record<string, string> = {}) =>
	runInProcess(SCRIPT, args, { env: buildRunEnv(env) });
export const waitForFile = (file: string) =>
	waitUntil(`${file} to appear`, () => fs.existsSync(file));
export const LOUD = { WFC_THROTTLE_NOTICE: "1" };
export const readHistoryLines = () =>
	fs
		.readFileSync(history(), "utf8")
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((l) => JSON.parse(l));
export function writeCorpus({
	gapAtHour,
	gapHours,
	endsAgo = 0,
}: {
	gapAtHour: number;
	gapHours: number;
	endsAgo?: number;
}) {
	const days = 14;
	const base = Date.now() - endsAgo * 864e5 - days * 24 * HOUR;
	const lines: string[] = [];
	for (let h = 0; h < days * 24; h++) {
		if (h % 24 >= 12) continue;
		if (h >= gapAtHour && h < gapAtHour + gapHours) continue;
		for (let n = 0; n < 60; n++)
			lines.push(
				JSON.stringify({
					type: "assistant",
					timestamp: new Date(base + h * HOUR + n * 60_000).toISOString(),
					message: {
						id: `msg_${h}_${n}`,
						usage: { output_tokens: 1, cache_creation_input_tokens: 1 },
					},
				}),
			);
	}
	const project = path.join(home(), ".claude", "projects", "-a-project");
	fs.mkdirSync(project, { recursive: true });
	fs.writeFileSync(path.join(project, "s.jsonl"), `${lines.join("\n")}\n`);
}
export const throttled = (endsAgo = 0) =>
	writeCorpus({ gapAtHour: 12 * 24 + 6, gapHours: 24, endsAgo });
export const readState = () => JSON.parse(fs.readFileSync(state(), "utf8"));

export function setUpThrottleDir(): void {
	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), "throttle-cli-"));
	});
	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});
}
