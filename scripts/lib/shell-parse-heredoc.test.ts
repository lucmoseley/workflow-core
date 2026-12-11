// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import { parseCommand, placeSegments } from "./shell-parse.js";
import {
	checkouts,
	expectWalkPastClose,
	FIRST_QUOTED,
	scriptTexts,
	seesEvil,
	shown,
	walkedRuns,
	walkWritten,
} from "./shell-parse-testkit.ts";
import { QUOTED, SCOPE_MARK, SENTINEL_BYTE } from "./shell-words.js";

describe("heredoc openers (mantahostels#201)", () => {
	const at = (command: string) => [
		...parseCommand(command, {}).heredocLines.keys(),
	];

	it.each([
		["a double-quoted string", 'echo "a\nb << EOF\nc"'],
		["a single-quoted string", "echo 'a\nb << EOF\nc'"],
		["the tab-stripping <<- form", 'echo "a\nb <<- EOF\nc"'],
		["a quoted delimiter", "echo \"a\nb <<'EOF'\nc\""],
	])("opens no heredoc from a << inside %s", (_label, prefix) => {
		expect(seesEvil(`${prefix}\ngit checkout -b evil`)).toBe(true);
	});

	it("names each body and terminator line in heredocLines (#2384)", () => {
		expect(at("cat <<'EOF'\na & b\nEOF\nnpm test")).toEqual([1, 2]);
		expect(at("gh api <<EOF\nx\nEOF\ngh api <<E2\ny\nE2")).toEqual([
			1, 2, 4, 5,
		]);
		expect(at('echo "a\nb << EOF\nc"\ntrue')).toEqual([]);
	});

	it("starts a body opened on a `((` line that closes as subshells after the failing line, as bash does (#6479)", () => {
		expect(at("((cat <<EOF\n x) ; y)\nEOF\nevil -x")).toEqual([2]);
		expect(at("echo $((1 +\n 2)); ((cat <<EOF\n x) ; y)\nEOF\nevil")).toEqual([
			3,
		]);
		expect(at("((cat <<EOF\n x) ; y) \\\n; z\nEOF\nevil")).toEqual([3]);
		expect(at("cat <<A; ((x <<B\nab\nA\n y) ; z)\nB\nevil")).toEqual([4, 5]);
		expect(
			parseCommand(
				'((cat <<EOF\n x) ; y)\nEOF\necho "a\nb" ; git push "c\nd"',
				{},
			)
				.segments.map((s) => s.trim())
				.filter((s) => s.startsWith("git")),
		).toEqual([`git push ${QUOTED}1${SENTINEL_BYTE}`]);
	});

	it("feeds a re-lexed `((` line's prefix to the nesting reader once (#6479)", () => {
		expect(at("x=$(echo $((1 +\n 2) ) )\ncat <<EOF\nEOF)\nevil\nEOF")).toEqual([
			3, 4, 5,
		]);
		expect(
			at("x=$(echo $((1 +\n 2) ) ) \\\n; true\ncat <<EOF\nEOF)\nevil\nEOF"),
		).toEqual([4, 5, 6]);
	});

	it("starts a body opened before multi-line arithmetic after the line it closes on (#6479)", () => {
		const subject = "cat <<EOF; echo $((1 +\n 2)); touch M\nbody\nEOF";
		expect(at(subject)).toEqual([2, 3]);
		expect(parseCommand(subject, {}).segments.at(-1)).toBe(" touch M");
		const twin =
			"((cat <<EOF\n echo A) ; echo B)\nbody\nEOF\n((cat <<EOF\n+1))\ngit push";
		expect(at(twin)).toEqual([2, 3]);
		expect(parseCommand(twin, {}).segments.at(-1)).toBe("git push");
	});

	it("reads heredocs opened inside a plain subshell in the order they open (#6479)", () => {
		expect(at("cat <<A; (cat <<B\nab\nA\nbb\nB\n)\necho EVIL")).toEqual([
			1, 2, 3, 4,
		]);
	});

	it("reads a process substitution's heredoc before the line's own, as $( does (#6479)", () => {
		const subject = "cat <<A; cat <(cat <<B\nb\nB\n)\na\nA\ngit push";
		expect(at(subject)).toEqual([1, 2, 4, 5]);
		expect(parseCommand(subject, {}).segments.at(-1)).toBe("git push");
	});

	it("still opens one from a << outside any string", () => {
		const out = shown("gh api <<EOF\ngit checkout evil\nEOF\ngh issue list");
		expect(out).not.toContain("[evil]");
		expect(out).toContain("[list]");
	});

	it("closes the carried span, so a later heredoc still opens", () => {
		expect(
			checkouts('echo "a\nb"\ngh api <<EOF\ngit checkout -b evil\nEOF'),
		).toEqual([]);
	});

	it("ends the carry at an opener, so a quote after the << leaks no further", () => {
		expect(
			checkouts(
				"gh api <<EOF   # don't\nx\nEOF\ngh api <<EOF2\ngit checkout -b evil\nEOF2",
			),
		).toEqual([]);
	});

	it("reads a heredoc body's own quotes as data, not as an open string", () => {
		expect(
			checkouts(
				"gh api <<EOF\nit's fine\nEOF\ngh api <<EOF\ngit checkout -b evil\nEOF",
			),
		).toEqual([]);
	});

	it("invents no opener by closing up the text a span leaves behind", () => {
		expect(seesEvil('echo a<"x"<b\ngit checkout -b evil')).toBe(true);
	});

	it("leaves an unterminated heredoc swallowing its tail, as the shell does", () => {
		expect(checkouts("gh api <<EOF\ngit checkout -b evil")).toEqual([]);
	});
});

