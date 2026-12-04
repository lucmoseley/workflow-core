// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	isEncoded,
	readSkillInventory,
	recordShapes,
	recordUses,
} from "./encoding-use.js";
import { buildBashCall } from "./transcript-testkit.ts";

const AT = { uuid: "u1", timestamp: "2026-08-20T10:00:00.000Z" };

const buildSkillCall = (skill: string) => ({
	type: "assistant",
	...AT,
	message: {
		content: [{ type: "tool_use", id: "t1", name: "Skill", input: { skill } }],
	},
});

const bash = (command: string) => buildBashCall(command, "t1", AT);

const npmRunNames = (command: string) =>
	recordUses(bash(command)).map((u: { name: string }) => u.name);

const shapes = (command: string) =>
	recordShapes(bash(command)).map((s: { shape: string }) => s.shape);

const buildUserText = (text: string) => ({
	type: "user",
	uuid: "u2",
	timestamp: "2026-08-21T10:00:00.000Z",
	message: { content: [{ type: "text", text }] },
});

describe("what counts as an invocation", () => {
	it("counts a Skill tool call, by the skill it names", () => {
		const uses = recordUses(buildSkillCall("concision-pass"));
		expect(uses).toEqual([
			expect.objectContaining({
				kind: "skill",
				name: "concision-pass",
				route: "tool",
				at: "2026-08-20T10:00:00.000Z",
			}),
		]);
	});

	it("counts a plugin's copy under the bare skill name", () => {
		expect(recordUses(buildSkillCall("plugin:tdd"))[0]).toEqual(
			expect.objectContaining({ name: "tdd" }),
		);
	});

	it("counts a typed slash command", () => {
		expect(
			recordUses(buildUserText("<command-name>/implement</command-name>")),
		).toEqual([
			expect.objectContaining({
				kind: "skill",
				name: "implement",
				route: "command",
			}),
		]);
	});

	it("counts an npm run name off a Bash call", () => {
		expect(recordUses(bash("npm run check:guards"))).toEqual([
			expect.objectContaining({
				kind: "npm",
				name: "check:guards",
				route: "bash",
			}),
		]);
	});

	it("counts `npm test` as the `test` script, npm's own alias for it", () => {
		expect(npmRunNames("npm test")).toEqual(["test"]);
		expect(npmRunNames("npm start")).toEqual(["start"]);
	});

	it("reads every run in a chained command", () => {
		expect(
			npmRunNames("npm run typecheck && npm run test -- scripts/x"),
		).toEqual(["typecheck", "test"]);
	});
});

describe("what is a MENTION and must not count", () => {
	it("ignores assistant prose naming a skill", () => {
		expect(
			recordUses({
				type: "assistant",
				uuid: "u3",
				message: {
					content: [
						{
							type: "text",
							text: "Next I will run the diagnosing-bugs skill.",
						},
					],
				},
			}),
		).toEqual([]);
	});

	it("ignores an `npm run` name inside a grep for it", () => {
		expect(npmRunNames("grep -n 'npm run check:sh' CLAUDE.md")).toEqual([]);
	});

	it("ignores an `npm run` name a session merely printed", () => {
		expect(npmRunNames("echo 'npm run test'")).toEqual([]);
		expect(npmRunNames("cat package.json")).toEqual([]);
	});

	it("ignores a tool RESULT carrying the text — stdout is whatever was `cat`ed", () => {
		expect(
			recordUses({
				type: "user",
				uuid: "u4",
				toolUseResult: {
					stdout: "npm run test\n<command-name>/triage</command-name>",
				},
				message: {
					content: [{ type: "tool_result", content: "npm run test" }],
				},
			}),
		).toEqual([]);
	});

	it("ignores another tool's own `run` subcommand", () => {
		expect(npmRunNames("gh run list --limit 5")).toEqual([]);
		expect(npmRunNames("npx vitest run scripts/x.test.ts")).toEqual([]);
	});

	it("ignores `npm ci` and `npm install` — neither runs a script", () => {
		expect(npmRunNames("npm ci")).toEqual([]);
		expect(npmRunNames("npm install vitest")).toEqual([]);
	});
});

