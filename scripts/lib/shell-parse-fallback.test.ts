// @vitest-environment node

import { describe, expect, it } from "vitest";
import { noop } from "./noop.js";
import { escapeRe } from "./regex-group.mts";
import { braced } from "./shell-expansion-testkit.ts";
import type { GitWalkPorts, WalkPorts } from "./shell-parse.js";
import {
	asWritten,
	parseCommand,
	walkCommands,
	walkGit,
} from "./shell-parse.js";
import {
	buildBase,
	buildPorts,
	quotedWord,
	scriptTexts,
	treeClass,
	walkedRuns,
	walkMap,
	walkWritten,
} from "./shell-parse-testkit.ts";
import { SCOPE_MARK } from "./shell-words.js";

describe("a line the per-line fallback keeps from inside a quote (#6520)", () => {
	it("walks the commands after the quote it began inside closes", () => {
		expect(walkedRuns('x="a\nb"; git push; echo "\ngit s"')).toEqual([
			"b",
			"git push",
			'echo "',
			"git s",
		]);
	});

	it("walks the commands after a # that continues the closed quote's word", () => {
		expect(walkedRuns('x="a\nb"#c; git push; echo "\ngit s"')).toEqual([
			"b",
			"git push",
			'echo "',
			"git s",
		]);
	});

	it.each([
		['echo "a\nb" git push origin :main', "echo"],
		['flock "/l\nb" git push origin :main', "flock"],
		['flock &>/dev/null "a\nb" git push origin :main', "flock"],
		['true &> f flock "a\nb" git push origin :main', "true flock"],
	])(
		"reads the words after the close as the opener's arguments: %s",
		(command, head) => {
			const opening = command.slice(
				command.indexOf('"'),
				command.indexOf("\n"),
			);
			expect(walkedRuns(`${command}; echo "\ngit s"`)).toEqual([
				`${head} ${opening}`,
				"b",
				`${head} ${quotedWord(1)} git push origin :main`,
				'echo "',
				"git s",
			]);
		},
	);

	it.each([
		['x="a\nb" git push origin :main'],
		['>"a\nb" git push origin :main'],
	])(
		"walks the command after a closed quote its opener assigned or redirected: %s",
		(command) => {
			expect(walkedRuns(`${command}; echo "\ngit s"`)).toEqual([
				"b",
				"git push origin :main",
				'echo "',
				"git s",
			]);
		},
	);

	it.each([
		["$(echo /l)", 2, 3, 1],
		["`echo /l`", 5, 6, 4],
	])(
		"rebuilds an opener whose quoted word holds a substitution: flock %s",
		(sub, opening, rebuilt, quote) => {
			expect(walkedRuns(`flock ${sub}"a\nb" git push; echo "\ngit s"`)).toEqual(
				[
					"echo /l",
					`flock ${quotedWord(opening)}"a`,
					"b",
					"echo /l",
					`flock ${quotedWord(rebuilt)}${quotedWord(quote)} git push`,
					'echo "',
					"git s",
				],
			);
		},
	);

	it.each([["@"], ["?"]])(
		"rebuilds an opener whose word holds an extglob group: flock -w %s(5) (#6596)",
		(glob) => {
			const command = `flock -w ${glob}(5) "/l\nb" git push; echo "\ngit s"`;
			const segments = parseCommand(command, [], {}).segments.filter(
				(seg) => seg !== "",
			);
			expect(segments).toEqual([
				`flock -w ${quotedWord(2)} "/l`,
				`${SCOPE_MARK}(`,
				"b",
				`${SCOPE_MARK})`,
				`flock -w ${quotedWord(3)} ${quotedWord(4)} git push`,
				' echo "',
				`${SCOPE_MARK}(`,
				"git s",
				`${SCOPE_MARK})`,
			]);
		},
	);

	it("rebuilds an assignment opener whose quoted word holds a substitution", () => {
		expect(walkedRuns('x=$(echo hi)"a\nb" git push; echo "\ngit s"')).toEqual([
			"echo hi",
			"b",
			"echo hi",
			"git push",
			'echo "',
			"git s",
		]);
	});

	it("reads the replayed opener's word as unknown, so a cd it repeats leaves the cwd unknown", () => {
		expect(
			walkMap(
				'cd "rel\nb"x && git push; echo "\ngit s"',
				(c) => `${c.words[0]}=${c.cwd}`,
				{ cwd: "/start" },
			).filter((run) => run.startsWith("git=")),
		).toEqual(["git=", "git="]);
	});

	it.each([[" "], ["\n"]])(
		"reads a parenthesised case pattern before the opener as no subshell, after in%j",
		(gap) => {
			expect(
				walkedRuns(
					`case x in${gap}(b) flock "a\nb" git push;; esac; echo "\ngit s"`,
				),
			).toEqual([
				'flock "a',
				"b",
				`flock ${quotedWord(1)} git push`,
				'echo "',
				"git s",
			]);
		},
	);

	it("walks the repro after a split bash -c script hands its last line back", () => {
		expect(
			walkedRuns(
				'bash -c \'cd /b\ngit y\ntrue\'; x="a\nb"; git push; echo "\ngit s"',
			).slice(-4),
		).toEqual(["b", "git push", 'echo "', "git s"]);
	});

	it("walks a line wholly inside a still-open quote as one command", () => {
		expect(walkedRuns('x="a\ngit log\nb"; git push; echo "\ngit s"')).toEqual([
			"git log",
			"b",
			"git push",
			'echo "',
			"git s",
		]);
	});

	it("walks the commands after a multi-line quoted $(…) closes", () => {
		expect(
			walkedRuns('x="$(echo a\ngit log\n)"; git push; echo "\ngit s"'),
		).toEqual(["echo a", "git log", "git push", 'echo "', "git s"]);
	});

	it.each(['cd "rel\nb"', "cd 'rel\nb'", 'cd rel"\nb"', 'cd /a/"rel\nb"'])(
		"loses the cwd at a cd into a quote it keeps open, never a quote-marked path: %s (#6587)",
		(cd) => {
			const at = walkMap(
				`${cd} && git push; echo "\ngit s"`,
				(c) => `${c.words.join(" ")}@${c.cwd}`,
			);
			expect(at).toContain("git push@");
		},
	);

	it("resolves no write target inside a quote it keeps open (#6587)", () => {
		const paths = walkMap('echo hi > "out\nb"; git push; echo "\ngit s"', (c) =>
			c.writeTargets().map((t) => t.path),
		).flat();
		expect(paths).toEqual([""]);
	});

	it("still resolves a write target whose escaped quote is part of the path (#6587)", () => {
		const paths = walkMap('echo hi > a\\"b; git push', (c) =>
			c.writeTargets().map((t) => t.path),
		).flat();
		expect(paths).toEqual(['/start/a"b']);
	});

	it("still walks a cd whose escaped quote is part of the path (#6587)", () => {
		expect(walkMap('cd a\\"b && git push', (c) => c.cwd).at(-1)).toBe(
			'/start/a"b',
		);
	});
});