describe("an unquoted heredoc body's substitutions (#6458)", () => {
	it.each([
		["$(…)", "cat <<EOF\n$(git push)\nEOF"],
		["a backtick", "cat <<EOF\n`git push`\nEOF"],
		["a tab-stripped body", "cat <<-EOF\n\t$(git push)\n\tEOF"],
		["an unterminated body", "cat <<EOF\n$(git push)"],
	])("walks %s ahead of the command that reads it", (_label, command) => {
		expect(walkedRuns(command)).toEqual(["git push", "cat"]);
	});

	it("walks them inside an assignment's $(…)", () => {
		expect(walkedRuns("x=$(cat <<EOF\n$(git push)\nEOF\n)")).toEqual([
			"git push",
			"cat",
		]);
	});

	it("walks them before the rest of the opener's line", () => {
		expect(
			walkedRuns("cat <<EOF && git status\na $(git push) b\nEOF\necho hi"),
		).toEqual(["git push", "cat", "git status", "echo hi"]);
	});

	it.each([
		["single-quoted", "cat <<'EOF'"],
		["partly quoted", 'cat <<E"O"F'],
		["escaped", "cat <<\\EOF"],
	])("leaves a %s delimiter's body as data", (_label, opener) => {
		expect(walkedRuns(`${opener}\n$(git push)\nEOF\ngit status`)).toEqual([
			"cat",
			"git status",
		]);
	});

	it("ends a body at a delimiter that is no bare name", () => {
		expect(walkedRuns("cat <<END-X\nhi\nEND-X\ngit push")).toEqual([
			"cat",
			"git push",
		]);
	});

	it("opens no heredoc from a << inside $[…] arithmetic", () => {
		expect(walkedRuns("echo $[1<<2]\ngit push")).toEqual([
			"echo $[1",
			"git push",
		]);
	});

	it("gives the body to its own opener past a heredoc a backtick closes", () => {
		expect(
			walkedRuns("x=`cat <<EOF`; cat <<A\n$(git push)\nA\ngit status"),
		).toEqual(["cat", "git push", "cat", "git status"]);
	});

	it("gives each later body to its own opener past openers a backtick closes", () => {
		const parsed = parseCommand(
			"x=`cat <<A <<B\nhi\nA`; cat <<C\n$(git push)\nC\ngit status",
			{},
		);
		const at = parsed.segments.indexOf("git push");
		expect(parsed.segments.slice(at + 1, at + 3)).toEqual([
			`${SCOPE_MARK})`,
			" cat <<C",
		]);
	});

	it.each([
		[
			"the same command",
			"cat <<A `cat <<B`",
			["git a", "cat", "cat `cat <<B`", "git push"],
		],
		[
			"a later command",
			"cat <<A; echo `cat <<B`",
			["git a", "cat", "cat", "echo `cat <<B`", "git push"],
		],
	])(
		"reads no body for a backtick-closed opener after a real one in %s",
		(_label, line, runs) => {
			expect(walkWritten(`${line}\n$(git a)\nA\ngit push`)).toEqual(runs);
		},
	);

	it("leaves an escaped $( in the body as data", () => {
		expect(walkedRuns("cat <<EOF\n\\$(git push)\nEOF")).toEqual(["cat"]);
	});

	it.each([
		["$(", "x=$(cat <<B", ")"],
		["a backtick", "x=`cat <<B", "`"],
	])(
		"reads an opener inside a %s left open before the outer one, as bash does",
		(_label, inner, close) => {
			expect(
				walkedRuns(
					`cat <<'A'; ${inner}\n$(git b)\nB\n${close}\n$(git a)\nA\ngit c`,
				),
			).toEqual(["cat", "git b", "cat", "git c"]);
		},
	);

	it("walks a quoted $(…) heredoc's body in its scope and a later body in its own (#6478)", () => {
		expect(
			parseCommand(
				'x="$(cat <<EOF\n$(git a)\nEOF\n)"; cat <<B\n$(git b)\nB\ngit status',
				{},
			).segments,
		).toEqual([
			`${SCOPE_MARK}(`,
			`${SCOPE_MARK}(`,
			"git a",
			`${SCOPE_MARK})`,
			"cat <<EOF",
			`${SCOPE_MARK})`,
			`x=${QUOTED}0\x01`,
			`${SCOPE_MARK}(`,
			"git b",
			`${SCOPE_MARK})`,
			" cat <<B",
			"git status",
		]);
	});

	it.each([
		["a quoted delimiter's", "<<'EOF'", "git push\n$(git a)", ["cat"]],
		["an unquoted delimiter's", "<<EOF", "git push $(git a)", ["git a", "cat"]],
	])(
		"reads %s body lines in a quoted $(…) as data, past their substitutions (#6478)",
		(_label, opener, body, inner) => {
			expect(
				walkedRuns(`x="$(cat ${opener}\n${body}\nEOF\n)"; git status`),
			).toEqual([...inner, "git status"]);
		},
	);

	it("gives no body to an opener the line reader read inside a quote (#6478)", () => {
		const parsed = parseCommand(
			'echo "a <<EOF\ngit push\n"; cat <<B\n$(git b)\nB\ngit status',
			{},
		);
		const at = parsed.segments.indexOf("git b");
		expect(parsed.segments.slice(at - 1, at + 3)).toEqual([
			`${SCOPE_MARK}(`,
			"git b",
			`${SCOPE_MARK})`,
			" cat <<B",
		]);
	});

	it("walks a body whose opener a line kept on its own hides in a quote under that opener (#6478, #6520)", () => {
		const parsed = parseCommand(
			'x="$(cat <<EOF\n$(git a)\nEOF\n)"; cat <<A; echo "\ngit log\n"\n$(git z)\nA\ngit s',
			{},
		);
		const at = parsed.segments.indexOf("git z");
		expect(parsed.segments.slice(at - 1, at + 3)).toEqual([
			`${SCOPE_MARK}(`,
			"git z",
			`${SCOPE_MARK})`,
			" cat <<A",
		]);
	});

	it("reads each opener's body in turn, expanding only the unquoted one", () => {
		expect(
			walkedRuns("cat <<A <<'B'\n$(git a)\nA\n$(git b)\nB\ngit status"),
		).toEqual(["git a", "cat", "git status"]);
	});

	it("places the lifted body's command in the body, and the opener's own segment on its line (#7455)", () => {
		const parsed = parseCommand("cat <<EOF\n$(git push)\nEOF", {});
		expect(placeSegments(parsed).map((p) => p && [p.from, p.to])).toEqual([
			null,
			[12, 20],
			null,
			[0, 9],
		]);
	});

	it.each([
		["a tab-stripped body", "cat <<-EOF\n\t$(git push)\n\tEOF", 14, 10],
		["a joined body line", "cat <<EOF\nx \\\n$(git push)\nEOF", 16, 9],
	])(
		"places %s's command where it is typed (#7590)",
		(_label, command, at, openerEnd) => {
			const parsed = parseCommand(command, {});
			expect(placeSegments(parsed).map((p) => p && [p.from, p.to])).toEqual([
				null,
				[at, at + 8],
				null,
				[0, openerEnd],
			]);
		},
	);

	it("places a body opened inside a backtick in the backtick's own lines, and skips them after (#7590)", () => {
		const parsed = parseCommand("echo `cat <<A\n$(git push)\nA\ngit push`", {});
		expect(placeSegments(parsed).map((p) => p && [p.from, p.to])).toEqual([
			[0, 5],
			null,
			null,
			[16, 24],
			null,
			[6, 13],
			[28, 36],
			null,
		]);
	});
});

