// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	normAbs,
	parseCommand,
	placeSegments,
	unmask,
	unsetText,
} from "./shell-parse.js";
import {
	quotedWord,
	repoWalk,
	seesEvil,
	WORKTREE,
	walkedRuns,
	walkMap,
	walkWritten,
	wordsOf,
} from "./shell-parse-testkit.ts";
import { literal, QUOTED, SCOPE_MARK } from "./shell-words.js";

describe("unmask", () => {
	it("puts a readable placeholder where a quoted span was", () => {
		expect(unmask(`git checkout ${QUOTED}`, [])).toBe('git checkout "…"');
	});

	it("replaces every span, not just the first", () => {
		expect(unmask(`a ${QUOTED} b ${QUOTED}`, [])).toBe('a "…" b "…"');
	});

	it("drops the leading whitespace the segment flattening leaves", () => {
		expect(unmask("   git status", [])).toBe("git status");
	});

	it("drops the trailing whitespace a backgrounding `&` leaves, an escaped space kept as the next case shows (#6490)", () => {
		expect(unmask("git status  ", [])).toBe("git status");
	});

	it("keeps an escaped trailing space while dropping the whitespace after it (#6490)", () => {
		expect(unmask(`echo foo${quotedWord(0)}  `, ["\\ "])).toBe("echo foo\\ ");
	});

	it("leaves a segment with no quoted span alone", () => {
		expect(unmask("git status", [])).toBe("git status");
	});

	it("eats the index the masker glues on, so no sentinel byte reaches a human (mantahostels#183)", () => {
		const out = unmask(`cd ${QUOTED}12\x01 && git commit`, []);
		expect(out).toBe('cd "…" && git commit');
		expect(out.includes("\u0001")).toBe(false);
	});

	it("emits no trailing newline of its own", () => {
		expect(unmask("x", [])).toBe("x");
	});

	it("shows a held substitution as one, and a quoted span beside it as a quoted string (#6496)", () => {
		expect(
			unmask(`a${QUOTED}0\x01b ${QUOTED}1\x01 ${QUOTED}2\x01 ${QUOTED}3\x01`, [
				"$(true)",
				"`date`",
				'"x y',
				"$((1+2))",
			]),
		).toBe('a$(…)b `…` "…" $((1+2))');
	});
	it("shows a held process substitution as `<(…)` or `>(…)` (#6509)", () => {
		expect(
			unmask(`${QUOTED}0\x01 ${QUOTED}1\x01`, ["<(git push)", ">(tee x)"]),
		).toBe("<(…) >(…)");
	});
	it("shows a held extglob group as its sigil and a parenthesis (#6596)", () => {
		expect(unmask(`${QUOTED}0\x01 ${QUOTED}1\x01`, ["@(5)", "!(a|b)"])).toBe(
			"@(…) !(…)",
		);
	});
});

describe("normAbs (mantahostels#3315)", () => {
	it("drops a `.` segment", () => {
		expect(normAbs("/repo/./docs/a.md")).toBe("/repo/docs/a.md");
	});

	it("collapses a doubled slash", () => {
		expect(normAbs("/repo//docs///a.md")).toBe("/repo/docs/a.md");
	});

	it("pops the previous segment on `..`", () => {
		expect(normAbs("/repo/sub/../docs/a.md")).toBe("/repo/docs/a.md");
	});

	it("does not walk above the root", () => {
		expect(normAbs("/../../a.md")).toBe("/a.md");
	});

	it("strips a trailing slash", () => {
		expect(normAbs("/repo/docs/")).toBe("/repo/docs");
	});

	it("answers `/` for the root itself", () => {
		expect(normAbs("/")).toBe("/");
	});

	it("does not glob a segment named `*`", () => {
		expect(normAbs("/repo/*/a.md")).toBe("/repo/*/a.md");
	});

	it("keeps a segment holding a space", () => {
		expect(normAbs("/repo/my docs/./a.md")).toBe("/repo/my docs/a.md");
	});

	it("is textual — the path need not exist", () => {
		expect(normAbs("/nowhere/./x")).toBe("/nowhere/x");
	});

	it("emits no trailing newline of its own", () => {
		expect(normAbs("/a")).toBe("/a");
	});
});

