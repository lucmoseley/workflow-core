// @vitest-environment node

import { describe, expect, it } from "vitest";
import { asWritten, parseCommand, walkCommands } from "./shell-parse.js";
import {
	buildPorts,
	gitLoops,
	shown,
	walkedRuns,
	walkMap,
	walkWritten,
} from "./shell-parse-testkit.ts";
import { literal } from "./shell-words.js";

describe("walkCommands", () => {
	it("names each command's enclosing for loops, outermost first (#6360)", () => {
		expect(
			walkMap("for o in a b; do for r in c; do x; done; y; done; z", (c) => [
				c.words[0],
				c.loops(),
			]),
		).toEqual([
			[
				"x",
				[
					{ name: "o", list: ["a", "b"] },
					{ name: "r", list: ["c"] },
				],
			],
			["y", [{ name: "o", list: ["a", "b"] }]],
			["z", []],
		]);
	});

	it.each([
		"for i in a b; do git push $i; done &",
		"for i in a b; { git push $i; } &",
		"for i in a b\n{ git push $i; }",
		"for i in a b; { { git push $i; }; }",
	])(
		"finds the loop around a command in a brace-group body: %s (#6466)",
		(command) => {
			expect(gitLoops(command)).toEqual([
				["git", [{ name: "i", list: ["a", "b"] }]],
			]);
		},
	);

	it("finds a brace-body loop past a substitution in its word list as its do-done form does (#6466)", () => {
		for (const header of [
			"for i in $(echo x) a b",
			"for i in a $(echo b) c",
			"for i in a `echo b` c",
			"for i in $(case x in a) echo b;; esac) c",
		]) {
			const doDone = gitLoops(`${header}; do git push $i; done`);
			expect(
				doDone.map(([, loops]) => loops.map((l) => l.name)),
				header,
			).toEqual([["i"]]);
			expect(gitLoops(`${header}; { git push $i; }`), header).toEqual(doDone);
		}
	});

	it.each([
		["for i in a $(echo b) c; do git push $i; done", "$(echo b)"],
		["for i in a `echo b` c; do git push $i; done", "`echo b`"],
	])(
		"reads a loop's whole word list past a substitution in its header: %s (#6381)",
		(command, held) => {
			const parsed = parseCommand(command, {});
			const loops: { name: string; list: string[] }[][] = [];
			walkCommands(
				parsed,
				(c) => {
					if (c.words[0] === "git") loops.push(c.loops());
				},
				buildPorts(),
			);
			expect(
				loops.map((around) =>
					around.map(({ name, list }) => ({
						name,
						list: list.map((w) => asWritten(w, parsed.spans)),
					})),
				),
			).toEqual([[{ name: "i", list: ["a", held, "c"] }]]);
		},
	);

	it.each([
		["for i in a <(echo b) c; do git push $i; done", ["a", "<(echo b)", "c"]],
		["for i in <(echo b); { git push $i; }", ["<(echo b)"]],
	])(
		"reads a loop's whole word list past a process substitution in its header: %s (#6509)",
		(command, list) => {
			const parsed = parseCommand(command, {});
			const lists = gitLoops(command).flatMap(([, around]) =>
				around.map((loop) => loop.list),
			);
			expect(
				lists.map((found) => found.map((w) => asWritten(w, parsed.spans))),
			).toEqual([list]);
			expect(lists[0]?.map((w) => literal(w, parsed.spans).known)).toEqual(
				list.map((w) => !w.startsWith("<(")),
			);
		},
	);

	it.each([
		"for i in a b; do :; done\n{ git push; }",
		"for x do\n{ :; }\ndone; { git push; }",
	])(
		"reads a brace group after a loop's own body as no loop: %s (#6466)",
		(command) => {
			expect(gitLoops(command)).toEqual([["git", []]]);
		},
	);

	it.each([
		["for i in a b; do f@() done; git push $i; done &", ["a", "b"]],
		["for i in a; do f@() { :; }; git push; done", ["a"]],
	])(
		"finds the loop around a command past a NAME@() group under either extglob reading: %s (#6424)",
		(command, list) => {
			expect(gitLoops(command)).toEqual([["git", [{ name: "i", list }]]]);
		},
	);

	it.each([
		"coproc NAME { git push; }",
		"coproc NAME while git push; do :; done",
		"coproc NAME if git push; then :; fi",
		"coproc NAME until git push; do :; done",
	])(
		"reads a named coprocess's body, not its name, as the command: %s (#6341)",
		(command) => {
			expect(walkedRuns(command)[0]).toBe("git push");
		},
	);

	it.each([
		"coproc NAME for i in a; do git push; done",
		"coproc NAME select i in a; do git push; done",
		"coproc NAME case a in a) git push ;; esac",
		"coproc NAME [[ -n a ]]",
	])(
		"never reads a named coprocess's name as a command: %s (#6341)",
		(command) => {
			expect(walkMap(command, (c) => c.words[0])).not.toContain("NAME");
		},
	);

	it.each(["coproc N (git push)", "coproc N(git push)"])(
		"reads a named coprocess's subshell body, not its name, as the command: %s (#6343)",
		(command) => {
			expect(walkedRuns(command)).toEqual(["git push"]);
		},
	);

	const words = (command: string) => walkMap(command, (c) => c.words);

	it("reads a named coprocess's arithmetic body as a bare `((…))` is read (#6343)", () => {
		expect(words("coproc N ((1))")).toEqual(words("((1))"));
	});

	it("reads `((…))` right after an opening backtick as arithmetic (#6351)", () => {
		expect(words("echo `((1))`")).toEqual(words("echo ` ((1))`"));
		expect(walkWritten("echo `a`((1))")).toEqual(["a", "echo `a`", "1"]);
	});

	it.each([
		["echo A `#x` B; rm f", ["echo A `#x` B", "rm f"]],
		["echo `echo a #x` B; rm f", ["echo a", "echo `echo a #x` B", "rm f"]],
		["echo `#x\nrm b`; rm f", ["rm b", "echo `#x\nrm b`", "rm f"]],
		["echo `echo a``#x`; rm f", ["echo a", "echo `echo a``#x`", "rm f"]],
		["echo `echo a`#x; rm f", ["echo a", "echo `echo a`#x", "rm f"]],
		["echo \\`#x; rm f", ["echo \\`#x", "rm f"]],
		["echo #`x`; rm f", ["echo"]],
		[
			"echo `echo \\`#x\\`; rm g`; rm f",
			["echo $()", "rm g", "echo `echo \\`#x\\`; rm g`", "rm f"],
		],
		[
			"echo `echo \\`#x\\` b`; rm f",
			["echo $() b", "echo `echo \\`#x\\` b`", "rm f"],
		],
		[
			"echo `echo \\`echo c #x\\`; rm g`; rm f",
			[
				"echo c",
				"echo $()",
				"rm g",
				"echo `echo \\`echo c #x\\`; rm g`",
				"rm f",
			],
		],
	])(
		"reads a `#` in backticks as bash does, a comment only to the closing backtick: %s (#6351)",
		(command, commands) => {
			expect(walkWritten(command)).toEqual(commands);
		},
	);

	it.each([
		[
			"echo `echo a #x \\` b`; rm f",
			["echo a", "echo `echo a #x \\` b`", "rm f"],
		],
	])(
		"keeps an escaped backtick inside a backticked comment, as bash's backslash pass does: %s (#6351, #6762)",
		(command, commands) => {
			expect(walkWritten(command)).toEqual(commands);
		},
	);

	it.each([
		["echo `#x \\\nrm b`; rm f", ["echo `#x \\\nrm b`", "rm f"]],
		["echo `#x \\\\\nrm b`; rm f", ["rm b", "echo `#x \\\\\nrm b`", "rm f"]],
	])(
		"continues a backticked comment past a backslash-newline only where bash does: %s (#6662)",
		(command, commands) => {
			expect(walkWritten(command)).toEqual(commands);
		},
	);

	it.each([
		["coproc N((1))", "coproc N ((1))"],
		["echo `coproc N((1))`", "echo `coproc N ((1))`"],
		['coproc "N"((1))', 'coproc "N" ((1))'],
		["coproc `f`((1))", "coproc `f` ((1))"],
		["coproc N\\ M((1))", "coproc N\\ M ((1))"],
	])(
		"reads a named coprocess's arithmetic body hard against its name as one spaced from it: %s (#6344)",
		(tight, spaced) => {
			expect(words(tight)).toEqual(words(spaced));
		},
	);

	it("reads a `((` hard against a word outside a coprocess as nested parentheses (#6344)", () => {
		expect(walkedRuns("f((1))")).toEqual(["f", "1"]);
		expect(walkedRuns("xcoproc N((1))")).toEqual(["xcoproc N", "1"]);
	});

	it.each([
		["while((1)); do ls; done", "while ((1)); do ls; done"],
		["until((0)); do ls; done", "until ((0)); do ls; done"],
		["if((1)); then ls; fi", "if ((1)); then ls; fi"],
		[
			"if false; then ls; elif((1)); then ls; fi",
			"if false; then ls; elif ((1)); then ls; fi",
		],
		["if true; then((1)); fi", "if true; then ((1)); fi"],
		["if false; then ls; else((1)); fi", "if false; then ls; else ((1)); fi"],
		["for i in a; do((1)); done", "for i in a; do ((1)); done"],
		["!((1))", "! ((1))"],
		["{((1)); }", "{ ((1)); }"],
		["time((1))", "time ((1))"],
		["echo `while((1)); do ls; done`", "echo `while ((1)); do ls; done`"],
		["for((i=0;i<1;i++)); do ls; done", "for ((i=0;i<1;i++)); do ls; done"],
		["coproc((1))", "coproc ((1))"],
		["echo while((rm x))", "echo while ((rm x))"],
	])(
		"reads a `((` hard against a command-opening reserved word as one spaced from it: %s (#6421)",
		(tight, spaced) => {
			expect(words(tight)).toEqual(words(spaced));
		},
	);

	it("reads a `((` hard against a word that only ends in a reserved word as nested parentheses (#6421)", () => {
		expect(words("xwhile((1))")).toEqual([["xwhile"], ["1"]]);
	});

	it("reads a `((` hard against a word ending in `!` as one extglob word, where `!((1))` at a word's start stays arithmetic (#6596)", () => {
		expect(walkWritten("a!((1))")).toEqual(["a!((1))"]);
	});

	it.each([
		["coproc N <(ls)", ["ls", "N"]],
		["coproc N $(ls)", ["ls", "N"]],
		['coproc N "x"', ["N"]],
		["coproc N; (ls)", ["N", "ls"]],
	])(
		"reads the name as the command where no body follows it: %s (#6343)",
		(command, heads) => {
			expect(walkMap(command, (c) => c.words[0])).toEqual(heads);
		},
	);

	it("reads an unnamed coprocess's first word as its command (#6341)", () => {
		expect(walkedRuns("coproc git push")).toEqual(["git push"]);
	});

	it("runs nothing for an exec with no command", () => {
		expect(shown("exec")).toBe("");
	});

	it("harvests no assignment from an exec -a name", () => {
		expect(
			walkMap("exec -a FOO=1 gh x", (c) =>
				c.resolveWord("$FOO") === null ? "UNSET" : "SET",
			),
		).toEqual(["UNSET"]);
	});

	it("reads the environment the command was parsed under (#7458)", () => {
		const parsed = parseCommand('echo "$X"', { X: "v" });
		const settled: (string | null)[] = [];
		walkCommands(parsed, (c) => settled.push(c.settleWord("$X")), buildPorts());
		expect(settled).toEqual(["v"]);
	});

	it("settles a blank-holding value into the fields bash splits it into, and none in quotes or holding a glob (#6006)", () => {
		expect(
			walkMap(
				'echo "$X"',
				(c) => [
					c.settleWord("$X"),
					c.settleWord(c.words[1] ?? ""),
					c.settleWord("$G"),
				],
				{
					vars: { X: " gh  issue", G: "gh *" },
				},
			),
		).toEqual([["\0gh\0issue", " gh  issue", null]]);
	});

	it("runs a blank-holding value as the fields bash splits it into, one field in quotes, and a glob-holding one as typed (#6006, #6827)", () => {
		expect(
			walkMap(
				'echo $X; echo "$X"; echo $G',
				(c) => c.words.slice(1).map((w) => literal(w, c.spans).text),
				{
					vars: { X: " gh  issue", G: "gh *" },
				},
			),
		).toEqual([["gh", "issue"], [" gh  issue"], ["$G"]]);
	});

	it.each([
		['"\\\\$X"', "\\v"],
		['"a\\\\b"', "a\\b"],
		['"\\$X"', "$X"],
	])(
		"reads %s through bash's double-quote escapes as %s (#6828)",
		(w, text) => {
			expect(
				walkMap(`echo ${w}`, (c) => c.settleWord(c.words[1] ?? ""), {
					vars: { X: "v" },
				}),
			).toEqual([text]);
		},
	);

	it('leaves "$\\"X" unsettled, where bash reads $"X (#6809)', () => {
		expect(
			walkMap('echo "$\\"X"', (c) => c.settleWord(c.words[1] ?? ""), {
				vars: { X: "v" },
			}),
		).toEqual([null]);
	});

	it("reads $_ as unknown, never from the hook's environment, where another name settles from it (#5981)", () => {
		expect(
			walkMap(
				"echo gh; $_ x",
				(c) => [c.settleWord("$_"), c.settleWord("$X")],
				{ vars: { _: "/usr/bin/node", X: "gh" } },
			),
		).toEqual([
			[null, "gh"],
			[null, "gh"],
		]);
	});
});

