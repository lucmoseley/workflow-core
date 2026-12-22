// @vitest-environment node
import type { SpawnOptions } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineTemplate, mkScratchDir } from "./lib/git-fixture.ts";
import { readInFlightRuns } from "./lib/in-flight-runs.js";
import { readLaunchRoot } from "./lib/launch-snapshot.mts";
import { noop } from "./lib/noop.js";
import { gitIn, gitTrimmedIn } from "./lib/repo-tree-testkit.ts";
import { main } from "./queue-run.js";

const repo = defineTemplate((at) => {
	gitIn(at, "init", "-q", "-b", "main", ".");
	fs.mkdirSync(path.join(at, "tests"));
	fs.writeFileSync(path.join(at, ".gitignore"), ".claude/\n");
	fs.writeFileSync(path.join(at, "tests/test_a.py"), "committed\n");
	gitIn(at, "add", ".");
	gitIn(
		at,
		"-c",
		"user.name=t",
		"-c",
		"user.email=t@t",
		"commit",
		"-qm",
		"init",
	);
});

let dir: string;
let root: string;

beforeEach(() => {
	vi.stubEnv("WFC_GATE_SEAT", undefined);
	dir = fs.realpathSync(mkScratchDir("queue-run-snapshot-"));
	root = repo.instantiate(path.join(dir, "host"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const testFile = () => path.join(root, "tests/test_a.py");

async function launch(
	words: string[],
	{
		cwd = root,
		duringWait = noop,
		duringRun = noop,
		...extra
	}: {
		cwd?: string;
		duringWait?: () => void;
		duringRun?: () => void;
		sessionId?: string | null;
	} = {},
) {
	let waited = false;
	const err: string[] = [];
	const seen = {
		argv: [] as string[],
		cwd: undefined as string | undefined,
		pwd: undefined as string | undefined,
		env: undefined as NodeJS.ProcessEnv | undefined,
		read: null as string | null,
		held: [] as string[],
	};
	const ledger = path.join(root, ".claude/tmp/markers/.test-runs.jsonl");
	const status = await main(["--", ...words], {
		queueDir: dir,
		queueLog: path.join(dir, "exits.jsonl"),
		gateLog: path.join(dir, "gate-runs.jsonl"),
		ledgerRoot: root,
		sessionId: "s1",
		snapshotOwner: null,
		worktree: { toplevel: root, cwd },
		gate: () => (waited ? null : { limb: "count" }),
		turn: () => true,
		sleepFn: () => {
			duringWait();
			waited = true;
			return Promise.resolve();
		},
		err: { write: (s: string) => err.push(s) },
		signals: new EventEmitter(),
		spawnFn: (command: string, args: string[], opts: SpawnOptions) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: null,
				stderr: null,
				kill: () => true,
			});
			setImmediate(() => {
				child.emit("spawn");
				duringRun();
				seen.held = (readInFlightRuns("s1", { queueDir: dir }) ?? []).map(
					(r) => r.command,
				);
				const at = String(opts.cwd ?? cwd);
				seen.argv = [command, ...args];
				seen.cwd = opts.cwd === undefined ? undefined : at;
				seen.pwd = opts.env?.PWD;
				seen.env = opts.env;
				const file = path.resolve(at, words.at(-1) ?? "");
				seen.read = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
				child.emit("exit", 0, null);
			});
			return child;
		},
		...extra,
	});
	const rows = fs.existsSync(ledger)
		? fs
				.readFileSync(ledger, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
	return { status, seen, err: err.join(""), row: rows.at(-1) };
}

const PYTEST = ["python3", "-m", "pytest", "tests/test_a.py"];

describe("a queued test command reads the tree as it stood at launch (#8402)", () => {
	it("keeps an edit made during the wait or the run out of the run, and names the pinned tree on its row", async () => {
		fs.writeFileSync(testFile(), "at launch\n");
		gitIn(root, "add", ".");
		const tree = gitTrimmedIn(root, "write-tree");
		const head = gitTrimmedIn(root, "rev-parse", "HEAD");
		const edit = (text: string) => () => fs.writeFileSync(testFile(), text);

		const run = await launch(PYTEST, {
			duringWait: edit("during the wait\n"),
			duringRun: edit("during the run\n"),
		});

		expect(run.seen.read).toBe("at launch\n");
		expect(run.row).toMatchObject({ sha: head, treeAtEnd: tree, argv: PYTEST });
		expect(run.err).toContain("carries 1 uncommitted file(s)");
	});

	it("pins a declared suiteRunners shell script the same way (#8405)", async () => {
		fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(root, ".claude/workflow-core.json"),
			JSON.stringify({ contract: 1, suiteRunners: ["scripts/test.sh"] }),
		);
		vi.stubEnv("CLAUDE_PROJECT_DIR", root);
		const words = ["sh", "scripts/test.sh", "tests/test_a.py"];

		const run = await launch(words, {
			duringRun: () => fs.writeFileSync(testFile(), "during the run\n"),
		});

		expect(run.status).toBe(0);
		expect(run.seen.argv).toEqual(words);
		expect(run.seen.read).toBe("committed\n");
		expect(run.row).toMatchObject({ kind: "named", wholeSlot: false });
	});

	it("is held by the session's in-flight wait until it ends", async () => {
		const run = await launch(PYTEST);

		expect(run.seen.held).toEqual([`queue-run.js -- ${PYTEST.join(" ")}`]);
		expect(readInFlightRuns("s1", { queueDir: dir })).toEqual([]);
	});

	it("runs from the subfolder it was launched in, and removes the worktree after", async () => {
		const run = await launch(["pytest", "test_a.py"], {
			cwd: path.join(root, "tests"),
		});

		expect(run.seen.read).toBe("committed\n");
		expect(run.seen.cwd).toMatch(/\/tests$/);
		expect(run.seen.cwd).not.toBe(path.join(root, "tests"));
		expect(run.seen.pwd).toBe(run.seen.cwd);
		expect(fs.existsSync(String(run.seen.cwd))).toBe(false);
	});

	it("points an absolute path under the root into the snapshot, inside a longer word too", async () => {
		const run = await launch([
			"python3",
			"-m",
			"pytest",
			`--rootdir=${root}`,
			`${testFile()}::test_one`,
			testFile(),
		]);
		const at = String(run.seen.cwd);

		expect(run.seen.argv.slice(3)).toEqual([
			`--rootdir=${at}`,
			`${at}/tests/test_a.py::test_one`,
			`${at}/tests/test_a.py`,
		]);
	});

	it.each([
		["a file under .claude/tmp/", ["pytest", ".claude/tmp/test_probe.py"]],
		[
			"an output under .claude/tmp/",
			["pytest", "--junitxml=.claude/tmp/o.xml", "tests/test_a.py"],
		],
		["a path outside the root", ["pytest", "../test_b.py"]],
		["an unread shell variable", ["sh", "-c", "pytest $T/test_a.py"]],
	])("runs on the live tree where it names %s", async (_, words) => {
		const run = await launch(words);

		expect(run.seen.argv).toEqual(words);
		expect(run.seen.cwd).toBeUndefined();
		expect(run.err).not.toContain("snapshot");
	});

	it("says it reads the working tree where git cannot judge a path, or the worktree will not open", async () => {
		fs.symlinkSync("tests", path.join(root, "linked"));
		const unjudged = await launch(["pytest", "linked/test_a.py"]);
		const unopened = await launch(PYTEST, {
			duringWait: () => {
				fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
				fs.rmSync(path.join(root, ".claude/worktrees"), {
					recursive: true,
					force: true,
				});
				fs.writeFileSync(path.join(root, ".claude/worktrees"), "");
			},
		});

		for (const run of [unjudged, unopened]) {
			expect(run.err).toContain("reading the working tree instead");
			expect(run.seen.cwd).toBeUndefined();
			expect(run.status).toBe(0);
		}
	});

	it("reads PYTHONPATH and NODE_PATH as words of the command, and names the launch root", async () => {
		vi.stubEnv("PYTHONPATH", `tests:${root}/tests`);
		const pinned = await launch(PYTEST);
		vi.stubEnv("PYTHONPATH", undefined);
		vi.stubEnv("NODE_PATH", ".claude/tmp/helpers");
		const live = await launch(PYTEST);

		expect(pinned.seen.env?.PYTHONPATH).toBe(`tests:${pinned.seen.cwd}/tests`);
		expect(readLaunchRoot(String(pinned.seen.cwd), pinned.seen.env)).toBe(root);
		expect(readLaunchRoot("/elsewhere", pinned.seen.env)).toBe("/elsewhere");
		expect(live.seen.cwd).toBeUndefined();
	});

	it("runs on the live tree outside a session", async () => {
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", "");
		const run = await launch(PYTEST, { sessionId: null });

		expect(run.seen.cwd).toBeUndefined();
	});

	it("says it reads the working tree where git refuses the snapshot", async () => {
		const blob = gitTrimmedIn(root, "rev-parse", "HEAD:tests/test_a.py");
		gitIn(root, "rm", "-q", "--cached", "tests/test_a.py");
		const { execFileSync } = await import("node:child_process");
		execFileSync("git", ["update-index", "--index-info"], {
			cwd: root,
			input: `100644 ${blob} 2\ttests/test_a.py\n100644 ${blob} 3\ttests/test_a.py\n`,
		});

		const run = await launch(PYTEST);

		expect(run.err).toContain("reading the working tree instead");
		expect(run.seen.cwd).toBeUndefined();
		expect(run.status).toBe(0);
	});
});