describe("literal (mantahostels#284)", () => {
	const read = (text: string) => {
		const p = parseCommand(text, [], {});
		return literal(p.masked, p.spans);
	};

	it("puts a single-quoted span back verbatim", () => {
		expect(read("-f query='mutation{updateIssue}'")).toEqual({
			text: "-f query=mutation{updateIssue}",
			known: true,
			head: "-f query=mutation{updateIssue}",
		});
	});

	it("reads a word with no span at all straight through", () => {
		expect(literal("-f state=closed", [])).toEqual({
			text: "-f state=closed",
			known: true,
			head: "-f state=closed",
		});
	});

	it("keeps a $ inside a single-quoted span, which the shell would not expand", () => {
		expect(read("-f query='a $b c'")).toEqual({
			text: "-f query=a $b c",
			known: true,
			head: "-f query=a $b c",
		});
	});

	it("reports a double-quoted span carrying an expansion as only partly read", () => {
		expect(read('-f query="updateIssue($BODY)"')).toEqual({
			text: "-f query=updateIssue($BODY)",
			known: false,
			head: "-f query=updateIssue(",
		});
	});

	it("reports an unmasked $VAR as only partly read", () => {
		expect(literal("-f query=$Q", [])).toEqual({
			text: "-f query=$Q",
			known: false,
			head: "-f query=",
		});
	});

	it("drops a backslash-newline, bare or in a double-quoted span, as bash does (#3518)", () => {
		expect(literal("a\\\nb", []).text).toBe("ab");
		expect(literal(`${QUOTED}0\x01`, ['"a\\\nb']).text).toBe("ab");
	});

	it("reports a sentinel naming a span that was never recorded", () => {
		expect(literal(`x${QUOTED}9\x01`, []).known).toBe(false);
	});

	it("reads on from right after an unrecorded sentinel's prefix", () => {
		expect(literal(`x${QUOTED}9\x01y`, [])).toEqual({
			text: "x9\x01y",
			known: false,
			head: "x",
		});
	});

	it("reads a sentinel with no index as no span at all", () => {
		expect(literal(`a${QUOTED}\x01b`, ['"s'])).toEqual({
			text: "a\x01b",
			known: false,
			head: "a",
		});
	});

	it("reports an expansion standing before a span", () => {
		expect(literal(`$X${QUOTED}0\x01`, ["'a"])).toEqual({
			text: "$Xa",
			known: false,
			head: "",
		});
	});

	it.each([
		["refs/reviewed/$T", "refs/reviewed/"],
		["'a$b'\"c$d\"", "a$bc"],
		["pre`x`", "pre"],
		["refs/heads/ma\\in$X", "refs/heads/main"],
		['"a\\$b$c"', "a$b"],
	])("reads %s as far as %s before its first expansion (#3441)", (w, head) => {
		expect(read(w).head).toBe(head);
	});

	it.each([
		["\\$HOME", "$HOME"],
		['"\\`x\\`"', "`x`"],
	])("reads %s, its expansion escaped, as known text %s (#3518)", (w, text) => {
		expect(read(w)).toEqual({ text, known: true, head: text });
	});

	it.each([
		["refs/heads/ma\\in", "refs/heads/main"],
		["HEAD\\~1", "HEAD~1"],
		["a\\\\b", "a\\b"],
		["a\\'b", "a'b"],
		["'a\\b'", "a\\b"],
		['"a\\b"', "a\\b"],
		['"a\\$b\\`c\\"d\\\\e"', 'a$b`c"d\\e'],
		['"a\\\nb"', "ab"],
		['x\\\\"y"', "x\\y"],
	])("reads %s as bash does, %s (#3518)", (w, text) => {
		expect(read(w).text).toBe(text);
	});

	it.each([
		["refs/heads/{main,side}", "refs/heads/"],
		["a{1..3}", "a"],
		["x{a,{b}}", "x"],
		["{'a',b}", ""],
		["{x}y,main}", ""],
		["refs/heads/{}x,main}", "refs/heads/"],
	])(
		"reads %s, a brace group bash expands, only as far as %s (#3578)",
		(w, head) => {
			expect(read(w)).toMatchObject({ known: false, head });
		},
	);

	it.each([
		"HEAD@{1}..HEAD@{2}",
		"main@{u}",
		"{}",
		'"{"a,b}',
		"{a\\,b}",
		"{a','b}",
	])("reads %s, braces bash leaves alone, as known (#3578)", (w) => {
		expect(read(w).known).toBe(true);
	});

	it("leaves the spans it reads as they were", () => {
		const p = parseCommand("-f query='a b'", [], {});
		expect(literal(p.masked, p.spans).text).toBe("-f query=a b");
		expect(p.spans).toHaveLength(1);
	});
});