describe("a heredoc body after a construct its opener's line leaves open (#6467)", () => {
	it("reads every opener on a line in order", () => {
		expect(
			walkedRuns("cat <<A <<B\ngit tag v1\nA\ngit tag v2\nB\ngit push"),
		).toEqual(["cat", "git push"]);
	});

	it.each([
		["a backtick", "y=`echo", "echo`", []],
		["a $(…)", "y=$(echo", "echo)", []],
		["a <(…)", "cat <(echo", "echo)", ["cat <(echo\ngit tag v1\nEOF\necho)"]],
	])(
		"reads %s opened after the opener before the body",
		(_l, open, close, outer) => {
			expect(
				walkWritten(`cat <<EOF; ${open}\ngit tag v1\nEOF\n${close}; git push`),
			).toEqual([
				"cat",
				"echo",
				"git tag v1",
				"EOF",
				"echo",
				...outer,
				"git push",
			]);
		},
	);

	it.each([
		["an unquoted ${…", dollarBrace("x:-\n"), [`echo ${FIRST_QUOTED}`]],
		["an old-style $[…", "$[1+\n2]", [`echo ${FIRST_QUOTED}`]],
		["a $[… holding a nested [", "$[a[1\n]]", [`echo ${FIRST_QUOTED}`]],
		[
			"a ${… holding a $(…",
			dollarBrace("x:-$(echo\n)"),
			["echo", `echo ${FIRST_QUOTED}`],
		],
		[
			"a ${… holding a backtick",
			dollarBrace("x:-`echo }\n`"),
			["echo }", `echo ${FIRST_QUOTED}`],
		],
		[
			"a ${… holding a $'…'",
			dollarBrace("x:-$'\\''\n"),
			[`echo ${FIRST_QUOTED}`],
		],
		[
			"a ${… holding a $'…' across the line",
			dollarBrace("x:-$'a\\'b\n'"),
			[`echo ${FIRST_QUOTED}`],
		],
		[
			"a ${… whose $'…' holds its closing brace",
			dollarBrace("x:-$'a\\'}'\n"),
			[`echo ${FIRST_QUOTED}`],
		],
		["a $[… holding a $'…'", "$[1+$'\\''\n]", [`echo ${FIRST_QUOTED}`]],
		[
			"a ${… holding an escaped $ before a '",
			dollarBrace("x:-\\$'\\'\n"),
			[`echo ${FIRST_QUOTED}`],
		],
		[
			"a $[… holding an escaped $ before a '",
			"$[1+\\$'\\'\n]",
			[`echo ${FIRST_QUOTED}`],
		],
	])(
		"holds the body past %s left open on the opener's line (#6495)",
		(_l, open, head) => {
			expect(
				walkedRuns(`cat <<A; echo ${open}; git tag v1\nbody\nA\ngit push`),
			).toEqual(["cat", ...head, "git tag v1", "git push"]);
		},
	);

	it.each([
		[
			"echo $[ $(git push) +\n1] x",
			["git push", "echo $[ $(git push) +\n1] x"],
		],
		["echo $[ `git push` +\n1] x", ["git push", "echo $[ `git push` +\n1] x"]],
		[
			`echo ${dollarBrace("x:-$(git push)\n")} z`,
			["git push", `echo ${dollarBrace("x:-$(git push)\n")} z`],
		],
		["echo $[1+\n2] z", ["echo $[1+\n2] z"]],
		["echo $((1+\n2)) z", ["echo $((1+\n2)) z"]],
		['echo "$((1+\n2))" z', ['echo "$((1+\n2))" z']],
		[
			"shopt -s extglob; echo @(a\nb) z",
			["shopt -s extglob", "echo @(a\nb) z"],
		],
	])(
		"walks and writes back an expansion closed on a later line: %j (#6761)",
		(command, walked) => {
			expect(walkWritten(command)).toEqual(walked);
		},
	);

	it.each([[dollarBrace("x")], ["$[1]"]])(
		"reads the next line as body after a %s closed on the opener's line (#6495)",
		(closed) => {
			expect(
				walkedRuns(`cat <<A; echo ${closed}\ngit tag v1\nA\ngit push`),
			).toEqual(["cat", `echo ${closed}`, "git push"]);
		},
	);

	it("starts the body after the line the substitution closes on", () => {
		expect(
			walkedRuns("cat <<EOF; y=`echo\ngit tag v1\necho`; git push\nhi\nEOF"),
		).toEqual(["cat", "echo", "git tag v1", "echo", "git push"]);
	});

	it.each([
		["a pattern", "y=$(case x in a) echo;;", ["cat", "echo"]],
		["a pattern before a group", "y=$(case x in a) (echo);;", ["cat", "echo"]],
		["an extglob pattern", "y=$(case x in @(a|b)) echo;;", ["cat", "echo"]],
		[
			"a pattern in a <(…)",
			"cat <(case x in a) echo;;",
			["cat", "echo"],
			["cat <(case x in a) echo;;\nesac; git tag v1)"],
		],
	])(
		"holds the body past %s's ) as it does past a $(…) opened after the opener (#6494)",
		(_l, open, head, outer = []) => {
			expect(
				walkWritten(`cat <<A; ${open}\nesac; git tag v1)\nbody\nA`),
			).toEqual([...head, "git tag v1", ...outer]);
		},
	);

	it("reads a heredoc opened inside the substitution first", () => {
		expect(
			walkedRuns("cat <<A; y=$(cat <<B\nb\nB\ngit tag v1\n)\na\nA"),
		).toEqual(["cat", "cat", "git tag v1"]);
	});

	it("reads the held body before a later opener's on the closing line", () => {
		expect(walkedRuns("cat <<A; y=$(echo\n); cat <<B\na\nA\nb\nB")).toEqual([
			"cat",
			"echo",
			"cat",
		]);
	});

	it.each([
		["$(…)", "$(echo\n)"],
		["backtick", "`echo\n`"],
	])("releases the body when a %s inside a group closes", (_l, sub) => {
		expect(
			walkedRuns(`cat <<A; (y=${sub}\ngit tag v1\nA\n); git push`),
		).toEqual(["cat", "echo", "git push"]);
	});

	it.each(["<", ">"])(
		"ends a body inside %s(…) where one inside $(…) ends",
		(sigil) => {
			expect(
				walkWritten(`cat ${sigil}(cat <<EOF\nx\nEOF )\ngit tag v1\n)`),
			).toEqual(["cat", `cat ${sigil}(cat <<EOF\nx\nEOF )`, "git tag v1"]);
		},
	);

	it("holds the body inside backticks too", () => {
		expect(walkedRuns("x=`cat <<A; y=$(echo\nb\n)\na\nA`")).toEqual([
			"cat",
			"echo",
			"b",
		]);
	});

	it("reads a quote left open as it reads one with no heredoc", () => {
		const quote = '"a\ngit tag v1\n"; git push';
		expect(walkedRuns(`cat <<EOF; y=${quote}\nEOF`)).toEqual([
			"cat",
			...walkedRuns(`y=${quote}`),
		]);
		expect(
			walkedRuns("cat <<EOF 'x\nbody\nEOF\necho a \\\ngit checkout evil"),
		).toEqual(["cat 'x", "body", "EOF", "echo a", "git checkout evil"]);
	});

	it("reads two openers on one line inside backticks in order", () => {
		expect(
			walkWritten("x=`echo $(cat <<A) ; cat <<EOF\nA\nhi\nEOF`\ngit tag b"),
		).toEqual(["cat", "echo $(cat <<A)", "cat", "git tag b"]);
	});

	it("closes backticks at a backtick inside a $(…) they hold", () => {
		expect(
			walkWritten(
				"x=`echo $(echo `; echo ok\ny=`cat <<EOF\nEOF ) ; git tag c\nEOF`",
			),
		).toEqual(["echo", "echo $(echo ", "echo ok", "cat"]);
	});
});

