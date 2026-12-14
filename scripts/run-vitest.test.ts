// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { expandChanged, readCommittedEdges } from "./lib/changed-selection.js";
import { isFullRunArgv, launchRoute } from "./lib/launch-route.js";
import { noop } from "./lib/noop.js";
import { present } from "./lib/present-testkit.ts";
import { writeEnviron } from "./lib/proc-fake.ts";
import { handRedSummary, RED_SUMMARY_ENV } from "./lib/red-summary.mts";
import {
	childEnv,
	type Expand,
	fakeChild,
	fakeFs,
	firstCall,
	isolateEach,
	PACKAGE_JSON,
	qdir,
	REPO_ROOT,
	renderFails,
	repo,
	SHARED_FLAG,
	sink,
	spawnReturning,
	underOuterLaunch,
	WHOLE,
} from "./lib/run-vitest-testkit.ts";
import { DEADLINE_ENV, sweepAtStart } from "./lib/suite-ceiling.js";
import { readLaunch } from "./lib/suite-handoff.js";
import { INFLIGHT_ENV } from "./lib/test-inflight.js";
import { EDGES_FILE } from "./lib/test-pass-marker.js";
import { main } from "./run-vitest.js";

isolateEach();

describe("the exit code", () => {
	it("is the child's own", async () => {
		const { spawnFn } = spawnReturning({ code: 3 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await expect(
				main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() }),
			).resolves.toBe(3);
		} finally {
			stdout.mockRestore();
		}
	});

	it("is 1 where the child was killed by a signal and has no code", async () => {
		const { spawnFn } = spawnReturning({ code: null });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await expect(
				main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() }),
			).resolves.toBe(1);
		} finally {
			stdout.mockRestore();
		}
	});

	it("is unchanged even where the log stream errors mid-run, after it opened fine, and names the error on stderr", async () => {
		const { spawnFn } = spawnReturning({
			stdoutChunks: ["line one\n"],
			code: 5,
		});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const said = sink();
		const io = fakeFs();
		try {
			const result = main(WHOLE, {
				spawnFn,
				root: repo(),
				fs: io,
				err: said,
			});
			io.streams[0]?.emit("error", new Error("ENOSPC"));
			await expect(result).resolves.toBe(5);
			expect(stdout.mock.calls.map((c) => String(c[0])).join("")).not.toContain(
				"TEST LOG:",
			);
			expect(said.text.join("")).toContain("ENOSPC");
		} finally {
			stdout.mockRestore();
		}
	});

	it("is unchanged even where the log cannot be opened at all, and says so on stderr", async () => {
		const { spawnFn } = spawnReturning({ code: 0 });
		const brokenFs = {
			mkdirSync: () => {
				throw new Error("EACCES");
			},
			createWriteStream: () => {
				throw new Error("unreachable");
			},
			readdirSync: fs.readdirSync.bind(fs),
			statSync: fs.statSync.bind(fs),
			unlinkSync: fs.unlinkSync.bind(fs),
		};
		const said = sink();
		expect(
			await main(WHOLE, {
				spawnFn,
				root: repo(),
				fs: brokenFs,
				err: said,
			}),
		).toBe(0);
		expect(said.text.join("")).toContain("EACCES");
	});
});

describe("a spawn that fails", () => {
	async function spawnFailure(argv: string[], root: string) {
		const { spawnFn } = spawnReturning({
			error: Object.assign(new Error("spawn vitest ENOENT"), {
				code: "ENOENT",
			}),
			code: 1,
		});
		const said = sink();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(argv, { spawnFn, root, fs: fakeFs(), err: said });
		} finally {
			stdout.mockRestore();
		}
		return said.text.join("");
	}

	it("names the attach command where the worktree holds no node_modules", async () => {
		const root = repo();
		const text = await spawnFailure(WHOLE, root);
		expect(text).toContain(`${root} has no node_modules`);
		expect(text).toContain(`session-checkout.js attach ${root}\n`);
	});

	it("names the session's own worktree, not the frozen one, on an isolated run", async () => {
		const root = repo();
		const text = await spawnFailure(["--full=coverage"], root);
		expect(text).toContain("isolated-");
		expect(text).toContain(`session-checkout.js attach ${root}\n`);
	});

	it("gives the bare error where node_modules is there", async () => {
		const root = repo();
		fs.mkdirSync(path.join(root, "node_modules"));
		const text = await spawnFailure(WHOLE, root);
		expect(text).toContain("vitest could not be run from");
		expect(text).not.toContain("attach");
	});
});