describe("unsetText", () => {
	it("is empty where no name led to the tree", () => {
		expect(unsetText([])).toBe("");
	});

	it("names one variable in the singular, with a blank line after", () => {
		expect(unsetText(["A"])).toBe(
			"`$A` is unset in this call; shell variables do not carry over between Bash calls.\n\n",
		);
	});

	it("names several once each, in the plural", () => {
		expect(unsetText(["A", "B", "A"])).toBe(
			"`$A`, `$B` are unset in this call; shell variables do not carry over between Bash calls.\n\n",
		);
	});
});

describe("the guarded heads stay git and gh (mantahostels#2346)", () => {
	const Heads = ["cp", "mv", "sed", "perl", "cat", "grep", "awk", "rm", "tee"];

	it.each(Heads)(
		"keeps a quoted prose line opening with %s inside its argument",
		(head) => {
			const command = `node scripts/issue-body.js comment 1 "Line one is prose.\n${head} docs/a docs/b was the write.\nnpm install left-pad was refused."`;
			expect(walkMap(command, (c) => c.words[0])).toEqual(["node"]);
		},
	);
});

describe("the lexer reads quotes, comments and heredocs as bash does", () => {
	it("comments out a word opening on #, and only to its line's end (#490, #510)", () => {
		expect(wordsOf("# git checkout x\ngit status")).toEqual([
			["git", "status"],
		]);
		expect(parseCommand('# c\necho "a\\', [], {}).segments).toEqual(
			parseCommand('\necho "a\\', [], {}).segments,
		);
	});

	it("closes a single quote on the first character of a later line (#490, #510)", () => {
		expect(parseCommand("echo 'a\n' b", [], {}).spans).toEqual(["'a\n"]);
	});

	it("reads one unclosed quote as one segment (#490, #510)", () => {
		expect(parseCommand("'", [], {}).segments).toEqual(["'"]);
	});

	it("reads on past a quoted $(…)'s close to the quote's own (#3375)", () => {
		expect(parseCommand('echo "$(a) b"', [], {}).spans).toEqual(['"$(a) b']);
	});

	it("closes a quoted $((…)) at its own brackets (#490, #510)", () => {
		expect(parseCommand('echo "$((1 + 2))"', [], {}).spans).toEqual([
			'"$((1 + 2))',
		]);
	});

	it("reads a here-string inside a quoted $(…) as no heredoc (#490, #510)", () => {
		expect(parseCommand('echo "$(cat <<< x)"', [], {}).spans).toEqual([
			'"$(cat <<< x)',
		]);
	});

	it("keeps a quoted $(…)'s heredoc body open to its terminator line (#490, #510)", () => {
		expect(
			parseCommand('echo "$(cat <<EOF\nx\n"\nEOF\n)"', [], {}).spans,
		).toEqual(['"$(cat <<EOF\nx\n"\nEOF\n)']);
	});
});