describe("a held message the per-line fallback meets (#6595)", () => {
	it.each([
		['echo "\ngit s"; git commit -m "a\ngit checkout -b evil\nb" -- f'],
		[
			'x="a\nb"; git commit -m "c\ngit checkout -b evil\nd" -- f; echo "\ngit s"',
		],
		['git commit -m "a\ngit checkout -b evil\nb" -- f; echo "\ngit s"'],
	])("walks the message's command as one held command: %s", (command) => {
		const runs = walkedRuns(command);
		expect(runs.filter((run) => run.startsWith("git commit"))).toHaveLength(1);
		expect(runs).toContainEqual(
			expect.stringMatching(/^git commit -m \S+ -- f$/),
		);
		expect(runs).not.toContainEqual(expect.stringContaining("checkout"));
	});

	it("still walks each line of a message that never closes", () => {
		expect(
			walkedRuns('echo "\ngit s"; git commit -m "a\ngit checkout -b evil'),
		).toContainEqual("git checkout -b evil");
	});

	it.each([
		['eval git commit -m "a\ngit checkout -b evil\nb" -- f'],
		['command eval git commit -m "a\ngit checkout -b evil\nb" -- f'],
		['echo "\ngit s"; eval git commit -m "a\ngit checkout -b evil\nb" -- f'],
	])("walks a message eval parses again as commands: %s", (command) => {
		expect(walkedRuns(command)).toContainEqual("git checkout -b evil");
	});

	it.each([
		['git commit -m eval -m "a\ngit checkout -b evil\nb" -- f'],
		['echo "\ngit s"; git commit -m eval -m "a\ngit checkout -b evil\nb" -- f'],
	])(
		"still holds a message after an eval that is a flag's value: %s",
		(command) => {
			expect(walkedRuns(command)).not.toContainEqual(
				expect.stringContaining("checkout"),
			);
		},
	);

	it("still splits a -mx quote inside an array literal", () => {
		expect(
			walkedRuns(
				"a=(\ngit commit -mx'\ngit checkout -b evil'\n); echo \"\ngit s\"",
			),
		).toContainEqual("git checkout -b evil");
	});
});