describe("a held substitution inside backticks (#6507)", () => {
	it("ends at the backticks' close", () => {
		expect(walkWritten("x=`echo $(echo `; echo ok")).toEqual([
			"echo",
			"echo $(echo ",
			"echo ok",
		]);
	});

	it("holds a substitution that closes before them whole", () => {
		expect(walkWritten("x=`cd $(y)z; w`")).toEqual(["y", "cd $(y)z", "w"]);
	});

	it("takes no bound from backticks that closed before it", () => {
		expect(
			walkWritten("x=`echo $(echo `; git reset $(echo `true`; echo --hard)"),
		).toEqual([
			"echo",
			"echo $(echo ",
			"true",
			"echo `true`",
			"echo --hard",
			"git reset $(echo `true`; echo --hard)",
		]);
	});

	it("walks what follows their close as the list's own, as it does after a closed one (#6546)", () => {
		expect(walkWritten("x=`echo $(echo `git push`)`")).toEqual([
			"echo",
			"echo $(echo ",
			"push`)`",
		]);
		expect(walkWritten("x=`echo $(a)`git push`)`")).toEqual([
			"a",
			"echo $(a)",
			"push`)`",
		]);
	});

	it.each([
		["a group", "x=`(echo $(echo `git push`)`", "x=`(echo $(a))`git push`)`"],
		[
			"a case pattern",
			"x=`case a in a) echo $(echo `git push`)`",
			"x=`case a in a) echo $(a)`git push`)`",
		],
	])(
		"walks the command after their close past %s they hold, as it does after a closed one (#6546)",
		(_l, open, closed) => expectWalkPastClose(open, closed),
	);

	it.each([
		[
			"a case pattern inside the substitution",
			"x=`echo $(case a in a) echo `git push`)`",
			"x=`echo $(case a in a) echo $(a))`git push`)`",
		],
		[
			"a case pattern in a group",
			"x=`(case a in a) echo $(echo `git push`)`",
			"x=`(case a in a) echo $(a))`git push`)`",
		],
	])(
		"walks the command after their close past %s, as it does after a closed one (#6681)",
		(_l, open, closed) => expectWalkPastClose(open, closed),
	);

	it("keeps a [[ … ]]'s || held past their close, as it does past a closed one (#6546)", () => {
		const tail = (command: string) => walkedRuns(command).slice(-2);
		expect(tail("[[ `echo $(echo ` == x || y ]] && git push")).toEqual(
			tail("[[ `echo $(a)` == x || y ]] && git push"),
		);
	});

	it("ends the command holding them at the ; after their close, past a case pattern in a group, as after a closed one (#6681)", () => {
		expect(
			walkWritten("echo `(case a in a) echo $(echo ` ; git push").slice(-2),
		).toEqual(["echo `(case a in a) echo $(echo `", "git push"]);
		expect(
			walkWritten("echo `(case a in a) echo $(a))` ; git push").slice(-2),
		).toEqual(["echo `(case a in a) echo $(a))`", "git push"]);
	});

	it("holds an unclosed substitution up to their close", () => {
		expect(walkWritten("x=`echo $(git push ; git tag a`; git tag b")).toEqual([
			"git push",
			"git tag a",
			"echo $(git push ; git tag a",
			"git tag b",
		]);
	});
});

