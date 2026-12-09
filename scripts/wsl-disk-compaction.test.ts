// @vitest-environment node
import type { SpawnSyncReturns } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runInProcess } from "./lib/run-in-process.js";
import { buildSimilarRefusal } from "./lib/similar-titles.js";
import { WSL_KERNEL, writeOsrelease } from "./lib/wsl-fake.ts";
import { fileTicket } from "./wsl-disk-compaction.js";

const SCRIPT = path.join(__dirname, "wsl-disk-compaction.js");

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "wsl-disk-run-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const run = (args: string[], kernel = WSL_KERNEL) =>
	runInProcess(SCRIPT, args, {
		env: {
			...process.env,
			WFC_PROC: writeOsrelease(dir, kernel),
			WFC_WSL_COMPACT_LOG: path.join(dir, "absent.log"),
		},
	});

describe("wsl-disk-compaction", () => {
	it("exits 2 on a bad command line, printing the usage", () => {
		const r = run(["run", "--later"]);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("wsl-disk-compaction.js run [--now]");
	});

	it("exits 0 off WSL, saying there is nothing to compact", () => {
		const r = run(["run", "--now"], "6.8.0-45-generic");
		expect(r.status).toBe(0);
		expect(r.stderr).toContain("not WSL; nothing to compact.");
	});

	it("exits 1 with no log, naming the installer", () => {
		const r = run(["run"]);
		expect(r.status).toBe(1);
		expect(r.stderr).toContain("bash scripts/install-interop-watchdog.sh");
	});
});

describe("fileTicket", () => {
	const filedOut = "Filed #9: https://github.com/x/y/issues/9\n";
	const spawnOf = (answer: (argv: string[]) => SpawnSyncReturns<string>) => {
		const calls: string[][] = [];
		const spawn = (argv: string[]) => {
			calls.push(argv);
			return answer(argv);
		};
		return { calls, spawn };
	};
	const buildResult = (status: number, stdout: string, stderr = "") =>
		({ status, stdout, stderr }) as SpawnSyncReturns<string>;

	it("files once with no --check read where nothing refuses", () => {
		const { calls, spawn } = spawnOf(() => buildResult(0, filedOut));
		expect(fileTicket("T", "B", spawn)).toBe("https://github.com/x/y/issues/9");
		expect(calls).toHaveLength(1);
		expect(calls.flat()).not.toContain("--check");
	});

	it("files on the re-run naming the refusal's own --distinct-from hint", () => {
		const { calls, spawn } = spawnOf((argv) =>
			argv.includes("--distinct-from")
				? buildResult(0, filedOut)
				: buildResult(2, "", buildSimilarRefusal([3], [3, 4])),
		);
		expect(fileTicket("T", "B", spawn)).toBe("https://github.com/x/y/issues/9");
		expect(calls).toHaveLength(2);
		expect(calls[1]?.slice(-2)).toEqual(["--distinct-from", "3,4"]);
		expect(calls.flat()).not.toContain("--check");
	});

	it("names the filer's refusal where it files nothing", () => {
		const { spawn } = spawnOf(() => buildResult(1, "", "gh: offline\n"));
		expect(fileTicket("T", "B", spawn)).toEqual({ why: "gh: offline" });
	});
});
