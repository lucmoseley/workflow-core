// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	committedRepoTemplate,
	cutWorktree,
	defineTemplate,
	mkDirOutsideRepo,
	mkScratchDir,
} from "./git-fixture.ts";
import { originEnv, originFields } from "./run-origin.mts";

const dirs: string[] = [];
afterEach(() => {
	while (dirs.length > 0)
		fs.rmSync(dirs.pop() as string, { recursive: true, force: true });
});
const scratch = () => {
	const d = fs.realpathSync(mkScratchDir("run-origin-"));
	dirs.push(d);
	return d;
};

const repo = defineTemplate(committedRepoTemplate);
const PROJECT = "-home-u-repo";
const SESSION = "0c1d-session";
const TASK_FILE = `/tmp/claude-1000/${PROJECT}/${SESSION}/tasks/b1ah8qhq3.output`;

const links =
	(by: Record<string, string>) =>
	(file: string): string => {
		const target = by[file];
		if (target === undefined) throw new Error("ENOENT");
		return target;
	};

const configWith = (main: string[], subagents: string[][] = []) => {
	const config = scratch();
	const dir = path.join(config, "projects", PROJECT);
	fs.mkdirSync(path.join(dir, SESSION, "subagents"), { recursive: true });
	fs.writeFileSync(path.join(dir, `${SESSION}.jsonl`), main.join("\n"));
	for (const [i, lines] of subagents.entries())
		fs.writeFileSync(
			path.join(dir, SESSION, "subagents", `agent-${i}.jsonl`),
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

const launchEnv = (
	ports: Parameters<typeof originEnv>[0] = {},
): NodeJS.ProcessEnv =>
	originEnv({
		cwd: scratch(),
		readLink: links({ "/proc/7/fd/1": TASK_FILE }),
		pids: () => [7, 1],
		now: () => 0,
		...ports,
	});

describe("the Bash call a test run was launched from (#7979)", () => {
	it("reads the task off the stdout the Bash tool gave the run", () => {
		expect(originFields(launchEnv(), configWith(["{}"])).bashTask).toBe(
			"b1ah8qhq3",
		);
	});

	it("reads it off the shell above a run piped into another command", () => {
		const env = launchEnv({
			readLink: links({
				"/proc/7/fd/1": "pipe:[123]",
				"/proc/5/fd/1": TASK_FILE,
			}),
			pids: () => [7, 6, 5, 1],
		});
		expect(originFields(env, configWith(["{}"])).bashTask).toBe("b1ah8qhq3");
	});

	it("has none where no process above it writes to a Bash task file", () => {
		const env = launchEnv({
			readLink: links({ "/proc/7/fd/1": "pipe:[1]" }),
		});
		expect(originFields(env, scratch())).toMatchObject({
			bashTask: null,
			bashBackground: null,
		});
	});

	it("walks this process's own chain on the real /proc", () => {
		expect(() => originEnv({ cwd: scratch() })).not.toThrow();
	});
});

describe("whether the run's Bash call went to the background (#7979)", () => {
	it("reads `launched` off a run_in_background call's result", () => {
		expect(
			originFields(launchEnv(), configWith(["{}", LAUNCHED])).bashBackground,
		).toBe("launched");
	});

	it("reads `moved` off a call the harness moved past its timeout", () => {
		expect(
			originFields(launchEnv(), configWith(["{}", MOVED])).bashBackground,
		).toBe("moved");
	});

	it("reads a subagent's call off its own transcript", () => {
		const config = configWith(["{}"], [["{}"], [MOVED]]);
		expect(originFields(launchEnv(), config).bashBackground).toBe("moved");
	});

	it("leaves out a subagent transcript last written before the run launched", () => {
		const config = configWith(["{}"], [[MOVED]]);
		const file = path.join(
			config,
			"projects",
			PROJECT,
			SESSION,
			"subagents",
			"agent-0.jsonl",
		);
		fs.utimesSync(file, new Date(1000), new Date(1000));
		const env = launchEnv({ now: () => 5000 });
		expect(originFields(env, config).bashBackground).toBe(false);
	});

	it("is false for a call whose result names another task id", () => {
		const config = configWith([
			"{}",
			LAUNCHED.replace("b1ah8qhq3", "b1ah8qhq30"),
		]);
		expect(originFields(launchEnv(), config).bashBackground).toBe(false);
	});

	it("is null where the session's transcript will not read", () => {
		expect(originFields(launchEnv(), scratch()).bashBackground).toBeNull();
	});
});

describe("the checkout a test run was launched in (#7979)", () => {
	it("tells the main checkout from a linked worktree", () => {
		const root = repo.instantiate(path.join(scratch(), "repo"));
		const checkout = (cwd: string) =>
			originFields(launchEnv({ cwd }), scratch()).checkout;
		expect(checkout(root)).toBe("main");
		expect(checkout(cutWorktree(root))).toBe("linked");
	});

	it("is null outside a repository", () => {
		const outside = mkDirOutsideRepo("run-origin-");
		dirs.push(outside);
		expect(
			originFields(launchEnv({ cwd: outside }), scratch()).checkout,
		).toBeNull();
	});
});

describe("the origin the wrapper pins for every row it writes (#7979)", () => {
	it("reads a bad field as absent", () => {
		const env = {
			WFC_RUN_ORIGIN: JSON.stringify({
				checkout: "elsewhere",
				task: { project: PROJECT, session: SESSION, id: 3 },
				atMs: 42,
			}),
		};
		expect(originFields(env, scratch())).toEqual({
			checkout: null,
			bashTask: null,
			bashBackground: null,
		});
	});

	it("keeps a good field beside a bad one", () => {
		const env = {
			WFC_RUN_ORIGIN: JSON.stringify({
				checkout: "elsewhere",
				task: { project: PROJECT, session: SESSION, id: "b1ah8qhq3" },
				atMs: 0,
			}),
		};
		expect(originFields(env, configWith(["{}", MOVED]))).toEqual({
			checkout: null,
			bashTask: "b1ah8qhq3",
			bashBackground: "moved",
		});
	});

	it("reads nothing where none was pinned or the pin will not parse", () => {
		const none = { checkout: null, bashTask: null, bashBackground: null };
		expect(originFields({}, scratch())).toEqual(none);
		expect(originFields({ WFC_RUN_ORIGIN: "{" }, scratch())).toEqual(none);
	});
});