describe("a quote the per-line fallback sees close inside a quoted $(…) (#6586)", () => {
	it.each([
		[
			'echo "$(flock "a\nb" git push)"',
			['flock "a', "b", `echo "${quotedWord(3)}`],
			[`flock ${quotedWord(2)} git push`, `echo ${quotedWord(1)}`],
		],
		[
			'echo "$(x="a\nb" git push)"',
			["b", `echo "${quotedWord(3)}`],
			["git push", `echo ${quotedWord(1)}`],
		],
		[
			'x="$(flock "a\nb" git push)"',
			['flock "a', "b"],
			[`flock ${quotedWord(2)} git push`],
		],
		[
			"echo \"$(flock 'a\nb' git push)\"",
			["flock 'a", "b", `echo "${quotedWord(3)}`],
			[`flock ${quotedWord(2)} git push`, `echo ${quotedWord(1)}`],
		],
	])(
		"replays the inner opener's command after the inner quote closes: %j",
		(command, opening, replayed) => {
			expect(walkedRuns(`${command}; echo "\ngit s"`)).toEqual([
				...opening,
				...replayed,
				'echo "',
				"git s",
			]);
		},
	);

	it("replays every enclosing frame when the quote sits two substitutions deep", () => {
		expect(
			walkedRuns('echo "$(echo "$(flock "a\nb" git push)")"; echo "\ngit s"'),
		).toContain(`flock ${quotedWord(3)} git push`);
	});

	it.each([
		['echo "$(cd /tmp && flock "a\nb" true)"'],
		['echo "$(cd /tmp && echo `flock "a\nb" true`)"'],
		[`echo "$(cd /tmp && echo ${braced('x:-`flock "a\nb" true`')})"`],
		['echo "$(cd /tmp && cat <<E\ndon\'t\nE\nflock "a\nb" true)"'],
		['echo "$(cd /tmp && cat <<E\n`\nE\nflock "a\nb" true)"'],
		['echo "$(cd /tmp && cat <<E\ndon\'t\nE\necho `flock "a\nb" true`)"'],
		['echo "$(cd /tmp && echo \'x\ny\' && echo `flock "a\nb" true`)"'],
		['echo "$(cd /tmp && cat <<E\n"$(\nE\nflock "a\nb" true)"'],
	])(
		"closes the substitution's scope, so a cd inside it leaves the cwd after it: %j",
		(command) => {
			expect(
				walkMap(
					`${command}; git push; echo "\ngit s"`,
					(c) => `${c.words[0]}@${c.cwd}`,
					{ isDir: () => true },
				).filter((run) => run.startsWith("git")),
			).toEqual(["git@/start", "git@/start"]);
		},
	);

	it("keeps a quote a heredoc line in the body leaves open out of the kept word", () => {
		expect(
			walkedRuns(
				'echo "$(cat <<E\ndon\'t\nE\nflock "a\nb" true)"; echo "\ngit s"',
			),
		).toContain("b");
	});

	it("reads a backtick on a heredoc line in the body as data, not an open substitution (#6653)", () => {
		expect(
			walkedRuns(
				'echo "$(cat <<E\n`\nE\nflock "a\nb" git push)"; echo "\ngit s"',
			),
		).toEqual([
			"cat",
			'flock "a',
			"b",
			`echo "${quotedWord(3)}`,
			"cat",
			`flock ${quotedWord(2)} git push`,
			`echo ${quotedWord(1)}`,
			'echo "',
			"git s",
		]);
	});
});

describe("a quote the per-line fallback sees close inside a quoted backtick substitution (#6644)", () => {
	it.each([
		['echo "`flock "a\nb" git push`"', 'flock "$_" git push'],
		['echo "`x="a\nb" git push`"', "git push"],
		["echo \"`flock 'a\nb' git push`\"", 'flock "$_" git push'],
		['x="`flock "a\nb" git push`"', 'flock "$_" git push'],
		['echo "`flock \\"a\nb\\" git push`"', 'flock "$_" git push'],
	])(
		"replays the inner opener's command after the inner quote closes: %j",
		(command, replayed) => {
			const runs = walkWritten(`${command}; echo "\ngit s"`);
			expect(runs).toContain(replayed);
			expect(runs).not.toContainEqual(expect.stringMatching(/^b\S/));
		},
	);

	it("replays a backtick nested in a quoted $(…)", () => {
		expect(
			walkedRuns('echo "$(echo "`flock "a\nb" git push`")"; echo "\ngit s"'),
		).toContain(`flock ${quotedWord(3)} git push`);
	});

	it.each([
		['echo "`cd /tmp && flock "a\nb" true`"'],
		['echo "`(cd /tmp; flock "a\nb" true`"'],
	])(
		"closes the substitution's scope, so a cd inside it leaves the cwd after it: %j",
		(command) => {
			expect(
				walkMap(
					`${command}; git push; echo "\ngit s"`,
					(c) => `${c.words[0]}@${c.cwd}`,
					{ isDir: () => true },
				).filter((run) => run.startsWith("git")),
			).toEqual(["git@/start", "git@/start"]);
		},
	);

	it("splits the whole stack where a backtick closes over an open inner quote (#6744)", () => {
		const runs = walkWritten('echo "`\n\\\\\\`\'\\\\\n`"; git push "\ngit s"');
		expect(runs).toContain('git push "');
		expect(runs).toContain("git s");
	});
});

