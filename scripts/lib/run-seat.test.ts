// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	committedRepoTemplate,
	cutWorktree,
	mkDirOutsideRepo,
	mkScratchDir,
} from "./git-fixture.ts";
import {
	checkoutKind,
	ownBashTask,
	pinRunSeat,
	readRunSeat,
	SEAT_ENV,
	taskBackground,
} from "./run-seat.js";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const scratch = () => {
	const d = fs.realpathSync(mkScratchDir("run-seat-"));
	dirs.push(d);
	return d;
};

const TASK_FILE =
	"/tmp/claude-1000/-home-u-repo/0c1d-session/tasks/b1ah8qhq3.output";
const TASK = {
	project: "-home-u-repo",
	session: "0c1d-session",
	id: "b1ah8qhq3",
};

const configWith = (main: string[], subagents: string[][] = []) => {
	const config = scratch();
	const dir = path.join(config, "projects", TASK.project);
	fs.mkdirSync(path.join(dir, TASK.session, "subagents"), { recursive: true });
	fs.writeFileSync(path.join(dir, `${TASK.session}.jsonl`), main.join("\n"));
	for (const [i, lines] of subagents.entries())
		fs.writeFileSync(
			path.join(dir, TASK.session, "subagents", `agent-${i}.jsonl`),
			lines.join("\n"),
		);
	return config;
};

const resultLine = (text: string) =>
	JSON.stringify({
		type: "user",
		message: { content: [{ type: "tool_result", content: text }] },
	});
const LAUNCHED = resultLine(
	"Command running in background with ID: b1ah8qhq3. Output is being written to: x",
);
const MOVED = resultLine(
	"Command did not complete within its 15s timeout and was moved to the background (ID: b1ah8qhq3). Output is being written to: x",
);

describe("the Bash call a test run was launched from (#7979)", () => {
	const links =
		(by: Record<string, string>) =>
		(file: string): string => {
			const target = by[file];
			if (target === undefined) throw new Error("ENOENT");
			return target;
		};

	it("reads the task id, session and project off the stdout the Bash tool gave it", () => {
		const readLink = links({ "/proc/7/fd/1": TASK_FILE });
		expect(ownBashTask({ readLink, pids: () => [7, 1] })).toEqual(TASK);
	});

	it("reads it off the shell above a run piped into another command", () => {
		const readLink = links({
			"/proc/7/fd/1": "pipe:[123]",
			"/proc/5/fd/1": TASK_FILE,
		});
		expect(ownBashTask({ readLink, pids: () => [7, 6, 5, 1] })).toEqual(TASK);
	});

	it("has none where no process above it writes to a Bash task file", () => {
		const readLink = links({ "/proc/7/fd/1": "pipe:[123]" });
		expect(ownBashTask({ readLink, pids: () => [7, 1] })).toBeNull();
	});

	it("finds this process's own chain on the real /proc", () => {
		expect(() => ownBashTask()).not.toThrow();
	});
});

describe("whether the run's Bash call went to the background (#7979)", () => {
	it("reads `launched` off a run_in_background call's result", () => {
		const configDir = configWith(["{}", LAUNCHED]);
		expect(taskBackground(TASK, { configDir })).toBe("launched");
	});

	it("reads `moved` off a call the harness moved past its timeout", () => {
		const configDir = configWith(["{}", MOVED]);
		expect(taskBackground(TASK, { configDir })).toBe("moved");
	});

	it("reads a subagent's call off its own transcript", () => {
		const configDir = configWith(["{}"], [["{}"], [MOVED]]);
		expect(taskBackground(TASK, { configDir })).toBe("moved");
	});

	it("leaves out a subagent transcript last written before the run launched", () => {
		const configDir = configWith(["{}"], [[MOVED]]);
		const file = path.join(
			configDir,
			"projects",
			TASK.project,
			TASK.session,
			"subagents",
			"agent-0.jsonl",
		);
		fs.utimesSync(file, new Date(1000), new Date(1000));
		expect(taskBackground(TASK, { configDir, sinceMs: 5000 })).toBe(false);
	});

	it("is false for a call whose result names no other task id", () => {
		const configDir = configWith([
			"{}",
			LAUNCHED.replace("b1ah8qhq3", "b1ah8qhq30"),
		]);
		expect(taskBackground(TASK, { configDir })).toBe(false);
	});

	it("is null where the session's transcript will not read", () => {
		expect(taskBackground(TASK, { configDir: scratch() })).toBeNull();
	});
});

describe("the checkout a test run was launched in (#7979)", () => {
	it("tells the main checkout from a linked worktree", () => {
		const root = scratch();
		committedRepoTemplate(root);
		expect(checkoutKind(root)).toBe("main");
		expect(checkoutKind(cutWorktree(root))).toBe("linked");
	});

	it("is null outside a repository", () => {
		const outside = mkDirOutsideRepo("run-seat-");
		dirs.push(outside);
		expect(checkoutKind(outside)).toBeNull();
	});
});

describe("the run's seat, pinned at launch for every row it writes (#7979)", () => {
	it("pins the checkout, the Bash task and the launch time, never keeping an outer run's", () => {
		const root = scratch();
		committedRepoTemplate(root);
		const env: NodeJS.ProcessEnv = {};
		pinRunSeat({ env, cwd: scratch(), task: () => TASK, now: () => 7 });
		pinRunSeat({ env, cwd: root, task: () => TASK, now: () => 42 });
		expect(readRunSeat(env)).toEqual({
			checkout: "main",
			task: TASK,
			atMs: 42,
		});
	});

	it("reads a bad field as absent and keeps the others", () => {
		const env = {
			[SEAT_ENV]: JSON.stringify({
				checkout: "elsewhere",
				task: { ...TASK, id: 3 },
				atMs: 42,
			}),
		};
		expect(readRunSeat(env)).toEqual({ checkout: null, task: null, atMs: 42 });
	});

	it("reads no seat where none was pinned or the pin will not parse", () => {
		expect(readRunSeat({})).toBeNull();
		expect(readRunSeat({ [SEAT_ENV]: "{" })).toBeNull();
	});
});
