// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
	buildSpawnOptions,
	buildToolUse,
	crafts,
	declared,
	dir,
	home,
	hook,
	install,
	list,
	machineHook,
	NO_LIST,
	note,
	RANKING,
	repo,
	run,
	SCRIPT,
	stop,
	stopLimbFixture,
	tmp,
	wrote,
} from "./lib/practice-guard-testkit.ts";
import { spawnGuard } from "./lib/pretool-guard-testkit.ts";

describe("the craft list on a session's first docs/practice/ touch", () => {
	it.each([
		["Read", () => ({ file_path: note("llm-agent-design") })],
		[
			"Glob",
			() => ({ pattern: "*.md", path: path.join(repo, "docs/practice") }),
		],
		[
			"Glob",
			() => ({ pattern: "practice/*.md", path: path.join(repo, "docs") }),
		],
		["Glob", () => ({ pattern: "docs/practice/*.md" })],
		["Bash", () => ({ command: "ls docs/practice" })],
	])("%s hands the craft names over once, then nothing", (tool, input) => {
		const first = run(tool, input());
		expect(first.permissionDecision).toBeUndefined();
		expect(first.additionalContext).toContain(crafts);
		expect(first.additionalContext).not.toContain(list);
		expect(first.additionalContext).not.toContain(RANKING);
		expect(run("Read", { file_path: note("llm-agent-design") })).toBeNull();
	});

	it("hands the source ranking to the first note write alone (#8197)", () => {
		const write = { file_path: note("llm-agent-design"), content: "x" };
		const first = run("Write", write);
		expect(first.additionalContext).toContain(crafts);
		expect(first.additionalContext).toContain(RANKING);
		expect(run("Write", write)).toBeNull();
	});

	it.each([
		["Write", { content: "x" }],
		["Edit", { old_string: "a", new_string: "b" }],
	])(
		"hands the ranking to a %s after a read has taken the names",
		(tool, rest) => {
			run("Read", { file_path: note("llm-agent-design") });
			const edit = { file_path: note("llm-agent-design"), ...rest };
			const out = run(tool, edit);
			expect(out.additionalContext).toContain(RANKING);
			expect(out.additionalContext).not.toContain(crafts);
			expect(run(tool, edit)).toBeNull();
		},
	);

	it.each([
		["session", { session: "s2" }],
		["subagent", { agent: "a1" }],
	])("hands it to each %s apart", (_, other) => {
		const input = { file_path: note("llm-agent-design") };
		expect(run("Read", input).additionalContext).toContain(crafts);
		expect(run("Read", input, other).additionalContext).toContain(crafts);
		expect(run("Read", input, other)).toBeNull();
	});
});

describe("a latch that cannot be made", () => {
	it("hands the list over on every touch, saying so on stderr (#2601)", () => {
		fs.mkdirSync(path.join(tmp, `practice-guard-${os.userInfo().uid}`), {
			mode: 0o500,
		});
		const stderr =
			/^practice-guard: cannot create the latch .*, so nothing latches\n$/;
		const input = { file_path: note("llm-agent-design") };
		for (let i = 0; i < 2; i++) {
			expect(run("Read", input, { stderr }).additionalContext).toContain(
				crafts,
			);
		}
	});
});

describe("a note under a slug off the list", () => {
	it.each([
		["bash-hooks", '"bash-hooks" is not a craft'],
		["llm-agent-design/sub", '"llm-agent-design/sub" is not a craft'],
	])(
		"%s is refused with the list printed, on a first touch and a later one",
		(slug, says) => {
			const write = { file_path: note(slug), content: "x" };
			for (let i = 0; i < 2; i++) {
				const out = run("Write", write);
				expect(out.permissionDecision).toBe("deny");
				expect(out.permissionDecisionReason).toContain(says);
				expect(out.permissionDecisionReason).toContain(list);
				expect(out.permissionDecisionReason).toContain(RANKING);
			}
			expect(run("Read", { file_path: note("llm-agent-design") })).toBeNull();
		},
	);

	it("passes on a slug on the list", () => {
		const out = run("Write", {
			file_path: note("shell-scripting-and-hooks"),
			content: "x",
		});
		expect(out.permissionDecision).toBeUndefined();
	});

	it.each([
		["outside any work tree", () => path.join(dir, "loose")],
		["below a work tree's root", () => path.join(repo, "pkg")],
	])("is no note %s", (_, root) => {
		const filePath = path.join(root(), "docs", "practice", "bash-hooks.md");
		const out = run("Write", { file_path: filePath, content: "x" });
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toContain(crafts);
	});
});

