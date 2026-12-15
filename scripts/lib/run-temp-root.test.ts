// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keptSpawn } from "./kept-spawn.js";
import { closeCodeOf } from "./process-fixture.ts";
import {
	makeRunRoot,
	removeRunRoot,
	sweepDeadRunRoots,
} from "./run-temp-root.js";
import { waitUntil } from "./wait-for.ts";

const STALE_MS = 60 * 60 * 1000;
// guess: a loaded machine's worst for run-vitest.js to start and sweep, #7389
const SWEEP_WAIT_MS = 30_000;

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0) removeRunRoot(dirs.pop() as string);
});

function tmp() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-temp-root-"));
	dirs.push(dir);
	return dir;
}

describe("makeRunRoot", () => {
	it("names the kind and the owning pid", () => {
		const at = tmp();
		const root = makeRunRoot("vitest", { tmp: at, pid: 42 });
		expect(path.dirname(root)).toBe(at);
		expect(path.basename(root)).toMatch(/^wfc-vitest-42-\w{6}$/);
		expect(fs.statSync(root).isDirectory()).toBe(true);
	});
});

describe("removeRunRoot", () => {
	it("removes a fixture left without write or search permission", () => {
		const root = makeRunRoot("pytest", { tmp: tmp() });
		const locked = path.join(root, "a", "locked");
		fs.mkdirSync(path.join(locked, "inner"), { recursive: true });
		fs.writeFileSync(path.join(locked, "inner", "f"), "x");
		fs.chmodSync(locked, 0o500);
		removeRunRoot(root);
		expect(fs.existsSync(root)).toBe(false);
	});
});

// Above Linux's PID_MAX_LIMIT of 2^22: https://man7.org/linux/man-pages/man5/proc_sys_kernel.5.html
const DEAD_PID = 999_999_999;

function staleRoot(dir: string, ageMs = STALE_MS + 1000) {
	fs.mkdirSync(path.join(dir, "fixture"), { recursive: true });
	const at = (Date.now() - ageMs) / 1000;
	fs.utimesSync(dir, at, at);
	return dir;
}

describe("sweepDeadRunRoots", () => {
	it("removes a dead pid's stale root, keeping a live one, a fresh one, the other kind's and any other name", () => {
		const at = tmp();
		const dead = staleRoot(path.join(at, "wfc-vitest-111-abcdef"));
		staleRoot(path.join(at, "wfc-vitest-222-abcdef"));
		staleRoot(path.join(at, "wfc-vitest-333-abcdef"), STALE_MS - 60_000);
		staleRoot(path.join(at, "wfc-pytest-111-abcdef"));
		staleRoot(path.join(at, "wfc-vitest-cache"));
		const removed = sweepDeadRunRoots("vitest", {
			tmp: at,
			alive: (pid: number) => pid === 222,
			err: { write: () => true },
		});
		expect(removed).toEqual([dead]);
		expect(fs.readdirSync(at).sort()).toEqual([
			"wfc-pytest-111-abcdef",
			"wfc-vitest-222-abcdef",
			"wfc-vitest-333-abcdef",
			"wfc-vitest-cache",
		]);
	});

	it("reads a temp dir that is not there as nothing to sweep", () => {
		expect(
			sweepDeadRunRoots("pytest", { tmp: path.join(tmp(), "gone") }),
		).toEqual([]);
	});

	it("removes a dead pid's root and keeps a live one when run-pytest.js starts", () => {
		const at = tmp();
		const dead = staleRoot(path.join(at, `wfc-pytest-${DEAD_PID}-abcdef`));
		const live = staleRoot(path.join(at, `wfc-pytest-${process.pid}-abcdef`));
		const r = keptSpawn("boundary").spawnSync(
			process.execPath,
			[
				path.join(__dirname, "..", "run-pytest.js"),
				path.join(at, "test_none.py"),
			],
			{ env: { ...process.env, TMPDIR: at }, encoding: "utf8" },
		);
		expect(r.status).toBe(1);
		expect(r.stderr).not.toMatch(/run-pytest:|run-temp-root:/);
		expect(fs.existsSync(dead)).toBe(false);
		expect(fs.existsSync(live)).toBe(true);
	});

	it("removes a dead pid's root and keeps a live one when run-vitest.js starts", async () => {
		const at = tmp();
		const dead = staleRoot(path.join(at, `wfc-vitest-${DEAD_PID}-abcdef`));
		const live = staleRoot(path.join(at, `wfc-vitest-${process.pid}-abcdef`));
		const host = fs.mkdtempSync(path.join(at, "host-"));
		const config = path.join(at, "config");
		fs.mkdirSync(config);
		const child = keptSpawn("signal").spawn(
			process.execPath,
			[path.join(__dirname, "..", "run-vitest.js"), "--shared"],
			{
				env: {
					...process.env,
					TMPDIR: at,
					CLAUDE_PROJECT_DIR: host,
					CLAUDE_CONFIG_DIR: config,
					WFC_RUN_VITEST_BIN: "/bin/true",
				},
				stdio: "ignore",
			},
		);
		const closed = closeCodeOf(child);
		try {
			await waitUntil(
				"the dead pid's root to be removed",
				() => expect(fs.existsSync(dead)).toBe(false),
				{ timeoutMs: SWEEP_WAIT_MS },
			);
		} finally {
			child.kill("SIGKILL");
			await closed;
		}
		expect(fs.existsSync(live)).toBe(true);
	});
});