describe("a heredoc the per-line fallback reads inside a quoted substitution (#6744)", () => {
	it.each([
		['echo "$(flock "a\nb" git push <<E\nq\nE\n)"', 'flock "$_" git push'],
		['echo "`flock "a\nb" git push <<E\nq\nE\n`"', 'flock "$_" git push'],
		['echo "$(flock "a\nb" git push <<E\nq\nE)"', 'flock "$_" git push'],
		['echo "$(cat <<E\nq\nE\n)"', "cat"],
		['echo "`cat <<\\E\nq\nE`"', "cat"],
		['echo "`flock "a\nb" git push <<\\E\nq\nE`"', 'flock "$_" git push'],
	])("reads its body lines as data, not commands: %j", (command, opener) => {
		const runs = walkWritten(`${command}; echo "\ngit s"`);
		expect(runs).toContain(opener);
		expect(runs).not.toContain("q");
		expect(runs).not.toContain("E");
		expect(runs).toContain("git s");
	});

	it.each([
		['echo "`flock "a\nb\\z\\y\\w" git push; git p2 <<\\E\nq\nE\ngit p3`"'],
		['echo "`flock "a\nb" git push; git p2 <<\\"E\\"\nq\nE\ngit p3`"'],
	])(
		"maps the cut back past the escapes a backtick body reads before it: %j",
		(command) => {
			const runs = walkWritten(`${command}; echo "\ngit s"`);
			expect(runs).toContain("git p2");
			expect(runs).toContain("git p3");
			expect(runs).not.toContain("q");
			expect(runs).not.toContain("E");
		},
	);

	it.each([
		['echo "$(flock "a\nb" cat <<E\n$(git push)\nE\n)"', ["git push"]],
		['echo "$(flock "a\nb" cat <<\'E\'\n$(git push)\nE\n)"', []],
		['echo "`cat <<E\nq \\`git push\\`\nE`"', ["git push"]],
		['echo "`flock "a\nb" cat <<E\nq \\`git push\\`\nE`"', ["git push"]],
		['echo "`cat <<E\nq \\`git push\\``"', ["git push"]],
	])(
		"walks the substitutions an expanding body holds, and none a quoted delimiter's body holds: %j",
		(command, lifted) => {
			const runs = walkWritten(`${command}; echo "\ngit s"`);
			expect(runs.filter((run) => run.startsWith("git p"))).toEqual(lifted);
		},
	);

	it("hands the body to the command that opened it, as a script it runs", () => {
		expect(
			scriptTexts(
				'echo "$(flock "a\nb" bash <<E\ngit push\nE\n)"; echo "\ngit s"',
			).flat(),
		).toEqual(["git push"]);
	});

	it.each([
		['echo "`cat <<E\nq\nE`"'],
		['echo "`flock "a\nb" cat <<E\nq\nE`"'],
		['echo "`cat <<E\nq`"'],
		['echo "`flock "a\nb" cat <<E\nq`"'],
	])(
		"ends the body where the closing backtick ends the substitution, terminator or none, and walks what comes after: %j",
		(command) => {
			const runs = walkWritten(`${command}; git push; echo "\ngit s"`);
			expect(runs).toContain("git push");
			expect(runs).toContain("git s");
			expect(runs).not.toContain("q");
		},
	);
});

describe("a quoted multi-line substitution the per-line fallback closes: the parens and backticks its kept text holds, and the scopes around it (#6649)", () => {
	const expectEnclosingCwds = (command: string, enclosing: string[]) => {
		expect(
			walkMap(
				`${command}; git push; echo "\ngit s"`,
				(c) => `${c.words[0]}@${c.cwd}`,
				{ isDir: () => true },
			).filter((run) => run.startsWith("git")),
		).toEqual([
			...enclosing.map((cwd) => `git@${cwd}`),
			"git@/start",
			"git@/start",
		]);
	};

	it.each([
		['echo "$(cd /tmp && echo \'`\' && flock "a\nb" true)"', []],
		['echo "$(cd /tmp # `\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<\'E\'\n$(\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\n$(\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\n$((\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\n\'$(\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\nit\'s $(\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\n\'(\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\n"(\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\nit\'s `\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && cat <<E\nx $(echo \'a\nE\nflock "a\nb" true)"', []],
		['echo "$(cd /tmp && echo \'x\ny `\' && flock "a\nb" true)"', []],
		[
			'echo "$(cd /tmp && case x in a) echo \'`\';; esac && flock "a\nb" true)"',
			[],
		],
		['echo "`cd /tmp && echo \'(\' && flock "a\nb" true`"', []],
		['echo "`cd /tmp # (\nflock "a\nb" true`"', []],
		['echo "`cd /tmp && cat <<E\n$(\nE\nflock "a\nb" true`"', []],
		['(cd /x && echo "$(cd /tmp && flock "a\nb" true)"; git status)', ["/x"]],
		[
			'echo $(cd /x && echo "$(cd /tmp && flock "a\nb" true)"; git status)',
			["/x"],
		],
		[
			'(cd /x; (cd /y && echo "$(cd /tmp && flock "a\nb" true)"; git status); git log)',
			["/y", "/x"],
		],
		[
			'(cd /x && echo "$(cd /tmp && echo \'`\' && flock "a\nb" true)"; git status)',
			["/x"],
		],
		['(cd /x && echo "`cd /tmp # (\nflock "a\nb" true`"; git status)', ["/x"]],
		[
			'(cd /x && echo `echo "$(cd /tmp # (\nflock "a\nb" true)"`; git status)',
			["/x"],
		],
		[
			'(cd /x && bash -c \'x\ny\' `echo "$(cd /tmp # (\nflock "a\nb" true)"`; git status)',
			["/x"],
		],
		[
			"(cd /x && echo 'a' 'b' 'c' 'd' 'e' 'f' 'g' 'h' 'i' 'j' \"`cd /tmp # (\nflock \"a\nb\" true`\"; git status)",
			["/x"],
		],
	])(
		"closes the scopes that text leaves open and no scope opened before the quote, as the plain row of #6586 does: %j",
		expectEnclosingCwds,
	);

	it.each([
		['(cd /x; echo "$(cd /tmp; flock "a\n) b\nc" true)"; git status)', ["/x"]],
		[
			'(cd /x; echo "$(cd /tmp; flock "a\n) b\n) c\nd" true)"; git status)',
			["/x"],
		],
		['(cd /x; echo "a\n$(cd /tmp; flock "a\nb" true)"; git status)', ["/x"]],
		[
			'(cd /x && echo "$(cd /tmp && flock "a\nb" true; echo `gh x\n`)"; git status)',
			["/x"],
		],
		[
			'(cd /x && echo "$(cd /tmp && true; echo `gh x\n`"true\ngh y")"; git status)',
			["/x"],
		],
		[
			'(cd /x; echo "$(case y in\na) cd /tmp;; esac; flock "a\nb" true)"; git status)',
			["/x"],
		],
	])(
		"closes no scope opened before the quote where its text closes one twice (#6754): %j",
		expectEnclosingCwds,
	);

	it.each([
		[
			'(cd /x; case x in (a|"$(cd /tmp; flock "a\nb" true)") git log;; esac; git status)',
			["/x", "/x"],
		],
		[
			'(cd /x; case x in a|"$(cd /tmp; flock "a\nb" true)") git log;; esac; git status)',
			["/x", "/x"],
		],
		['(cd /x; case x in ("$(true)") git log;; esac; git status)', ["/x", "/x"]],
	])(
		"reads a quoted substitution in a case pattern as its own scope, not the pattern's parens (#7358): %j",
		expectEnclosingCwds,
	);

	it("keeps the subshell's cwd past a one-line quoted substitution in a case pattern (#7358)", () => {
		expect(
			walkMap(
				'(cd /x; case x in (a|"$(true)") git log;; esac; git status); git push',
				(c) => `${c.words[0]}@${c.cwd}`,
				{ isDir: () => true },
			),
		).toEqual(["cd@/start", "true@/x", "git@/x", "git@/x", "git@/start"]);
	});
});

