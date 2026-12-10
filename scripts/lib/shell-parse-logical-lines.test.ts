// @vitest-environment node

import { describe, expect, it } from "vitest";
import { Lexer } from "./shell-lexer.js";
import type { Command } from "./shell-parse.js";
import {
	parseCommand,
	TEXT_ONLY_PORTS,
	unwrap,
	walkCommands,
} from "./shell-parse.js";
import {
	checkouts,
	ELSEWHERE,
	FIRST_QUOTED,
	quotedWord,
	SHARED,
	seesEvil,
	shown,
	walkedRuns,
	walkMap,
} from "./shell-parse-testkit.ts";
import { literal, SCOPE_MARK } from "./shell-words.js";

describe("logical lines (mantahostels#182)", () => {
	const lines = (command: string) => {
		let depth = 0;
		return parseCommand(command, [], {}).segments.filter((seg) => {
			if (seg === "\x02(") depth++;
			else if (seg === "\x02)") depth--;
			else return depth === 0 && seg.trim() !== "";
			return false;
		});
	};
	const segmentsWithScopes = (command: string) =>
		parseCommand(command, [], {}).segments.filter((seg) => seg.trim() !== "");

	it("keeps a multi-line quoted argument on one segment with what follows it", () => {
		const command = 'git commit -m "Subject line\n\nBody." -- a.md';
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).toContain("[--][a.md]");
	});

	it("joins on a single-quoted argument too, not only a double-quoted one", () => {
		const command = "git commit -m 'Subject line\n\nBody.' -- a.md";
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).toContain("[--][a.md]");
	});

	it("blanks a metacharacter inside a multi-line quoted argument", () => {
		const command = 'git commit -m "Subject\n\nBody (x); y." -- a.md';
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).not.toContain("[y.]");
	});

	it("joins across a heredoc body, which is not part of the command", () => {
		const command =
			"git commit -m \"$(cat <<'EOF'\nSubject\n\nBody.\nEOF\n)\" -- a.md";
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).toContain("[--][a.md]");
		expect(shown(command)).not.toContain("Subject");
	});

	it("joins a `\\` continuation into one segment (#490)", () => {
		const command = "git commit \\\n  -m x \\\n  -- a.md";
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).toContain("[--][a.md]");
	});

	it("never continues a comment, so the next line is still a command", () => {
		for (const command of [
			"# see the note \\\ngit checkout -b evil",
			"echo hi # trailing \\\ngit checkout -b evil",
		]) {
			expect(shown(command)).toContain("[git][checkout]");
		}
	});

	it("reads $$ as the pid, so the quote after it takes no escapes", () => {
		expect(shown("echo $$'a\\' ; git checkout -b evil ; echo 'x'")).toContain(
			"[git][checkout]",
		);
	});

	it("keeps one quote kind literal inside the other and honours escapes", () => {
		const command =
			'gh issue create --title "burn mode\'s \\"off\\"" --body "$(cat <<\'EOF\'\nsee "x" (and a stray ) too)\nEOF\n)" --label takes:triage';
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).toContain("[--label][takes:triage]");
	});

	it("leaves a quote that never closes reading line by line", () => {
		expect(checkouts("echo it's fine\ngit checkout evil")).toEqual([
			["git", "checkout", "evil"],
		]);
	});

	it.each([
		['\\"', "double"],
		["\\'", "single"],
	])(
		"declines to join anything once %s appears — an escaped %s quote",
		(escaped) => {
			expect(
				seesEvil(`echo ${escaped}\ngit checkout -b evil\necho ${escaped}`),
			).toBe(true);
		},
	);

	it.each([
		["two apostrophes in prose", "echo it's fine", "echo that's all"],
		["ANSI-C quoting", "echo $'a", "echo x'"],
		["an even count of unclosed double quotes", 'echo "a', 'echo x"'],
	])("keeps the command visible through %s", (_label, before, after) => {
		expect(seesEvil(`${before}\ngit checkout -b evil\n${after}`)).toBe(true);
	});

	it("keeps a gh command visible too, not only a git one", () => {
		const heads = walkMap(
			"echo it's fine\ngh issue edit 5 --body x\necho that's all",
			(c) => c.words[0],
		);
		expect(heads).toContain("gh");
	});

	it("checks every segment of an absorbed line, not just its first word", () => {
		expect(
			seesEvil("echo it's fine\nfoo; git checkout -b evil\necho that's all"),
		).toBe(true);
	});

	it("reads an escaped ; on a joined line as a word, not a git segment (#5113)", () => {
		expect(
			lines("echo it's fine\necho \\; git checkout x\necho that's all"),
		).toHaveLength(1);
	});

	it("keeps the join through a message body that reads as a command (mantahostels#232)", () => {
		const command =
			'git commit -m "Subject\n\ngit add is banned here." -- a.md';
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).toContain("[--][a.md]");
	});

	it.each([
		["-m", 'git commit -m "Subject'],
		["--message", 'git commit --message "Subject'],
		["--message=", 'git commit --message="Subject'],
		["gh --body", 'gh issue comment 1 --body "Subject'],
		["commit-paths.js -m", 'node scripts/commit-paths.js -m "Subject'],
	])("reads a command named in a %s argument as prose", (_label, opener) => {
		expect(
			checkouts(`${opener}\n\ngit checkout -b x is denied." -- a.md`),
		).toEqual([]);
	});

	it("keeps a non-git command's -m message as one segment (#4028)", () => {
		expect(
			lines('node x.js -m "first line\ngit branch -f main HEAD~1 second" -- f'),
		).toHaveLength(1);
	});

	it.each([
		["parallel -m '", "' ::: a"],
		["env parallel -m '", "' ::: a"],
		["/usr/bin/parallel -m'", "' ::: a"],
		["sem -m '", "'"],
	])(
		"walks a shell-run word after GNU parallel's -m: %s (#6588)",
		(open, close) => {
			expect(
				walkedRuns(`${open}true\ngit push origin :main${close}`),
			).toContain("git push origin :main");
		},
	);

	it("still splits a non-git command's quote on a flag that is not -m (#4028)", () => {
		expect(
			segmentsWithScopes(
				'node x.js -x "first line\ngit branch -f main HEAD~1 second" -- f',
			),
		).toEqual([
			'node x.js -x "first line',
			`${SCOPE_MARK}(`,
			"git branch -f main HEAD~1 second",
			`${SCOPE_MARK})`,
			`node x.js -x ${FIRST_QUOTED} -- f`,
		]);
	});

	it.each([
		'node x.js -x "first\ncase a in a) git branch -f main HEAD~1;; esac" -- f',
		'node x.js -x "first\nfoo) git branch -f main HEAD~1" -- f',
		'node x.js -x "first\nif case a in a) git branch -f main HEAD~1;; esac; then :; fi" -- f',
	])(
		"keeps a guarded line visible past a ) in the quote it is over-read from: %s (#6592)",
		(command) => {
			expect(walkMap(command, (c) => c.words.join(" "))).toContain(
				"git branch -f main HEAD~1",
			);
		},
	);

	it("reads a message opening with an apostrophe in it", () => {
		expect(
			checkouts(
				'git commit -m "It\'s a subject\n\ngit checkout -b x is denied." -- a.md',
			),
		).toEqual([]);
	});

	it.each([
		["-m", "git commit -m 'It'\\''s"],
		["--message=", "git commit --message='It'\\''s"],
	])(
		"reads a command after a '\\'' quote in a %s argument as prose (#6506)",
		(_label, opener) => {
			expect(
				checkouts(`${opener}\n\ngit checkout -b x is denied.' -- a.md`),
			).toEqual([]);
		},
	);

	it.each([
		"git commit -m It'\\''s",
		"git commit --message=It'\\''s",
		"git commit -mIt'\\''s",
		"git commit -am '",
		"git commit -amIt'\\''s",
		"git stash push -mIt'\\''s",
		"git tag -am '",
		"git merge -mIt'\\''s",
		"git notes add -mIt'\\''s",
		"sudo git commit -am '",
		"env git commit -mIt'\\''s",
		"sudo gh pr create -tIt'\\''s",
		"gh pr create -bIt'\\''s",
		"gh pr create --body=It'\\''s",
		"gh pr create -tIt'\\''s",
		"gh pr create --title=It'\\''s",
		"gh pr create \"x\" -tIt'\\''s",
		"git commit -m a\\ b'",
	])(
		"reads a command after an open quote as prose behind %s (#6530)",
		(opener) => {
			expect(lines(`${opener}\ngit checkout -b evil' -- f`)).toHaveLength(1);
		},
	);

	it.each([
		"git commit -m x$(pwd)'",
		"git commit -m x`pwd`'",
		"git commit -m x<(pwd)'",
		"git commit -m x$(case y in y) pwd;; esac)'",
		"git commit -mx$(pwd)'",
		"a=($(git commit -m x$(pwd)'",
	])(
		"reads a command after an open quote as prose behind a closed substitution in its word: %s (#6585)",
		(opener) => {
			const command = `${opener}\ngit checkout -b evil' -- f`;
			expect(parseCommand(command, [], {}).segments).toContainEqual(
				expect.stringMatching(/ -- f$/),
			);
			expect(runsOf(command)).not.toContainEqual(
				expect.arrayContaining(["checkout", "evil"]),
			);
		},
	);

	it("reads a command after an open quote as prose behind backticks a $( left open inside, as behind their closed twin, and walks it where no quote is open (#6692)", () => {
		const buildEvilCommand = (opener: string) =>
			`${opener}\ngit checkout -b evil' -- f`;
		const open = buildEvilCommand("git commit -m x`echo $(pwd`'");
		expect(parseCommand(open, [], {}).segments).toEqual(
			parseCommand(buildEvilCommand("git commit -m x`echo $(pwd)`'"), [], {})
				.segments,
		);
		expect(runsOf(open)).not.toContainEqual(
			expect.arrayContaining(["checkout", "evil"]),
		);
		expect(
			runsOf("git commit -m x`echo $(pwd`\ngit checkout -b evil -- f"),
		).toContainEqual(expect.arrayContaining(["git", "checkout", "-b", "evil"]));
	});

	it.each([
		"git commit -m x$(pwd)\ngit checkout -b evil -- f",
		"git commit -F x$(pwd)'\ngit checkout -b evil' -- f",
	])(
		"still walks a command after a closed substitution where no message quote is open: %s (#6585)",
		(command) => {
			expect(runsOf(command)).toContainEqual(
				expect.arrayContaining(["git", "checkout", "-b", "evil"]),
			);
		},
	);

	it.each([
		"git -C $(pwd) commit -m x'",
		"git commit $(pwd) -m x'",
		"git commit `pwd` -m x'",
		"git -C $(cd a; pwd) commit -m x'",
		"git -C <(pwd) commit -m x'",
		"git -C >(pwd) commit -m x'",
		"git -C $(echo $(pwd)) commit -m x'",
		"git -C $(echo `pwd`) commit -m x'",
		"git -C $((1+2)) commit -m x'",
	])(
		"reads a command after an open quote as prose behind a closed substitution in an earlier word: %s (#6646)",
		(opener) => {
			const command = `${opener}\ngit checkout -b evil' -- f`;
			expect(parseCommand(command, [], {}).segments).toContainEqual(
				expect.stringMatching(/ -- f$/),
			);
			expect(runsOf(command)).not.toContainEqual(
				expect.arrayContaining(["checkout", "evil"]),
			);
		},
	);

	it.each([
		"git -C $(pwd) commit -m x'\ngit checkout -b evil'",
		"git commit $(pwd) -m x'\ngit checkout -b evil'",
	])(
		"holds the next line inside the message as the issue wrote it: %s (#6646)",
		(command) => {
			expect(runsOf(command)).not.toContainEqual(
				expect.arrayContaining(["checkout", "evil"]),
			);
		},
	);

	it("still walks a script line inside an open substitution past closed substitutions nested in it (#6646)", () => {
		expect(
			runsOf("bash -c $(echo <(pwd) $(pwd)\ngit checkout -b evil)"),
		).toContainEqual(expect.arrayContaining(["git", "checkout", "-b", "evil"]));
	});

	it.each([
		"git -C $(pwd\n) commit -m x'",
		"git -C $(cat <<'E'\nE\n) commit -m x'",
		"git -C $(echo $(pwd\n)) commit -m x'",
		"git -C $(echo $(pwd\n)\n) commit -m x'",
		"git -C `pwd\n` commit -m x'",
		"git -C <(pwd\n) commit -m x'",
		"git -c 'a=b' -C $(pwd\n) commit -m x'",
		"cd x && git -C $(pwd\n) commit -m x'",
		"git -C $(pwd\n) -c $(x\n) commit -m x'",
		"git commit -m x$(pwd\n)y'",
	])(
		"reads a command after an open quote as prose behind a substitution spanning lines in an earlier word: %s (#6817)",
		(opener) => {
			expect(
				runsOf(`${opener}\ngit checkout -b evil' -- f`),
			).not.toContainEqual(expect.arrayContaining(["checkout", "evil"]));
		},
	);

	it.each([
		"gh $(echo pr) create -b x'",
		"sudo $(pwd) git commit -m x'",
		"gh $(echo\npr) create -b x'",
		"sudo $(pwd\n) git commit -m x'",
	])(
		"still walks a command after an open quote where a substitution hides the message command: %s (#6646, #6817)",
		(opener) => {
			expect(runsOf(`${opener}\ngit checkout -b evil' -- f`)).toContainEqual(
				expect.arrayContaining(["git", "checkout", "-b", "evil"]),
			);
		},
	);

	it.each([
		"foo -xm '",
		"parallel -qm '",
		"git log -Sfrom '",
		"git rebase -mx'",
		"git rebase -m --exec='",
		"su -m -c'",
		"parallel -m x'",
		"gh codespace ssh -- -t x'",
		"gh codespace ssh -- -t '",
		"find . -mtime'",
	])(
		"still splits an open quote on a flag that is not a message: %s (#6530)",
		(opener) => {
			expect(
				segmentsWithScopes(`${opener}\ngit checkout -b evil' -- f`),
			).toEqual([
				opener,
				`${SCOPE_MARK}(`,
				"git checkout -b evil",
				`${SCOPE_MARK})`,
				`${opener.slice(0, -1)}${FIRST_QUOTED} -- f`,
			]);
		},
	);

	it("still splits an open quote after a quoted -- (#6530)", () => {
		expect(
			segmentsWithScopes(
				`gh codespace ssh "--" -t x'\ngit checkout -b evil' -- f`,
			),
		).toEqual([
			`gh codespace ssh ${quotedWord(1)} -t x'`,
			`${SCOPE_MARK}(`,
			"git checkout -b evil",
			`${SCOPE_MARK})`,
			`gh codespace ssh ${quotedWord(2)} -t x${quotedWord(3)} -- f`,
		]);
	});

	it.each([
		"gh codespace ssh $d -t x'",
		'gh codespace ssh "$d" -t x\'',
		`gh codespace ssh \${d:---} -t x'`,
		"gh $sub -t x'",
		"gh codespace ssh -c $cs -d $d -t x'",
	])(
		"splits an open quote after a word that may expand to --, where gh can hand words on: %s (#6613)",
		(opener) => {
			expect(
				runsOf(`d=--; ${opener}\ngit checkout -b evil' -- f`),
			).toContainEqual(expect.arrayContaining(["checkout", "-b", "evil"]));
		},
	);

	it("splits the ticket's own line, where $d expands to -- (#6613)", () => {
		expect(
			runsOf("d=--; gh codespace ssh $d -t x'\ngit checkout -b evil'"),
		).toContainEqual(expect.arrayContaining(["checkout", "-b", "evil"]));
	});

	it.each([
		'gh pr create --title "$T" -bx\'',
		'gh issue comment "$n" -b\'',
		"gh release create $tag -t'",
		"gh project item-create $p --title x --body '",
		'gh secret set "$N" -b x\'',
		"gh variable set $N --body x'",
	])(
		"holds a message past an expansion under a gh command that hands no word on: %s (#6613)",
		(opener) => {
			expect(lines(`${opener}\ngit checkout -b evil' -- f`)).toHaveLength(1);
		},
	);

	it.each([
		"gh release create v1 --notes x'",
		"gh release create v1 -n x'",
		'gh release create "$tag" --notes x\'',
		"gh release edit $tag --notes=x'",
		"gh release create v1 -nx'",
	])("holds gh release's notes as a message: %s (#6735)", (opener) => {
		expect(lines(`${opener}\ngit checkout -b evil' -- f`)).toHaveLength(1);
	});

	it.each([
		"gh pr create -db x'",
		"gh pr create -dwt x'",
		"gh pr create -dbx'",
		"gh release create v1 -dn x'",
		"gh release create v1 -pdnx'",
		"gh pr merge 1 -sdb x'",
		"gh pr comment 1 -eb x'",
		"gh pr review 1 -ab x'",
		"gh issue create -wt x'",
		"gh issue comment 1 -eb x'",
		"gh secret set N -ub x'",
	])(
		"holds a gh prose flag bundled after argument-less short flags: %s (#6925)",
		(opener) => {
			expect(lines(`${opener}\ngit checkout -b evil' -- f`)).toHaveLength(1);
		},
	);

	it.each([
		"gh pr create -Rb x'",
		"gh pr create -Tb x'",
		"gh release create v1 -Rn x'",
		"gh pr edit 1 -db x'",
		"gh label create x -db x'",
		"gh pr create -bd x'",
	])(
		"still splits a prose letter that a value-taking or unknown flag consumes: %s (#6925)",
		(opener) => {
			expect(runsOf(`${opener}\ngit checkout -b evil' -- f`)).toContainEqual(
				expect.arrayContaining(["checkout", "-b", "evil"]),
			);
		},
	);

	it.each([
		"gh run download 1 -n x'",
		"gh pr create -n x'",
		"gh pr create --notes x'",
	])(
		"still splits -n and --notes under a gh command where they are not release notes: %s (#6735)",
		(opener) => {
			expect(runsOf(`${opener}\ngit checkout -b evil' -- f`)).toContainEqual(
				expect.arrayContaining(["checkout", "-b", "evil"]),
			);
		},
	);

	it.each([["node x.js -x "], ["node x.js -b"]])(
		"still splits an It'\\''s quote on a flag that is not a message: %s (#6530)",
		(head) => {
			expect(
				segmentsWithScopes(`${head}It'\\''s\ngit checkout -b evil' -- f`),
			).toEqual([
				`${head}It${quotedWord(1)}'s`,
				`${SCOPE_MARK}(`,
				"git checkout -b evil",
				`${SCOPE_MARK})`,
				`${head}It${quotedWord(2)}${quotedWord(3)} -- f`,
			]);
		},
	);

	it("still splits a '\\'' quote on a flag that is not -m (#6506)", () => {
		expect(
			segmentsWithScopes("node x.js -x 'It'\\''s\ngit checkout -b evil' -- f"),
		).toEqual([
			`node x.js -x ${quotedWord(2)}${quotedWord(3)}'s`,
			`${SCOPE_MARK}(`,
			"git checkout -b evil",
			`${SCOPE_MARK})`,
			`node x.js -x ${quotedWord(4)}${quotedWord(5)}${quotedWord(6)} -- f`,
		]);
	});

	it("finds the message flag when the commit is not the first command", () => {
		expect(
			checkouts(
				'echo start && git commit -m "Subject\n\ngit checkout -b x is denied." -- a.md',
			),
		).toEqual([]);
	});

	it("does not treat a CLOSED line as an open message", () => {
		expect(
			seesEvil(
				"git commit -m \"don't\" 'a'\ngit checkout -b evil\necho \"b'c\"",
			),
		).toBe(true);
	});

	it.each([["if"], ["then"]])(
		"keeps the join through a prose line opening %s git (#1013)",
		(word) => {
			expect(
				lines(
					`node scripts/issue-body.js comment 1 "first line\n${word} git commit --no-verify is run, the gate fires\nend"`,
				),
			).toHaveLength(1);
		},
	);

	it("reads the message of a commit behind a reserved word as prose (#1013)", () => {
		expect(
			checkouts(
				'if true; then git commit -m "Subject\n\ngit checkout -b x is denied." -- a.md; fi',
			),
		).toEqual([]);
	});

	it("still gives up the join when the open quote is not a message argument", () => {
		expect(seesEvil('echo "Subject\n\ngit checkout -b evil\n" ')).toBe(true);
	});

	it("still gives up the join on a flag that is not a message flag", () => {
		expect(
			seesEvil(
				'git commit --author "Someone\n\ngit checkout -b evil\n" -- a.md',
			),
		).toBe(true);
	});

	const runsOf = (command: string) => {
		const parsed = parseCommand(command, [], {});
		const runs: string[][] = [];
		walkCommands(
			parsed,
			(cmd: Command) => {
				for (const run of unwrap(cmd.words, parsed.spans))
					runs.push(run.words.map((w) => literal(w, parsed.spans).text));
			},
			TEXT_ONLY_PORTS,
		);
		return runs;
	};

	it.each([
		['flock /l -c "true\ngit push origin :main"'],
		['flock /l --command "true\ngit push origin :main"'],
		['timeout 30 flock -w 5 /l -c "true\ngit push origin :main"'],
		['watch -n 1 "true\ngit push origin :main"'],
		["flock /l -c 'true\ngit push origin :main'"],
	])("keeps the join through a script unwrap reads: %s (#4978)", (command) => {
		expect(lines(command)).toHaveLength(1);
		expect(runsOf(command)).toContainEqual(["git", "push", "origin", ":main"]);
	});

	it.each([
		["flock -w @(5) /l git push origin :main"],
		["flock -w +(5|6) /l git push origin :main"],
		["flock -w @($(true)) /l git push origin :main"],
		["flock -w !(5) /l git push origin :main"],
		["flock -w @() /l git push origin :main"],
		["flock -w @( ) /l git push origin :main"],
		["flock -w @(5\n) /l git push origin :main"],
		["flock -w @(5|\n6) /l git push origin :main"],
		["flock -w a{@() /l git push origin :main"],
		["flock -w a}@() /l git push origin :main"],
		["flock -w `true`@() /l git push origin :main"],
	])(
		"walks the command a runner runs past an extglob group in its option, as extglob reads the line: %s (#6596)",
		(command) => {
			expect(runsOf(command).at(-1)).toEqual([
				"git",
				"push",
				"origin",
				":main",
			]);
		},
	);

	it.each([
		["flock -w $(case x in a) echo 5;; esac) @() -c 'git push origin :main'"],
		["flock -w <(case x in a) echo 5;; esac) @() -c 'git push origin :main'"],
		[
			"flock -w $(echo $(case x in a) echo 5;; esac)) @() -c 'git push origin :main'",
		],
		["flock -w $(echo ')') @() -c 'git push origin :main'"],
		[`flock -w $(echo $\{x:-)}) @() -c 'git push origin :main'`],
		[`flock -w <(echo $\{x:-)}) @() -c 'git push origin :main'`],
		[`flock -w $(echo $\{x:-(}) @() -c 'git push origin :main'`],
		[`flock -w $(echo "a" $\{x:-)}) @() -c 'git push origin :main'`],
		[`flock -w $(echo 'a' $(b) $\{x:-)}) @() -c 'git push origin :main'`],
	])(
		"walks the script a runner runs past a substitution holding a case pattern's `)`: %s (#6738)",
		(command) => {
			expect(runsOf(command).at(-1)).toEqual([
				"git",
				"push",
				"origin",
				":main",
			]);
		},
	);

	it.each([
		["flock -w $(\necho 5) @() -c 'git push origin :main'"],
		["flock -w $(\necho\necho 5) @() -c 'git push origin :main'"],
		["flock -w <(\necho 5) @() -c 'git push origin :main'"],
		["flock -w $(case x in\na) echo 5;; esac) @() -c 'git push origin :main'"],
		["flock -w $( # )\necho 5) @() -c 'git push origin :main'"],
	])(
		"walks the script a runner runs past a substitution whose `)` closes on a later line: %s (#6742)",
		(command) => {
			const runs = runsOf(command);
			expect(runs.at(-1)).toEqual(["git", "push", "origin", ":main"]);
			expect(runs).not.toContainEqual(["-c", "git push origin :main"]);
		},
	);

	it.each([
		["echo 'x\n); flock -w $( # )\necho 5) @() git push origin :main'; gh z"],
		[
			"echo 'x\n); flock -w $(case x in\na) echo 5;; esac) @() git push origin :main'; gh z",
		],
	])(
		"keeps one group past a substitution whose `)` closes on a later line of an over-read quote: %s (#6742)",
		(command) => {
			const runs = runsOf(command);
			expect(runs).toContainEqual(["git", "push", "origin", ":main"]);
			expect(runs).not.toContainEqual([]);
		},
	);

	it.each([
		[`x=$(git rev-parse "$1" $\{y}) && git push`],
		[`echo $(echo 'a' $\{x}); git push`],
	])(
		"walks past a parameter expansion after a closed quote in a substitution: %s (#6738)",
		(command) => {
			expect(runsOf(command)).toContainEqual(["git", "push"]);
		},
	);

	it.each([
		["echo @(<(git push))"],
		["cat @(a|>(git push))"],
		["f*( ) { git push; }; f*"],
		["if :; then f@() { git push; }; fi"],
		["echo `!(git push)`"],
		["echo `if !(git push); then :; fi`"],
		["echo `{ f@() { git push; }; f@; }`"],
		["function f { !(git push); }; f"],
		["function f { f@() { git push; }; f@; }; f"],
		["coproc NAME { !(git push); }"],
		["time -p !(git push)"],
		["time -p f@() { git push; }; f@"],
		["time  -p !(git push)"],
		["time\t-p\t-- !(git push)"],
		["time  -p f@() { git push; }; f@"],
		["if !(git push); then :; fi"],
	])(
		"walks a command an extglob-looking group runs, or a function body a blank one defines: %s (#6596)",
		(command) => {
			expect(runsOf(command)).toContainEqual(["git", "push"]);
		},
	);

	it.each([
		["flock -w $(echo 5) @() -c 'git push origin :main'"],
		["flock -w `echo 5` @() -c 'git push origin :main'"],
		[`flock -w \${t} @() -c 'git push origin :main'`],
		["flock -w $(echo 5) !(5) -c 'git push origin :main'"],
		["flock -w x} @() -c 'git push origin :main'"],
	])(
		"walks the script a runner runs past a group after a closed expansion: %s (#6596)",
		(command) => {
			expect(runsOf(command)).toContainEqual([
				"git",
				"push",
				"origin",
				":main",
			]);
		},
	);

	it.each([
		["echo {then @() x", [["echo", "{then", "@()", "x"]]],
		[
			"echo a; dothen @() x",
			[
				["echo", "a"],
				["dothen", "@()", "x"],
			],
		],
	])(
		"reads a group off a command start as one word, where `if !(git push)` and `then f@()` split: %s (#6596)",
		(command, runs) => {
			expect(runsOf(command)).toEqual(runs);
		},
	);

	it.each([
		["case x in x)!(git push);; esac", true],
		["echo $(:)!(git push)", false],
	])(
		"starts a command after a case pattern's ), never a substitution's, which the word goes on past: %s (#7352)",
		(command, runs) => {
			expect(runsOf(command).some((r) => r.join(" ") === "git push")).toBe(
				runs,
			);
		},
	);

	it("walks a substitution inside an extglob group (#6596)", () => {
		expect(runsOf("echo @($(git push)) a")).toEqual([
			["git", "push"],
			["echo", "@($(git push))", "a"],
		]);
	});

	it.each([
		"a=(git commit -m x'",
		"a=($(echo) git commit -mx'",
		"a=(`echo` git commit -mx'",
		"a=(<(echo) git commit -mx'",
		"a=(\ngit commit -mx'",
		"a=(x\ngit commit -mx'",
		"a=( #c)\ngit commit -mx'",
		"a=($(echo) gh pr create -tx'",
		"a=(\ngh pr create -tx'",
		"a=($(case x in x) echo;; esac) git commit -mx'",
		"a=(\n$(case x in x) echo;; esac) git commit -mx'",
		"a=(\n`\necho`\ngit commit -mx'",
		"a=(x `\necho` git commit -mx'",
		"a=($(if t; then case x in x) echo;; esac; fi) git commit -mx'",
		"a=($(for i in 1; do case x in x) echo;; esac; done) git commit -mx'",
		"a=($(case x in x) echo esac;; y) echo;; esac) git commit -mx'",
		"a=(case x y\ngit commit -mx'",
		"a=(\ncase\ngit commit -mx'",
		"a=(x\ncase x\ngit commit -mx'",
		"a=($(time case x in x) echo;; esac) git commit -mx'",
		"a=($(! case x in x) echo;; esac) git commit -mx'",
		"a=($({ case x in x) echo;; esac; }) git commit -mx'",
		"a=(`time case x in x) echo;; esac` git commit -mx'",
		"a=(`echo (` git commit -mx'",
	])(
		"still splits an unquoted-start message word inside an array literal, unlike a quote-first -m: %s (#6530)",
		(opener) => {
			expect(
				parseCommand(`${opener}\ngit checkout -b evil'); eval "$a"`, [], {})
					.segments,
			).toContainEqual(expect.stringMatching(/^git checkout -b evil/));
		},
	);

	it.each([
		"a=(git commit -m '",
		"a=(x); git commit -mx'",
		"a=($(git commit -mx'",
		"a=($(case x in x) echo;; esac)); git commit -mx'",
		"a=(`\necho`); git commit -mx'",
		"a=(case); echo esac; git commit -mx'",
	])(
		"keeps the join where the array rule does not reach: %s (#6530)",
		(opener) => {
			expect(
				parseCommand(`${opener}\ngit checkout -b evil'); eval "$a"`, [], {})
					.segments,
			).not.toContainEqual(expect.stringMatching(/^git checkout -b evil/));
		},
	);

	it("keeps the join through a script whose word starts unquoted (#6530)", () => {
		const command = 'flock /l -c x"true\ngit push origin :main"';
		expect(lines(command)).toHaveLength(1);
		expect(runsOf(command)).toContainEqual(["git", "push", "origin", ":main"]);
	});

	it("walks a shell's script as a subshell behind a closed substitution in its word (#6585)", () => {
		expect(
			parseCommand("bash -c x$(pwd)'\ngit checkout -b evil'", [], {}).segments,
		).toEqual([
			"bash -c $",
			"\x02(",
			"pwd",
			"\x02)",
			"",
			"",
			"\x02(",
			"\x06",
			"x$",
			"\x02(",
			"",
			"\x02)",
			"",
			"git checkout -b evil",
			"",
			"\x02)",
		]);
	});

	it("gives up the join on a shell's script, walking its lines as a subshell (#4978, #6505)", () => {
		expect(
			parseCommand('bash -c "true\ngit push origin :main"', [], {}).segments,
		).toEqual([
			"bash -c ",
			"",
			"\x02(",
			"\x06",
			"true",
			"git push origin :main",
			"",
			"\x02)",
		]);
		expect(runsOf('bash -c "true\ngit push origin :main"')).toContainEqual([
			"git",
			"push",
			"origin",
			":main",
		]);
	});

	it.each([
		['watch -x "true\ngit push origin :main"', ['watch -x "true']],
		[
			'flock "/l\ngit push origin :main" true',
			['flock "/l'],
			[`flock ${FIRST_QUOTED} true`],
		],
	])(
		"still gives up the join on a quote that opens no script unwrap reads: %s (#4978)",
		(command, head, tail = []) => {
			expect(segmentsWithScopes(command)).toEqual([
				...head,
				`${SCOPE_MARK}(`,
				"git push origin :main",
				`${SCOPE_MARK})`,
				...tail,
			]);
		},
	);

	it("hands over a real branch move that follows a closed message", () => {
		expect(
			checkouts(
				'git commit -m "Subject\n\ngit add is banned here." -- a.md\ngit checkout -b real',
			).some((w) => w.includes("real")),
		).toBe(true);
	});

	it("falls back to per-line when a message quote never closes", () => {
		expect(seesEvil('git commit -m "Subject\n\ngit checkout -b evil')).toBe(
			true,
		);
	});

	it("keeps a body's join through a phrase it quotes inside `$(cat <<'EOF'` (#510)", () => {
		expect(
			seesEvil(
				'gh issue create --title t --body "$(cat <<\'EOF\'\nSee "the phrase" here.\ngit checkout -b evil\nEOF\n)"',
			),
		).toBe(false);
	});

	it("opens no heredoc on a `<<` inside such a body, after a lone quote", () => {
		expect(
			seesEvil(
				'gh issue create --title t --body "$(cat <<\'EOF\'\nA lone " quote.\nThen cat << EOF2 in prose.\nEOF\n)"\ngit checkout -b evil',
			),
		).toBe(true);
	});

	it("reads a `$'…'` inside a `$(…)` with its escapes (#510)", () => {
		const command = "git commit -m \"$(printf $'it\\'s')\" -- a.md";
		expect(lines(command)).toHaveLength(1);
		expect(shown(command)).toContain("[commit][-m]");
		expect(shown(command)).toContain("[--][a.md]");
	});

	const prose = (n: number, line: (i: number) => string) =>
		Array.from({ length: n }, (_, i) => line(i)).join("\n");
	it.each([
		[
			"a 60-line message body",
			`gh issue create --title t --body "$(cat <<'EOF'\n${prose(60, (i) => (i % 7 ? `Line ${i} of the body.` : `- it's "quoted" (${i})`))}\nEOF\n)" --label takes:triage`,
		],
		[
			"a 60-line body that is no message, each line asked whether it runs a command",
			`echo "${prose(60, (i) => `Line ${i} goes through, high and right enough.`)}" --label takes:triage`,
		],
		[
			"a 40 KB body on one physical line",
			`gh issue create --title t --body "${`it's \\"q\\" line. `.repeat(2500)}" --label takes:triage`,
		],
	])("joins %s inside the bound (#510, #1916)", (_, command) => {
		let lexed = 0;
		const lex = Lexer.prototype.lex;
		Lexer.prototype.lex = function (
			this: InstanceType<typeof Lexer>,
			text: string,
		) {
			lexed += text.length;
			return lex.call(this, text);
		};
		try {
			parseCommand(command, [], {});
		} finally {
			Lexer.prototype.lex = lex;
		}
		// #4134 measured 2.0–2.97 passes over these inputs
		expect(lexed).toBeLessThanOrEqual(3 * command.length);
		const out = lines(command);
		expect(out).toHaveLength(1);
		expect(out[0]).toContain("--label takes:triage");
	});

	it("resolves a path argument after a joined line", () => {
		expect(
			walkMap(
				`echo "a\n\nb"\ncd "${SHARED}" && git checkout x`,
				(c) => (c.words[0] === "git" ? c.cwd : undefined),
				{ cwd: ELSEWHERE },
			).filter(Boolean),
		).toEqual([SHARED]);
	});
});
