// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./lib/kept-spawn.js";
import { buildMeminfo } from "./lib/meminfo-fake.ts";

const ROUTE = path.join(__dirname, "biome-run.mts");

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "biome-run-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true });
});

const runRoute = (body: string | null, availableMb: number) => {
	const biome = path.join(dir, "biome");
	if (body !== null)
		fs.writeFileSync(biome, `#!/bin/sh\n${body}`, { mode: 0o755 });
	const meminfo = path.join(dir, "meminfo");
	fs.writeFileSync(
		meminfo,
		buildMeminfo({ availableMb, swapTotalMb: 0, swapFreeMb: 0 }),
	);
	const r = keptSpawn("boundary").spawnSync(
		process.execPath,
		[ROUTE, "check", "a.js"],
		{
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				WFC_BIOME: biome,
				WFC_MEMINFO: meminfo,
				WFC_BIOME_WAIT_MS: "0",
			},
		},
	);
	return { code: r.status, stderr: r.stderr };
};

describe("the session's Biome route (#7313)", () => {
	it("runs Biome on its arguments once memory reaches the rung, passing Biome's exit code on", () => {
		const { code } = runRoute('echo "$@" > ran\nexit 3\n', 1_000_000);
		expect(code).toBe(3);
		expect(fs.readFileSync(path.join(dir, "ran"), "utf8")).toBe("check a.js\n");
	});

	it("never launches Biome where the wait gives up, exiting 2 with its reason", () => {
		const { code, stderr } = runRoute("touch ran\n", 100);
		expect(code).toBe(2);
		expect(stderr).toMatch(
			/biome-run: waited 0 s for memory and Biome never launched: 100 MB available.*not the files' content: run it again once memory recovers/,
		);
		expect(fs.existsSync(path.join(dir, "ran"))).toBe(false);
	});

	it("names the way out where Biome will not start, exiting 2", () => {
		const { code, stderr } = runRoute(null, 1_000_000);
		expect(code).toBe(2);
		expect(stderr).toMatch(
			/biome-run: biome would not start: .*ENOENT.*set WFC_BIOME to it .*then run it again/,
		);
	});

	it("names the memory killer where Biome dies by SIGTERM, exiting 2", () => {
		const { code, stderr } = runRoute("kill -TERM $$\n", 1_000_000);
		expect(code).toBe(2);
		expect(stderr).toContain("biome was killed by SIGTERM");
		expect(stderr).toContain("earlyoom");
	});
});