describe("the tee", () => {
	it("forwards every stdout/stderr chunk to this process's own streams, unchanged", async () => {
		const { spawnFn } = spawnReturning({
			stdoutChunks: ["line one\n", "line two\n"],
			stderrChunks: ["oh no\n"],
			code: 1,
		});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
		try {
			await main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() });
			const said = stdout.mock.calls.map((c) => String(c[0])).join("");
			expect(said).toContain("line one\n");
			expect(said).toContain("line two\n");
			expect(stderr.mock.calls.map((c) => String(c[0])).join("")).toContain(
				"oh no\n",
			);
		} finally {
			stdout.mockRestore();
			stderr.mockRestore();
		}
	});

	it("writes the same bytes to the log file", async () => {
		const { spawnFn } = spawnReturning({
			stdoutChunks: ["FAIL src/thing.test.ts\n", "assertion diff here\n"],
			code: 1,
		});
		const io = fakeFs();
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, { spawnFn, root: repo(), fs: io });
		} finally {
			stdout.mockRestore();
		}
		const files = Object.keys(io.written);
		expect(files).toHaveLength(1);
		const content = Buffer.concat(io.written[files[0]]).toString();
		expect(content).toContain("FAIL src/thing.test.ts");
		expect(content).toContain("assertion diff here");
	});

	it("announces the log's absolute path on stdout, so it is not write-only and resolves from any worktree (mantahostels#1942's lesson, #7658)", async () => {
		const { spawnFn } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() });
			const shown = /TEST LOG: (.+)/.exec(
				stdout.mock.calls.map((c) => String(c[0])).join(""),
			)?.[1];
			expect(shown && path.isAbsolute(shown)).toBe(true);
		} finally {
			stdout.mockRestore();
		}
	});

	it("ends a red run with its failure summary, then the TEST LOG line, so a tail keeps both (#7975)", async () => {
		const { spawnFn: child } = spawnReturning({
			stdoutChunks: ["vitest's own report\n"],
			code: 1,
		});
		const spawnFn: typeof child = (...args) => {
			handRedSummary(args[2].env[RED_SUMMARY_ENV], () => ({
				failed: 1,
				tests: 2,
				entries: [{ where: "a.test.ts > adds", message: "AssertionError" }],
			}));
			return child(...args);
		};
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, { spawnFn, root: repo(), fs: fakeFs() });
			const lines = stdout.mock.calls
				.map((c) => String(c[0]))
				.join("")
				.trimEnd()
				.split("\n");
			const log = lines.at(-1)?.replace(/^TEST LOG: /, "");
			expect(lines.slice(-3, -1)).toEqual([
				`RED FAIL SUMMARY (#7975): 1 of 2 tests failed; full output: ${log}`,
				"RED FAIL a.test.ts > adds — AssertionError",
			]);
			expect(path.isAbsolute(log ?? "")).toBe(true);
		} finally {
			stdout.mockRestore();
		}
	});

	it("announces no TEST LOG: on stdout where none was opened — the failure goes to stderr instead", async () => {
		const { spawnFn } = spawnReturning({ code: 0 });
		const brokenFs = {
			mkdirSync: () => {
				throw new Error("EACCES");
			},
			createWriteStream: () => {
				throw new Error("unreachable");
			},
			readdirSync: fs.readdirSync.bind(fs),
			statSync: fs.statSync.bind(fs),
			unlinkSync: fs.unlinkSync.bind(fs),
		};
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		const said = sink();
		try {
			await main(WHOLE, {
				spawnFn,
				root: repo(),
				fs: brokenFs,
				err: said,
			});
			expect(stdout.mock.calls.map((c) => String(c[0])).join("")).not.toContain(
				"TEST LOG:",
			);
			expect(said.text.join("")).toContain("not written");
		} finally {
			stdout.mockRestore();
		}
	});
});