describe("silence", () => {
	it.each([
		["Read", { file_path: "/r/docs/practices.md" }],
		["Read", { file_path: "/r/mydocs/practice/a.md" }],
		["Glob", { pattern: "docs/practice-notes/*.md" }],
		["Bash", { command: "git log --oneline -3" }],
		[
			"Write",
			{ file_path: "/r/docs/doc-map.md", content: "docs/practice/x.md" },
		],
		["Edit", { file_path: "/r/docs/practices.md" }],
	])("%s touching nothing under docs/practice/ says nothing", (tool, input) => {
		expect(run(tool, input)).toBeNull();
	});

	it("a machine copy refuses nothing where no craft list is installed, and says why on stderr", () => {
		const bare = path.join(dir, "bare-home");
		const script = install(
			path.join(bare, ".claude", "hooks", "practice-guard.sh"),
		);
		const write = { file_path: note("bash-hooks"), content: "x" };
		expect(
			run("Write", write, { homeDir: bare, stderr: NO_LIST, script }),
		).toBeNull();
	});
});

describe("a payload the guard cannot judge", () => {
	const spawn = (stdin: string, env: Record<string, string> = {}) =>
		spawnGuard(hook, null, { ...buildSpawnOptions(home, env), stdin });

	it("passes where no lib/config-dir.sh sits beside the guard, naming it on stderr (#7387)", () => {
		const lone = path.join(dir, "lone", "practice-guard.sh");
		fs.mkdirSync(path.dirname(lone), { recursive: true });
		fs.copyFileSync(SCRIPT, lone);
		const r = spawnGuard(lone, null, {
			...buildSpawnOptions(home, {}),
			stdin: JSON.stringify({
				tool_name: "Read",
				tool_input: { file_path: note("bash-hooks") },
			}),
		});
		expect([r.status, r.stdout, r.stderr]).toEqual([
			0,
			"",
			"practice-guard: no lib/config-dir.sh beside it, so nothing is judged\n",
		]);
	});

	it.each([
		["a JSON array", '["docs/practice"]'],
		["text that is not JSON", "not json docs/practice"],
	])("passes %s, naming it on stderr (#5391)", (_, stdin) => {
		const r = spawn(stdin);
		expect([r.status, r.stdout, r.stderr]).toEqual([
			0,
			"",
			"practice-guard: the hook payload is not a JSON object, so nothing is judged\n",
		]);
	});

	it("passes where jq is not installed, naming that on stderr (#5391)", () => {
		const bin = fs.mkdtempSync(path.join(dir, "bin-"));
		for (const tool of ["bash", "cat", "dirname"]) {
			const at = execFileSync("bash", ["-c", `command -v ${tool}`], {
				encoding: "utf8",
			}).trim();
			fs.symlinkSync(at, path.join(bin, tool));
		}
		const r = spawn(
			JSON.stringify({
				tool_name: "Read",
				tool_input: { file_path: note("x") },
			}),
			{ PATH: bin },
		);
		expect([r.status, r.stdout, r.stderr]).toEqual([
			0,
			"",
			"practice-guard: jq is not installed, so nothing is judged\n",
		]);
	});
});

