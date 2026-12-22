// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import {
	logs,
	repo,
	SCRIPT,
	toolResult,
	writeLog,
} from "./lib/retro-transcript-testkit.ts";

describe("memory bound", () => {
	// Linux keeps ru_maxrss across execve: https://man7.org/linux/man-pages/man2/getrusage.2.html
	const peakKb = (args: string[]) => {
		const preload = path.join(repo, "peak.js");
		const record = path.join(repo, "peak.txt");
		fs.writeFileSync(
			preload,
			`process.on("exit", () => { const fs = require("fs"); fs.writeFileSync(${JSON.stringify(record)}, /VmHWM:\\s+(\\d+)/.exec(fs.readFileSync("/proc/self/status", "utf8"))[1]); });`,
		);
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CLAUDE_PROJECT_DIR: repo,
			WFC_SECRETS_FILE: path.join(repo, "secrets.env"),
		};
		delete env.NODE_OPTIONS;
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				// #3661 measured 13.7 MB peak heap compiling lib/token-shapes.js's patterns
				"--max-old-space-size=24",
				"--max-semi-space-size=1",
				"--require",
				preload,
				...args,
			],
			{ cwd: repo, env, encoding: "utf8" },
		);
		expect(r.status, r.stderr).toBe(0);
		return Number(fs.readFileSync(record, "utf8"));
	};

	it("reduces a 64 MB log within 32 MB above a tiny log's peak, where a whole read cannot", () => {
		const big = path.join(logs, "big.jsonl");
		const fd = fs.openSync(big, "w");
		const line = `${JSON.stringify(toolResult("x".repeat(16_000)))}\n`;
		for (let i = 0; i < 64e6 / line.length; i++) fs.writeSync(fd, line);
		fs.closeSync(fd);
		const small = path.join(logs, "small.jsonl");
		writeLog(small, [toolResult("x".repeat(16_000))]);

		const bound = 32_000;
		const floor = peakKb([SCRIPT, small]);
		expect(peakKb([SCRIPT, big]) - floor).toBeLessThan(bound);
		const whole = `require("fs").readFileSync(${JSON.stringify(big)}, "utf8").split("\\n").length`;
		expect(peakKb(["-e", whole]) - floor).toBeGreaterThan(bound);
	});
});