describe("what it hands vitest", () => {
	it("passes 'run' then the caller's own arguments", async () => {
		const { spawnFn, calls } = spawnReturning({ code: 0 });
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(["-t", "corpus"], {
				spawnFn,
				root: repo(),
				fs: fakeFs(),
			});
		} finally {
			stdout.mockRestore();
		}
		const { args } = firstCall(calls);
		expect(args).toEqual(["run", "-t", "corpus"]);
	});
});

it("names what the start sweep killed and what it could not (#3528)", () => {
	const proc = path.join(repo(), "proc");
	writeEnviron(proc, 300, ["WFC_INFLIGHT_OWNER=900"]);
	writeEnviron(proc, 301, ["WFC_INFLIGHT_OWNER=900"]);
	let said = "";
	sweepAtStart({
		proc,
		alive: () => false,
		err: {
			write: (s: string) => {
				said += s;
			},
		},
		kill: (pid: number) => {
			if (pid === 301)
				throw Object.assign(new Error("EPERM"), { code: "EPERM" });
		},
	});
	expect(said).toBe(
		"killed 1 process(es) left by a killed run (wrapper pid 900).\n" +
			"a process of a killed run could not be killed (EPERM); it may still hold memory.\n",
	);
});
describe("the per-run in-flight file", () => {
	function envFrom(root: string) {
		const { spawnFn, calls } = spawnReturning({});
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		return main(WHOLE, { spawnFn, root }).then(() => {
			stdout.mockRestore();
			return firstCall(calls).env;
		});
	}

	it("names a file of this run's own for the reporter to write", async () => {
		const env = await envFrom(repo());

		expect(env[INFLIGHT_ENV]).toContain(String(process.pid));
		expect(env[INFLIGHT_ENV]).not.toBe(
			path.join(repo(), ".claude", "tmp", "markers", ".test-inflight.json"),
		);
	});

	it("keeps its deadline file from a runner a test drives inside vitest (#2704)", async () => {
		const root = repo();
		vi.stubEnv(DEADLINE_ENV, path.join(root, "deadline"));

		const env = await envFrom(root);

		expect(env).not.toHaveProperty(DEADLINE_ENV);
	});
});

describe("vitest's own temp dir (#5108)", () => {
	it("goes with a run killed before vitest's close, and never lands in the real temp dir", async () => {
		const root = repo();
		const real = fs.mkdtempSync(path.join(os.tmpdir(), "vitest-own-tmp-"));
		vi.stubEnv("TMPDIR", real);
		let cacheDir = "";
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, {
				spawnFn: (
					_bin: string,
					_args: string[],
					opts: { env: Record<string, string> },
				) => {
					cacheDir = path.join(opts.env.TMPDIR, "V1StGXR8_Z5jdHi6B-myT");
					fs.mkdirSync(path.join(cacheDir, "client"), { recursive: true });
					fs.mkdirSync(path.join(cacheDir, "ssr"));
					return fakeChild({ signal: "SIGKILL" });
				},
				root,
				killCarrier: () => true,
				queueDir: path.join(qdir(), "wfc-suite-queue"),
			});
		} finally {
			stdout.mockRestore();
		}
		expect(path.dirname(cacheDir)).not.toBe(real);
		expect(path.basename(path.dirname(cacheDir))).toMatch(
			new RegExp(`^wfc-vitest-${process.pid}-`),
		);
		expect(fs.existsSync(cacheDir)).toBe(false);
		const dirsLeft = fs
			.readdirSync(real, { withFileTypes: true })
			.filter((e) => e.isDirectory());
		expect(dirsLeft).toEqual([]);
	});
});

