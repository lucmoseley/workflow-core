// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import { asWritten, parseCommand, placeSegments } from "./shell-parse.js";
import {
	placedTexts,
	quotedWord,
	walkedRuns,
	walkMap,
	writtenSegments,
} from "./shell-parse-testkit.ts";
import { literal, QUOTED, SCOPE_MARK } from "./shell-words.js";

describe("an escaped quote in a backtick beside a quoted } (#8319)", () => {
	const echoedPush = '`echo \\"a; git push b\\"`';
	const unquotedPush = '`echo \\"a" ; git push b; "\\"`';
	const segmentsOf = (command: string) => parseCommand(command, {}).segments;

	it("finds the git push an operand's backtick runs, after a quoted } as without one", () => {
		const segments = segmentsOf(`echo "${dollarBrace(`x:-"}"${echoedPush}`)}"`);
		expect(segments).toContain(` git push b${quotedWord(2)}`);
		expect(segments).toEqual(
			segmentsOf(`echo "${dollarBrace(`x:-${echoedPush}`)}"`),
		);
	});

	it.each([
		`echo "${echoedPush}"`,
		`echo "${dollarBrace('x:-"}"')}${echoedPush}"`,
	])("keeps a git push bash only echoes in one quoted word: %j", (command) => {
		expect(segmentsOf(command)).toEqual([
			`${SCOPE_MARK}(`,
			`echo ${quotedWord(1)}`,
			`${SCOPE_MARK})`,
			`echo ${quotedWord(0)}`,
		]);
	});

	it("reads a backtick after the operand's closing } as double-quoted", () => {
		expect(
			segmentsOf(`echo "${dollarBrace('x:-"}"')}${unquotedPush}"`),
		).toContain(" git push b");
	});
});

