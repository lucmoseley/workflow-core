import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach } from "vitest";
import { keptSpawn } from "./kept-spawn.js";

export const SCRIPT = join(__dirname, "..", "watch-artefact.js");

export const EXIT = { USAGE: 2, STALLED: 3, MISSING: 4, CEILING: 5, DONE: 6 };

// guess: so a check and a write do not race, #539
export const INTERVAL_S = 0.5;
export const CHUNK = "0123456789";
// guess: past the two idle checks a stall needs, so CEILING shows none came first, #5421
export const CEILING_S = 4.5 * INTERVAL_S;

export const paths = { root: "", artefact: "", log: "" };

export function watchRootPerCase(): void {
	beforeEach(() => {
		paths.root = mkdtempSync(join(tmpdir(), "watch-artefact-test-"));
		paths.artefact = join(paths.root, "artefact.md");
		paths.log = join(paths.root, "agent-a1.jsonl");
	});
	afterEach(() => {
		rmSync(paths.root, { recursive: true, force: true });
	});
}

export function watch(
	args: string[],
	steps: [at: number, act: () => void][] = [],
): Promise<{ status: number | null; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		const child = keptSpawn("concurrent").spawn(process.execPath, [
			SCRIPT,
			...args,
		]);
		const timers: NodeJS.Timeout[] = [];
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (d) => {
			stdout += d;
		});
		child.stderr.on("data", (d) => {
			const started = stderr === "";
			stderr += d;
			if (started)
				for (const [at, act] of steps)
					timers.push(setTimeout(act, at * INTERVAL_S * 1000));
		});
		child.on("close", (status) => {
			for (const t of timers) clearTimeout(t);
			resolve({ status, stdout, stderr });
		});
	});
}

export const grow = (file: string) => () => appendFileSync(file, CHUNK);

export const record = (row: unknown) => `${JSON.stringify(row)}\n`;
export const toolCall = record({
	type: "assistant",
	message: {
		content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }],
		stop_reason: "tool_use",
	},
});
export const toolResult = record({
	type: "user",
	message: { content: [{ type: "tool_result", tool_use_id: "t1" }] },
});
export const turnEnd = record({
	type: "assistant",
	message: {
		content: [{ type: "text", text: "done" }],
		stop_reason: "end_turn",
	},
});

export const watchLog = () =>
	watch([
		paths.artefact,
		String(INTERVAL_S),
		String(CEILING_S),
		"--log",
		paths.log,
	]);