describe("--isolated's env flag on the spawned child (mantahostels#2187)", () => {
	it("sets the flag on a run in the frozen worktree", async () => {
		expect(readLaunch(await childEnv(["--full=coverage"])).isolated).toBe(true);
	});

	it("clears it rather than omitting it on a shared-tree run", async () => {
		const got = await underOuterLaunch({ isolated: true }, async () => [
			await childEnv([SHARED_FLAG, "--full=coverage"]),
			await childEnv([SHARED_FLAG, "-t", "x"]),
		]);
		for (const env of got) expect(readLaunch(env).isolated).toBe(false);
	});
});

describe("--full's reason on the spawned child (mantahostels#3207)", () => {
	it("sets full where the session typed --full itself", async () => {
		expect(
			readLaunch(await childEnv([SHARED_FLAG, "--full=coverage"])).full,
		).toBe(true);
	});

	it("clears it rather than omitting it on a run that is not full", async () => {
		const env = await underOuterLaunch({ full: true }, () =>
			childEnv([SHARED_FLAG, "-t", "x"]),
		);
		expect(readLaunch(env).full).toBe(false);
	});
});

describe("the test:changed route flag on the spawned child (mantahostels#2303)", () => {
	async function envFor(argv: string[], expand: Expand) {
		const { spawnFn, calls } = spawnReturning({});
		await main([SHARED_FLAG, ...argv], {
			root: repo(),
			expand,
			out: { write: () => true },
			spawnFn,
		});
		return firstCall(calls).env;
	}

	const planned = (admissible: boolean) => () => ({
		argv: ["a.test.ts"],
		files: ["a.test.ts"],
		own: ["a.test.ts"],
		added: [],
		admissible,
		narrowed: false,
		changed: [],
		base: null,
		banner: "selection\n",
	});

	it("sets the flag on a --changed launch that met the gate", async () => {
		const env = await envFor(["--changed"], planned(true));
		expect(readLaunch(env).viaChanged).toBe(true);
		expect(readLaunch(env).admissible).toBe(true);
	});

	it("sets it on a --changed launch that was NOT admissible", async () => {
		const env = await envFor(["--changed"], planned(false));
		expect(readLaunch(env).viaChanged).toBe(true);
		expect(readLaunch(env).admissible).toBe(false);
	});

	it("sets it where the manifest could not be read, which reads off argv alone", async () => {
		const env = await envFor(["--changed"], () => null);
		expect(readLaunch(env).viaChanged).toBe(true);
		expect(readLaunch(env).admissible).toBe(false);
	});

	it("clears it rather than omitting it on an argv carrying no --changed", async () => {
		const env = await underOuterLaunch({ viaChanged: true }, () =>
			envFor(["-t", "x"], () => null),
		);
		expect(readLaunch(env).viaChanged).toBe(false);
	});

	it("takes the ref, in either spelling, as part of the command", async () => {
		expect(
			readLaunch(await envFor(["--changed", "HEAD~1"], planned(true)))
				.viaChanged,
		).toBe(true);
		expect(
			readLaunch(await envFor(["--changed=HEAD~1"], planned(true))).viaChanged,
		).toBe(true);
	});

	it("clears it where argv narrows the run past the diff", async () => {
		expect(
			readLaunch(await envFor(["--changed", "-t", "spawn"], planned(false)))
				.viaChanged,
		).toBe(false);
		expect(
			readLaunch(
				await envFor(["--changed", "HEAD~1", "a.test.ts"], planned(false)),
			).viaChanged,
		).toBe(false);
	});
});