describe("the flatten splits brackets, backticks and joins", () => {
	it("runs a backtick pair as a subshell, whose cd moves nothing after it (#3375)", () => {
		expect(walkMap("echo `cd /tmp`; pwd", (c) => c.cwd)).toEqual([
			"/start",
			"/start",
			"/start",
		]);
	});

	it("joins a subshell's first command to the `(` (#4009)", () => {
		expect(
			repoWalk(`cd ${WORKTREE} && (git checkout x)`).calls.map((c) => c.tree),
		).toEqual([WORKTREE]);
	});

	it("keeps a `[[ … ]]` test whole, its `&&`, `||` and brackets splitting nothing (#6464)", () => {
		expect(walkMap("cd /b && [[ a && b ]]", (c) => c.words)).toEqual([
			["cd", "/b"],
			["[[", "a", "&&", "b", "]]"],
		]);
		const parsed = parseCommand("[[ a || ( b ) ]] && gh x", [], {});
		expect(parsed.segments).toEqual(["[[ a || ( b ) ]] ", " gh x"]);
		expect(parsed.joins).toEqual(["", "a"]);
		expect(
			parseCommand("if ! [[ a < b ]]; then c; fi", [], {}).segments,
		).toEqual(["if ! [[ a < b ]]", " then c", " fi"]);
		expect(parseCommand("[[ a || b ]] && gh x", [], {}).conditional).toBe(-1);
	});

	it("keeps a newline inside a `[[ … ]]` test from splitting it, and still places it (#6472)", () => {
		const spans = (typed: string) =>
			placeSegments(parseCommand(typed, [], {})).map(
				(p) => p && [p.from, p.to],
			);
		const command = "[[ a &&\n b ]] && gh x";
		expect(walkMap(command, (c) => c.words)).toEqual([
			["[[", "a", "&&", "b", "]]"],
			["gh", "x"],
		]);
		expect(parseCommand(command, [], {}).joins).toEqual(["", "a"]);
		expect(spans(command)).toEqual([
			[0, 14],
			[16, 21],
		]);
		expect(parseCommand("[[ a &&\n b ]] || gh x", [], {}).conditional).toBe(1);
		expect(parseCommand("[[ a ]]\ngh x", [], {}).segments).toEqual([
			"[[ a ]]",
			"gh x",
		]);
		expect(spans("[[ a && # c\n b ]] && gh x")).toEqual([
			[0, 18],
			[20, 25],
		]);
		expect(spans("[[ a &&\n # c\n b ]] || gh x")).toEqual([
			[0, 19],
			[21, 26],
		]);
	});

	it("ends a test at a `]]` a redirect is glued to, and holds nothing in an unclosed one (#6464)", () => {
		const heads = (command: string) => walkMap(command, (c) => c.words[0]);
		expect(heads("[[ a ]]>f && gh x && [[ b ]]")).toContain("gh");
		expect(heads("[[ a ]]<f && gh x && [[ b ]]")).toContain("gh");
		expect(heads("[[ a && gh x")).toEqual(["[[", "gh"]);
	});

	it("still walks a substitution inside a test, and splits a `[[` that is an argument (#6464)", () => {
		const heads = (command: string) => walkMap(command, (c) => c.words[0]);
		expect(heads("[[ a && $(cd x && git y) ]] && z")).toContain("git");
		expect(heads("[[ -n <(gh x || b) ]]")).toContain("gh");
		expect(heads("echo [[ a && b ]]")).toEqual(["echo", "b"]);
	});

	it("holds a test in a case arm, after `time -p` and after `coproc NAME`, never after a substitution's `)` (#6471)", () => {
		const arm = "case x in a) [[ a && b ]] && gh x;; esac";
		expect(walkMap(arm, (c) => c.words)).toContainEqual([
			"[[",
			"a",
			"&&",
			"b",
			"]]",
		]);
		expect(walkMap(arm, (c) => c.words[0])).toContain("gh");
		expect(parseCommand("time -p [[ a && b ]]", [], {}).segments).toHaveLength(
			1,
		);
		expect(parseCommand("coproc C [[ a && b ]]", [], {}).segments).toHaveLength(
			1,
		);
		expect(
			parseCommand("coproc C (x) [[ a && b ]]", [], {}).segments,
		).not.toHaveLength(1);
		expect(walkMap("echo $(x) [[ a && gh y ]]", (c) => c.words[0])).toContain(
			"gh",
		);
		expect(walkMap("echo if [[ a && gh y ]]", (c) => c.words[0])).toContain(
			"gh",
		);
	});

	it("counts a subshell's bracket lines ahead of the conditional (#328)", () => {
		expect(parseCommand("(a) || b", [], {}).conditional).toBe(5);
	});
});

