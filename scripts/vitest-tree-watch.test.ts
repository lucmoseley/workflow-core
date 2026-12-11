// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { commitAll, freshSandbox, gitRepo } from "./lib/arbiter-testkit.ts";
import { repoRoot } from "./lib/git.js";
import { noop } from "./lib/noop.js";
import { fillRunReport, takeRunReport } from "./lib/suite-handoff.js";
import { stubLaunch } from "./lib/suite-handoff-testkit.ts";
import { INFLIGHT_ENV, readRecord } from "./lib/test-inflight.js";
import {
	FAIL_STORE,
	readFailures,
	readMarkers,
	recordFailure,
	storePath,
} from "./lib/test-pass-marker.js";
import { runTeardown, setup, teardown } from "./vitest-tree-watch.ts";

const sb = freshSandbox(() => {
	vi.stubEnv("CLAUDE_CODE_SESSION_ID", "me");
});

function sandboxTree() {
	const tree = { sha: "" };
	beforeEach(() => {
		gitRepo(sb);
		fs.writeFileSync(path.join(sb.repo, "seed.txt"), "seed\n");
		commitAll(sb);
		tree.sha = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
			cwd: sb.repo,
			encoding: "utf8",
		}).trim();
		setup({ config: { root: sb.repo } });
	});
	afterEach(() => {
		setup({ config: { root: process.cwd() } });
	});
	return tree;
}

function captureStderr(fn: () => void) {
	const err: string[] = [];
	const original = process.stderr.write.bind(process.stderr);
	process.stderr.write = ((chunk: string) => {
		err.push(String(chunk));
		return true;
	}) as typeof process.stderr.write;
	try {
		fn();
	} finally {
		process.stderr.write = original;
	}
	return err.join("");
}

describe("a run whose verdict nobody observed (mantahostels#1942)", () => {
	const failStore = storePath(
		repoRoot(path.dirname(__filename)) ?? ".",
		FAIL_STORE,
	);

	it("records no red marker when the reporter never ran", async () => {
		const lines = () => {
			try {
				return fs.readFileSync(failStore, "utf8").split("\n").length;
			} catch {
				return 0;
			}
		};

		const before = lines();
		await expect(teardown()).resolves.toBeUndefined();
		expect(lines()).toBe(before);
	});
});

describe("the stall watchdog's view of teardown (#7658)", () => {
	afterEach(() => {
		setup({ config: { root: process.cwd() } });
	});

	it("names each teardown step in the wrapper's record, ending on vitest's own close", async () => {
		const file = path.join(sb.dir, "inflight.json");
		vi.stubEnv(INFLIGHT_ENV, file);
		let closed: () => void = noop;
		const close = () =>
			new Promise<void>((resolve) => {
				closed = resolve;
			});
		setup({ config: { root: process.cwd() }, vitest: { pool: { close } } });

		const done = teardown();
		await new Promise((resolve) => setImmediate(resolve));
		const midway = readRecord(file).teardown;
		closed();
		await done;

		expect(midway).toBe("closing the worker pool (vitest-tree-watch.ts)");
		expect(readRecord(file).teardown).toBe(
			"vitest-temp-root.ts's teardown and vitest's own close, after vitest-tree-watch.ts's teardown",
		);
	});
});