describe("the package.json bail-out, narrowed for an allow-listed key set (mantahostels#2160)", () => {
	const fullSuiteCost = /~\d+s wall run/;

	const probePath = "/tmp/wfc-vitest-probe-test.mts";

	function exec({
		changed = [] as string[],
		selects = [] as string[],
		old = {} as unknown,
		showThrows = false,
	}) {
		const calls: string[][] = [];
		const fn = (file: string, args: string[]) => {
			calls.push([file, ...args]);
			if (args[0] === "diff") return `${changed.join("\n")}\n`;
			if (args[0] === "show") {
				if (showThrows) throw new Error("fatal: path does not exist");
				return typeof old === "string" ? old : JSON.stringify(old);
			}
			return `${selects.join("\n")}\n`;
		};
		return { fn, calls };
	}

	function files(
		now: unknown,
		{ readThrows = false, writeThrows = false } = {},
	) {
		const written: Record<string, string> = {};
		const unlinked: string[] = [];
		return {
			written,
			unlinked,
			readFileSync: () => {
				if (readThrows) throw new Error("EACCES");
				return typeof now === "string" ? now : JSON.stringify(now);
			},
			writeFileSync: (file: string, content: string) => {
				if (writeThrows) throw new Error("EACCES");
				written[file] = content;
			},
			unlinkSync: (file: string) => {
				unlinked.push(file);
			},
		};
	}

	const plan = (
		io: ReturnType<typeof exec>,
		fsImpl: ReturnType<typeof files>,
		edges: Record<string, string[]> = {},
		argv: string[] = ["--changed"],
	) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: io.fn,
			fs: fsImpl,
			probeConfig: probePath,
			loadEdges: () => edges,
			err: { write: () => true },
		});

	const buildScriptsOnly = () => ({
		io: exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { name: "m", scripts: { test: "old" } },
		}),
		fs: files({ name: "m", scripts: { test: "new" } }),
	});

	const withKey = (key: string, value: unknown = { added: true }) => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { name: "m" },
		});
		const fsImpl = files({ name: "m", [key]: value });
		return { got: present(plan(io, fsImpl)), io, fs: fsImpl };
	};

	const listCall = (io: ReturnType<typeof exec>) =>
		present(io.calls.find((c) => c[1] === "list"));

	it.each([
		"scripts",
		"comments",
		"name",
		"version",
		"engines",
		"type",
		"browserslist",
	])("narrows on a change to %s alone", (key) => {
		expect(withKey(key).got.narrowed).toBe(true);
	});

	it.each([
		"dependencies",
		"devDependencies",
		"overrides",
		"private",
		"packageManager",
		"bin",
	])("never narrows on a change to %s", (key) => {
		expect(withKey(key).got.narrowed).toBe(false);
	});

	it("hands the probe a --config override where every changed key is allow-listed", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		const got = present(plan(io, fsImpl));
		expect(got.narrowed).toBe(true);
		expect(listCall(io)).toEqual([
			"/repo/node_modules/.bin/vitest",
			"list",
			"--filesOnly",
			"--config",
			probePath,
		]);
		expect(Object.keys(fsImpl.written)).toEqual([probePath]);
	});

	it("writes an override that SPREADS the real config and FILTERS its own triggers, rather than replacing them", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		plan(io, fsImpl);
		const source = fsImpl.written[probePath];
		expect(source).toContain("...base");
		expect(source).toContain("...base.test");
		expect(source).toContain('import base from "../repo/vitest.config.ts"');
		expect(source).toContain("base.test?.forceRerunTriggers ?? fallback");
		expect(source).toContain(".filter(");
		expect(source).toContain('"**/package.json/**"');
		expect(source).toContain("{vitest,vite}.config.");
	});

	const written = (probeConfig?: string) => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		expandChanged(["--changed"], {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: io.fn,
			fs: fsImpl,
			...(probeConfig ? { probeConfig } : {}),
			loadEdges: () => ({}),
			err: { write: () => true },
		});
		return fsImpl.written;
	};

	it("falls back to vitest's own default triggers, dropping only the package.json glob", () => {
		const source = written(probePath)[probePath];
		expect(source).toContain(
			'const fallback = ["**/package.json/**","**/{vitest,vite}.config.*/**"];',
		);
		expect(source).toContain('const drop = "**/package.json/**";');
	});

	it("imports the real config by a specifier that resolves from wherever the scratch file sits", () => {
		expect(written("/tmp/x/probe.mts")["/tmp/x/probe.mts"]).toContain(
			'"../../repo/vitest.config.ts"',
		);
		expect(written("/repo/probe.mts")["/repo/probe.mts"]).toContain(
			'"./vitest.config.ts"',
		);
	});

	it("scopes the scratch file to this process, like the in-flight file", () => {
		expect(Object.keys(written())).toEqual([
			path.join(os.tmpdir(), `wfc-vitest-probe-${process.pid}.mts`),
		]);
	});

	it("removes the scratch file once the probe has answered", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		plan(io, fsImpl);
		expect(fsImpl.unlinked).toEqual([probePath]);
	});

	it("removes it even where the probe throws", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: { scripts: { test: "old" } },
		});
		const fsImpl = files({ scripts: { test: "new" } });
		const throwing = {
			fn: (file: string, args: string[]) => {
				if (args[0] === "list") throw new Error("boom");
				return io.fn(file, args);
			},
			calls: io.calls,
		};
		expect(() => plan(throwing, fsImpl)).toThrow("boom");
		expect(fsImpl.unlinked).toEqual([probePath]);
	});

	for (const key of ["dependencies", "devDependencies", "overrides"])
		it(`still selects the whole suite where the diff touches ${key}`, () => {
			const { got, fs: fsImpl } = withKey(key, { left: "1.0.0" });
			expect(got.narrowed).toBe(false);
			expect(fsImpl.written[probePath]).not.toContain("forceRerunTriggers");
		});

	it("still selects the whole suite for a key nobody has allow-listed", () => {
		const { got, fs: fsImpl } = withKey("workspaces", ["packages/*"]);
		expect(got.narrowed).toBe(false);
		expect(fsImpl.written[probePath]).not.toContain("forceRerunTriggers");
	});

	it("counts a REMOVED key as changed, not only an added or edited one", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: { name: "m", dependencies: { left: "1.0.0" } },
		});
		expect(plan(io, files({ name: "m" }))?.narrowed).toBe(false);
	});

	it("narrows on an allow-listed key edited alongside an unrelated file", () => {
		const io = exec({
			changed: [PACKAGE_JSON, "docs/fixture-doc.md"],
			selects: ["a.test.ts"],
			old: { comments: { a: "old" } },
		});
		expect(plan(io, files({ comments: { a: "new" } }))?.narrowed).toBe(true);
	});

	it("narrows a whitespace- or key-order-only edit: no parsed key actually changed", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { name: "m", scripts: { test: "x" } },
		});
		expect(
			plan(io, files({ scripts: { test: "x" }, name: "m" }))?.narrowed,
		).toBe(true);
	});

	it("never lets the probe's --config reach the real `vitest run` invocation", () => {
		const { io, fs: fsImpl } = buildScriptsOnly();
		const got = present(plan(io, fsImpl));
		expect(got.narrowed).toBe(true);
		expect(got.argv).not.toContain("--config");
		expect(got.argv).not.toContain(probePath);
	});

	it("fails closed where the old side cannot be read", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: {},
			showThrows: true,
		});
		expect(plan(io, files({ scripts: {} }))?.narrowed).toBe(false);
	});

	it("fails closed where the working tree cannot be read", () => {
		const io = exec({ changed: [PACKAGE_JSON], old: { scripts: {} } });
		expect(
			plan(io, files({ scripts: {} }, { readThrows: true }))?.narrowed,
		).toBe(false);
	});

	for (const [side, io, fsImpl] of [
		[
			"old",
			exec({ changed: [PACKAGE_JSON], old: "{ not json" }),
			files({ scripts: {} }),
		],
		[
			"new",
			exec({ changed: [PACKAGE_JSON], old: { scripts: {} } }),
			files("{ not json"),
		],
	] as [string, ReturnType<typeof exec>, ReturnType<typeof files>][])
		it(`fails closed where the ${side} side will not parse`, () => {
			expect(plan(io, fsImpl)?.narrowed).toBe(false);
		});

	it("fails closed where the scratch config cannot be written, asking vitest nothing", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { scripts: { test: "old" } },
		});
		expect(() =>
			plan(io, files({ scripts: { test: "new" } }, { writeThrows: true })),
		).toThrow("--changed could not be expanded");
		expect(io.calls.some((c) => c[1] === "list")).toBe(false);
	});

	it("asks git nothing about package.json where the diff does not touch it", () => {
		const io = exec({
			changed: ["docs/fixture-doc.md"],
			selects: ["a.test.ts"],
		});
		const fsImpl = files({});
		const got = present(plan(io, fsImpl));
		expect(got.narrowed).toBe(false);
		expect(io.calls.some((c) => c[1] === "show")).toBe(false);
		expect(fsImpl.written[probePath]).not.toContain("forceRerunTriggers");
	});

	it("reads the old side at the ref --changed was given", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			old: { scripts: { test: "old" } },
		});
		plan(io, files({ scripts: { test: "new" } }), {}, ["--changed", "HEAD~3"]);
		expect(io.calls.find((c) => c[1] === "show")).toEqual([
			"git",
			"show",
			`HEAD~3:${PACKAGE_JSON}`,
		]);
	});

	it("keeps the read-edge union, which is what makes narrowing on `scripts` safe", () => {
		const io = exec({
			changed: [PACKAGE_JSON],
			selects: ["a.test.ts"],
			old: { scripts: { test: "old" } },
		});
		const got = present(
			plan(io, files({ scripts: { test: "new" } }), {
				[PACKAGE_JSON]: ["gate.test.ts"],
			}),
		);
		expect(got.narrowed).toBe(true);
		expect(got.added).toEqual(["gate.test.ts"]);
		expect(got.files).toEqual(["a.test.ts", "gate.test.ts"]);
	});

	it("finds package.json readers in the LIVE manifest, which is the other half of why `scripts` is safe to narrow on", () => {
		const edges = JSON.parse(
			fs.readFileSync(
				path.join(REPO_ROOT, "docs/test-read-edges.json"),
				"utf8",
			),
		).edges;
		expect(edges[PACKAGE_JSON]?.length).toBeGreaterThan(0);
	});

	describe("what the banner claims", () => {
		it("drops the whole-suite claim on a run that was narrowed", () => {
			const { io, fs: fsImpl } = buildScriptsOnly();
			const got = present(plan(io, fsImpl));
			expect(got.banner).not.toContain("selects effectively the");
			expect(got.banner).not.toMatch(fullSuiteCost);
			expect(got.banner).toContain("allow-list");
		});

		it("keeps it on a run that was not", () => {
			const { got } = withKey("dependencies", { left: "1.0.0" });
			expect(got.banner).toContain("selects effectively the");
			expect(got.banner).toMatch(fullSuiteCost);
		});
	});
});