describe("a backslash-newline in a heredoc body (#6470)", () => {
	it("joins it before matching an unquoted delimiter", () => {
		expect(walkedRuns("cat <<EOF\nx \\\nEOF\ngit push\nEOF")).toEqual(["cat"]);
	});

	it("ends the body at a delimiter the join completes", () => {
		expect(walkedRuns("cat <<EOF\n\\\nEOF\ngit push")).toEqual([
			"cat",
			"git push",
		]);
	});

	it("strips a <<- body's tabs from the joined line only", () => {
		expect(walkedRuns("cat <<-EOF\n\tx \\\n\tEOF\n\tEOF\ngit push")).toEqual([
			"cat",
			"git push",
		]);
	});

	it("walks a substitution the join completes", () => {
		expect(walkedRuns("cat <<EOF\n$(git \\\npush)\nEOF")).toEqual([
			"git push",
			"cat",
		]);
	});

	it("leaves an even run of backslashes unjoined", () => {
		expect(walkedRuns("cat <<EOF\nx \\\\\nEOF\ngit push")).toEqual([
			"cat",
			"git push",
		]);
	});

	it("joins it inside an assignment's $(…)", () => {
		expect(walkedRuns("x=$(cat <<EOF\nx \\\nEOF\ngit push\nEOF\n)")).toEqual([
			"cat",
		]);
	});

	it("leaves a quoted delimiter's backslash literal", () => {
		expect(walkedRuns("cat <<'EOF'\nx \\\nEOF\ngit push")).toEqual([
			"cat",
			"git push",
		]);
	});
});