describe("a quoted multi-line substitution inside a bare backtick opened before it (#6764, #7009)", () => {
	it.each([
		'echo `cd /x && echo "$(cd /tmp && flock "a\nb" true)"; git status`',
		'echo `cd /x && echo "$(cd /tmp # (\nflock "a\nb" true)"; git status`',
		'echo `cd /x && echo "$(cd /tmp && echo \'(\' && flock "a\nb" true)"; git status`',
		'echo `cd /x && echo "$(cd /tmp && flock "a\nb" \\$y)"; git status`',
		'echo `cd /x && echo "$(cd /tmp # (\nflock "a\nb" \\$y)"; git status`',
	])(
		"keeps the backtick's cd for its later commands, as the $(…)-wrapped row of #6649 does: %j",
		(command) => {
			expect(
				walkMap(
					`${command}; git push; echo "\ngit s"`,
					(c) => `${c.words[0]}@${c.cwd}`,
					{ isDir: () => true },
				).filter((run) => run.startsWith("git")),
			).toEqual(["git@/x", "git@/start", "git@/start"]);
		},
	);
	it.each([
		["gh $x create", "pr"],
		["command $x pr create", "gh"],
		["nohup $x pr create", "gh"],
	])(
		"keeps the backtick's own value of a name the substitution sets, for its later %j (#7009)",
		(later, outer) => {
			expect(
				walkMap(
					`echo \`x=${outer} && echo "$(x=zz && flock "a\nb" \\$y)"; ${later}\`; true; echo "\ngit s"`,
					(c) => [c.words[0], c.resolveWord("$x")],
				).filter(([head]) => later.startsWith(head ?? "")),
			).toEqual([[later.split(" ")[0], outer]]);
		},
	);
});

describe("a single quote in a bare backtick that closes before it (#7011)", () => {
	it.each([
		"echo `echo 'a`; gh z; echo `'`",
		"echo `echo $'a`; gh z; echo `'`",
	])("walks the command past the closing tick: %j", (command) => {
		expect(walkWritten(command)).toContain("gh z");
	});
});

describe("a quoted word closed inside a quoted multi-line substitution's first line (#6751)", () => {
	it.each([
		"'))'",
		'"))"',
		"$'))'",
		"'a)b' 'c)'",
		"'(('",
		'"$(echo \\")\\")"',
		`\${x:-'))'}`,
	])(
		"keeps the substitution's scope open past the word's parens: %s",
		(word) => {
			expect(
				walkMap(
					`echo "$(cd /tmp && echo ${word} && git x && flock "a\nb" true)"; git push; echo "\ngit s"`,
					(c) => `${c.words.join(" ")}@${c.cwd}`,
					{ isDir: () => true },
				).filter((run) => run.startsWith("git")),
			).toEqual([
				"git x@/tmp",
				"git x@/tmp",
				"git push@/start",
				"git s@/start",
			]);
		},
	);

	it.each(["'$(git y)'", "'`git y`'"])(
		"walks nothing from a single-quoted word's text: %s",
		(word) => {
			expect(
				walkMap(
					`echo "$(cd /tmp && echo ${word} && flock "a\nb" true)"; echo "\ngit s"`,
					(c) => c.words.join(" "),
					{ isDir: () => true },
				),
			).not.toContain("git y");
		},
	);
});