describe("`--retest`, the re-run of named tests (#1860)", () => {
	const calls: string[][] = [];
	const plan = (
		argv: string[],
		render: () => Record<string, string[]> = () => ({}),
	) =>
		expandChanged(argv, {
			root: "/repo",
			bin: "/repo/node_modules/.bin/vitest",
			execFn: (_file: string, args: string[]) => {
				calls.push(args);
				return "";
			},
			fs: {
				readFileSync: () => "",
				writeFileSync: noop,
				unlinkSync: noop,
			},
			probeConfig: "/tmp/probe.mts",
			loadEdges: () => ({}),
			renderEdges: render,
			err: { write: noop },
		});

	it("runs the named tests alone, and attests no path an unrun test reads", () => {
		calls.length = 0;
		const got = present(
			plan(["--retest", "b.test.ts", "a.test.ts", "b.test.ts"]),
		);
		expect(got.files).toEqual(["a.test.ts", "b.test.ts"]);
		expect(got.changed).toEqual([]);
		expect(got.admissible).toBe(true);
		expect(got.argv).not.toContain("--retest");
		expect(calls).toEqual([]);
	});

	it("never reads the manifest, so an unreadable one still runs the named tests rather than handing vitest `--retest` (#2715)", () => {
		const got = present(
			expandChanged(["--retest", "a.test.ts"], {
				root: "/repo",
				execFn: () => "",
				loadEdges: () => {
					throw new Error("ENOENT");
				},
				renderEdges: () => ({}),
				err: { write: noop },
			}),
		);
		expect(got.argv).toEqual(["--passWithNoTests", "a.test.ts"]);
		expect(got.admissible).toBe(true);
	});

	it("is not admissible naming a word that is no test file, beside another flag, or where the read graph will not render", () => {
		expect(plan(["--retest", "a.test.ts", "lib/a.js"])?.admissible).toBe(false);
		expect(plan(["--retest", "a.test.ts", "-t", "foo"])?.admissible).toBe(
			false,
		);
		expect(plan(["--retest", "a.test.ts", "--"])?.admissible).toBe(false);
		expect(plan(["--retest", "a.test.ts"], renderFails)?.admissible).toBe(
			false,
		);
	});

	it("is never a full run, and takes the session's launch snapshot", () => {
		expect(isFullRunArgv(["--retest", "a.test.ts"])).toBe(false);
		const route = launchRoute(["--retest", "a.test.ts"], "s");
		expect(route).toMatchObject({ tree: "snapshot", source: "retest" });
	});
});