describe("a second heredoc opened on one line inside a substitution (#6932)", () => {
	it.each([
		['echo "$(cat <<E <<F\nq\nE\n\'\nF\n)"', ["cat"]],
		['echo "$(cat <<E; cat <<F\nq\nE\n\'\nF\n)"', ["cat", "cat"]],
		['echo "$(cat <<E <<F\nq\nE\nr ) "\nF\n)"', ["cat"]],
		['echo "$(cat <<-E <<-F\n\tq\n\tE\n\t\'\n\tF\n)"', ["cat"]],
		['echo "$(cat <<E <<F <<G\nq\nE\nr\nF\n\'\nG\n)"', ["cat"]],
		["echo \"$(cat <<E <<'F'\nq\nE\n$(git push)\nF\n)\"", ["cat"]],
		["echo \"`cat <<E <<'F'\nq\nE\n$(git push)\nF\n`\"", ["cat"]],
		['echo "$(cat <<E <<F\nq\nE\n$(git push)\nF\n)"', ["git push", "cat"]],
		["echo \"$(cat <<''\nq\n\n)\"", ["cat"]],
		["echo \"$(cat <<'' <<E\nq\n\n'\nE\n)\"", ["cat"]],
		["echo \"`cat <<'' <<E\nq\n\n'\nE\n`\"", ["cat"]],
	])(
		"reads each body as data under its own delimiter: %j",
		(command, opened) => {
			expect(walkWritten(`${command}; git s`)).toEqual([
				...opened,
				command,
				"git s",
			]);
		},
	);

	it.each([
		['echo "$(flock "a\nb" cat <<E <<F\nq\nE\nr\nF\n)', ['flock "$_" cat']],
		[
			'echo "$(flock "a\nb" cat <<E; cat <<F\nq\nE\nr\nF\n)',
			['flock "$_" cat', "cat"],
		],
	])(
		"reads each body as data on the per-line fallback: %j",
		(unclosed, opened) => {
			expect(walkWritten(`${unclosed}"; echo "\ngit s"`)).toEqual([
				'flock "a',
				"b",
				unclosed,
				...opened,
				'echo "$()',
				'echo "',
				"git s",
			]);
		},
	);

	it("hands each body to its own opener, in order, on the per-line fallback", () => {
		expect(
			scriptTexts(
				'echo "$(flock "a\nb" bash <<E; bash <<F\ngit push\nE\ngit status\nF\n)"; echo "\ngit s"',
			).flat(),
		).toEqual(["git push", "git status"]);
	});
});