describe("a backtick inside a single-quoted multi-line word (#6745)", () => {
	it.each([
		["echo '`flock \"a\nb\" git push`'", "echo '`flock \"a"],
		["echo $'`flock \"a\nb\" git push`'", "echo $'`flock \"a"],
	])("walks no command from the backtick's text: %j", (command, openerLine) => {
		const runs = walkWritten(`${command}; echo "\ngit s"`);
		expect(runs).not.toContainEqual(expect.stringMatching(/^flock/));
		expect(runs).toContain(openerLine);
		expect(runs.slice(-2)).toEqual(['echo "', "git s"]);
	});

	it.each([
		['echo "`flock "a\nb" git push`"', "flock"],
		[`echo "\${x:-'\`git push -f\nx\`'}"`, "git push -f"],
		[`echo "\${x:-$'\`git push -f\nx\`'}"`, "git push -f"],
		["echo $[ '`git push -f\nx`' ]", "git push -f"],
		["echo $(( '`git push -f\nx`' ))", "git push -f"],
		[`echo "\${y:-$[ '\`git push -f\nx\`' ]}"`, "git push -f"],
		[`echo \${a['\`git push -f\nx\`']}`, "git push -f"],
		[`echo $((1+\${a['\`git push -f\nx\`']}))`, "git push -f"],
		['echo "$( (( \'`git push -f "a\nb"`\' )) )"', "git push -f"],
		['echo "$(echo $(( \'`git push -f "a\nb"`\' )))"', "git push -f"],
		['echo "$((\n\'`git push -f "a\nb"`\'\n))"', "git push -f"],
		['echo "$(cat <<EOF\n\'`git push -f "a\nb"`\'\nEOF\n)"', "git push -f"],
	])(
		"still walks a backtick bash expands, where the quote around it is no single quote: %j",
		(command, walked) => {
			expect(walkWritten(`${command}; echo "\ngit s"`)).toContainEqual(
				expect.stringMatching(new RegExp(`^${escapeRe(walked)}`)),
			);
		},
	);

	it.each([
		"a['%s']=1",
		"a[ '%s' ]=1",
		"a[$'%s']=1",
		"declare a['%s']=1",
		"local a['%s']=1",
		"a=( ['%s']=1 )",
		"a+=( ['%s']=1 )",
		"read 'a[%s]'",
		"read $'a[%s]'",
		"printf -v 'a[%s]' x",
		"[[ -v 'a[%s]' ]]",
		"declare 'a[%s]=1'",
		"let 'a[%s]=1'",
		"read $'a\\x5b%s]'",
		"read $'a\\133%s]'",
		"printf -v $'a\\x5b%s]' x",
		"declare $'a\\x5b%s]=1'",
		"b='['; read a$b'%s]'",
		`read a\${b}'%s]'`,
		"printf -v a$b'%s]' x",
		"v=$'a\\x5b'; read $v'%s]'",
		"a=( [1 + '%s']=1 )",
		"a+=( [1 + '%s']=1 )",
		"x=([0]=1 [1 + '%s']=2)",
		"a=( [ '%s' ]=1 )",
		"a=( [1 '%s']=1 )",
		"a=(\n[1 + '%s']=1 )",
		"declare a=( [1 + '%s']=1 )",
		"declare -a a=( [ '%s' ]=1 )",
		"f(){ local a=( [1 + '%s']=1 ); }; f",
	])(
		"still walks a backtick single-quoted in an array subscript, which bash evaluates, its [ written or expanded: %j",
		(template) => {
			const command = template.replace("%s", '`git push -f "a\nb"`');
			expect(walkWritten(`${command}; echo "\ngit s"`)).toContainEqual(
				expect.stringMatching(/^git push -f/),
			);
		},
	);

	it.each([
		['echo "$(echo \'`git push -f "a\nb"`\')"'],
		["echo 'a[`git push -f \"a\nb\"`]'"],
		["echo $x'`git push -f \"a\nb\"`'"],
		["echo $'\\n`git push -f \"a\nb\"`'"],
	])(
		"over-walks a backtick bash leaves literal, nested, after a [ or a $'…' escape, or in a word whose head is not plain bytes, so a guard denies more: %j",
		(command) => {
			expect(walkWritten(`${command}; echo "\ngit s"`)).toContainEqual(
				expect.stringMatching(/^git push -f/),
			);
		},
	);

	it("leaves the cwd unchanged by a cd in the backtick's text", () => {
		expect(
			walkMap("echo '`cd /c\nb`'; git push; echo \"\ngit s\"", (c) => c.cwd, {
				isDir: () => true,
			}),
		).toEqual(new Array(5).fill("/start"));
	});
});