describe("a quoted backtick substitution (#6521)", () => {
	it("walks a quoted backtick heredoc's body in its scope, then the next command (#6521)", () => {
		expect(
			parseCommand('x="`cat <<EOF\n$(git a)\nEOF\n`"; git s', {}).segments,
		).toEqual([
			`${SCOPE_MARK}(`,
			`${SCOPE_MARK}(`,
			"git a",
			`${SCOPE_MARK})`,
			"cat <<EOF",
			`${SCOPE_MARK})`,
			`x=${QUOTED}0\x01`,
			" git s",
		]);
	});

	it("reads each of a line's heredocs in a quoted backtick substitution as body (#6521)", () => {
		expect(
			parseCommand('x="`cat <<A <<B\n$(git a)\nA\n$(git b)\nB\n`"; git s', {})
				.segments,
		).toEqual([
			`${SCOPE_MARK}(`,
			`${SCOPE_MARK}(`,
			"git a",
			`${SCOPE_MARK})`,
			`${SCOPE_MARK}(`,
			"git b",
			`${SCOPE_MARK})`,
			"cat <<A <<B",
			`${SCOPE_MARK})`,
			`x=${QUOTED}0\x01`,
			" git s",
		]);
	});

	it.each([
		['x="`git a\ngit b`"; git s', 'x="$(git a\ngit b)"; git s'],
		[
			'x="`cat <<EOF\nhi\nEOF\ngit b`"; git s',
			'x="$(cat <<EOF\nhi\nEOF\ngit b)"; git s',
		],
		['git commit -m "a `b\ngit push`"', 'git commit -m "a $(b\ngit push)"'],
		[
			'gh issue create --body "see `foo\ngit push` here"; git s',
			'gh issue create --body "see $(foo\ngit push) here"; git s',
		],
		[
			'x="`echo\ngit a \\`git push\\` d`"; git s',
			'x="$(echo\ngit a `git push` d)"; git s',
		],
		[
			'git commit -m "`echo\ngit a \\"; git push; \\"`"',
			'git commit -m "$(echo\ngit a "; git push; ")"',
		],
		[
			"git commit -m \"`echo\ngit a '\\`b\\`'`\"",
			"git commit -m \"$(echo\ngit a '`b`')\"",
		],
		[
			'git commit -m "`echo\ngit a \\`git push\\` d`"',
			'git commit -m "$(echo\ngit a `git push` d)"',
		],
		[
			'gh issue comment 1 --body "`cat <<EOF\n$(git a)\nEOF\n`"; git s',
			'gh issue comment 1 --body "$(cat <<EOF\n$(git a)\nEOF\n)"; git s',
		],
	])(
		"reads the multi-line quoted backtick span in %j as its $(…) twin (#6521, #6582)",
		(backticks, dollar) => {
			expect(parseCommand(backticks, {}).segments).toEqual(
				parseCommand(dollar, {}).segments,
			);
		},
	);

	it.each([
		'echo `echo git a \\"; git push; \\"`; git s',
		`echo \${x:-\`echo git a \\"; git push; \\"\`}; git s`,
		`echo "\${x:-\`echo git a \\"; git push; \\"\`}"; git s`,
		`echo \${x:-\`echo\ngit a \\"; git push; \\"\`}; git s`,
		`echo "\${x:-\`echo\ngit a \\"; git push; \\"\`}"; git s`,
	])(
		'keeps \\" in backticks not directly in double quotes, walking the run it ends in %j (#6521)',
		(command) => {
			expect(parseCommand(command, {}).segments).toContain(" git push");
		},
	);

	it("reads a backtick span in a quoted parameter expansion as that expansion's, joining its lines (#6521)", () => {
		expect(
			parseCommand(
				`echo "\${x:-\`echo\ngit a \\"; git push; \\"\`}"; git s`,
				{},
			).segments,
		).toEqual([
			`${SCOPE_MARK}(`,
			"echo",
			`git a ${quotedWord(1)}`,
			" git push",
			` ${quotedWord(2)}`,
			`${SCOPE_MARK})`,
			`echo ${QUOTED}0\x01`,
			" git s",
		]);
	});

	it("reads a double quote inside a quoted backtick substitution as the command's (#6521)", () => {
		expect(parseCommand('x="`git log "a b"`"; git s', {}).segments).toEqual([
			`${SCOPE_MARK}(`,
			`git log ${QUOTED}1\x01`,
			`${SCOPE_MARK})`,
			`x=${QUOTED}0\x01`,
			" git s",
		]);
	});

	it.each([
		["echo `echo \\`gh z\\``", "echo $(echo $(gh z))"],
		["echo `echo \\$(gh z)`", "echo $(echo $(gh z))"],
		["x=`cd \\$HOME; gh y`", "x=$(cd $HOME; gh y)"],
		["echo `echo \\\\`; gh q", "echo $(echo \\\\); gh q"],
		[
			"echo `echo \\`true || D=/tmp; cd $D; gh z\\``",
			"echo $(echo $(true || D=/tmp; cd $D; gh z))",
		],
		["x=`cd a\\\\ b; gh y`", "x=$(cd a\\ b; gh y)"],
		["x=`cd a\\\\x; gh y`", "x=$(cd a\\x; gh y)"],
	])(
		"reads %j's unquoted backtick body after bash's backslash pass, as its $(…) twin (#6636)",
		(backticks, dollar) => {
			const read = (command: string) => {
				const { segments, joins, conditional, spans } = parseCommand(
					command,
					{},
				);
				return {
					segments: segments.map((s) => asWritten(s, spans)),
					joins,
					conditional,
					walked: walkMap(
						command,
						(c) => [literal(c.words[0] ?? "", c.spans).text, c.cwd] as const,
					),
				};
			};
			expect(read(backticks)).toEqual(read(dollar));
		},
	);

	it.each(["echo `gh z`", "echo `echo \\`gh z\\``"])(
		"walks the command in %j, plain or in an escaped backtick in unquoted backticks (#6636)",
		(command) => {
			expect(walkedRuns(command)).toContain("gh z");
		},
	);

	it("walks a run after an || inside an escaped backtick to the unknown directory its $(…) twin gives (#6636)", () => {
		const ghDir = (command: string) =>
			walkMap(command, (c) => [c.words.join(" "), c.cwd] as const).find(
				([run]) => run === "gh z",
			);
		const dollar = ghDir("echo $(echo $(true || D=/tmp; cd $D; gh z))");
		expect(dollar).toEqual(["gh z", ""]);
		expect(ghDir("echo `echo \\`true || D=/tmp; cd $D; gh z\\``")).toEqual(
			dollar,
		);
	});

	it("joins a multi-line backtick span in a message quote, walking its commands (#6582)", () => {
		expect(
			parseCommand(
				'gh issue create --body "see `foo\ngit push` here"; git s',
				{},
			).segments,
		).toEqual([
			`${SCOPE_MARK}(`,
			"foo",
			"git push",
			`${SCOPE_MARK})`,
			`gh issue create --body ${QUOTED}0\x01`,
			" git s",
		]);
	});
});