describe("the committed edges manifest", () => {
	it("refuses a manifest whose readers are not a list of paths", () => {
		const root = fs.mkdtempSync(path.join(os.tmpdir(), "edges-shape-"));
		try {
			fs.mkdirSync(path.dirname(path.join(root, EDGES_FILE)), {
				recursive: true,
			});
			fs.writeFileSync(
				path.join(root, EDGES_FILE),
				JSON.stringify({ edges: { "docs/a.md": "a.test.ts" } }),
			);
			expect(() => readCommittedEdges(root)).toThrow(
				"readers that are not a list of paths",
			);
		} finally {
			fs.rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("vitest's compile cache (#6257)", () => {
	it("sits in the run root over the caller's per-user cache, and goes with it", async () => {
		const root = repo();
		const real = fs.mkdtempSync(path.join(os.tmpdir(), "vitest-own-cache-"));
		vi.stubEnv("TMPDIR", real);
		vi.stubEnv("NODE_COMPILE_CACHE", path.join(real, "per-user"));
		let env: Record<string, string> = {};
		const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
		try {
			await main(WHOLE, {
				spawnFn: (
					_bin: string,
					_args: string[],
					opts: { env: Record<string, string> },
				) => {
					env = opts.env;
					fs.mkdirSync(env.NODE_COMPILE_CACHE);
					return fakeChild({ signal: "SIGKILL" });
				},
				root,
				killCarrier: () => true,
			});
			expect(env.NODE_COMPILE_CACHE).toBe(
				path.join(env.TMPDIR, "node-compile-cache"),
			);
			expect(path.dirname(env.TMPDIR)).toBe(real);
			expect(fs.existsSync(env.NODE_COMPILE_CACHE)).toBe(false);
		} finally {
			stdout.mockRestore();
			fs.rmSync(real, { recursive: true, force: true });
		}
	});
});