describe("a case pattern's parens beside a substitution's own (#7358)", () => {
	const cwdRuns = (command: string) =>
		walkMap(command, (c) => `${c.words[0]}@${c.cwd}`, { isDir: () => true });
	const expectCwdRuns = (command: string, runs: string[]) => {
		expect(cwdRuns(command)).toEqual(runs);
	};

	it.each([
		[
			'(cd /x; case x in (a|"$(true)") git log;; esac; git status); git push',
			["cd@/start", "true@/x", "git@/x", "git@/x", "git@/start"],
		],
		[
			'(cd /x; case x in (a|"$(true)"|"$(false)") git log;; esac; git status); git push',
			["cd@/start", "true@/x", "false@/x", "git@/x", "git@/x", "git@/start"],
		],
		[
			"(cd /x; case x in (a|$(true)) git log;; esac; git status); git push",
			["cd@/start", "true@/x", "git@/x", "git@/x", "git@/start"],
		],
		[
			"(cd /x; case x in (a|b) git log;; esac; git status); git push",
			["cd@/start", "git@/x", "git@/x", "git@/start"],
		],
	])(
		"opens a scope at a quoted substitution's paren in a pattern, as at an unquoted $( , and reads a plain pattern's paren as the pattern's: %j",
		expectCwdRuns,
	);

	it.each([
		[
			'echo "$(case y in (q) cd /t;; esac; true)"; git status',
			["cd@/start", "true@/t", "echo@/start", "git@/start"],
		],
		[
			'(cd /x; case x in (a) git log;; esac; echo "$(case y in (q) cd /t;; esac; true)"; git status); git push',
			[
				"cd@/start",
				"git@/x",
				"cd@/x",
				"true@/t",
				"echo@/x",
				"git@/x",
				"git@/start",
			],
		],
		[
			'(cd /x; case x in ("$(case y in (q) cd /t;; esac; true)") git log;; esac; git status); git push',
			["cd@/start", "cd@/x", "true@/t", "git@/x", "git@/x", "git@/start"],
		],
		[
			'echo "$(case y in ("$(deep)") cd /t;; esac; true)"; git status',
			["deep@/start", "cd@/start", "true@/t", "echo@/start", "git@/start"],
		],
		[
			'(cd /x; echo "$(case y in ("$(deep)") cd /t;; esac; true)"; git status); git push',
			[
				"cd@/start",
				"deep@/x",
				"cd@/x",
				"true@/t",
				"echo@/x",
				"git@/x",
				"git@/start",
			],
		],
	])(
		"reads a case's own pattern paren inside a quoted substitution as that pattern's, each substitution's own paren still opening a scope: %j",
		expectCwdRuns,
	);
});