describe("a multi-line quoted backtick span read as bash reads it (#6590)", () => {
	it.each([
		['x="$(echo `git a\ngit b`)"; git s', 'x="$(echo $(git a\ngit b))"; git s'],
		[
			'git commit -m "`echo\nfoo`; git push"',
			'git commit -m "$(echo\nfoo); git push"',
		],
		[
			'git commit -m "`echo a\\\\\ngit push`"',
			'git commit -m "$(echo a\\\ngit push)"',
		],
		[
			'git commit -m "`echo \\`echo a\\\\\\\\\ngit push\\``"',
			'git commit -m "$(echo $(echo a\\\ngit push))"',
		],
	])("reads %j as its $(…) twin (#6590)", (backticks, dollar) => {
		expect(parseCommand(backticks, {}).segments).toEqual(
			parseCommand(dollar, {}).segments,
		);
	});

	it("joins a backslash pair before a newline in backticks as bash's one-level pass leaves it (#6590)", () => {
		const { segments } = parseCommand(
			'git commit -m "`echo a\\\\\ngit push`"',
			{},
		);
		expect(segments).toContain("echo agit push");
		expect(segments).not.toContain("git push");
	});

	it("reads a backtick inside a quoted $(…) body as hiding its parenthesis (#6590)", () => {
		const { segments } = parseCommand(
			'x="$(echo `echo ) ; git push`)"; git s',
			{},
		);
		expect(segments).toContain(`x=${QUOTED}0\x01`);
		expect(segments).toContain(" git push");
		expect(segments).toContain(" git s");
	});

	it("reads the text after a closing backtick inside its outer double quote (#6590)", () => {
		const { segments } = parseCommand(
			'git commit -m "`echo\nfoo`; git push"',
			{},
		);
		expect(segments).toContain(`git commit -m ${QUOTED}0\x01`);
		expect(segments).not.toContain(' git push"');
		expect(segments).not.toContain(" git push");
	});

	it("places a quoted backtick span joined at a backslash pair (#6590)", () => {
		const command = 'git commit -m "`echo a\\\\\ngit push`"; git s';
		const placed = placedTexts(command);
		expect(placed).toContain('git commit -m "`echo a\\\\\ngit push`"');
		expect(placed).toContain("echo a\\\\\ngit push");
		expect(placed).toContain(" git s");
	});
});

describe("a top-level escaped backslash before a newline (#6694)", () => {
	it.each([
		["echo a\\\\\ngit push", ["echo a\\\\", "git push"]],
		["echo a\\\\\\\ngit push", ["echo a\\\\\\\ngit push"]],
		["echo a\\\ngit push", ["echo a\\\ngit push"]],
		["echo 'a\\\\\nb'\ngit push", ["echo 'a\\\\\nb'", "git push"]],
	])("places each segment of %j", (command, expected) => {
		const placed = placedTexts(command);
		expect(placed).toEqual(expected);
	});
});

describe("a bare backtick body ending a line in an even backslash run (#6713)", () => {
	it("joins the continuation the backtick pass leaves, as its $(…) twin", () => {
		expect(
			parseCommand("x=`echo a\\\\\ngit push`; git s", {}).segments,
		).toEqual(parseCommand("x=$(echo a\\\ngit push); git s", {}).segments);
	});

	it("places every segment of the joined body", () => {
		const command = "x=`echo a\\\\\ngit push`; git s";
		expect(placedTexts(command)).toEqual([
			"x=",
			null,
			"echo a\\\\\ngit push",
			null,
			"",
			" git s",
		]);
	});

	it.each([
		["", ""],
		["# c\n", "# c\n"],
		["y=`echo b`\n", "y=$(echo b)\n"],
		[
			"y=`echo hi\necho b\\\\\ngit fetch`; ",
			"y=$(echo hi\necho b\\\ngit fetch); ",
		],
	])(
		"joins the continuation on a body's later line after %j as its $(…) twin, placing every segment (#6725)",
		(before, twinBefore) => {
			const command = `${before}x=\`echo hi\necho a\\\\\ngit push\`; git s`;
			const twin = `${twinBefore}x=$(echo hi\necho a\\\ngit push); git s`;
			const { segments } = parseCommand(command, {});
			expect(segments).toEqual(parseCommand(twin, {}).segments);
			const places = placedTexts(command);
			expect(places.map((p) => p === null)).toEqual(
				segments.map((s) => s.startsWith(SCOPE_MARK)),
			);
			expect(places).toContain("echo a\\\\\ngit push");
			expect(places.at(-1)).toBe(" git s");
		},
	);

	it("keeps a later line's even pair apart from the next line (#6725)", () => {
		expect(placedTexts("x=`echo hi\necho a\\\\\\\\\ngit push`")).toEqual([
			"x=",
			null,
			"echo hi",
			"echo a\\\\\\\\",
			"git push",
			null,
		]);
	});

	it("places the line after a kept backslash pair at its own first character", () => {
		expect(placedTexts("x=`echo a\\\\\\\\\ngit push`")).toEqual([
			"x=",
			null,
			"echo a\\\\\\\\",
			"git push",
			null,
		]);
	});

	it("places the body after a blank line that follows the continuation", () => {
		expect(placedTexts("x=`echo a\\\\\n\ngit push`; git s")).toEqual([
			"x=",
			null,
			"echo a",
			"git push",
			null,
			"",
			" git s",
		]);
	});

	it.each([
		["x=`echo a\\$b`; git s", "echo a\\$b"],
		["x=`echo a\\\\b`; git s", "echo a\\\\b"],
		["x=`echo 'a\\\\b'; git push`; git s", "echo 'a\\\\b'"],
		['x=`echo "a\\\\$b"; git push`; git s', 'echo "a\\\\$b"'],
	])("places an escaped body %j", (command, body) => {
		const places = placedTexts(command);
		expect(places).toContain(body);
		expect(places).toContain(" git s");
	});

	it.each([
		["x=`echo 'a\\\\\ngit push'`", "echo 'a\\\n"],
		['x=`echo "a\\\\\ngit push"`', 'echo "agit push"'],
	])(
		"joins %j only outside single quotes, as bash does",
		(command, segment) => {
			expect(writtenSegments(command)).toContain(segment);
		},
	);
});