describe("the forks workers' exit (#6357)", () => {
	const attestation = { closure: ["a.test.ts"], changedPaths: [] };
	afterEach(() => {
		takeRunReport();
		setup({ config: { root: process.cwd() } });
	});

	it("waits for the pool to close before it records the run", async () => {
		let closed: () => void = noop;
		const close = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					closed = resolve;
				}),
		);
		setup({ config: { root: process.cwd() }, vitest: { pool: { close } } });
		fillRunReport({ attestation });

		const done = teardown();
		await new Promise((resolve) => setImmediate(resolve));
		expect(close).toHaveBeenCalledOnce();
		expect(takeRunReport().attestation).toEqual(attestation);

		fillRunReport({ attestation });
		closed();
		await done;
		expect(takeRunReport().attestation).toBeNull();
	});

	function closingWith(close: unknown) {
		setup({
			config: { root: process.cwd() },
			vitest: { pool: { close }, config: { teardownTimeout: 10 } },
		});
		fillRunReport({ attestation });
		const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		return async () => {
			try {
				await teardown();
				return err.mock.calls.map(([chunk]) => String(chunk)).join("");
			} finally {
				err.mockRestore();
			}
		};
	}

	it("tears down first, so its bound is all of the wait before watch mode's exit timer", () => {
		const config = fs.readFileSync(
			path.join(path.dirname(__filename), "..", "vitest.config.ts"),
			"utf8",
		);
		const setups = /globalSetup:\s*\[([^\]]*)\]/.exec(config)?.[1] ?? "";
		const entries = setups.match(/"[^"]+"/g) ?? [];
		expect(entries.at(-1)).toBe('"./scripts/vitest-tree-watch.ts"');
	});

	it.each([
		["rejects", () => Promise.reject(new Error("no pool")), /no pool/],
		[
			"never settles",
			() => new Promise<void>(noop),
			/still closing after 5 ms/,
		],
		["is gone from vitest", undefined, /no pool\.close/],
	])(
		"still records the run, and says so, when the pool's close %s",
		async (_, close, said) => {
			const run = closingWith(close);
			expect(await run()).toMatch(said);
			expect(takeRunReport().attestation).toBeNull();
		},
	);
});

describe("a red run's timing (mantahostels#2182)", () => {
	sandboxTree();
	let redSandbox: string;

	beforeEach(() => {
		redSandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tree-watch-red-"));
	});

	afterEach(() => {
		takeRunReport();
		fs.rmSync(redSandbox, { recursive: true, force: true });
	});

	it("writes startedAt/durationMs from the run's own clock, not the write time", () => {
		const startedAtMs = Date.now() - 600_000;
		fillRunReport({
			startedAtMs,
			endedAtMs: startedAtMs + 5000,
			elapsedMs: 5000,
			outcome: false,
		});

		runTeardown(redSandbox);

		const [marker] = readFailures({ root: redSandbox });
		expect(marker.startedAt).toBe(new Date(startedAtMs).toISOString());
		expect(marker.durationMs).toBe(5000);
	});
});

describe("a red run's failures already red on its base (#3624)", () => {
	const tree = sandboxTree();
	const test = "scripts/a.test.ts";
	const buildScope = (file: string) => ({
		modulesRun: 1,
		modulesTotal: 9,
		tests: 1,
		skipped: 0,
		failures: [{ file, tests: ["t"] }],
	});

	afterEach(() => {
		takeRunReport();
	});

	it("names on stderr the failure an earlier red at the base's tree already shows", () => {
		const base = execFileSync("git", ["rev-parse", "HEAD"], {
			cwd: sb.repo,
			encoding: "utf8",
		}).trim();
		recordFailure(
			{
				sha: base,
				at: "2026-01-01T00:00:00.000Z",
				treeAtEnd: tree.sha,
				closure: [test],
				scope: buildScope(path.join(sb.repo, test)),
			},
			{ root: sb.repo },
		);
		fillRunReport({
			outcome: false,
			scope: buildScope(path.join(sb.repo, test)),
			attestation: { closure: [test], selected: [test], base },
		});

		const err = captureStderr(() => runTeardown(sb.repo));

		expect(err).toContain(
			`ALREADY RED on the base ${base.slice(0, 12)} (#3624):\n    ${test} — by the red store's run at ${base.slice(0, 12)}`,
		);
	});
});

