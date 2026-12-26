import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, onTestFinished, vi } from "vitest";
import { SPEC } from "../check-rulings-trailer.mts";
import { checkInProcess } from "./check.js";
import { defineTemplate, initGitRepo, scratchPerCase } from "./git-fixture.ts";
import { keptSpawn } from "./kept-spawn.js";
import { makeProcRoot } from "./proc-fake.ts";
import { type Row, writeRegister } from "./rulings-testkit.ts";
import { shellQuote } from "./sh-quote.mts";

const SCRIPTS = path.join(__dirname, "..");
const CHECK = path.join(SCRIPTS, "check-rulings-trailer.mts");

export const SID = "sid-1";
export const READ_ONCE = "To be read once";
export const COMMIT_COMMAND = `git commit -q -m "$MESSAGE" # the hook's caller`;

export const buildCall = (id: string, command = COMMIT_COMMAND) => ({
	type: "assistant",
	message: {
		content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
	},
});
export const buildAnswer = (id: string, toolUseResult: object = {}) => ({
	type: "user",
	message: { content: [{ type: "tool_result", tool_use_id: id }] },
	toolUseResult,
});

export const anchor = (id: string) => `<!-- ${["ruling", id].join(":")} -->`;

const FILLER = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
export const withLine = (at: number, text: string, lines = FILLER) =>
	lines.map((l, i) => (i + 1 === at ? text : l));

export function buildTrailerKit(installHook: (hooks: string) => void) {
	const template = defineTemplate((root) => {
		const hooks = path.join(root, ".hooks");
		fs.mkdirSync(hooks);
		installHook(hooks);
		initGitRepo(root, hooks);
		fs.writeFileSync(path.join(root, ".git", "info", "exclude"), ".hooks/\n");
		fs.writeFileSync(path.join(root, ".gitignore"), ".claude/tmp/\n");
		fs.writeFileSync(path.join(root, "g.md"), `${FILLER.join("\n")}\n`);
	});
	const scratch = scratchPerCase("rulings-trailer-");
	const dir = () => path.join(scratch(), "repo");
	const configDir = () => path.join(scratch(), "claude-config");

	const buildEnv = (): NodeJS.ProcessEnv => ({
		...process.env,
		WFC_PLUGIN_ROOT: path.join(SCRIPTS, ".."),
	});
	const git = (args: string[]) => {
		const r = spawnSync("git", args, {
			cwd: dir(),
			encoding: "utf8",
			env: buildEnv(),
		});
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};
	const head = () => git(["rev-parse", "-q", "--verify", "HEAD"]).out.trim();

	function writeTranscript(agent: string | null, rows: readonly object[]) {
		const projects = path.join(configDir(), "projects", "p");
		const file =
			agent === null
				? path.join(projects, `${SID}.jsonl`)
				: path.join(projects, SID, "subagents", `agent-${agent}.jsonl`);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(
			file,
			rows.map((r) => `${JSON.stringify({ ...r, cwd: dir() })}\n`).join(""),
		);
	}

	const write = (file: string, lines: readonly string[]) => {
		const at = path.join(dir(), file);
		fs.mkdirSync(path.dirname(at), { recursive: true });
		fs.writeFileSync(at, `${lines.join("\n")}\n`);
	};

	const start = (rows: Row[]) => {
		git(["add", "-A"]);
		git(["commit", "-q", "--no-verify", "-m", "Start"]);
		writeRegister(dir(), rows);
	};

	const launchLine = (command: string) =>
		`true && eval ${shellQuote(command)} && pwd -P >| /dev/null`;

	function commitFromShell(message: string, command = COMMIT_COMMAND) {
		const r = keptSpawn("boundary").spawnSync(
			"bash",
			["-c", launchLine(command)],
			{
				cwd: dir(),
				encoding: "utf8",
				env: { ...buildEnv(), MESSAGE: message },
			},
		);
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	}

	function fakeShellRunning(command: string) {
		const fake = makeProcRoot();
		onTestFinished(fake.remove);
		fake.proc(process.pid, { ppid: process.ppid });
		fake.proc(process.ppid, { argv: ["bash", "-c", launchLine(command)] });
		vi.stubEnv("WFC_PROC", fake.root);
	}

	async function land(message = "Edit") {
		git(["add", "-A"]);
		const file = path.join(scratch(), "message");
		fs.writeFileSync(file, `${message}\n`);
		const was = process.cwd();
		process.chdir(dir());
		try {
			const r = await checkInProcess(SPEC, [file], { script: CHECK });
			const out = `${r.stdout}${r.stderr}`;
			if (r.exit !== 0) return { status: r.exit, out };
			const made = git(["commit", "-q", "--no-verify", "-m", message]);
			return { status: made.status, out: `${out}${made.out}` };
		} finally {
			process.chdir(was);
		}
	}

	beforeEach(() => {
		template.instantiate(dir());
		vi.stubEnv("HOME", scratch());
		vi.stubEnv("CLAUDE_CONFIG_DIR", configDir());
		vi.stubEnv("CLAUDE_PROJECT_DIR", dir());
		vi.stubEnv("CLAUDE_CODE_SESSION_ID", SID);
		writeTranscript(null, [buildCall("main-1")]);
	});

	return {
		buildEnv,
		checkLog: () => path.join(scratch(), ".claude", "ruling-checks.jsonl"),
		commitFromShell,
		dir,
		fakeShellRunning,
		git,
		head,
		land,
		start,
		write,
		writeTranscript,
	};
}