describe("commandWords skips what runs ahead of the command", () => {
	it("skips `time`, and `exec`'s flags, `-a` alone taking a value (#1013)", () => {
		expect(wordsOf("time git status")).toEqual([["git", "status"]]);
		expect(wordsOf("exec -c git status")).toEqual([["git", "status"]]);
	});

	it("reads a line opening `exec` as no command in the line join (mantahostels#1818)", () => {
		expect(seesEvil('echo "a\nexec git checkout evil\nb"')).toBe(false);
	});

	it.each([
		"{ git checkout evil",
		"then git checkout evil",
		"(exec git checkout evil",
		"(if git checkout evil",
		"; exec git checkout evil",
		"| exec git checkout evil",
		"&& then git checkout evil",
	])(
		"reads a quoted line opening a reserved word as prose: %s (#6732)",
		(line) => {
			expect(seesEvil(`echo "a\n${line}\nb"`)).toBe(false);
		},
	);

	it.each([
		"cd /c; { git checkout evil",
		"cd /c; then git checkout evil",
		"cd /c; (exec git checkout evil",
		"cd /c && exec git checkout evil",
		"cd /c | exec git checkout evil",
	])(
		"walks a quoted line's reserved word after a separator, unlike one opening the line: %s (#6732)",
		(line) => {
			expect(seesEvil(`echo "a\n${line}\nb"`)).toBe(true);
		},
	);

	it.each([
		"env git checkout evil",
		"command git checkout evil",
		"sudo git checkout evil",
		"timeout 5 git checkout evil",
		"xargs git checkout evil",
		'bash -c "git checkout evil"',
	])(
		"walks a quoted line's wrapped guarded command after a separator, and reads one opening the line as prose: %s (#6767, #1013)",
		(wrapped) => {
			const runs = (line: string) => walkWritten(`echo 'a\n${line}\nb'`);
			expect(runs(`cd /c; ${wrapped}`)).toContain(wrapped);
			expect(runs(wrapped)).toEqual([expect.stringMatching(/^echo /)]);
		},
	);
});

describe("a double-quoted span's substitutions run as commands of their own", () => {
	it("lifts a $(…) past text before it, and one opening on a quote (#3375)", () => {
		expect(walkedRuns('echo "a $(git status)"')).toContain("git status");
		expect(parseCommand('echo "$("$G" status)"', [], {}).segments).toHaveLength(
			4,
		);
	});

	it("lifts a backtick pair, and reads one left open as an open $( (#3375, #6521)", () => {
		expect(walkedRuns('echo "`pwd`"')).toEqual(["pwd", `echo ${QUOTED}0\x01`]);
		expect(parseCommand('echo "a`b"; git push', [], {}).segments).toEqual([
			'echo "a$',
			`${SCOPE_MARK}(`,
			'b"',
			" git push",
		]);
		expect(walkedRuns('echo "a`b"; git push')).toEqual(
			walkedRuns('echo "a$(b"; git push'),
		);
	});

	it("lifts no command out of a quoted $((…)) (#3375)", () => {
		expect(walkedRuns('x="$((1 + 2))"')).toEqual([]);
	});
});

describe("a line continued or skipped as a heredoc body (#490)", () => {
	it("continues a line opening on a quote, then skips a heredoc body after it (#490)", () => {
		expect(seesEvil('"a" \\\nb\ncat <<EOF\ngit checkout evil\nEOF')).toBe(
			false,
		);
	});
});