describe("a bare backtick body holding an escaped nested backtick (#6722)", () => {
	const command = "x=`echo \\`git push\\``; git s";

	it("places the nested body at its own first character and the tail after the closer", () => {
		expect(placedTexts(command)).toEqual([
			"x=",
			null,
			"echo ",
			null,
			"git push",
			null,
			"",
			null,
			"",
			" git s",
		]);
		const push = placeSegments(parseCommand(command, {}))[4];
		expect(push?.from).toBe(command.indexOf("git push"));
	});

	it("places every segment its $(…) twin places", () => {
		const placed = (c: string) => placedTexts(c).map((p) => p !== null);
		expect(placed(command)).toEqual(placed("x=$(echo $(git push)); git s"));
	});

	it("places the outer body's tail after the nested closer", () => {
		expect(placedTexts("x=`echo \\`git push\\` && git s`; git t")).toEqual([
			"x=",
			null,
			"echo ",
			null,
			"git push",
			null,
			" ",
			" git s",
			null,
			"",
			" git t",
		]);
	});

	it("places the nested body inside double quotes", () => {
		expect(placedTexts('x="`echo \\`git push\\``"; git s')).toEqual([
			null,
			"echo ",
			null,
			"git push",
			null,
			null,
			'x="`echo \\`git push\\``"',
			" git s",
		]);
	});
});

describe("a bare backtick body holding a backtick nested two escape levels deep (#6877)", () => {
	const command = "x=`echo \\`echo \\\\\\`git push\\\\\\`\\``; git s";

	it("places the innermost body at its own first character and the tail after the outer closer", () => {
		const places = placeSegments(parseCommand(command, {}));
		const push = places[6];
		expect(push && command.slice(push.from, push.to)).toBe("git push");
		expect(push?.from).toBe(command.indexOf("git push"));
		const tail = places.at(-1);
		expect(tail && command.slice(tail.from, tail.to)).toBe(" git s");
		expect(tail?.from).toBe(command.lastIndexOf("`") + 2);
	});

	it("places every segment its $(…) twin places", () => {
		const placed = (c: string) => placedTexts(c).map((p) => p !== null);
		expect(placed(command)).toEqual(
			placed("x=$(echo $(echo $(git push))); git s"),
		);
	});

	it.each([
		["echo `echo \\`echo \\$HOME\\``; git push", " git push"],
		["x=`echo \\`echo \\\\$HOME\\``; git s", " git s"],
		["x=`echo \\`echo \\$(git push)\\``; git s", "git push"],
		["x=`echo \\`echo \\\\\\$(git push)\\``; git s", "git push"],
		["x=`echo $(echo \\`echo \\$HOME\\`)`; git s", " git s"],
		['x=`echo \\`echo \\\\\\"a\\\\\\"\\``; git s', " git s"],
		['echo `echo "\\`git \\\\\\$y push\\`"`; git s', "git \\\\\\$y push"],
	])(
		"places %j's %j, reading an escape at any level up to the body's",
		(written, text) => {
			expect(placedTexts(written)).toContain(text);
		},
	);
});