describe("normalising a Bash command to a shape", () => {
	it("identifies a script by its path, not its interpreter", () => {
		expect(shapes("node scripts/pick-next.js --json")).toEqual([
			"node scripts/pick-next.js",
		]);
		expect(shapes("./scripts/guard-commit-form.sh")).toEqual([
			"scripts/guard-commit-form.sh",
		]);
	});

	it("identifies a subcommand tool by up to two subcommand words", () => {
		expect(shapes("gh issue view 1299 --json body")).toEqual(["gh issue view"]);
		expect(shapes("git commit -m 'x' -- a b")).toEqual(["git commit"]);
	});

	it("keeps an escaped blank inside the script path (#6679); paired with 'identifies a script by its path, not its interpreter'", () => {
		expect(shapes("node scripts/my\\ tool.js --json")).toEqual([
			"node scripts/my tool.js",
		]);
		expect(npmRunNames("npm run my\\ script")).toEqual(["my script"]);
	});

	it("shapes each command inside a keyword body, a substitution and a function body (#6679); paired with 'identifies a plain utility by its verb alone'", () => {
		expect(shapes("if true; then ls; fi")).toEqual(["true", "ls"]);
		expect(shapes("echo $(git rev-parse HEAD)")).toEqual([
			"git rev-parse",
			"echo",
		]);
		expect(shapes("f() { git status; }; f")).toEqual(["git status", "f"]);
	});

	it("identifies a plain utility by its verb alone", () => {
		expect(shapes("cat docs/doc-map.md")).toEqual(["cat"]);
		expect(shapes("grep -rn foo docs/")).toEqual(["grep"]);
	});

	it("strips env assignments and wrappers before reading the verb", () => {
		expect(shapes("WFC_ALLOW_BRANCH=1 git commit -m x")).toEqual([
			"git commit",
		]);
		expect(shapes("time npm run test")).toEqual(["npm run test"]);
	});

	it("refuses shell grammar as a verb", () => {
		for (const kw of ["for f in a", "done", "if [ -f x ]", "else"])
			expect(shapes(kw)).toEqual([]);
	});

	it("files an inline script under its flag, never its first word of code", () => {
		expect(shapes('python3 -c "import os"')).toEqual(["python3 -c"]);
		expect(shapes("node -e 'console.log(1)'")).toEqual(["node -e"]);
	});

	it("does not read a redirection as an argument", () => {
		expect(shapes("python3 <<'PY'")).toEqual(["python3"]);
	});
});

describe("heredocs and multi-line bodies are data, not commands", () => {
	it("drops a heredoc body", () => {
		const command = ["python3 - <<'PY'", "import os", "print(1)", "PY"].join(
			"\n",
		);
		expect(shapes(command)).toEqual(["python3"]);
	});

	it("joins a line sitting inside an unclosed quote", () => {
		expect(shapes('node -e "\nconsole.log(1)\n"')).toEqual(["node -e"]);
	});

	it("splits a genuine chain into one shape each", () => {
		expect(shapes("cd /x && git status | head -3")).toEqual([
			"cd",
			"git status",
			"head",
		]);
	});

	it("counts one shape once per tool call, however often it is repeated", () => {
		expect(recordShapes(bash("git status; git status"))).toHaveLength(1);
	});
});

describe("which shapes are already encoded", () => {
	const encoded = {
		npm: new Set(["test", "check:sh"]),
		skills: new Set(["tdd"]),
	};

	it("treats a repo script, an npm run and a skill as encoded", () => {
		expect(isEncoded("node scripts/pick-next.js", encoded)).toBe(true);
		expect(isEncoded("npm run check:sh", encoded)).toBe(true);
		expect(isEncoded("npm test", encoded)).toBe(true);
		expect(isEncoded(".husky/pre-commit", encoded)).toBe(true);
		expect(isEncoded("tdd", encoded)).toBe(true);
	});

	it("leaves a hand shape alone", () => {
		for (const shape of ["gh issue view", "git commit", "npx vitest", "cat"])
			expect(isEncoded(shape, encoded)).toBe(false);
	});
});

describe("the skill inventory, read off the directories", () => {
	let tmp: string;
	beforeEach(() => {
		tmp = fs.mkdtempSync(path.join(os.tmpdir(), "skills-"));
		const agents = path.join(tmp, "agents");
		const claude = path.join(tmp, "claude");
		fs.mkdirSync(path.join(agents, "tdd"), { recursive: true });
		fs.mkdirSync(claude, { recursive: true });
		fs.writeFileSync(
			path.join(agents, "tdd", "SKILL.md"),
			"---\nname: tdd\ndisable-model-invocation: true\n---\n",
		);
		fs.symlinkSync(path.join(agents, "tdd"), path.join(claude, "tdd"));
		fs.mkdirSync(path.join(claude, "own"), { recursive: true });
		fs.writeFileSync(
			path.join(claude, "own", "SKILL.md"),
			"---\nname: own\n---\n",
		);
		fs.mkdirSync(path.join(claude, "notaskill"), { recursive: true });
	});
	afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

	it("finds a skill exposed as a symlink, and records both roots", () => {
		const { skills: inv, unreadable } = readSkillInventory([
			path.join(tmp, "claude"),
			path.join(tmp, "agents"),
		]);
		expect(unreadable).toEqual([]);
		expect(inv.map((s: { name: string }) => s.name)).toEqual(["own", "tdd"]);
		const tdd = inv.find((s) => s.name === "tdd");
		if (!tdd) throw new Error("no tdd skill in the inventory");
		expect(tdd.roots).toEqual([
			path.join(tmp, "claude"),
			path.join(tmp, "agents"),
		]);
		expect(tdd.modelInvocable).toBe(false);
		const own = inv.find((s) => s.name === "own");
		if (!own) throw new Error("no own skill in the inventory");
		expect(own.modelInvocable).toBe(true);
	});

	it("names a root it cannot read rather than reporting a repo with no skills", () => {
		const missing = path.join(tmp, "gone");
		const { skills, unreadable } = readSkillInventory([
			path.join(tmp, "claude"),
			missing,
		]);
		expect(unreadable).toEqual([missing]);
		expect(skills.map((s: { name: string }) => s.name)).toEqual(["own", "tdd"]);
	});
});