describe("the fallback path that read each walked command (#7141)", () => {
	const fallbacks = (command: string, over: Partial<WalkPorts> = {}) => {
		const parsed = parseCommand(command, [], {});
		return walkMap(
			command,
			(c) => [asWritten(c.words.join(" "), parsed.spans), c.fallback],
			over,
		);
	};

	const walkedWords = (command: string) => {
		const { spans } = parseCommand(command, [], {});
		return walkMap(command, (c) => [
			c.words.map((w) => asWritten(w, spans)),
			c.fallback,
		]);
	};

	it("names the per-line fallback on a line read one line at a time", () => {
		expect(fallbacks('ls\nx="a\nb"; git push; echo "\ngit s"')).toEqual([
			["ls", null],
			["b", "line-split"],
			["git push", "line-split"],
			['echo "', "line-split"],
			["git s", "line-split"],
		]);
	});

	it("names the script join on a -c script rejoined across lines", () => {
		expect(fallbacks("ls\nbash -c 'git s\ngit push'")).toEqual([
			["ls", null],
			["bash -c", "script-join"],
			["git s", "script-join"],
			["git push", "script-join"],
		]);
	});

	it.each([
		['bash <<< \'x="a\nb"; git push; echo "\ngit s"\'', "bash"],
		['bash <<<\'x="a\nb"; git push; echo "\ngit s"\'', "bash"],
		[
			'sudo bash -s 0<<< \'x="a\nb"; git push; echo "\ngit s"\'',
			"sudo bash -s",
		],
	])(
		"names the script join on a here-string script fed to a shell: %s (#7190)",
		(command, shell) => {
			expect(fallbacks(command)).toEqual([
				[shell, "script-join"],
				["b", "script-join"],
				["git push", "script-join"],
				['echo "', "script-join"],
				["git s", "script-join"],
			]);
		},
	);

	it.each([
		"cat <<< 'x\ngit s'",
		"bash f.sh <<< 'x\ngit s'",
		"bash 2<<< 'x\ngit s'",
	])(
		"keeps the per-line read where the here-string feeds no shell its script: %s",
		(command) => {
			expect(fallbacks(command)).toContainEqual(["git s", "line-split"]);
		},
	);

	it("names the nested backtick on a backtick inside a backtick, and on its enclosing body", () => {
		expect(fallbacks("echo `a \\`git push\\` c`; ls")).toEqual([
			["git push", "nested-backtick"],
			[`a ${"$"}() c`, "nested-backtick"],
			["echo `a \\`git push\\` c`", null],
			["ls", null],
		]);
	});

	it("names the per-line fallback a bare backtick body's own parse took, and only there (#6762)", () => {
		expect(
			fallbacks('echo `x="a\nb"; git push; echo "\ngit s"`; git p4'),
		).toEqual([
			["b", "line-split"],
			["git push", "line-split"],
			['echo "', "line-split"],
			["git s", "line-split"],
			['echo `x="a\nb"; git push; echo "\ngit s"`', null],
			["git p4", null],
		]);
	});

	it.each([
		['echo "`true; echo \\`true\ngh pr create\\``"; echo "\ngit s"'],
		['echo "`true; echo \\`gh pr create\ntrue\\``"; echo "\ngit s"'],
		['echo "`true; echo \\`cat <<E\nq\nE\ngh pr create\\``"; echo "\ngit s"'],
	])(
		"walks and names a multi-line nested backtick in a quoted body the per-line fallback cut: %j (#6762)",
		(command) => {
			const read = walkedWords(command);
			expect(read).toContainEqual([["gh", "pr", "create"], "nested-backtick"]);
			expect(read.flatMap(([words]) => words)).not.toContain("q");
		},
	);

	it.each([
		[
			'echo "`true; echo \\`cat <<E\n\\\\\\`gh pr create\\\\\\`\nE\n\\``"; echo "\ngit s"',
		],
		[
			'echo "`true; echo \\`true; cat <<E\n\\\\\\$(gh pr create)\nE\n\\``"; echo "\ngit s"',
		],
	])(
		"walks a substitution only the nested pass exposes in a heredoc in a nested backtick the per-line fallback cut: %j (#7198)",
		(command) => {
			const read = walkedWords(command);
			expect(read).toContainEqual([["gh", "pr", "create"], "nested-backtick"]);
		},
	);

	it("names the per-line fallback on a bare backtick left open at the end inside an open subscript (#5910)", () => {
		expect(fallbacks("a[1\n`git push\nb").map(([, f]) => f)).not.toContain(
			null,
		);
	});

	it("names none on a bare backtick left open at the end, where an open quote there names the per-line fallback (#5910)", () => {
		expect(fallbacks("echo `a\nb; npm run test")).toEqual([
			[`echo ${"$"}`, null],
			["a", null],
			["b", null],
			["npm run test", null],
		]);
	});

	it("names the likelier path where two read one command", () => {
		expect(
			fallbacks('x="a\nb"; echo `a \\`git push\\` c`; echo "\ngit s"'),
		).toContainEqual(["git push", "nested-backtick"]);
	});

	it("names none on a heredoc and a quoted multi-line commit message", () => {
		expect(
			fallbacks('git commit -m "a\nb" -- f && cat <<EOF\nhi\nEOF\ngit push'),
		).toEqual([
			['git commit -m "a\nb" -- f', null],
			["cat", null],
			["git push", null],
		]);
	});

	it("hands a script's own commands the path that read the script", () => {
		expect(
			fallbacks("git push", { fallback: "script-join" }).map(([, f]) => f),
		).toEqual(["script-join"]);
	});

	it("returns a judged command a fallback path read, never handing it to fn", () => {
		const parsed = parseCommand('x="a\nb"; git push; echo "\ngit s"', [], {});
		const seen: string[] = [];
		const refused = walkCommands(
			parsed,
			(c) => seen.push(c.words.join(" ")),
			buildPorts({ judged: (c) => c.words[0] === "git" }),
		);
		expect(refused?.words.join(" ")).toBe("git push");
		expect(seen).toEqual([]);
	});

	it("hands fn only the commands its predicate accepts, on the main and fallback reads (#7321)", () => {
		const parsed = parseCommand(
			"ls; rm f; echo `a \\`rm g\\` c`; ls h",
			[],
			{},
		);
		const seen: string[] = [];
		expect(
			walkCommands(
				parsed,
				(c) => seen.push(c.words.join(" ")),
				buildPorts({ judged: (c) => c.words[0] === "ls" }),
			),
		).toBeNull();
		expect(seen).toEqual(["ls", "ls h"]);
	});

	it("hands every command to fn and refuses none where judged is null", () => {
		const parsed = parseCommand('x="a\nb"; ls; echo "\ngit s"', [], {});
		const seen: string[] = [];
		expect(
			walkCommands(parsed, (c) => seen.push(c.words[0] ?? ""), buildPorts()),
		).toBeNull();
		expect(seen).toEqual(["b", "ls", "echo", "git"]);
	});

	it("hands observe every command in walk order, each before fn, the fallback-read ones included (#7321)", () => {
		const parsed = parseCommand("ls; rm f; echo `a \\`ls g\\` c`", [], {});
		const order: string[] = [];
		walkCommands(
			parsed,
			(c) => order.push(`fn ${c.words[0]}`),
			buildPorts({
				judged: (c) => c.words[0] === "rm",
				observe: (c) => order.push(`observe ${c.words[0]}`),
			}),
		);
		expect(order).toEqual([
			"observe ls",
			"observe rm",
			"fn rm",
			"observe ls",
			"observe a",
			"observe echo",
		]);
	});

	describe("a script fed to a shell on stdin or by -c (#7188)", () => {
		const Heredoc = `bash <<'E'\nx="a\nb"; git push; echo "\ngit s"\nE`;
		const HereString = "bash <<< 'echo `a \\`git push\\` c`'";
		const DashC = "bash -c 'echo `a \\`git push\\` c`'";

		it.each([
			[Heredoc, "line-split"],
			[HereString, "nested-backtick"],
			[DashC, "nested-backtick"],
		])(
			"hands the runs of %j the path that read their script",
			(command, path) => {
				const runs: [string, string | null][] = [];
				walkCommands(
					parseCommand(command, [], {}),
					(c) => {
						expect(c.fallback).toBeNull();
						for (const run of c.runs())
							runs.push([run.words.join(" "), run.fallback]);
					},
					buildPorts(),
				);
				expect(runs).toContainEqual(["git push", path]);
			},
		);

		it.each([Heredoc, HereString, DashC])(
			"returns the judged run of %j as the refusal, never handing its command to fn",
			(command) => {
				const seen: string[] = [];
				const refused = walkCommands(
					parseCommand(command, [], {}),
					(c) => seen.push(c.words.join(" ")),
					buildPorts({
						judged: (c) => c.runs().some((run) => run.words[0] === "git"),
					}),
				);
				expect(refused?.runs().map((run) => run.words.join(" "))).toContain(
					"git push",
				);
				expect(seen).toEqual([]);
			},
		);

		it("hands fn a launch its predicate judged through a stop list no fallen run survives", () => {
			const seen: string[] = [];
			expect(
				walkCommands(
					parseCommand(Heredoc, [], {}),
					(c) => seen.push(c.words.join(" ")),
					buildPorts({
						judged: (c) =>
							c.runs(["bash"]).some((run) => run.words[0] === "bash"),
					}),
				),
			).toBeNull();
			expect(seen).toEqual(["bash"]);
		});

		it("judges the runs a stop list leaves, where none of them fell back", () => {
			expect(
				walkCommands(
					parseCommand(Heredoc, [], {}),
					noop,
					buildPorts({
						judged: (c) =>
							c.runs(["bash"]).some((run) => run.words[0] === "git"),
					}),
				),
			).toBeNull();
		});

		it("neither refuses nor visits the command where its predicate judges no run", () => {
			const seen: string[] = [];
			expect(
				walkCommands(
					parseCommand(Heredoc, [], {}),
					(c) => seen.push(c.words.join(" ")),
					buildPorts({
						judged: (c) => c.runs().some((run) => run.words[0] === "rm"),
					}),
				),
			).toBeNull();
			expect(seen).toEqual([]);
		});

		it("returns a git call in that script as walkGit's refusal", () => {
			const calls: string[] = [];
			const refused = walkGit(
				parseCommand(Heredoc, [], {}),
				(c) => calls.push(c.sub),
				{
					...buildBase(),
					judged: () => true,
					treeClass,
					log: noop,
				},
				{ subs: ["push"], noun: "push", scope: "shared", unwrap: true },
			);
			expect(refused?.fallback).toBe("line-split");
			expect(calls).toEqual([]);
		});
	});

	describe("walkGit's gate and observer (#7321)", () => {
		const gitWalk = (
			command: string,
			judged: GitWalkPorts["judged"],
			order: string[],
		) =>
			walkGit(
				parseCommand(command, [], {}),
				(c) => order.push(`fn ${c.sub}`),
				{
					...buildBase(),
					judged,
					observe: (c) => order.push(`observe ${c.sub}`),
					treeClass,
					log: noop,
				},
				{ subs: ["push", "fetch"], noun: "push", scope: "shared" },
			);

		it("observes every call in order before fn, and hands fn only the calls judged accepts", () => {
			const order: string[] = [];
			expect(
				gitWalk("git fetch; git push", (c) => c.sub === "push", order),
			).toBeNull();
			expect(order).toEqual(["observe fetch", "observe push", "fn push"]);
		});

		it("returns a fallback-read call judged accepts, never handing it to fn", () => {
			const order: string[] = [];
			const refused = gitWalk(
				'git fetch; x="a\nb"; git push; echo "\ngit s"',
				(c) => c.sub === "push",
				order,
			);
			expect(refused?.sub).toBe("push");
			expect(order).toEqual(["observe fetch", "observe push"]);
		});

		it("visits every call and refuses none where judged is null", () => {
			const order: string[] = [];
			expect(
				gitWalk('x="a\nb"; git push; echo "\ngit s"', null, order),
			).toBeNull();
			expect(order).toEqual(["observe push", "fn push"]);
		});
	});
});
