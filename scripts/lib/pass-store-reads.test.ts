// @vitest-environment node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { listingId } from "./listing-id.js";
import { heldAtSha } from "./pass-store.js";
import {
	A,
	B,
	cachedOf,
	git,
	removeScratchDirsAfterEach,
	repo,
	run,
	VALUES,
	write,
} from "./pass-store-repo-testkit.ts";
import {
	type Audit,
	NO_READS,
	type Reads,
	watched,
} from "./pass-store-testkit.ts";

removeScratchDirsAfterEach();

describe("the reads the audit saw", () => {
	const Skills = ".claude/skills";
	const buildAudited = (reads: Partial<Reads>): Audit => ({
		reads: { ...NO_READS, ...reads },
	});
	const listedSkills = (dir: string) =>
		buildAudited({
			lists: {
				[Skills]: listingId(fs.readdirSync(path.join(dir, Skills))),
			},
		});
	function withSkill(dir: string) {
		fs.mkdirSync(path.join(dir, Skills, "one"), { recursive: true });
		write(dir, `${Skills}/one/SKILL.md`, "---\nname: one\n---\n");
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "skill");
	}

	it("records no row for a file the run did not audit, or whose audit is in doubt", () => {
		const dir = repo();
		expect(run(dir, [A, B], { audits: null })).toBe(0);
		expect(
			run(dir, [A, B], {
				audits: { [A]: { doubt: "a git call read this repository" } },
			}),
		).toBe(1);
		expect(cachedOf(dir, [A, B])).toEqual([B]);
	});

	it("voids the pass when a file the test read through a helper's default root changes", () => {
		const dir = repo();
		fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
		write(dir, ".claude/settings.json", '{"hooks":{}}\n');
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "settings");
		run(dir, [A], {
			audits: { [A]: buildAudited({ files: [".claude/settings.json"] }) },
		});
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, ".claude/settings.json", '{"hooks":{"Stop":[]}}\n');
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("voids the pass when a skill directory is added to a listing the test made", () => {
		const dir = repo();
		withSkill(dir);
		run(dir, [A], { audits: { [A]: listedSkills(dir) } });
		expect(cachedOf(dir, [A])).toEqual([A]);
		fs.mkdirSync(path.join(dir, Skills, "two"));
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("records no row where a listing held a name git does not track", () => {
		const dir = repo();
		withSkill(dir);
		fs.mkdirSync(path.join(dir, Skills, "draft"));
		expect(run(dir, [A, B], { audits: { [A]: listedSkills(dir) } })).toBe(1);
		expect(cachedOf(dir, [A, B])).toEqual([B]);
	});

	it("voids the pass when a path the test found absent appears, or a directory it found goes", () => {
		const dir = repo();
		withSkill(dir);
		run(dir, [A, B], {
			audits: {
				[A]: buildAudited({ absent: ["docs/agents/rules/review-x.txt"] }),
				[B]: buildAudited({ dirs: [Skills] }),
			},
		});
		expect(cachedOf(dir, [A, B])).toEqual([A, B]);
		fs.mkdirSync(path.join(dir, "docs/agents/rules"), { recursive: true });
		write(dir, "docs/agents/rules/review-x.txt", "x\n");
		fs.rmSync(path.join(dir, Skills), { recursive: true });
		expect(cachedOf(dir, [A, B])).toEqual([]);
	});

	it("records no row for a tree walked whole that holds a name git does not track", () => {
		const dir = repo();
		withSkill(dir);
		run(dir, [B]);
		expect(
			run(dir, [A], { audits: { [A]: buildAudited({ trees: [".claude"] }) } }),
		).toBe(0);
	});

	it("records no row for a tree walked whole where a tracked file under it went while the run ran (#4993)", () => {
		const dir = repo();
		withSkill(dir);
		fs.mkdirSync(path.join(dir, Skills, "two"));
		write(dir, `${Skills}/two/SKILL.md`, "---\nname: two\n---\n");
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "two");
		const gone = `${Skills}/one/SKILL.md`;
		expect(
			run(dir, [A, B], {
				during: () => git(dir, "rm", "-q", gone),
				audits: { [A]: buildAudited({ trees: [".claude/skills"] }) },
			}),
		).toBe(1);
		expect(cachedOf(dir, [A, B])).toEqual([B]);
	});

	it("records no pass row for a tree walked while a file under it was removed, then restored", () => {
		const dir = repo();
		withSkill(dir);
		const skill = path.join(dir, Skills, "one/SKILL.md");
		const text = fs.readFileSync(skill);
		const during = () => {
			fs.rmSync(skill);
			fs.writeFileSync(skill, text);
		};
		expect(
			run(dir, [A, B], {
				during,
				audits: { [A]: buildAudited({ trees: [Skills] }) },
			}),
		).toBe(1);
		expect(cachedOf(dir, [A, B])).toEqual([B]);
	});

	it("records no row where the tree moved after the run's end snapshot (#4993)", () => {
		const dir = repo();
		const steadiness = watched(dir);
		write(dir, "lib.js", "lib.js v1\n");
		expect(run(dir, [A], { steadiness })).toBe(0);
		expect(run(dir, [A])).toBe(1);
	});

	it("voids an older pass with a red recorded after the tree moved past the run's end snapshot, once the move is undone (#4790)", () => {
		const dir = repo();
		run(dir, [A]);
		expect(cachedOf(dir, [A])).toEqual([A]);
		const ran = fs.readFileSync(path.join(dir, "lib.js"), "utf8");
		const steadiness = watched(dir);
		write(dir, "lib.js", "lib.js edited after the end snapshot\n");
		expect(run(dir, [A], { failing: [A], steadiness })).toBe(1);
		write(dir, "lib.js", ran);
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("rests a tree walked whole on every file and listing under it", () => {
		const dir = repo();
		withSkill(dir);
		run(dir, [A], {
			audits: { [A]: buildAudited({ trees: [".claude/skills"] }) },
		});
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, `${Skills}/one/SKILL.md`, "---\nname: renamed\n---\n");
		expect(cachedOf(dir, [A])).toEqual([]);
		git(dir, "checkout", "--", ".");
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, `${Skills}/one/extra.md`, "x\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("keys what a script a child ran loads", () => {
		const dir = repo();
		write(
			dir,
			"scripts/run.sh",
			`source "$(dirname "\${BASH_SOURCE[0]}")/lib.sh"\n`,
		);
		write(dir, "scripts/lib.sh", "x=1\n");
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "sh");
		run(dir, [A], {
			audits: { [A]: buildAudited({ scripts: ["scripts/run.sh"] }) },
		});
		expect(cachedOf(dir, [A])).toEqual([A]);
		write(dir, "scripts/lib.sh", "x=2\n");
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("holds a listing at a commit only where that commit's tree lists the same names", () => {
		const dir = repo();
		withSkill(dir);
		const before = git(dir, "rev-parse", "HEAD");
		run(dir, [A], { audits: { [A]: listedSkills(dir) } });
		fs.mkdirSync(path.join(dir, Skills, "two"));
		write(dir, `${Skills}/two/SKILL.md`, "x\n");
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "two");
		const heldAt = (sha: string) => [
			...heldAtSha([A], {
				storeRoot: dir,
				sha,
				before: "9999",
				git: (args: string[]) =>
					execFileSync("git", args, {
						cwd: dir,
						encoding: "utf8",
						stdio: ["ignore", "pipe", "ignore"],
					}),
				values: VALUES,
			}).keys(),
		];
		expect(heldAt(before)).toEqual([A]);
		expect(heldAt(git(dir, "rev-parse", "HEAD"))).toEqual([]);
	});
});

describe("a script the manifest says a file spawns", () => {
	function spawning(script: string, deps: string[], load: string) {
		const dir = repo({ [script]: [A] });
		write(dir, script, load);
		for (const dep of deps) {
			fs.mkdirSync(path.dirname(path.join(dir, dep)), { recursive: true });
			write(dir, dep, `${dep} v0\n`);
		}
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", "spawned");
		return dir;
	}

	it.each([
		[
			"a module the spawned script requires",
			"scripts/tool.js",
			["scripts/dep.js"],
			'require("./dep.js");\n',
		],
		[
			"a module the spawned Python script imports",
			"scripts/tool.py",
			["scripts/helper.py"],
			"import helper\n",
		],
		[
			"the submodule a dotted Python import names (#4864)",
			"scripts/tool.py",
			["scripts/pkg/__init__.py", "scripts/pkg/sub.py"],
			"import pkg.sub\n",
		],
		[
			"a module the spawned Python script finds through a literal sys.path.insert (#4864)",
			"scripts/tool.py",
			["scripts/lib/helper.py"],
			[
				"import os, sys",
				"HERE = os.path.dirname(os.path.abspath(__file__))",
				'sys.path.insert(0, os.path.join(HERE, "lib"))',
				"import helper  # noqa: E402",
			].join("\n"),
		],
		[
			"the module a spawned shell script's inline node program loads off its argument, as park-blocked.sh's (#4790)",
			"scripts/park.sh",
			["scripts/lib/issue-hold.js"],
			[
				`SELF_DIR="\${BASH_SOURCE[0]%/*}"`,
				`[[ "$SELF_DIR" == "\${BASH_SOURCE[0]}" ]] && SELF_DIR=.`,
				'SELF_DIR="$(cd "$SELF_DIR" && pwd)"',
				"printf '%s' \"$body\" | node -e '",
				"  const { readOwnHold } = require(process.argv[1]);",
				'\' "$SELF_DIR/lib/issue-hold.js" "$issue"',
			].join("\n"),
		],
	])("voids the pass when %s changes", (_what, script, deps, load) => {
		const dir = spawning(script, deps, load);
		expect(run(dir, [A])).toBe(1);
		expect(cachedOf(dir, [A])).toEqual([A]);
		const dep = deps.at(-1) as string;
		write(dir, dep, `${dep} v1\n`);
		expect(cachedOf(dir, [A])).toEqual([]);
	});

	it("records no row where the spawned Python script imports a module it cannot place (#4790)", () => {
		const dir = spawning(
			"scripts/tool.py",
			["scripts/placed.py"],
			"import placed\n",
		);
		expect(run(dir, [A])).toBe(1);
		fs.rmSync(path.join(dir, "scripts/placed.py"));
		expect(run(dir, [A])).toBe(0);
	});

	it("voids a pass resting on a Python file when python3's version changes", () => {
		const dir = spawning(
			"scripts/tool.py",
			["scripts/helper.py"],
			"import helper\n",
		);
		const values = { ...VALUES, python: "3.12.0.final.0" };
		expect(run(dir, [A], { values })).toBe(1);
		expect(cachedOf(dir, [A], { values })).toEqual([A]);
		expect(
			cachedOf(dir, [A], { values: { ...VALUES, python: "3.13.0.final.0" } }),
		).toEqual([]);
	});
});

describe("a spawn of an interpreter handed inline code", () => {
	it("records no row for a file whose reach spawns one", () => {
		const dir = repo();
		expect(run(dir, [A])).toBe(1);
		write(dir, "lib.js", 'spawnSync("python3", ["-c", CODE, LIB]);\n');
		expect(run(dir, [A])).toBe(0);
	});

	it("voids a pass whose reach runs inline Python when python3's version changes", () => {
		const dir = repo();
		write(
			dir,
			"lib.js",
			'spawnSync("python3", ["-c", "import sys; print(sys.argv[1])", x]);\n',
		);
		git(dir, "commit", "-qam", "inline python");
		const values = { ...VALUES, python: "3.12.0.final.0" };
		expect(run(dir, [A], { values })).toBe(1);
		expect(cachedOf(dir, [A], { values })).toEqual([A]);
		expect(
			cachedOf(dir, [A], { values: { ...VALUES, python: "3.13.0.final.0" } }),
		).toEqual([]);
	});
});
