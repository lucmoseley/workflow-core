// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	claude,
	dir,
	type Machine,
	meminfo,
	ps,
	SCRIPT,
} from "./lib/admission-machine-testkit.ts";
import {
	buildIsolatedEnv,
	SELF,
	writeReapScript,
} from "./lib/admission-testkit.ts";
import { writeCache } from "./lib/dispatch-sessions-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

describe("the allowance re-read (#293, #294)", () => {
	const cacheDir = () => {
		const d = path.join(dir, "config");
		fs.mkdirSync(d, { recursive: true });
		return d;
	};

	const runWithConfig = (configDir: string, m: Machine = {}) => {
		const {
			mb = 4000,
			sessions = [SELF],
			psLines = ["claude /usr/bin/claude"],
			reaped = [],
		} = m;
		const r = runInProcess(SCRIPT, ["--json"], {
			env: {
				...process.env,
				...buildIsolatedEnv(dir, { configDir }),
				WFC_MEMINFO: meminfo(mb),
				WFC_PS: ps(psLines),
				WFC_CLAUDE_BIN: claude(sessions),
				WFC_REAP_SCRIPT: writeReapScript(dir, reaped),
			},
		});
		return {
			status: r.status,
			json: r.stdout.trim().startsWith("{") ? JSON.parse(r.stdout) : null,
		};
	};

	it("turns an ADMIT into a HOLD on a fresh session reading at the 100% backstop", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 100, weeklyAll: 3 });
		const { json, status } = runWithConfig(configDir);
		expect(json.admit).toBe(false);
		expect(json.reason).toMatch(
			/session allowance 100% used \(backstop 100%\)/,
		);
		expect(status).toBe(1);
	});

	it("turns an ADMIT into a HOLD on a fresh weekly reading at the 100% backstop", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 5, weeklyAll: 100 });
		const { json, status } = runWithConfig(configDir);
		expect(json.admit).toBe(false);
		expect(json.reason).toMatch(/weekly allowance 100% used \(backstop 100%\)/);
		expect(status).toBe(1);
	});

	it("admits past the launcher's thresholds, and carries no allowance warning", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 99, weeklyAll: 99 });
		const { json } = runWithConfig(configDir);
		expect(json.admit).toBe(true);
		expect(json.allowanceWarning).toBeNull();
	});

	it("warns rather than refuses on an absent reading, and still admits", () => {
		const { json, status } = runWithConfig(path.join(dir, "no-such-config"));
		expect(json.allowanceWarning).toMatch(/absent — admitting anyway/);
		expect(json.admit).toBe(true);
		expect(status).toBe(0);
	});

	it("warns rather than refuses on a stale reading, even at the backstop", () => {
		const configDir = cacheDir();
		writeCache(
			configDir,
			{ session: 100, weeklyAll: 100 },
			Date.now() - 10 * 60 * 1000,
		);
		const { json } = runWithConfig(configDir);
		expect(json.allowanceWarning).toMatch(/stale — admitting anyway/);
		expect(json.admit).toBe(true);
	});

	it("--skip-allowance admits past a fresh breach, but still holds on memory", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 100, weeklyAll: 100 });
		const buildEnv = (mb: number) => ({
			...process.env,
			...buildIsolatedEnv(dir, { configDir }),
			WFC_MEMINFO: meminfo(mb),
			WFC_PS: ps(["claude /usr/bin/claude"]),
			WFC_CLAUDE_BIN: claude([SELF, "a-neighbour"]),
		});
		const ok = runInProcess(SCRIPT, ["--json", "--skip-allowance"], {
			env: buildEnv(20_000),
		});
		expect(ok.status).toBe(0);
		expect(JSON.parse(ok.stdout).allowanceWarning).toBeNull();

		const low = runInProcess(SCRIPT, ["--json", "--skip-allowance"], {
			env: buildEnv(1),
		});
		expect(low.status).toBe(1);
		expect(JSON.parse(low.stdout).reason).toMatch(
			/, under the \d+ MB the live sessions' draw and one more need/,
		);
	});

	it("ignores WFC_DISPATCH_*_CEILING, which size the launcher's cap only", () => {
		const configDir = cacheDir();
		writeCache(configDir, { session: 80, weeklyAll: 3 });
		const r = runInProcess(SCRIPT, ["--json"], {
			env: {
				...process.env,
				...buildIsolatedEnv(dir, { configDir }),
				WFC_MEMINFO: meminfo(4000),
				WFC_PS: ps(["claude /usr/bin/claude"]),
				WFC_CLAUDE_BIN: claude([SELF]),
				WFC_DISPATCH_SESSION_CEILING: "75",
			},
		});
		expect(JSON.parse(r.stdout).admit).toBe(true);
	});
});