describe("isolated/treeAtEnd on the write path (mantahostels#2210)", () => {
	const tree = sandboxTree();
	let markerSandbox: string;

	beforeEach(() => {
		markerSandbox = fs.mkdtempSync(path.join(os.tmpdir(), "tree-watch-iso-"));
	});

	afterEach(() => {
		takeRunReport();
		fs.rmSync(markerSandbox, { recursive: true, force: true });
	});

	it("stamps a certificate with isolated:true and a real treeAtEnd sha", () => {
		stubLaunch({ isolated: true });
		fillRunReport({ outcome: true });

		runTeardown(markerSandbox);

		const [marker] = readMarkers({ root: markerSandbox });
		expect(marker.isolated).toBe(true);
		expect(marker.treeAtEnd).toBe(tree.sha);
	});

	it("stamps the launch's argv off the launch record, on the certificate and the red marker alike (#1491)", () => {
		stubLaunch({ argv: ["--full=coverage"] });
		fillRunReport({ outcome: true });
		runTeardown(markerSandbox);
		fillRunReport({ outcome: false });
		runTeardown(markerSandbox);

		expect(readMarkers({ root: markerSandbox })[0].argv).toEqual([
			"--full=coverage",
		]);
		expect(readFailures({ root: markerSandbox })[0].argv).toEqual([
			"--full=coverage",
		]);
	});

	it("stamps the closure the reporter handed over, on the certificate and the red marker alike (#189)", () => {
		fillRunReport({
			outcome: true,
			attestation: { closure: ["a.test.ts", "a.js"], changedPaths: ["a.js"] },
		});
		runTeardown(markerSandbox);
		const [certificate] = readMarkers({ root: markerSandbox });
		expect(certificate.closure).toEqual(["a.test.ts", "a.js"]);
		expect(certificate.changedPaths).toEqual(["a.js"]);
		expect(takeRunReport().attestation).toBeNull();

		fillRunReport({ outcome: false, attestation: { closure: "*" } });
		runTeardown(markerSandbox);
		const [red] = readFailures({ root: markerSandbox });
		expect(red.closure).toBe("*");
	});

	it("stamps a red marker with isolated:false where the launch says not isolated", () => {
		stubLaunch({ isolated: false });
		fillRunReport({ outcome: false });

		runTeardown(markerSandbox);

		const [marker] = readFailures({ root: markerSandbox });
		expect(marker.isolated).toBe(false);
		expect(marker.treeAtEnd).toBe(tree.sha);
	});
});

describe("the read audit (#4916)", () => {
	const keys = [
		"WFC_READ_AUDIT",
		"WFC_READ_AUDIT_ROOT",
		"WFC_READ_AUDIT_TMP",
		"NODE_OPTIONS",
	];
	const minted: string[] = [];
	afterEach(() => {
		vi.unstubAllEnvs();
		setup({ config: { root: process.cwd() } });
		for (const d of minted.splice(0))
			fs.rmSync(d, { recursive: true, force: true });
	});

	function armed(rowlessBy: "lander" | "ci" | null) {
		vi.stubEnv("WFC_READ_AUDIT_OWNER", "");
		vi.stubEnv("WFC_LANDER_RUN", rowlessBy === "lander" ? "1" : "");
		vi.stubEnv("WFC_ROWLESS_RUN", rowlessBy === "ci" ? "1" : "");
		for (const k of keys) vi.stubEnv(k, "");
		setup({ config: { root: process.cwd() } });
		return process.env.WFC_READ_AUDIT ?? "";
	}

	it("arms an outermost run, and leaves a rowless run as it would be with none", () => {
		const dir = armed(null);
		expect(dir).not.toBe("");
		minted.push(dir);
		expect(fs.existsSync(dir)).toBe(true);
		expect(process.env.NODE_OPTIONS).toContain("read-audit-preload.js");
		vi.unstubAllEnvs();

		expect(armed("lander")).toBe("");
		expect(process.env.NODE_OPTIONS).toBe("");
		vi.unstubAllEnvs();

		expect(armed("ci")).toBe("");
		expect(process.env.NODE_OPTIONS).toBe("");
	});
});