describe("the craft list each copy reads (#5344)", () => {
	it("the plugin's copy hands over the list beside its plugin root, not the machine list", () => {
		const out = run("Read", { file_path: note("llm-agent-design") });
		expect(out.additionalContext).toContain(
			path.join(dir, "plugin", "docs", "practice-crafts.md"),
		);
		expect(out.additionalContext).toContain(crafts);
		expect(out.additionalContext).not.toContain("machine-only-craft");
		expect(out.additionalContext).toContain("else the plugin's copy");
	});

	it("the machine copy, with no plugin root, hands over ~/.claude/practice-crafts.md", () => {
		const out = run(
			"Read",
			{ file_path: note("llm-agent-design") },
			{ script: machineHook },
		);
		expect(out.additionalContext).toContain("The crafts: machine-only-craft.");
		expect(out.additionalContext).not.toContain("shell-scripting-and-hooks:");
		expect(out.additionalContext).not.toContain("plugin's copy");
	});

	it("the two copies latch once between them", () => {
		const input = { file_path: note("llm-agent-design") };
		expect(run("Read", input).additionalContext).toContain(crafts);
		expect(run("Read", input, { script: machineHook })).toBeNull();
	});
});

describe("the Stop limb", () => {
	const { code } = stopLimbFixture();

	describe("is silent where the session wrote nothing tracked", () => {
		it.each([
			["no write at all", () => []],
			["a write git ignores", () => [wrote(path.join(repo, "scratch", "a"))]],
			[
				"a write outside any work tree",
				() => [wrote(path.join(dir, "loose", "a.md"))],
			],
			["a read", () => [buildToolUse("Read", { file_path: code() })]],
		])("%s", (_, blocks) => {
			expect(stop(blocks())).toBeNull();
		});

		it("a write in the job directory, even inside a work tree", () => {
			const job = path.join(repo, "job");
			expect(
				stop([wrote(path.join(job, "tmp", "a.md"))], {
					env: { CLAUDE_JOB_DIR: job },
				}),
			).toBeNull();
		});
	});
});

describe("a craft on the work tree's own list, not yet the plugin's (#6313)", () => {
	const craft = "brand-new-craft";
	let own: string;
	const ownNote = (slug: string) =>
		path.join(own, "docs", "practice", `${slug}.md`);
	const refusal = (slug: string) =>
		`"${slug}" is not a craft on the list in ${path.join(dir, "plugin", "docs", "practice-crafts.md")}`;

	beforeAll(() => {
		own = path.join(dir, "own");
		execFileSync("git", ["init", "-q", own]);
		fs.mkdirSync(path.join(own, "docs", "practice"), { recursive: true });
		fs.writeFileSync(
			path.join(own, "docs", "practice-crafts.md"),
			`${list}\n- ${craft}: a craft this branch adds.\n`,
		);
	});

	it("passes a Write of its note", () => {
		const out = run("Write", { file_path: ownNote(craft), content: "x" });
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toContain(crafts);
	});

	it("still refuses a slug on neither list, its text the same as where the work tree has no list", () => {
		const inOwn = run("Write", {
			file_path: ownNote("absent-craft"),
			content: "x",
		});
		const inRepo = run(
			"Write",
			{ file_path: note("absent-craft"), content: "x" },
			{ session: "s2" },
		);
		expect(inOwn.permissionDecision).toBe("deny");
		expect(inOwn.permissionDecisionReason).toContain(refusal("absent-craft"));
		expect(inOwn.permissionDecisionReason).toBe(
			inRepo.permissionDecisionReason,
		);
	});

	it("refuses the slug in a work tree without that list", () => {
		const out = run("Write", { file_path: note(craft), content: "x" });
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(refusal(craft));
	});

	it.each([
		[
			"ran — its note, written this session",
			() => [
				wrote(ownNote(craft)),
				declared(`ran — docs/practice/${craft}.md`),
			],
			undefined,
		],
		[
			"none-fits — it as the nearest craft, the cwd's work tree holding the list",
			() => [
				wrote(path.join(repo, "src", "a.js")),
				declared(`none-fits — nearest ${craft}`),
			],
			() => own,
		],
	])("passes a Stop declaring %s", (_, blocks, cwd) => {
		expect(stop(blocks(), cwd ? { cwd: cwd() } : {})).toBeNull();
	});

	it("refuses a Stop naming it where no work tree in play holds it", () => {
		expect(
			stop([
				wrote(path.join(repo, "src", "a.js")),
				declared(`none-fits — nearest ${craft}`),
			]),
		).toContain(`none-fits names "${craft}", which is not a craft on the list`);
	});
});