describe("a bare backtick body read afresh after bash's backslash pass (#6662)", () => {
	it.each([
		'echo `echo "\\`gh z\\`"`',
		'echo `echo \\\\"; gh z; \\\\"`',
		"echo `echo \\\\'; gh z; \\\\'`",
		"echo `cat <<E\n\\`gh z\\`\nE`",
	])("walks the command bash's pass exposes in %j", (command) => {
		expect(walkedRuns(command)).toContain("gh z");
	});

	it("reads a quote closing a line-spanning body as its $(…) twin, placing what follows", () => {
		const command = "x=`echo 'a\\\\\ngit push'`; git s";
		const twin = "x=$(echo 'a\\\ngit push'); git s";
		const filled = (text: string) =>
			writtenSegments(text).filter((s) => s !== "");
		expect(filled(command)).toEqual(filled(twin));
		expect(walkedRuns(command)).toEqual(walkedRuns(twin));
		expect(placedTexts(command).at(-1)).toBe(" git s");
	});

	it.each([
		"x=`cat <<'E'\nE\\\n\ngh z\nE`; gh q",
		"x=`cat <<'E'\nfoo\nE\\\n\ngh z\nE`",
	])(
		"joins a quoted heredoc's backslash-newline as bash reads the body, walking %j's gh z",
		(command) => {
			expect(walkedRuns(command)).toContain("gh z");
		},
	);

	it.each(["x=`cat <<E\nfoo`; \\\ngh z", "echo `cat <<E\nfoo` \\\n; gh z"])(
		"ends the heredoc at the closing backtick, whatever the rest of its line ends in: %j",
		(command) => {
			expect(walkedRuns(command)).toContain("gh z");
		},
	);

	it("keeps an unquoted heredoc's line joined where an odd run ends it", () => {
		expect(walkedRuns("x=`cat <<E\nfoo\\\\\\\nE\ngh z`")).not.toContain("gh z");
	});

	it("keeps a heredoc open past a terminator the pass leaves continued", () => {
		const runs = walkedRuns("x=`cat <<E\na\\\\\nE\ngit push`; git s");
		expect(runs).not.toContain("git push");
		expect(runs).toContain("git s");
	});
});

describe("a bare backtick body bash's outer reader takes raw, to its closing tick (#6762, #6755)", () => {
	it.each([
		'echo `echo \\\\\\" #\\\\\\"; gh z`',
		"echo `echo \\\\\\' #\\\\\\'; gh z`",
		'echo `echo \\\\\\" <<E \\\\\\"\ngh z\nE`',
		"echo `echo \\\\\\' <<E \\\\\\'\ngh z\nE`",
		"echo `cat <<\\\\E\nfoo\nE\ngh z`",
		"echo `cat <<\\$E\n$(gh z)\n$E`",
	])(
		"walks the gh z bash runs once its pass leaves a comment, heredoc opener or delimiter as it reads them: %j",
		(command) => {
			expect(walkedRuns(command)).toContain("gh z");
		},
	);

	it("walks no heredoc body line the pass leaves outside a quote", () => {
		const runs = walkedRuns("echo `echo \\\\' <<E\ngh z\nE\necho \\\\'`");
		expect(runs).not.toContain("gh z");
		expect(runs).not.toContain("E");
	});

	it.each([
		"x=`echo \\`cat <<E\nfoo\\`; gh y`; gh z",
		"x=`echo \\`cat <<'E'\nfoo\\`; gh y`; gh z",
		"x=`echo \\`cat <<E\nfoo\\`\ngh y`; gh z",
	])(
		"walks the command after a heredoc in an escaped nested backtick: %j",
		(command) => {
			const runs = walkedRuns(command);
			expect(runs).toContain("gh y");
			expect(runs).toContain("gh z");
		},
	);
});

describe("a quoted backtick body's odd backslash run or escaped ; (#6696)", () => {
	it.each([
		[
			'git commit -m "`echo a\\\\\\\ngit push`"; git s',
			'git commit -m "$(echo a\\git push)"; git s',
		],
		[
			'git commit -m "`echo a\\;git push`"; git s',
			'git commit -m "$(echo a\\;git push)"; git s',
		],
	])(
		"reads %j as its $(…) twin %j, with no git push of its own",
		(backticks, dollar) => {
			const { segments } = parseCommand(backticks, {});
			expect(segments).toEqual(parseCommand(dollar, {}).segments);
			expect(segments.map((s) => s.trim())).not.toContain("git push");
		},
	);

	it("still walks the git push after an unescaped ; in the same body", () => {
		const { segments } = parseCommand(
			'git commit -m "`echo a;git push`"; git s',
			{},
		);
		expect(segments).toContain("git push");
	});
});
