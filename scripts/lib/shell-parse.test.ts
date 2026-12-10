// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseFileAliases } from "./git-alias.js";
import { fakeTreeClassifier } from "./git-tree-fake.js";
import { noop } from "./noop.js";
import { escapeRe } from "./regex-group.mts";
import { braced } from "./shell-expansion-testkit.ts";
import { heredocEnd, Lexer, parseHeredocDelimiter } from "./shell-lexer.js";
import type {
	Command,
	GitCall,
	GitWalkOpts,
	GitWalkPorts,
	RunScript,
	WalkBase,
	WalkPorts,
} from "./shell-parse.js";
import {
	asWritten,
	backgroundPlaces,
	enclosingTails,
	ghRuns,
	joinPlaces,
	normAbs,
	operatorAfter,
	parseCommand,
	placeSegments,
	reemit,
	runScripts,
	settledWordText,
	TEXT_ONLY_PORTS,
	typedPlaces,
	unmask,
	unsetText,
	unwrap,
	unwrapArgv,
	walkCommands,
	walkGit,
} from "./shell-parse.js";
import {
	literal,
	literalPlaces,
	QUOTED,
	SCOPE_MARK,
	SENTINEL_BYTE,
} from "./shell-words.js";

const textIfRead = (script: RunScript | undefined) =>
	script?.unread ? null : script?.text;
const sent = `${QUOTED}0${SENTINEL_BYTE}`;
const quotedWord = (n: number) => `${QUOTED}${n}${SENTINEL_BYTE}`;
const placedTexts = (command: string) =>
	placeSegments(parseCommand(command, [], {})).map(
		(p) => p && command.slice(p.from, p.to),
	);
const writtenSegments = (command: string) => {
	const { segments, spans } = parseCommand(command, [], {});
	return segments.map((s) => asWritten(s, spans));
};
const INTEGER_WRITES = [
	"declare -i n; n=$X",
	"local -i n; n=$X",
	"declare -i n=1; n+=$X",
	"declare -i a=($X)",
	"declare -ai a=($X)",
	"declare -ia a=(1); a+=($X)",
	"typeset -i n; declare n=$X",
	"declare -i n; read n",
	"declare -i $Y; m=$X",
	"declare -i n; for n in $X; do :; done",
	"declare -i n; select n in $X; do break; done",
	`declare -i n; : ${braced("n:=$X")}`,
	`declare -i n; : ${braced("n=$X")}`,
	`declare -i n; : ${braced("n[0]:=$X")}`,
	`declare -ia a; : ${braced("a[1]:=$X")}`,
	'declare -i n; printf $Y %s "$X"',
	'declare -i n; y="-v n"; printf $y %s "$X"',
];

const DIR = "/fx";
const SHARED = `${DIR}/shared`;
const WORKTREE = `${DIR}/wt`;
const ELSEWHERE = `${DIR}/elsewhere`;

const ENV = { CLAUDE_PROJECT_DIR: SHARED };

const buildBase = (over: Partial<WalkBase> = {}): WalkBase => ({
	cwd: "/start",
	fallbackCwd: SHARED,
	vars: {},
	isDir: () => false,
	...over,
});

const buildPorts = (over: Partial<WalkPorts> = {}): WalkPorts => ({
	...buildBase(),
	judged: null,
	...over,
});

const replayPorts = (everyPass: boolean): Partial<WalkBase> =>
	everyPass ? { everyPass: { onSpent: noop } } : {};

const walkMap = <T>(
	command: string,
	fn: (cmd: Command) => T,
	over: Partial<WalkPorts> = {},
): T[] => {
	const out: T[] = [];
	const ports = buildPorts(over);
	walkCommands(
		parseCommand(command, [], ports.vars),
		(cmd) => out.push(fn(cmd)),
		ports,
	);
	return out;
};

const scriptTexts = (command: string) =>
	walkMap(command, (c) =>
		c.runs().flatMap((run) => runScripts(run, c).map((s) => s.text)),
	);

const walkWritten = (command: string): string[] => {
	const parsed = parseCommand(command, [], {});
	const out: string[] = [];
	walkCommands(
		parsed,
		(cmd) => out.push(asWritten(cmd.words.join(" "), parsed.spans)),
		buildPorts(),
	);
	return out;
};

const walkLeadingAndWords = (command: string) => {
	const { spans } = parseCommand(command, [], {});
	const written = (ws: string[]) => ws.map((w) => asWritten(w, spans));
	return walkMap(command, (c) => [written(c.leading), written(c.words)]);
};

const gitLoops = (command: string) =>
	walkMap(command, (c) => [c.words[0], c.loops()] as const).filter(
		([head]) => head === "git",
	);

const walkedRuns = (command: string) =>
	walkMap(command, (c) => c.words.join(" "));

const substitutionRuns = (command: string) =>
	walkedRuns(command).filter((run) => !run.startsWith(`echo ${QUOTED}`));

const bracket = (words: string[]) =>
	words.length > 0 ? words.map((w) => `[${w}]`).join("") : "[]";

const shown = (command: string, over: Partial<WalkPorts> = {}) =>
	walkMap(command, (c) => `${bracket([c.segment, ...c.words])}\n`, over).join(
		"",
	);

const checkouts = (command: string) =>
	walkMap(command, (c) => c.words).filter(
		(w) => w[0] === "git" && w[1] === "checkout",
	);

const seesEvil = (command: string) =>
	checkouts(command).some((w) => w.includes("evil"));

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

describe("walkCommands", () => {
	it("hands the callback the segment, then the command's own words", () => {
		expect(shown("gh issue edit 12")).toBe(
			"[gh issue edit 12][gh][issue][edit][12]\n",
		);
	});

	it.each([
		["a && b", "&&"],
		["a || b", "||"],
		["a ; b", ";"],
		["a | b", "a pipe"],
		["a & b", "a background &"],
		["(a) (b)", "parentheses, so a subshell cannot hide a command"],
	])("splits %s on %s", (command) => {
		expect(walkMap(command, (c) => c.words[0])).toEqual(["a", "b"]);
	});

	it("strips leading environment assignments from the words", () => {
		expect(shown("FOO=bar gh issue edit 12")).toBe(
			"[FOO=bar gh issue edit 12][gh][issue][edit][12]\n",
		);
	});

	it.each([
		["{ FOO=1 gh x; }", "{"],
		["! FOO=1 gh x", "!"],
		["if FOO=1 gh x; then :; fi", "if"],
		["if :; then FOO=1 gh x; fi", "then"],
		["if :; then :; else FOO=1 gh x; fi", "else"],
		["if :; then :; elif FOO=1 gh x; then :; fi", "elif"],
		["while FOO=1 gh x; do :; done", "while"],
		["until FOO=1 gh x; do :; done", "until"],
		["for i in 1; do FOO=1 gh x; done", "do"],
		["time FOO=1 gh x", "time"],
		["time -p FOO=1 gh x", "time -p"],
		["time -- FOO=1 gh x", "time --"],
		["coproc FOO=1 gh x", "coproc"],
		["FOO=1 exec gh x", "exec"],
		["FOO=1 exec -a name gh x", "exec -a"],
		["! { if FOO=1 gh x; then :; fi; }", "a run of them"],
	])(
		"hands over the command behind a leading reserved word or exec: %s (%s, #1013)",
		(command) => {
			const out = walkMap(
				command,
				(c) =>
					`${bracket(c.words)}\n${c.words[0] === "gh" && c.leading.includes("FOO=1") ? "LEADING\n" : ""}`,
			).join("");
			expect(out).toContain("[gh][x]\nLEADING\n");
		},
	);

	it.each([
		["if true; then echo; fi", "fi"],
		["while :; do x; done", "done"],
		["case a in a) x ;; esac", "esac"],
		["{ x; }", "}"],
		["{ x; } 2>/dev/null | y", "}"],
		["if a; then if b; then c; fi; fi && d", "fi"],
	])(
		"walks no compound's closing word as a command: %s (#6350)",
		(command, closer) => {
			const heads = walkMap(command, (c) => c.words[0]);
			expect(heads).not.toContain(closer);
		},
	);

	it.each([
		["echo fi", ["echo fi"]],
		["echo done } esac", ["echo done } esac"]],
		["x=1 fi", ["fi"]],
	])(
		"reads a closer word off reserved position as a word: %s (#6350)",
		(command, runs) => {
			expect(walkedRuns(command)).toEqual(runs);
		},
	);

	it.each([
		["for i in a; do x; done", ["x"]],
		["select i in a; do x; done", ["x"]],
		["case a in a) x ;; esac", ["x"]],
		["while :; do for i in a; do x; done; done", [":", "x"]],
		["for f in $(git push); do x; done", ["git push", "x"]],
		["echo for", ["echo for"]],
		["x=1 for i", ["for i"]],
	])(
		"walks no for, select or case header as a command: %s (#6360)",
		(command, runs) => {
			expect(walkedRuns(command)).toEqual(runs);
		},
	);

	it.each([
		["echo $(git push) rm", ["git push", "echo $(git push) rm"]],
		["x=$(a) y", ["a", "y"]],
		["for f in a $(git push) rm; do x; done", ["git push", "x"]],
		["case $(git push) in a) x;; esac", ["git push", "x"]],
		["git $(x) push", ["x", "git $(x) push"]],
		["echo `a` b", ["a", "echo `a` b"]],
		["echo $(a)b $(c) d", ["a", "c", "echo $(a)b $(c) d"]],
		["rm -rf $(x)", ["x", "rm -rf $(x)"]],
		["cd $(x); y", ["x", "cd $(x)", "y"]],
		["echo `a``b` c", ["a", "b", "echo `a``b` c"]],
		[
			'echo "$(echo $(x) y)" z',
			["x", "echo $(x) y", 'echo "$(echo $(x) y)" z'],
		],
		[
			'echo "$(a "$(echo $(x) y)")"',
			[
				"x",
				"echo $(x) y",
				'a "$(echo $(x) y)"',
				'echo "$(a "$(echo $(x) y)")"',
			],
		],
		["cat <<EOF\n$(echo $(x) y) z\nEOF", ["x", "echo $(x) y", "cat"]],
		['echo "`echo $(x) y`" z', ["x", "echo $(x) y", 'echo "`echo $(x) y`" z']],
	])(
		"walks the words past an unquoted substitution as its command's own: %s (#6381, #6487)",
		(command, runs) => {
			expect(walkWritten(command)).toEqual(runs);
		},
	);

	it.each([
		["echo <(git push) rm", ["git push", "echo <(git push) rm"]],
		["cat >(tee x) y", ["tee x", "cat >(tee x) y"]],
		["diff <(a) <(b) z", ["a", "b", "diff <(a) <(b) z"]],
		["cat 2>(x) y", ["x", "cat 2>(x) y"]],
		["echo hi ><(git push) rm", ["git push", "echo hi rm"]],
		["cat <><(x) rm", ["x", "cat rm"]],
		["echo >>>(x) rm", ["x", "echo rm"]],
		["echo >>(x) rm", ["echo", "x", "rm"]],
		["echo &>(x) rm", ["echo", "x", "rm"]],
		["cat <<<(x) rm", ["cat", "x", "rm"]],
		["echo $(a <(b) c) d", ["b", "a <(b) c", "echo $(a <(b) c) d"]],
	])(
		"walks the words past a process substitution as its command's own: %s (#6509)",
		(command, runs) => {
			expect(walkWritten(command)).toEqual(runs);
		},
	);

	it("reads `|&>(…)` as a pipe into a process substitution, where `echo &>(x) rm` above stays a redirect (#6553)", () => {
		expect(walkWritten("echo |&>(git push) rm")).toEqual([
			"echo",
			"git push",
			">(git push) rm",
		]);
	});

	it("walks `|&` as a pipe between two commands (#6553)", () => {
		expect(walkWritten("a |& b")).toEqual(["a", "b"]);
	});

	it("keeps an assignment a substitution splits off its command (#6381)", () => {
		expect(walkMap("x=$(a) y", (c) => c.leading.length)).toEqual([0, 1]);
	});

	const pushLeading = (command: string) => {
		const { spans } = parseCommand(command, [], {});
		return walkMap(command, (c) => [
			c.words.join(" "),
			c.leading.map((w) => asWritten(w, spans)),
		]).filter(([run]) => run === "git push");
	};

	it.each([
		["a=(1 2) git push", ["a=(1 2)"]],
		["x=1 a+=(1) b=() y=2 git push", ["x=1", "a+=(1)", "b=()", "y=2"]],
		["b=$(c) a=(x) git push", ["b=$(c)", "a=(x)"]],
		['a=(x) b="$(c)" git push', ["a=(x)", 'b="$(c)"']],
		["a=($(echo x) 2) git push", ["a=($(echo x) 2)"]],
	])(
		"keeps a compound assignment prefix among the leading assignments: %s (#6787)",
		(command, leading) => {
			expect(pushLeading(command)).toEqual([["git push", leading]]);
		},
	);

	it("keeps a nested-subscript array prefix among the leading assignments (#6823)", () => {
		expect(pushLeading("a[b[1]]=(1) git push")).toEqual([
			["git push", ["a[b[1]]=(1)"]],
		]);
	});

	it.each(["a=(1 2); git push", "a=(1 2)\ngit push"])(
		"keeps no compound assignment a separator ends: %s (#6787)",
		(command) => {
			expect(pushLeading(command)).toEqual([["git push", []]]);
		},
	);

	it.each([
		["a=(1 2)git push", ["a=(1 2)git"], ["push"]],
		["b=(1 2)a git push", ["b=(1 2)a"], ["git", "push"]],
		["b=(1 2)a[x] git push", ["b=(1 2)a[x]"], ["git", "push"]],
		["b=(1 2)c=1 git push", ["b=(1 2)c=1"], ["git", "push"]],
		['b=(1 2)"a[x git" push]=1', ['b=(1 2)"a[x git"'], ["push]=1"]],
		["b=(1 2)$(echo a b) git push", ["b=(1 2)$(echo a b)"], ["git", "push"]],
	])(
		"reads a word glued to an array's closing ) into its assignment, as bash 5.2 does: %j (#6822)",
		(command, leading, walked) => {
			expect(walkLeadingAndWords(command).at(-1)).toEqual([leading, walked]);
		},
	);

	it("reads no assignment into a subshell's parens (#6787)", () => {
		expect(pushLeading("(a) git push")).toEqual([["git push", []]]);
	});

	it("keeps a compound assignment prefix inside a bash -c script (#6787)", () => {
		const command = "bash -c 'x=1 a=(1) git push'";
		const { spans } = parseCommand(command, [], {});
		expect(
			walkMap(command, (c) =>
				unwrap(c.words, spans).map((r) => [
					r.words.map((w) => asWritten(w, spans)).join(" "),
					r.wrapperWords.map((w) => asWritten(w, spans)),
				]),
			)
				.flat()
				.filter(([run]) => run === "git push"),
		).toEqual([["git push", ["x=1", "a=(1)"]]]);
	});

	it.each([
		["x=a\\ b git push", ["x=a\\ b"], ["git", "push"]],
		["x=a\\  git push", ["x=a\\ "], ["git", "push"]],
		["x=a\\\\ b git push", ["x=a\\\\"], ["b", "git", "push"]],
		["echo a\\ b", [], ["echo", "a\\ b"]],
	])(
		"reads an escaped space as part of its word: %s (#6583)",
		(command, leading, walked) => {
			expect(walkLeadingAndWords(command)).toEqual([[leading, walked]]);
		},
	);

	it.each([
		["coproc a\\ b { git push; }", ["git", "push"]],
		["case x in a\\ b) git push;; esac", ["git", "push"]],
		["f\\ oo=1 rm x", ["f\\ oo=1", "rm", "x"]],
		["f\\oo=1 rm x", ["f\\oo=1", "rm", "x"]],
		["a[x[0]]=1 rm x", ["rm", "x"]],
		[`a[${braced("x:-]")}]=1 rm x`, ["rm", "x"]],
		[`a[${braced("x:-{")}]=1 rm x`, ["rm", "x"]],
		["a[i]]=x rm x", ["a[i]]=x", "rm", "x"]],
		["a[b]c[d]=e rm x", ["a[b]c[d]=e", "rm", "x"]],
	])(
		"reads the command an escaped space or name leaves in place: %s (#6583)",
		(command, walked) => {
			expect(walkWritten(command)).toEqual([walked.join(" ")]);
		},
	);

	it.each([
		[
			"a[0\n#]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
			["a[0\n#]=1", "WFC_ALLOW_BRANCH=1"],
			["git", "commit", "-m", "x"],
		],
		["a[0\n#]=1 echo RAN", ["a[0\n#]=1"], ["echo", "RAN"]],
		["a[0 ]=1 rm x", ["a[0 ]=1"], ["rm", "x"]],
		["a[x y]=1 git push", ["a[x y]=1"], ["git", "push"]],
		["a[ ]=1 git push", ["a[ ]=1"], ["git", "push"]],
		[
			`a[${braced("x:-]")} y]=1 git push`,
			[`a[${braced("x:-]")} y]=1`],
			["git", "push"],
		],
		[
			`a[${braced("x#]")} y]=1 git push`,
			[`a[${braced("x#]")} y]=1`],
			["git", "push"],
		],
		[
			`a[${braced("x/]/")} y]=1 git push`,
			[`a[${braced("x/]/")} y]=1`],
			["git", "push"],
		],
		[
			`a[${braced("x:-[")} y]=1 git push`,
			[`a[${braced("x:-[")} y]=1`],
			["git", "push"],
		],
		[
			`a[${braced("x[0]")} y]=1 git push`,
			[`a[${braced("x[0]")} y]=1`],
			["git", "push"],
		],
		["a[1;2]=1 git push", ["a[1;2]=1"], ["git", "push"]],
		["a[(1) | 2]=1 git push", ["a[(1) | 2]=1"], ["git", "push"]],
		["X=1 a[b[1 2] 3]=1 git push", ["X=1", "a[b[1 2] 3]=1"], ["git", "push"]],
		["x[0 ] git push", [], ["x[0 ]", "git", "push"]],
		[">/dev/null a[0 ]=1 git push", ["a[0 ]=1"], ["git", "push"]],
		[">f X=1 a[0 ]=1 git push", ["X=1", "a[0 ]=1"], ["git", "push"]],
		["{fd}>/dev/null a[0 ]=1 git push", ["a[0 ]=1"], ["git", "push"]],
		["X=1 2>&1 a[0 ]=1 y", ["X=1"], ["a[0", "]=1", "y"]],
		["echo x >f a[0 ]=1 y", [], ["echo", "x", "a[0", "]=1", "y"]],
		["echo a[0 ]=1 x", [], ["echo", "a[0", "]=1", "x"]],
		['"X"=1 a[0 ]=1 x', [], ['"X"=1', "a[0", "]=1", "x"]],
		["case x in x)a[1 2]=1 git push;; esac", ["a[1 2]=1"], ["git", "push"]],
	])(
		"reads a subscript in assignment position to its balancing ] as one word: %j (#6664)",
		(command, leading, walked) => {
			expect(walkLeadingAndWords(command)).toEqual([[leading, walked]]);
		},
	);

	it.each([
		["a[$(git push) x]=1 rm y", ["git push", "rm y"]],
		["a[`git push` x]=1 rm y", ["git push", "rm y"]],
		["X=$(echo a b) a[0 ]=1 rm y", ["echo a b", "rm y"]],
		["X=1 >f a[0 ; git push ; ]", ["a[0", "git push", "]"]],
		[":<<E; a[0\n]=1 git push\nE", [":", "git push"]],
		["cat <<E; a[0 ]=1 git push\nbody\nE\ngh x", ["cat", "git push", "gh x"]],
		["a[1\n2]=1 rm y\ngit push", ["rm y", "git push"]],
		["x=$(echo)a[x git push]=1", ["echo", "git push]=1"]],
		["b=(1 2)a[x git push]=1", ["1 2", "git push]=1"]],
	])(
		"walks the commands around and inside a subscript holding a blank: %j (#6664)",
		(command, runs) => {
			expect(walkWritten(command)).toEqual(runs);
		},
	);

	it.each([
		["b=()a[x git push]=1", ["git push]=1"]],
		["b+=(1)a[x git push]=1", ["1", "git push]=1"]],
		["b=([0]=1)a[x git push]=1", ["[0]=1", "git push]=1"]],
		["b=(1 2)[x git push]=1", ["1 2", "git push]=1"]],
	])(
		"walks the command after a bracket glued to any array opener's closing ): %j (#6822)",
		(command, runs) => {
			expect(walkWritten(command)).toEqual(runs);
		},
	);

	it("walks a split command after its substitution's commands, as the shell runs them (#6381)", () => {
		expect(
			walkMap("x=$(git push) cd /o; z", (c) => `${c.words[0]}@${c.cwd}`, {
				cwd: "/w",
			}),
		).toEqual(["git@/w", "cd@/w", "z@/o"]);
	});

	const ghCwd = (command: string) =>
		walkMap(command, (c) => [c.words[0], c.cwd] as const)
			.filter(([head]) => head === "gh")
			.map(([, cwd]) => cwd);

	it.each([
		'n=/usr; read n <<< "$X"; cd $n; gh x',
		'n=/usr; printf -v n %s "$X"; cd $n; gh x',
		"n=/usr; declare n=$X; cd $n; gh x",
		"n=/usr; n+=$X; cd $n; gh x",
		"n=/usr; let n=X; cd $n; gh x",
		"n=/usr; for n in $X; do :; done; cd $n; gh x",
		"n=/usr; for i in 1 2; do cd $n; gh x; n=$X; done",
		"n=/usr; f() { cd $n; gh x; }; n=$X; f",
		"n=/usr; mapfile n < f; cd $n; gh x",
		"n=/usr; getopts ab n; cd $n; gh x",
		"n=/usr; wait -p n; cd $n; gh x",
		"n=/usr; declare -i n; cd $n; gh x",
		"n=/usr; n[0]=/a; cd $n; gh x",
		'n=/usr; read "$m" <<< x; cd $n; gh x',
		"n=/usr; f() { local n; cd $n; gh x; }; f",
		'n=1; read n <<< "$X"; echo $(( n )); cd /usr; gh x',
		"f() { n=$X; }; n=/usr; f; cd $n; gh x",
		"f() { read n; }; n=/usr; f; cd $n; gh x",
	])(
		"forgets a name a write it does not model may change: %s (#6734)",
		(command) => {
			expect(ghCwd(command)).toEqual([""]);
		},
	);

	it.each([
		"n=/usr; cd $n; gh x",
		"n=/usr; read m <<< x; cd $n; gh x",
		"n=/usr; read --an n <<< x; cd $n; gh x",
		"n=/usr; declare n=/usr; cd $n; gh x",
		"n=/usr; export n; cd $n; gh x",
		"n=/usr; f() { cd $n; gh x; }; f",
		"for i in 1; do n=/usr; cd $n; gh x; done",
		"f() { local n=/usr; cd $n; gh x; }; f",
		"n=1; echo $(( n )); cd /usr; gh x",
	])("keeps a name no unmodelled write reaches: %s (#6734)", (command) => {
		expect(ghCwd(command)).toEqual(["/usr"]);
	});

	it.each([
		["x=A; export $x=1 $y", "A=1"],
		["x=A; export x=B $x=1", "A=1"],
		["x=A; declare $y $x=1", "A=1"],
	])(
		"settles a command's words before its own writes land: %s (#6773)",
		(command, settled) => {
			expect(
				walkMap(command, (c) => c.words.map((w) => c.settleWord(w))).at(-1),
			).toContain(settled);
		},
	);

	it.each([
		"x=A; for i in 1; do export $x=1 $y; done",
		"x=A; f() { export $x=1 $y; }; f",
	])(
		"reads a body's first pass on an everyPass walk, which a default walk doubts: %s (#6773)",
		(command) => {
			const settled = (everyPass: boolean) =>
				walkMap(command, (c) => c.words.map((w) => c.settleWord(w)), {
					...replayPorts(everyPass),
				}).flat();
			expect(settled(true)).toContain("A=1");
			expect(settled(false)).not.toContain("A=1");
		},
	);

	it("doubts on an everyPass walk a name written after a definition: x=A; f() { export $x=1; }; x=B; f (#6773)", () => {
		expect(
			walkMap(
				"x=A; f() { export $x=1; }; x=B; f",
				(c) => c.words.map((w) => c.settleWord(w)),
				replayPorts(true),
			).flat(),
		).not.toContain("A=1");
	});

	it.each([
		["x=A; for i in 1 2; do export $x=1; x=B; done", "B=1"],
		["f() { export $x=1; }; x=A; f", "A=1"],
	])(
		"reads a loop's later pass and a function at its call on an everyPass walk: %s (#7046)",
		(command, settled) => {
			const settles = (everyPass: boolean) =>
				walkMap(command, (c) => c.words.map((w) => c.settleWord(w)), {
					...replayPorts(everyPass),
				}).flat();
			expect(settles(true)).toContain(settled);
			expect(settles(false)).not.toContain(settled);
		},
	);

	it("leaves the walk after a replayed body as it was: x=A; f() { x=B; }; f; echo $x (#7046)", () => {
		const settles = (everyPass: boolean) =>
			walkMap(
				"x=A; f() { x=B; }; f; echo $x",
				(c) => c.words.map((w) => c.settleWord(w)),
				replayPorts(everyPass),
			).at(-1);
		expect(settles(true)).toEqual(settles(false));
	});

	it("reads a split command's list join past its substitution (#6381)", () => {
		expect(
			walkMap("cd /tmp $(true) | cat; x", (c) => c.cwd, { cwd: "/w" }),
		).toEqual(["/w", "/w", "/w", "/w"]);
	});

	it.each([
		["case a in a) x ;; b) git push ;; esac", ["x", "git push"]],
		["case a in (a) git push;; esac", ["git push"]],
		["case $(a) in\n a) x;;\nesac", ["a", "x"]],
		["case a in a|b) x;; esac", ["x"]],
		["case a in a) x;& b) y;;& c) z; esac", ["x", "y", "z"]],
		["case a in a) x;\n y;; b) z;; esac", ["x", "y", "z"]],
		["case a in a) case b in b) y;; esac;; c) z;; esac", ["y", "z"]],
		["case a in $(p)) y;; esac", ["p", "y"]],
		["x=$(case a in a) y;; b) z;; esac); w", ["y", "z", "w"]],
		["case a in(a) git push;; esac", ["git push"]],
		["case a\nin\na) x;;\nb) git push;;\nesac", ["x", "git push"]],
		["case a\nin a) x;; b) git push;; esac", ["x", "git push"]],
		["case a\nin\n(a) x;; esac\ngit push", ["x", "git push"]],
		["case\na\nin\na) git push;; esac", ["git push"]],
		["case in in in) git push;; esac", ["git push"]],
		[
			"case $(case y in a|esac) git push;; esac) in a) b;; esac",
			["git push", "b"],
		],
		[
			"case q in $(case y in (esac) git push;; esac)) b;; esac",
			["git push", "b"],
		],
		["case x in (a|esac) z;; b) w;; esac", ["z", "w"]],
		["case a in esac; git push", ["git push"]],
		[
			"shopt -s extglob\ncase a in +(a|b)) x;; c) y;; esac",
			["shopt -s extglob", "x", "y"],
		],
		["case a in @($(p))) y;; esac", ["p", "y"]],
		[
			"case $( f() { case a in a) y;; esac; git push; }) in a) y;; esac",
			["y", "git push", "y"],
		],
		["f() { case a in a) x;; b) git push;; esac; }", ["x", "git push"]],
		["f() { case a in (a) git push;; esac; }", ["git push"]],
		[
			"echo $( (x) ) case a in; git push",
			["x", "echo $( (x) ) case a in", "git push"],
		],
		[
			"cat <( (x) ) case a in\ngit push",
			["x", "cat <( (x) ) case a in", "git push"],
		],
		["x@() case a in; git push", ["x@", "git push"]],
		["echo $( x@() case a in; git push)", ["echo $", "x@", "git push"]],
		[
			"case $( f@() { case a in a) y;; esac; }; git push ) in a) y;; esac",
			["f@", "y", "git push", "y"],
		],
		[
			"case $( x\\@() { case a in a) y;; esac; }; git push ) in a) y;; esac",
			["y", "git push", "y"],
		],
		[
			"case $( f$x() { case a in a) y;; esac; }; git push ) in a) y;; esac",
			["y", "git push", "y"],
		],
		[
			"case $( x@() case a in b ) in x) y;; esac; git push",
			["x@", "in x", "y", "git push"],
		],
		["a=() case b in; git push", ["case b in", "git push"]],
		[
			"case $( f$x() { case a in a) y;; esac; }; echo @() case a in; git push ) in a) y;; esac",
			["y", "echo @() case a in", "git push", "y"],
		],
		[
			"case $( function f@() { case a in a) y;; esac; }; x@() case a in; git push ) in a) y;; esac",
			["y", "x@", "git push", "in a", "y"],
		],
		["x\\\\@() case a in; git push", ["x\\\\@", "git push"]],
		["echo esac", ["echo esac"]],
	])("walks no case pattern as a command: %s (#6378)", (command, runs) => {
		expect(walkWritten(command)).toEqual(runs);
	});

	it("walks a command a case pattern's `)` may end a substitution before (#6381)", () => {
		expect(
			walkWritten(
				"case $( f@() { case a in a) git push;; esac; }; x ) in a) y;; esac",
			),
		).toContain("git push");
	});

	it.each([
		['echo "$(for i do case a in a) git push;; esac; done)"', ["git push"]],
		[
			'echo "$(for ((i=0;i<1;i++)) { case a in a) git push;; esac; })"',
			["git push"],
		],
		['echo "$(echo for i do case a in a) b"', ["echo for i do case a in a"]],
	])(
		"reads a for header that opens its body on the same line, inside a substitution: %s (#6454)",
		(command, runs) => {
			expect(substitutionRuns(command)).toEqual(runs);
		},
	);

	it.each([
		['echo "$(case a in a) git push;; esac)"', ["git push"]],
		['echo "$(case a in (a) x;; b) git push;; esac)"', ["x", "git push"]],
		['echo "$(case a in a) x;; b) git push;; esac)"', ["x", "git push"]],
		['echo "`case a in a) x;; b) git push;; esac`"', ["x", "git push"]],
		[
			'echo "$(case a in a) case b in b) y;; esac;; c) git push;; esac)"',
			["y", "git push"],
		],
		['echo "$(case a in a) x; esac; git push)"', ["x", "git push"]],
		['echo "$(case a\nin\na) x;;\nb) y;;\nesac)"', ["x", "y"]],
		['echo "$(case $(p) in a) git push;; esac)"', ["p", "git push"]],
		['echo "$(case a in @(a|b)) git push;; esac)"', ["git push"]],
		['echo "$(case a in a|esac) git push;; esac)"', ["git push"]],
		['echo "$(case a in "a") git push;; esac)"', ["git push"]],
		['echo "$( (case a in a) x;; esac); git push)"', ["x", "git push"]],
		['echo "$(echo case a in a) b"', ["echo case a in a"]],
		[
			'echo "$(cat >| case a in b)"; git push; echo "y)"',
			["cat a in b", "git push"],
		],
		[
			'echo "$(cat >&case a in b)"; git push; echo "y)"',
			["cat a in b", "git push"],
		],
		['echo "$(f() { case a in a) git push;; esac; }; f)"', ["git push", "f"]],
		['echo "$(function f { case a in a) git push;; esac; })"', ["git push"]],
		['echo "$(f () { case a in a) git push;; esac; }; f)"', ["git push", "f"]],
		[
			'echo "$(case a in a) x;; # c\n esac)"; git push; echo "y)"',
			["x", "git push"],
		],
		['echo "$(case a in # c\n esac)"; git push; echo "y)"', ["git push"]],
		[
			'echo "$(true # x; case y in\n z)"; git push; echo "w)"',
			["true", "z", "git push"],
		],
		['echo "$(x # a (b) \'c\n y)"', ["x", "y"]],
		['echo "$(coproc case a in a) git push;; esac)"', ["git push"]],
		['echo "$(time case a in a) git push;; esac)"', ["git push"]],
		['echo "$(time -p -- case a in a) git push;; esac)"', ["git push"]],
		['echo "$(echo time case a in a) b"', ["echo time case a in a"]],
		['echo "$(for case in a; do x; done) b"', ["x"]],
		[
			'echo "$(case a in a) x;; esac>f)"; git push; echo ")"',
			["x", "git push"],
		],
		['echo "$(case a in a) x;; esac>f; git push)"', ["x", "git push"]],
		['echo "$(case a in a) x;; esac<f; git push)"', ["x", "git push"]],
		['echo "$(case a in a) x;; esac>&2; git push)"', ["x", "git push"]],
		['echo "$(case a in a) x;; esac&>f; git push)"', ["x", "git push"]],
		['echo "$(a) b"', ["a"]],
		['x="$(y)"', ["y"]],
	])(
		"ends a quoted substitution past a case inside it: %s (#6406)",
		(command, runs) => {
			expect(substitutionRuns(command)).toEqual(runs);
		},
	);

	it.each([
		["shopt -s extglob\ncase a in @(a)) x;; c) git push;; esac", "git push"],
		["x) y;; c) git push", "git push"],
		["case a in [)]) x;; b) git push;; esac", "git push"],
		["x=1 case a in a) x;; b) git push;; esac", "git push"],
	])(
		"still walks an arm past a parenthesis no case pattern opened: %s (#6378)",
		(command, run) => {
			expect(walkedRuns(command)).toContain(run);
		},
	);

	it.each([
		"case a in a) x;; esac>f; git push",
		"case a in a) x;; esac&>f; git push",
		"case a in a) x;; esac<f; git push",
		"case a in a) x;; esac>&2; git push",
	])(
		"reads an esac with a redirect glued on as esac: %s (#6406)",
		(command) => {
			expect(walkedRuns(command)).toContain("git push");
		},
	);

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
			const parsed = parseCommand(command, [], {});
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
			const parsed = parseCommand(command, [], {});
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

	it("skips a segment that runs nothing", () => {
		expect(walkMap("gh api ;  ; gh api", (c) => c.words)).toHaveLength(2);
	});

	it("skips a segment that is only an assignment", () => {
		expect(shown("FOO=bar")).toBe("");
	});

	it("blanks a quoted span before the callback sees it", () => {
		const out = shown(`gh issue close 3 -c "hi there"`);
		expect(out).not.toContain("hi there");
		expect(out).toContain("[-c]");
	});

	it.each([
		["a quoted $(…)", 'x="$(gh search issues y)"'],
		["backticks", "x=`gh search issues y`"],
		["backticks inside quotes", 'x="`gh search issues y`"'],
		["a $(…) nested in a quoted $(…)", 'x="$(echo "$(gh search issues y)")"'],
	])("hands over the command inside %s (#3375)", (_name, command) => {
		expect(walkedRuns(command)).toContain("gh search issues y");
	});

	it.each([
		["single quotes", "x='$(gh search issues y)'"],
		["a quoted arithmetic $((…))", 'x="$((1 + 2))"'],
		[
			"a heredoc body inside a quoted $(…)",
			"gh issue create --body \"$(cat <<'EOF'\ngh search issues y\nEOF\n)\"",
		],
	])("runs nothing from %s (#3375)", (_name, command) => {
		expect(walkedRuns(command)).not.toContain("gh search issues y");
	});

	it.each([
		[
			"a git line in its body",
			'echo "$(cat <<EOF\nhi\nEOF\ngit x)"',
			["cat", "git", "echo"],
		],
		[
			"a git command after it",
			'echo "$(cat <<EOF\nhi\nEOF\n)" && git x',
			["cat", "echo", "git"],
		],
	])(
		"lifts a quoted $(…) holding a heredoc and %s whole (#6433)",
		(_name, command, heads) => {
			expect(walkMap(command, (c) => c.words[0])).toEqual(heads);
		},
	);

	it.each([
		['EOF⏎)" && git push', '\nEOF\n)" && git push', "git push"],
		['EOF⏎)"; git push', '\nEOF\n)"; git push', "git push"],
		['EOF⏎)" && gh pr create', '\nEOF\n)" && gh pr create', "gh pr create"],
		['EOF)"; git push', '\nEOF)"; git push', "git push"],
	])(
		"keeps a git commit's heredoc message whole past a closing line of %s (#6459)",
		(_name, ending, after) => {
			expect(
				walkMap(`git commit -m "$(cat <<'EOF'\nmsg${ending}`, (c) =>
					c.words.join(" "),
				),
			).toEqual(["cat", `git commit -m ${sent}`, after]);
		},
	);

	it("splits out a git line hidden behind a held git commit message (#6459)", () => {
		expect(
			walkedRuns(
				"git commit -m \"$(cat <<'A-B'\n\"$(\nA-B\n)\"\ngit push\ncat <<'A-B'\n)\"\nA-B",
			),
		).toContain("git push");
	});

	it("still splits a git line out of an open quote inside a quoted $(…) (#6433)", () => {
		expect(walkMap("echo \"$(echo '\ngit x')\"", (c) => c.words[0])).toContain(
			"git",
		);
	});

	it.each([
		["a (", 'echo "$(true # (\n)"; git push\necho ")"'],
		["a quote", 'echo "$(true # it\'s\n)"; git push\necho "\'"'],
	])(
		"ends a quoted $(…) where bash does past a comment holding %s (#6433)",
		(_name, command) => {
			expect(walkMap(command, (c) => c.words[0])).toEqual([
				"true",
				"echo",
				"git",
				"echo",
			]);
		},
	);

	it.each([
		["its delimiter line", "x=`cat <<EOF\ngit tag v1\nEOF`\ngit push"],
		["a body line", "x=`cat <<EOF\ngit tag v1\nE`\ngit push"],
		["its opener line", "x=`cat <<EOF`\ngit push"],
	])(
		"ends a heredoc in backticks at the backtick closing %s, as bash does (#6457)",
		(_name, command) => {
			expect(walkedRuns(command)).toEqual(["cat", "git push"]);
		},
	);

	it("keeps a heredoc body outside backticks as data past a backtick in it (#6457)", () => {
		expect(
			walkMap("cat <<EOF\na`\ngit tag v1\nEOF\ngit push", (c) =>
				c.words.join(" "),
			),
		).toEqual(["cat", "git push"]);
	});

	it.each([
		[
			"a substitution after its opener",
			"cat <<EOF `date`\ngit tag v1\nEOF\ngit push",
		],
		[
			"a closed backtick heredoc before it",
			"x=`cat <<A`; cat <<B\ngit tag v1\nB\ngit push",
		],
		[
			"a quoted << before a closed backtick heredoc",
			"echo '<<'; x=`cat <<'A'`; cat <<'B'\ngit tag v1\nB\ngit push",
		],
		[
			"a quoted delimiter-like word before it",
			"echo \"<<'Z'\"; cat <<'B'\ngit tag v1\nB\ngit push",
		],
		[
			"a quoted non-identifier delimiter",
			"cat <<'END-MSG'\ngit tag v1\nEND-MSG\ngit push",
		],
		[
			"a double-quoted delimiter holding an escape",
			'cat <<"E\\"F"\ngit tag v1\nE"F\ngit push',
		],
		[
			"a here-string before it",
			"grep x <<<\"$y\"; cat <<'B'\ngit tag v1\nB\ngit push",
		],
		[
			"an empty quoted delimiter closed before it",
			"x=`cat <<''`; cat <<B\ngit tag v1\nB\ngit push",
		],
		[
			"a closed backtick heredoc before a backtick one",
			"x=`cat <<A`; y=`cat <<B\ngit tag v1\nB`\ngit push",
		],
	])(
		"keeps a heredoc body as data with %s on its opener line (#6457)",
		(_name, command) => {
			const walked = walkedRuns(command);
			expect(walked).not.toContain("git tag v1");
			expect(walked).toContain("git push");
		},
	);

	it("ends a $(…) heredoc in backticks at the EOF) before the backtick (#6462)", () => {
		const command = "x=`echo $(cat <<EOF\nhi\nEOF) ; git tag a`\ngit push";
		const walked = walkedRuns(command);
		expect(walked).toContain("git tag a");
		expect(walked).toContain("git push");
	});

	it("ends a backtick heredoc inside $(…) only at its delimiter or backtick (#6462)", () => {
		const command =
			"x=$(echo `cat <<EOF\nhi\nEOF ) ; git tag c\nEOF`\n)\ngit push";
		const walked = walkedRuns(command);
		expect(walked).not.toContain("git tag c");
		expect(walked).not.toContain("EOF");
		expect(walked).toContain("git push");
	});

	it("ends a $(…) heredoc at EOF) past a backtick case subject (#6462)", () => {
		const command =
			"x=$(case `echo x` in x) echo\nesac\ncat <<EOF\nhi\nEOF) ; git tag a\ngit push";
		const walked = walkedRuns(command);
		expect(walked).toContain("git tag a");
		expect(walked).toContain("git push");
	});

	it("ends a heredoc with an empty quoted delimiter at a blank line (#6457)", () => {
		expect(walkedRuns("cat <<''\ngit tag v1\n\ngit push")).toEqual([
			"cat",
			"git push",
		]);
	});

	it("reads a here-string as no heredoc opener (#6457)", () => {
		expect(walkMap("cat <<< hi\ngit push", (c) => c.words[0])).toEqual([
			"cat",
			"git",
		]);
	});

	it("places the command after a backtick that ends a heredoc on its line (#6457)", () => {
		const command = "x=`cat <<EOF\nhi\nEOF` ; git push\ngit tag v1";
		const placed = placedTexts(command);
		expect(placed).toContain(" git push");
		expect(placed).toContain("git tag v1");
	});

	it.each([
		[
			"an EOF) line in a commit message",
			"git commit -m \"$(cat <<'EOF'\nmsg\nEOF)\"\ngit push",
			["cat", "git commit", "git push"],
		],
		[
			"an EOF) line in a quoted $(…)",
			"x=\"$(cat <<'EOF'\na\nEOF)\"\ngit tag v9\ngh issue comment 1 --body \"$(cat <<'EOF'\nb\nEOF\n)\"",
			["cat", "git tag", "cat", "gh issue"],
		],
		[
			"an EOF) line in a bare $(…)",
			"x=$(cat <<'EOF'\na\nEOF)\ngit tag v9",
			["cat", "git tag"],
		],
		[
			"an EOF) line then a command",
			'echo "$(cat <<EOF\nhi\nEOF)" ; git a\ngit push',
			["cat", "echo", "git a", "git push"],
		],
		[
			"a line opening with the delimiter and a quoted )",
			'x=$(cat <<EOF\nhi\nEOF "a)"\nEOF\n)\ngit push',
			["cat", "a)", "EOF", "git push"],
		],
		[
			"a part-quoted delimiter in a quoted $(…)",
			'echo "$(cat <<E"O"F\ndon\'t\nEOF\n)"\ngit push\necho "it\'s)"',
			["cat", "echo", "git push", "echo"],
		],
		[
			"a part-quoted delimiter",
			'cat <<E"O"F\ndon\'t\nEOF\ngit push',
			["cat", "git push"],
		],
		[
			"a <<- delimiter",
			"cat <<-EOF\n\thi\n\tEOF\ngit push",
			["cat", "git push"],
		],
		[
			"a <<- delimiter in a bare $(…)",
			"x=$(cat <<-EOF\n\thi\n\tEOF\n)\ngit push",
			["cat", "git push"],
		],
		[
			"a <<- delimiter in a quoted $(…)",
			'x="$(cat <<-EOF\n\thi\n\tEOF\n)"\ngit push',
			["cat", "git push"],
		],
		["a here-string", "cat <<<EOF\ngit push", ["cat", "git push"]],
		[
			"an EOF) line past an escaped ) in a bare $(…)",
			"x=$(echo \\)\ncat <<EOF\nhi\nEOF)\ngit push",
			["echo", "cat", "git push"],
		],
		[
			"an EOF) line past a case pattern in a bare $(…)",
			"x=$(case a in a) echo;; esac; cat <<EOF\nhi\nEOF)\ngit push",
			["echo", "cat", "git push"],
		],
		[
			"its bare delimiter after a $(…) closed past an escaped (",
			"y=$(echo \\()\ncat <<EOF\nEOF)\ngit status\nEOF\ngit push",
			["echo", "cat", "git push"],
		],
	])(
		"ends a heredoc where bash does, at %s (#6439)",
		(_name, command, runs) => {
			const { spans } = parseCommand(command, [], {});
			const head = (argv: string[]) =>
				argv
					.slice(0, ["git", "gh"].includes(argv[0] ?? "") ? 2 : 1)
					.map((w) => literal(w, spans).text)
					.join(" ");
			expect(walkMap(command, (c) => head(c.words))).toEqual(runs);
		},
	);

	const inSubst = { term: "EOF", dash: "", inSubst: true };

	it.each(["EOF)", "EOFX )"])(
		"ends a heredoc in a $(…) body on %j (#6439)",
		(line) => {
			expect(heredocEnd(line, inSubst)).toBe(3);
		},
	);

	it.each(["\tEOF)", "EOF(", "EOFfoo", "EOF ; x"])(
		"keeps a heredoc in a $(…) body open past %j (#6439)",
		(line) => {
			expect(heredocEnd(line, inSubst)).toBe(-1);
		},
	);

	it("ends a substitution's heredoc on a line lexed in pieces as on one lexed whole (#6439)", () => {
		const lexed = (pieces: string[]) => {
			const lx = new Lexer([]);
			for (const piece of pieces) lx.lex(piece);
			return { frames: lx.frames, out: lx.out, spans: lx.spans };
		};
		const whole = lexed(['x="$(cat <<EOF\nhi\nEOF )" ; y\n']);
		expect(whole.frames).toBe("");
		expect(lexed(['x="$(cat <<EOF\nhi\n', "EOF ", ')" ; y\n'])).toEqual(whole);
	});

	it("ends a top-level heredoc only on its delimiter line (#6439)", () => {
		const topLevel = { term: "EOF", dash: "", inSubst: false };
		expect(heredocEnd("EOF)", topLevel)).toBe(-1);
		expect(heredocEnd("\t\tEOF", { ...topLevel, dash: "-" })).toBe(5);
	});

	it.each([
		['E"O"F rest', "EOF", 5],
		["'E O'", "E O", 5],
		['"E\\"F"', 'E"F', 6],
		["\\EOF)", "EOF", 4],
		["'' rest", "", 2],
	])("reads the heredoc delimiter %j as %j (#6439)", (text, word, end) => {
		expect(parseHeredocDelimiter(text, 0)).toEqual({ word, end });
	});

	it.each([
		[">(x y) rest", ">(x y)", 6],
		["a<(x)b)", "a<(x)b", 6],
		["$(x)", "$(x)", 4],
	])(
		"reads the heredoc delimiter %j as %j, its substitution whole (#6554)",
		(text, word, end) => {
			expect(parseHeredocDelimiter(text, 0)).toEqual({ word, end });
		},
	);

	it.each([
		[
			"a non-identifier delimiter",
			"echo \"$(cat <<'A-B'\n\"$(\nA-B\n)\"\ngit push\ncat <<'A-B'\n)\"\nA-B",
		],
		[
			"a part-quoted delimiter",
			'echo "$(cat <<E"O"F\n"$(\nEOF\n)"\ngit push\ncat <<\'EOF\'\n)"\nEOF',
		],
	])(
		"splits out a git line after a missed heredoc with %s whose body opens a quoted $(, where a held body line is lifted whole (#6433)",
		(_name, command) => {
			expect(walkedRuns(command)).toContain("git push");
		},
	);

	it.each([
		[
			"a git",
			'echo "$(git log -1)" "$(cat <<\'A-B\'\n"$(\nA-B\n)"\ngit push\ncat <<\'A-B\'\n)"\nA-B',
			"git push",
		],
		[
			"a gh",
			'echo "$(gh pr view)" "$(cat <<\'A-B\'\n"$(\nA-B\n)"\ngh pr merge 1\ncat <<\'A-B\'\n)"\nA-B',
			"gh pr merge 1",
		],
		[
			"an earlier git",
			"echo \"$(git status; cat <<'A-B'\n\"$(\nA-B\n)\"\ngit push\ncat <<'A-B'\n)\"\nA-B",
			"git push",
		],
	])(
		"splits out a misread guarded line though the block lifts %s command elsewhere, where a held body line is lifted whole (#6433)",
		(_name, command, hidden) => {
			expect(walkedRuns(command)).toContain(hidden);
		},
	);

	it("keeps backticks as typed in the masked text (#3375)", () => {
		const parsed = parseCommand("echo `gh x` && echo `gh y", [], {});
		expect(asWritten(parsed.masked, parsed.spans)).toBe(
			"echo `gh x` && echo `gh y",
		);
	});

	it("moves the conditional past a quoted $(…)'s segments (#3375)", () => {
		expect(parseCommand('a || x="$(gh y)" && b', [], {}).conditional).toBe(1);
	});

	it("treats a heredoc body as data, not as commands", () => {
		const out = shown("gh api <<'EOF'\ngit checkout evil\nEOF\ngh issue list");
		expect(out).not.toContain("[evil]");
		expect(out).toContain("[list]");
	});

	it.each([
		["<<>(x)", ">(x)"],
		["<<-<(x)", "<(x)"],
		["<< <(x y)", "<(x y)"],
		["<<a>(x)", "a>(x)"],
		["<<$(x)", "$(x)"],
		["<<$((x))", "$((x))"],
		["<<$((x + 1))", "$((x + 1))"],
	])(
		"reads %s's delimiter as one word, its body as data (#6554)",
		(op, term) => {
			const command = `cat ${op}\ngit push\n${term}\nls`;
			expect(walkMap(command, (c) => c.words)).toEqual([["cat"], ["ls"]]);
		},
	);

	it.each([
		['"$(cat <<>(x)\ngit push\n>(x)\n)"'],
		["$(cat <<>(x)\ngit push\n>(x)\n)"],
	])("reads a >(…) delimiter as a word inside %s (#6554)", (command) => {
		expect(shown(`echo ${command}`)).not.toContain("[push]");
	});

	it.each([
		[
			"a process substitution after a heredoc's delimiter",
			"cat <<EOF <(git push)\nbody\nEOF",
		],
		["a here-string's command substitution", "cat <<<$(git push)"],
		["a here-string's process substitution", "cat <<< <(git push)"],
		["a substitution after an escaped <<", "cat \\<<$(git push)"],
		["a substitution after an escaped <<-", "echo x\\<<-<(git push)"],
		[
			"a body past a delimiter bash re-prints",
			"cat <<>(a;b)\n>(a; b)\ngit push\n>(a;b)",
		],
		[
			"a body past a redirect bash re-prints",
			"cat <<$(a>&2)\n$(a 1>&2)\ngit push",
		],
		[
			"a body past a coproc bash re-prints",
			"cat <<$(coproc a)\n$(coproc COPROC a)\ngit push",
		],
		[
			"a body past a time bash re-prints",
			"cat <<>(time time a)\n>(time a)\ngit push",
		],
		[
			"a body past arithmetic bash re-prints",
			"cat <<$(( $(a;b) ))\n$(( $(a; b) ))\ngit push",
		],
		[
			"a body past a quoted delimiter bash re-prints",
			'cat <<"$(a;b)"\n$(a; b)\ngit push',
		],
	])("still walks %s (#6554)", (_name, command) => {
		expect(shown(command)).toContain("[push]");
	});

	it.each([
		["c && x=gh; $x", null],
		["if c; then x=gh; fi; $x", null],
		["case $y in a) x=gh;; esac; $x", null],
		["while c; do x=gh; done; $x", null],
		["c || x=gh; $x", null],
		["x=gh; $x", "gh"],
	])(
		"settles a held head only past a sure assignment: %s (#6815)",
		(command, head) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBe(head);
		},
	);

	it.each([
		["x=git; x=gh; $x", "gh"],
		["if c; then x=git; fi; x=gh; $x", "gh"],
		['x="gh pr view 1"; if c; then x=y; fi; $x', null],
		["x=gh; c && x=git; $x", null],
		["x=gh; while c; do x=git; done; $x", null],
		["x=gh; (x=git); $x", "gh"],
	])(
		"keeps the last value only of a straight-line reassignment: %s (#6847)",
		(command, head) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBe(head);
		},
	);

	it.each([
		["c && x=gh && $x", "gh"],
		["c && x=gh && d && $x", "gh"],
		["c && x=gh && { $x; }", "gh"],
		["c && x=gh && { d; $x; }", "gh"],
		["c && x=gh && ($x)", "gh"],
		["c && x=gh && if :; then $x; fi", "gh"],
		["c && x=gh && while :; do $x; done", "gh"],
		["c && x=gh && d | $x", "gh"],
		["c && x=gh && { d; }; $x", null],
		["c && x=gh && (d); $x", null],
		["x=gh; c && x=1 | cat; $x", "gh"],
		["if :; then c && x=gh && $x; fi", "gh"],
		["case a in a) c && x=gh && $x ;; esac", "gh"],
		["if :; then c && x=gh; fi; $x", null],
		["case a in a) c && x=gh ;; esac; $x", null],
		["x=gh; (c && x=1 && d); $x", "gh"],
		["x=gh; c && x=1 |& cat; $x", "gh"],
		["c && x=gh || $x", null],
		["c && x=gh && d | e; $x", null],
		["c && x=gh && { d; } | e; $x", null],
		["c && x=gh && e | { d; }; $x", null],
		["c && x=gh && d | (e); $x", null],
		["c && x=gh && d |& { e; }; $x", null],
		["c && x=gh && for i in 1; do :; done | cat; $x", null],
		["x=git; c && x=gh && { d; } | e; $x", null],
		["c && { x=gh && { d; } | e; }; $x", null],
		["c && x=gh y=$(d); $x", null],
		["c && x=gh y=`d`; $x", null],
		["c && x=gh y=(a b); $x", null],
		["c && d && x=gh y=$(d); $x", null],
		["c && x=gh y=$(d) && $x", "gh"],
		["c && x=gh && d || $x", null],
		["c && x=gh && d; $x", null],
		["c || x=gh && $x", null],
	])(
		"settles a held head behind && for the rest of its own chain alone: %s (#7040)",
		(command, head) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBe(head);
		},
	);

	it.each([
		["c && eval x=gh && $x", "gh"],
		["x=git; c && eval x=gh && d; $x", null],
	])(
		"settles an eval's write behind && for the rest of its own chain alone: %s (#6839)",
		(command, head) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBe(head);
		},
	);

	it.each([
		["c && x=gh && $x &", "gh"],
		["c && x=gh && d & $x", null],
		["x=git; c && x=gh && d & $x", "git"],
		["x=git; c && x=gh && $x & wait; $x", "git"],
		["x=git; (c && x=gh && d) & $x", "git"],
		["x=git; c && x=gh && d | e & $x", "git"],
		["x=git; c && x=gh && d || e & $x", "git"],
	])(
		"holds an && head in a backgrounded chain, and gives the outer scope back its own value: %s (#7138)",
		(command, head) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBe(head);
		},
	);

	it.each([
		["x=gh && $x &", "gh"],
		["export x=gh && $x &", "gh"],
		["x=git; x=gh && d & $x", "git"],
		["x=git; eval 'c && x=gh' && d & $x", "git"],
		["x=git; eval 'c && x=gh' && $x & wait; $x", "git"],
		["x=git; { c && x=gh; } && d & $x", "git"],
		["x=hub; { x=gh && d & }; $x", "hub"],
		["x=hub; f() { x=gh && d & }; f; $x", "hub"],
		["c || x=gh && $x &", null],
	])(
		"holds the head write of a backgrounded && list for that list alone: %s (#7228)",
		(command, head) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBe(head);
		},
	);

	it.each([
		["cd /a && echo $PWD &", "/a"],
		["cd /a && echo $PWD & echo $PWD", null],
	])(
		"holds a backgrounded list's head cd for that list alone: %s (#7228)",
		(command, pwd) => {
			expect(walkMap(command, (c) => c.settleWord("$PWD")).at(-1)).toBe(pwd);
		},
	);

	it.each([
		["{ c && x=gh; } && $x"],
		["{ c && x=gh && d; } && $x"],
		["{ d; c && x=gh; } && $x"],
		["c && { d && x=gh; } && $x"],
		["{ { c && x=gh; }; } && $x"],
		["{ c && x=gh; } >/dev/null && $x"],
		["{ c && x=gh; } && d && $x"],
		["eval 'c && x=gh' && $x"],
		["c && eval 'c && x=gh' && $x"],
		["eval 'c && x=gh' && d && $x"],
		["eval \"eval 'c && x=gh'\" && $x"],
		["{ eval 'c && x=gh'; } && $x"],
		["eval '{ c && x=gh; }' && $x"],
		["if :; then { c && x=gh; } && $x; fi"],
		["c || d && { e && x=gh; } && $x"],
		["{ c && x=gh; } && $x &"],
		["eval 'c && x=gh' && $x &"],
	])(
		"holds an && write in a group or eval for the outer chain that reads its status: %s (#7228)",
		(command) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBe("gh");
		},
	);

	it.each([
		["{ c && x=gh; }; $x"],
		["{ c && x=gh; } && d; $x"],
		["{ c && x=gh; } || $x"],
		["{ c && x=gh; d; } && $x"],
		["{ c && x=gh; } | d && $x"],
		["{ c && x=gh; } && d | e; $x"],
		["{ { c && x=gh; }; d; } && $x"],
		["f() { c && x=gh; } && $x"],
		["eval 'c && x=gh'; $x"],
		["eval 'c && x=gh' || $x"],
		["eval 'c && x=gh' && d; $x"],
		["eval 'c && x=gh; d' && $x"],
		["eval \"eval 'c && x=gh'; d\" && $x"],
		["eval 'c && x=gh' | d && $x"],
		["eval 'c && x=gh' & $x"],
		["eval \"eval 'c && x=gh' &\" && $x"],
		["{ c && x=gh; } & $x"],
		["{ c && x=gh; } && d & $x"],
		["d | { c && x=gh; } && $x"],
		["! { c && x=gh; } && $x"],
		["{ ! { c && x=gh; }; } && $x"],
		["for i in 1; { c && x=gh; } && $x"],
		["{ (c && x=gh); } && $x"],
		["x=hub; c || { d && x=gh; } && $x"],
		["x=hub; true || { c && x=gh; } && $x"],
		["x=hub; { c || { d && x=gh; }; } && $x"],
		["x=hub; eval 'c || { d && x=gh; }' && $x"],
		["x=hub; ! eval 'c && x=gh' && $x"],
		["x=hub; c || eval 'd && x=gh' && $x"],
		["x=hub; eval '! eval \"c && x=gh\"' && $x"],
	])(
		"doubts an && write in a group or eval whose status no outer && reads: %s (#7228)",
		(command) => {
			expect(walkMap(command, (c) => c.settleWord("$x")).at(-1)).toBeNull();
		},
	);

	it.each([
		[`x=gh; ${braced("x:-zz")}`, "gh"],
		[`x=gh; ${braced("x-zz")}`, "gh"],
		[`x=gh; ${braced("x:+zz")}`, "zz"],
		[`x=gh; ${braced("x+zz")}`, "zz"],
		[`y=gh; x=1; ${braced("x:+$y")}`, "gh"],
		[`y=gh; x=1; ${braced(`x:+${braced("y")}`)}`, "gh"],
		[`y=gh; x=1; ${braced(`x:+${braced("x:+$y")}`)}`, "gh"],
		[`c && x=gh; ${braced("x:-zz")}`, null],
		[`c && x=gh; ${braced("x:+zz")}`, null],
		[braced("x:-zz"), null],
		[`x=1; ${braced("x:+'zz'")}`, null],
		[`x=1; ${braced("x:+~")}`, null],
		[`x=1; ${braced("x:+*")}`, null],
		[`x=1; ${braced("x:+$1")}`, null],
		[`x=gh; ${braced("x:-$(date)")}`, null],
	])("reads %s through its operator as %s (#7042)", (command, settled) => {
		expect(
			walkMap(command, (c) => c.settleWord(c.words.at(-1) ?? "")).at(-1),
		).toBe(settled);
	});

	it("reads an operator on a name eval has emptied as unknown or empty, where x=gh reads it as its operand (#7042)", () => {
		const command = `x=gh; eval x=; gh pr ${braced("x:+view")}`;
		expect([null, ""]).toContain(
			walkMap(command, (c) => c.settleWord(c.words.at(-1) ?? "")).at(-1),
		);
	});

	it("splits an unquoted operand into fields (#7042)", () => {
		expect(
			walkMap(`x=1; echo ${braced("x:+a b")}`, (c) => c.words).at(-1),
		).toEqual(["echo", "a", "b"]);
	});

	it("lets a callback accumulate across segments", () => {
		let n = 0;
		walkCommands(
			parseCommand("a && b && c", [], {}),
			() => {
				n++;
			},
			buildPorts(),
		);
		expect(n).toBe(3);
	});
});

describe("Command.cwd — the directory the walk's command runs in (mantahostels#3453)", () => {
	const cwds = (
		command: string,
		from: string | null = "/start",
		vars: Record<string, string> = {},
	) =>
		walkMap(
			command,
			(c) => `${literal(c.words[0] ?? "", c.spans).text}=${c.cwd}`,
			{ cwd: from ?? undefined, vars },
		);

	it("seeds from the payload's cwd, else this process's own", () => {
		expect(cwds("gh x")).toEqual(["gh=/start"]);
		expect(cwds("gh x", null)).toEqual([`gh=${SHARED}`]);
	});

	it("keeps a quoted substitution's cd off a pipeline or background neighbour (#6406)", () => {
		expect(cwds('echo "$(cd /x | git push)"')).toContain("git=/start");
		expect(cwds('echo "$(cd /x & git push)"')).toContain("git=/start");
		expect(cwds('echo "$(cd /x && git push)"')).toContain("git=/x");
	});

	it("moves after a cd, absolute or relative, and not before the cd's own callback", () => {
		expect(cwds("cd /a && cd b/c && gh x")).toEqual([
			"cd=/start",
			"cd=/a",
			"gh=/a/b/c",
		]);
	});

	it("reads a cd's word before its own prefix assignment (#5087)", () => {
		expect(cwds('D=/d cd "$D"; gh x')).toEqual(["cd=/start", "gh="]);
		expect(cwds('D=/d cd "$D"; gh x', "/start", { D: "/e" })).toEqual([
			"cd=/start",
			"gh=/e",
		]);
	});

	it("reads a wrapper's word before the command's prefix assignment (#5087)", () => {
		expect(
			walkMap('D=/d env -C "$D" gh x', (c) => c.resolveWord("$D"), {
				vars: { D: "/e" },
			}),
		).toEqual(["/e"]);
	});

	it("resolves a target through the command's own assignment, and a leading ~", () => {
		expect(cwds('D=/x; cd "$D" && gh x')).toEqual(["cd=/start", "gh=/x"]);
		expect(cwds("cd ~/n && gh x", "/start", { HOME: "/home/u" })).toEqual([
			"cd=/start",
			"gh=/home/u/n",
		]);
		expect(
			cwds('cd ~/"a/b"/.. && gh x', "/start", { HOME: "/home/u" }).at(-1),
		).toBe("gh=/home/u/a/b/..");
		expect(cwds("cd '~' && gh x").at(-1)).toBe("gh=/start/~");
	});

	it.each([
		'q && X=/c; cd "$X"; gh y',
		'q || X=/c; cd "$X"; gh y',
		'if [ -n "$Y" ]; then X=/c; fi; cd $X; gh y',
		'case $Y in a) X=/c;; esac; cd "$X"; gh y',
		'while q; do X=/c; done; cd "$X"; gh y',
		'for i in $L; do X=/c; done; cd "$X"; gh y',
		'X=/d; for i in $L; do X=/c; done; cd "$X"; gh y',
	])("doubts an assignment the walk may skip: %s (#6815)", (command) => {
		expect(cwds(command).at(-1)).toBe("gh=");
		expect(cwds(command, "/start", { X: "/e" }).at(-1)).toBe("gh=");
	});

	it.each([
		['X=/c; cd "$X"; gh y', "gh=/c"],
		['X=/c && cd "$X"; gh y', "gh=/c"],
		['{ X=/c; }; cd "$X"; gh y', "gh=/c"],
		['(X=/c; cd "$X"; gh y)', "gh=/c"],
		['q && (X=/c; cd "$X"; gh y)', "gh=/c"],
		['for i in $L; do X=/c; cd "$X"; gh y; done', "gh=/c"],
		['q || true; X=/c; cd "$X"; gh y', "gh=/c"],
	])("keeps a sure assignment sure: %s (#6815)", (command, cwd) => {
		expect(cwds(command).at(-1)).toBe(cwd);
	});

	const headsAtCwd = (command: string, isDir: (p: string) => boolean) =>
		walkMap(
			command,
			(c) => `${literal(c.words[0] ?? "", c.spans).text}=${c.cwd}`,
			{ vars: { PWD: "/p", OLDPWD: "/o" }, isDir },
		);
	const lastHeadAtCwd = (command: string, isDir: (p: string) => boolean) =>
		headsAtCwd(command, isDir).at(-1);

	it.each([
		['q && X=/c && cd "$X" && gh y', "gh=/c"],
		['q && export X=/c && cd "$X" && gh y', "gh=/c"],
		['q && X=/c || cd "$X"; gh y', "gh="],
		['q && X=/c && r; cd "$X"; gh y', "gh="],
	])(
		"reads an && assignment as settled within its own chain alone: %s (#7040)",
		(command, cwd) => {
			expect(cwds(command, "/start", { X: "/e" }).at(-1)).toBe(cwd);
		},
	);

	it.each([
		["cd /x; cd $PWD; gh y", "/x"],
		["cd /x; cd /y; cd $OLDPWD; gh y", "/x"],
		["cd /x; cd $OLDPWD; gh y", "/start"],
		["cd /x; PWD=/q; cd $PWD; gh y", "/q"],
		["cd /x; OLDPWD=/q; cd $OLDPWD; gh y", "/q"],
		["cd /x && true; cd $PWD; gh y", "/x"],
		["cd /x; cd ..; cd $OLDPWD; gh y", "/x"],
		["cd /x; cd /y; cd -; gh y", "/x"],
		["cd /x; cd -; cd -; gh y", "/x"],
	])(
		"sets PWD and OLDPWD after a sure cd (#6816, #6952): %s",
		(command, dir) => {
			expect(lastHeadAtCwd(command, () => true)).toBe(`gh=${dir}`);
		},
	);

	it.each([
		"cd /x; cd $PWD; gh y",
		"cd /x; cd /y; cd $OLDPWD; gh y",
		"cd /x && true; cd $PWD; gh y",
		"cd /x && cd /y; cd $OLDPWD; gh y",
		"cd /x || true; cd $PWD; gh y",
		`cd "$(f)"; cd $PWD; gh y`,
		"pushd /x; cd $PWD; gh y",
	])(
		"keeps PWD and OLDPWD unknown after a cd that may not have run (#6816, #6952): %s",
		(command) => {
			expect(lastHeadAtCwd(command, () => false)).toBe("gh=");
		},
	);

	it.each([
		"cd /x; cd /y; test -d /z || cd /y; cd $OLDPWD; gh y",
		"cd /x; PWD=/q; test -d /z || cd /x; cd $PWD; gh y",
		"cd /x; PWD=/q; if test -d /z; then cd /x; fi; cd $PWD; gh y",
		"cd /x; cd /y; test -d /z && cd /y && true; cd $OLDPWD; gh y",
		"cd /x; PWD=/q; test -d /z && cd /x && true; cd $PWD; gh y",
		"cd /x; PWD=/q; if test -d /z; then cd /x && true; fi; cd $PWD; gh y",
	])(
		"keeps PWD and OLDPWD unknown after a cd that may not run to where the walk stands (#6952): %s",
		(command) => {
			expect(lastHeadAtCwd(command, () => true)).toBe("gh=");
		},
	);

	it.each([
		"cd /x; PWD=/q cd /y; cd $OLDPWD; gh y",
		"cd /x; readonly PWD; cd /y; cd $PWD; gh y",
		"cd /x; declare -r OLDPWD; cd /y; cd $OLDPWD; gh y",
		`cd /x; eval "readonly PWD"; cd /y; cd $PWD; gh y`,
		"cd /x; cd /y; OLDPWD=/q cd -; gh y",
		"cd -; gh y",
	])(
		"keeps PWD and OLDPWD unknown where bash may not hold the walked cd's values, which a sure cd sets (#6952): %s",
		(command) => {
			expect(lastHeadAtCwd(command, () => true)).toBe("gh=");
		},
	);

	it.each([
		"cd /y; for i in a b; do cd $OLDPWD; gh y; cd /x; done",
		"cd /y; while :; do cd $PWD; gh y; cd ..; done",
		`cd /y; for i in a b; do cd $PWD; gh y; eval "cd /x"; done`,
		"cd /y; for i in a b; do cd $PWD; gh y; x=cd; $x /x; done",
	])(
		"forgets PWD and OLDPWD through a loop whose body may cd, which a sure cd before it sets (#6952): %s",
		(command) => {
			const heads = headsAtCwd(command, () => true);
			expect(heads.find((h) => h.startsWith("gh="))).toBe("gh=");
		},
	);

	it("keeps PWD exact past a command that only mentions readonly (#6952)", () => {
		expect(
			lastHeadAtCwd(
				`cd /x; gh pr create --title "make it readonly"; cd $PWD; gh y`,
				() => true,
			),
		).toBe("gh=/x");
	});

	it("doubts a bash -c splice of the outer PWD after a cd, rather than reading the inner cd's (#6816, #6952)", () => {
		expect(
			lastHeadAtCwd(`cd /x; bash -c 'cd /b\ncd '"$PWD"'\ngh y'`, () => true),
		).toBe("gh=");
	});

	it("forgets a PWD set inside a chain whose cd may have failed, once the chain ends (#6952)", () => {
		const isDir = (p: string) => p !== "/m";
		expect(lastHeadAtCwd("cd /m && cd /x; cd $PWD; gh y", isDir)).toBe("gh=");
		expect(lastHeadAtCwd("cd /m && cd /x && cd $PWD && gh y", isDir)).toBe(
			"gh=/x",
		);
		expect(lastHeadAtCwd("cd /m && cd /x; cd $OLDPWD; gh y", isDir)).toBe(
			"gh=",
		);
	});

	it("forgets every variable after a source it cannot read, which an unsourced walk keeps (#6952)", () => {
		expect(cwds("X=/a; cd $X; gh y").at(-1)).toBe("gh=/a");
		expect(cwds("X=/a; . ./s; cd $X; gh y").at(-1)).toBe("gh=");
		expect(cwds("X=/a; source ./s; cd $X; gh y").at(-1)).toBe("gh=");
	});

	it("keeps PWD and OLDPWD where no cd ran, or a subshell's cd ended (#6816)", () => {
		const env = { PWD: "/p", OLDPWD: "/o" };
		expect(cwds("cd $PWD; gh y", "/start", env).at(-1)).toBe("gh=/p");
		expect(cwds("(cd /x); cd $OLDPWD; gh y", "/start", env).at(-1)).toBe(
			"gh=/o",
		);
	});

	it("ends a subshell's cd at its closing bracket", () => {
		expect(cwds("(cd /a && gh x); gh y")).toEqual([
			"cd=/start",
			"gh=/a",
			"gh=/start",
		]);
		expect(cwds("cd /a && echo $(cd /b) && gh y").at(-1)).toBe("gh=/a");
		expect(cwds('cd /a && x="$(cd /b)" && gh y').at(-1)).toBe("gh=/a");
	});

	it.each([
		["cd /{b..b}; gh y", "gh="],
		["cd /{b,c}; gh y", "gh="],
		["cd /a{b,c}d/e; gh y", "gh="],
		['D=/d; cd "$D"/{b..b}; gh y', "gh="],
		["cd /{b}; gh y", "gh=/{b}"],
		["cd '/{b..b}'; gh y", "gh=/{b..b}"],
		["cd /\\{b,c}; gh y", "gh=/{b,c}"],
		[`cd /\${HOME}/"x"'y'; gh y`, "gh=/h/xy"],
		['X=/{b,c}; cd "$X"; gh y', "gh=/{b,c}"],
		["X=/{b..b}; cd $X; gh y", "gh=/{b..b}"],
	])(
		"reads a cd target's brace as bash expands it: %s (#7231)",
		(command, cwd) => {
			expect(cwds(command, "/start", { HOME: "h" }).at(-1)).toBe(cwd);
		},
	);

	it.each([
		"cd -",
		"cd",
		"cd -P /a",
		"cd ~other",
		"pushd /a",
		"popd",
		"builtin cd /a",
		"command cd /a",
		'cd "$UNSET_3453"',
	])("makes the directory unknown after %s", (lead) => {
		expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
	});

	it.each([
		["{ cd /tmp; } && gh x & gh y", "cd=/start gh=/tmp gh=/start"],
		[
			"if true; then cd /tmp; fi && gh x & gh y",
			"true=/start cd=/start gh=/tmp gh=/start",
		],
		["cd /tmp && gh x & gh y", "cd=/start gh=/tmp gh=/start"],
		["cd /tmp && ( gh x ) & gh y", "cd=/start gh=/tmp gh=/start"],
		["cd /tmp || gh x | cat & gh y", "cd=/start gh=/tmp cat=/tmp gh=/start"],
		["f() { cd /tmp; } & gh y", "cd=/start gh=/start"],
		["cd /tmp; gh a && gh x & gh y", "cd=/start gh=/tmp gh=/tmp gh=/tmp"],
		["case a in a) { cd /tmp; } & ;; esac; gh y", "cd=/start gh=/start"],
		[
			"case a in a) cd /tmp && gh x & ;; esac; gh y",
			"cd=/start gh=/tmp gh=/start",
		],
	])(
		"moves the directory only inside a backgrounded and-or list, %s (#6456)",
		(command, placed) => {
			expect(cwds(command).join(" ")).toBe(placed);
		},
	);

	it.each([
		[
			"{ cd /tmp; gh x; } | cat; gh y",
			"cd=/start gh=/tmp cat=/start gh=/start",
		],
		["if true; then cd /tmp; fi & gh y", "true=/start cd=/start gh=/start"],
		[
			"while true; do cd /tmp; done | cat; gh y",
			"true=/start cd=/start cat=/start gh=/start",
		],
		["{ cd /tmp; } > /dev/null | cat; gh y", "cd=/start cat=/start gh=/start"],
		[
			"cat | { { cd /tmp; }; gh x; } | cat; gh y",
			"cat=/start cd=/start gh=/tmp cat=/start gh=/start",
		],
		[
			"gh a | if cd /tmp; then gh x; fi | cat; gh y",
			"gh=/start cd=/start gh=/tmp cat=/start gh=/start",
		],
		["{ cd /tmp; } && gh x | cat; gh y", "cd=/start gh=/tmp cat=/tmp gh=/tmp"],
		["cd /tmp | cat; gh y", "cd=/start cat=/start gh=/start"],
		["{ f@() }; cd /tmp; } & gh x", "f@=/start cd=/start gh="],
		["{ f@() }; cd /tmp; } | cat; gh x", "f@=/start cd=/start cat= gh="],
		[
			"for i in a; do f@() done; cd /tmp; done | cat; gh x",
			"f@=/start cd=/start cat= gh=",
		],
		[
			"for i in a; do f@() done; cd /tmp; done & gh x",
			"f@=/start cd=/start gh=",
		],
		[
			"if :; then f@() fi; cd /tmp; fi & gh x",
			":=/start f@=/start cd=/start gh=",
		],
	])(
		"moves the directory only inside a compound that runs apart, %s (#6456)",
		(command, placed) => {
			expect(cwds(command).join(" ")).toBe(placed);
		},
	);

	it.each([
		[
			"shopt -s lastpipe; echo | { cd /tmp; }; gh y",
			"shopt=/start echo=/start cd=/start gh=",
		],
		["cat | { cd /tmp; gh x; }; gh y", "cat=/start cd=/start gh=/tmp gh="],
		["echo | cd /tmp; gh y", "echo=/start cd=/start gh="],
		["echo | { gh x; }; gh y", "echo=/start gh=/start gh=/start"],
		["cat | { f@() }; cd /tmp; }; gh x", "cat=/start f@=/start cd=/start gh="],
	])(
		"makes the directory unknown after a pipeline's last member moves it, which lastpipe runs in this shell, %s (#6456)",
		(command, placed) => {
			expect(cwds(command).join(" ")).toBe(placed);
		},
	);

	it.each([
		"cd() { :; }; cd /tmp",
		"function cd { :; }; cd /tmp",
		"function cd() { :; }; cd /tmp",
		"pushd() { :; }; pushd /tmp",
		"popd() { :; }; popd",
		"echo | cd() { :; }; cd /tmp",
		"function cd { function b { :; }; }; cd /tmp",
		"function cd { b() { :; }; }; cd /tmp",
	])(
		"makes the directory unknown after a cd a function shadows, %s (#6434, #6463)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		[
			"bash -c 'function f { function cd { :; }; }; cd /a; f\ncd /tmp; gh x'",
			"gh=",
		],
		[
			'bash -c "function f { function cd { :; }; }; cd /a; f\ncd /tmp; gh x"',
			"gh=",
		],
		[
			"bash -c 'function f { function cd { :; }; }; cd /a\ncd /tmp; gh x'",
			"gh=/tmp",
		],
		[
			'bash -c "function f { function cd { :; }; }; cd /a\ncd /tmp; gh x"',
			"gh=/tmp",
		],
		["bash -c 'cd() { :; }\ncd /tmp; gh x'", "gh="],
		["bash -c 'cd /a\ncd b; gh x'", "gh=/a/b"],
		["sudo /bin/sh -c 'cd /a\ncd b; gh x'", "gh=/a/b"],
		["echo 'cd /a\ncd b; gh x'", "gh=/start/b"],
		["bash -c 'cd /b\ntrue'; gh x", "gh=/start"],
		["bash -c 'cd /b\ngh y' && gh x", "gh=/start"],
		["bash -c 'cd /b\ngh y' | gh x", "gh=/start"],
		["bash -c 'true\ncd /b\ntrue'; gh x", "gh=/start"],
		['sh -c "cd /b\ntrue" && gh x', "gh=/start"],
		["bash -c 'cd() { :; }\ntrue'; cd /b; gh x", "gh=/b"],
		["bash -c 'cd /b\necho x # it'\\''s\ngh y'; gh x", "gh=/start"],
		[`bash -c 'cd /b\n# it'"'"'s\ngh y'; gh x`, "gh=/start"],
		[`bash -c "cd '/b'\ngh y"`, "gh=/b"],
		[`bash -c 'echo ")"; cd /b\ntrue'; gh x`, "gh=/start"],
		[`bash -c 'cd /b; echo ")"\ngh y'`, "gh=/b"],
		[`bash -c 'cd /b\ntrue'"x"; gh x`, "gh=/start"],
		["bash -c 'cd /b\ngh y'\\'; gh x", "gh=/start"],
		[`bash -c 'cd /b\nbash -c "true\ngh y"\ngh z'; gh x`, "gh=/start"],
		[`echo "x\nbash -c 'y\n"; gh z\ncd /c; echo '\n'\ngh x`, "gh=/c"],
		[`echo 'x\nbash -c "y\n'; gh z\ncd /c; echo "\n"\ngh x`, "gh=/c"],
	])(
		"walks a split shell script's lines as a subshell of its own commands, %s (#6505)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		["echo `cd /e; bash -c 'cd b\ngh y'`", "gh=/e/b"],
		[
			`export X=/a; echo \`export -n X; bash -c 'cd /b; cd "$X"\ngh y'\``,
			"gh=",
		],
		[`export X=/a; echo \`unset X; bash -c 'cd /b; cd "$X"\ngh y'\``, "gh="],
		[`export X=/a; echo \`X=/d\nbash -c 'cd /b; cd "$X"\ngh y'\``, "gh=/d"],
	])(
		"walks a split bash -c inside a bare backtick after the backtick's earlier statements, %s (#7151)",
		(command, placed) => {
			expect(cwds(command).find((c) => c.startsWith("gh="))).toBe(placed);
		},
	);

	it.each([
		["echo 'x\ncd /c; gh y'; gh z", "gh=/start"],
		["echo $'x\ncd /c; gh y'; gh z", "gh=/start"],
		['echo "x\ncd /c; gh y"; gh z', "gh=/start"],
		["echo 'x\ny'; echo 'z\ncd /c; gh y'; gh z", "gh=/start"],
		["echo it's\ncd /c; gh y\necho that's; gh z", "gh=/start"],
		["echo 'x\n)\ncd /c; gh y'; gh z", "gh=/start"],
		["echo 'x\n); cd /c; gh y'; gh z", "gh=/start"],
		['echo "x\nfoo)\ncd /c; gh y"; gh z', "gh=/start"],
		["echo $'x\ny )\ncd /c; gh y'; gh z", "gh=/start"],
		["echo 'x\n(cd /c\ngh y'; gh z", "gh=/start"],
		["echo \"$(echo 'x\n)\ncd /c; gh y')\"; gh z", "gh=/start"],
		["echo 'x\ncd /c; gh y\ncase a in a) b;; esac'; gh z", "gh=/start"],
		["echo 'x\ncd /c; gh y\ncase a in a) b;; esac'; cd /d; gh z", "gh=/d"],
		[
			"echo 'x\ncd /c; gh y\nif case a in a) b;; esac; then :; fi'; gh z",
			"gh=/start",
		],
		[
			"echo 'x\ncd /c; gh y\nwhile case a in a) b;; esac; do :; done'; gh z",
			"gh=/start",
		],
		["echo 'x\ncd /c; gh y\ntime case a in a) b;; esac'; gh z", "gh=/start"],
		["echo 'x\ny'; cd /c\ngh z", "gh=/c"],
		["echo 'x\n)'; cd /c\ngh z", "gh=/c"],
		["x=`echo 'a\\\\\ncd /c\ngh y'`; cd /b\ngh z", "gh=/b"],
		["x=`echo 'a\\\\\ncd /c; gh y'`; gh z", "gh=/start"],
	])(
		"walks a quote's over-read lines as a subshell, so a cd among them leaves the commands after the quote in their cwd, %s (#6592)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		["echo 'a\\\nb; cd /c; gh y\nc'; gh z", ["gh z=/start"]],
		["echo $'a\\\nb; cd /c; gh y\nc'; gh z", ["gh z=/start"]],
		["echo 'a\\\nb; cd /c; gh y\nc'; cd /d; gh z", ["gh z=/d"]],
		[
			"x=$(echo 'a\\\nb; cd /c; gh y\nc'; gh w); gh z",
			["gh w=/start", "gh z=/start"],
		],
		[
			'x=`echo "a\\\\\nb; cd /c; gh y\nc"; gh w`; gh z',
			["gh w=/start", "gh z=/start"],
		],
		[
			"x=`echo 'a\\\\\nb; cd /c; gh y\nc'; gh w`; gh z",
			["gh w=/start", "gh z=/start"],
		],
		[
			"x=`echo $'a\\\\\nb; cd /c; gh y\nc'; gh w`; gh z",
			["gh w=/start", "gh z=/start"],
		],
	])(
		"joins a backslash-newline only outside a single or $'' quote, so an over-read cd stays inside the quote and a cd after it still moves, %j (#6726)",
		(command, placed) => {
			const ghs = walkMap(
				command,
				(c) =>
					`${c.words.map((w) => literal(w, c.spans).text).join(" ")}=${c.cwd}`,
				{ cwd: "/start" },
			).filter((run) => /^gh [wz]=/.test(run));
			expect(ghs).toEqual(placed);
		},
	);

	it.each([
		["echo 'x\ncase a) the first\nb) cd /c; gh y'; gh z", "gh=/start"],
		["echo 'x\ncase) cd /c; gh y'; gh z", "gh=/start"],
		["echo 'x\ncase 1: a) cd /c; gh y'; gh z", "gh=/start"],
		["echo 'x\ncase a in esac) cd /c; gh y'; gh z", "gh=/start"],
		["echo 'x\ncd /c; gh y\n`case a in a) b'; gh z", "gh=/start"],
		["echo 'x\ncase) cd /c; gh y'; cd /d\ngh z", "gh=/d"],
	])(
		"keeps an over-read cd inside the quote where the over-read holds a case bash cannot parse, %s (#6716)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it("closes the case an over-read leaves open at the quote's close (#6623)", () => {
		expect(
			parseCommand("echo 'x\ncd /c; gh y\ncase a in a) b'; gh z", [], {})
				.segments,
		).toEqual([
			"echo 'x",
			"",
			"\x02(",
			"",
			"cd /c",
			" gh y",
			"case a in a",
			"\x02)",
			" b",
			" esac",
			"\x02)",
			"",
			"",
			" gh z",
		]);
	});

	it("closes no case an over-read's last word closed before the quote (#6623)", () => {
		expect(
			parseCommand("echo 'x\ncd /c; gh y\ncase a in a) b;; esac'; gh z", [], {})
				.segments,
		).toEqual([
			"echo 'x",
			"",
			"\x02(",
			"",
			"cd /c",
			" gh y",
			"case a in a",
			"\x02)",
			" b",
			" esac",
			"",
			"\x02)",
			"",
			"",
			" gh z",
		]);
	});

	it("keeps a quote's over-read guarded line in the walk, at the over-read's own cwd (#6592)", () => {
		expect(cwds("echo 'x\ncd /c; gh y'; gh z")).toEqual([
			"echo=/start",
			"cd=/start",
			"gh=/c",
			"gh=/start",
		]);
	});

	it.each([
		"echo 'x\ncd /c; (gh y'; gh z",
		"echo 'x\ncd /c; { gh y'; gh z",
		"echo 'x\ncd /c; if true; then gh y'; gh z",
		"echo 'x\ncd /c; while true; do gh y'; gh z",
		"echo 'x\ncd /c; exec gh y'; gh z",
	])(
		"walks a guarded line over-read after a word it reads past: %s (#6732)",
		(command) => {
			expect(cwds(command).filter((c) => !c.startsWith("true="))).toEqual([
				"echo=/start",
				"cd=/start",
				"gh=/c",
				"gh=/start",
			]);
		},
	);

	it.each(["env", "command"])(
		"walks a guarded line over-read behind %s at the over-read's cwd, as a bare wrapped line is walked (#6767)",
		(wrapper) => {
			expect(
				walkMap(
					`echo 'x\ncd /c; ${wrapper} gh y'; gh z`,
					(c) => `${c.words.join(" ")}=${c.cwd}`,
				).slice(1),
			).toEqual(["cd /c=/start", `${wrapper} gh y=/c`, "gh z=/start"]);
		},
	);

	it.each(["", "env ", "command "])(
		"walks a guarded command behind '%s' in an over-read line's substitution at the over-read's cwd, as a bare one is walked (#7195)",
		(wrapper) => {
			expect(
				walkMap(
					`echo 'x\ncd /c; echo "$(${wrapper}gh y)"'; gh z`,
					(c) => `${c.words.join(" ")}=${c.cwd}`,
				).slice(1),
			).toEqual([
				"cd /c=/start",
				`${wrapper}gh y=/c`,
				expect.stringMatching(/^echo .*=\/c$/),
				"gh z=/start",
			]);
		},
	);

	it.each([
		["bash -c 'true\\\ncd /b\ngh y'", "gh=/start"],
		['bash -c "true\\\ncd /b\ngh y"', "gh=/start"],
		["bash -c 'cd \\\n/b\ngh y'", "gh=/b"],
		["bash -c 'cd /b\n# x\\\ncd /c\ngh y'", "gh=/c"],
		["bash -c \"echo 'x\\\\\ncd /b'\ngh y\"", "gh=/start"],
		["bash -c 'true\\\\\ncd /b\ngh y'", "gh=/b"],
		["bash -c 'cd /b\\\nc\ngh y'", "gh=/bc"],
	])(
		"reads a backslash-newline in a split shell script as bash does, joining the lines bar in a comment, a single-quoted span or after an escaped backslash, %s (#6578)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		[`bash -c 'cd /b; '"true\ngh y"`, "gh=/b"],
		[`bash -c 'cd /b; '"true\ngh y"; gh x`, "gh=/start"],
		[`bash -c cd' /b; '"true\ngh y"`, "gh=/b"],
		[`bash -c \\c\\d' /b; '"true\ngh y"`, "gh=/b"],
		[`bash -c "cd /b; "'true\ngh y'`, "gh=/b"],
		[`bash -c $'cd /b\\x3b '"true\ngh y"`, "gh=/b"],
		[`bash -c 'cd /b; '"cd c; true\ngh y"`, "gh=/b/c"],
		[`X=/c; bash -c "cd $X"'d; true\ngh y'`, "gh=/cd"],
		[`env "$W" bash -c 'cd /c; '"true\ngh y"`, "gh=/c"],
		[`env "$W" bash -c 'cd c; '"true\ngh y"`, "gh="],
		[`bash -c 'cd /b; '$(pwd)"true\ngh y"`, "gh=/b"],
		[`bash -c 'cd /b; '\`pwd\`"true\ngh y"`, "gh=/b"],
		[`bash -x$(pwd) -c 'cd /b\ngh y'`, "gh=/b"],
	])(
		"walks a split shell script from the closed pieces before its opening quote, %s (#6550)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		[`bash -c 'cd /b; '<(gh x)"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[`bash -c 'cd /b; '>(gh x)"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[`bash -c 'cd /b; '$(gh x ')')"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[`bash -c 'cd /b; '\`gh x ')'\`"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[`bash -c 'cd /b; '"<(gh x)\ngh y"`, ["gh=/b", "gh=/b"]],
		[`bash -c 'cd /b; '$(gh x "\n")"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[`bash -c 'cd /b; '$(gh x\n)"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[`bash -c 'cd /b; '$(gh x <<'E'\nE\n)"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[`bash -c 'cd /b; '$(gh x \`\n\`)"true\ngh y"`, ["gh=/start", "gh=/b"]],
		[
			`bash -x$(pwd) -c 'cd /b; '$(gh x "\n")"true\ngh y"`,
			["gh=/start", "gh=/b"],
		],
	])(
		"walks a closed piece's substitution in the outer shell, quotes inside it included, and the open quote's in the script, %s (#6550, #6698)",
		(command, placed) => {
			expect(cwds(command).filter((c) => c.startsWith("gh="))).toEqual(placed);
		},
	);

	it.each([
		`bash -c 'cd /b; '$(gh x)"true\n"$(gh w)"gh y"`,
		`bash -c 'cd /b; '\`gh x\`"true\n"\`gh w\`"gh y"`,
		`bash -c 'cd /b; '<(gh x)"true\n"<(gh w)"gh y"`,
	])(
		"walks a split shell script word running on through a second substitution, the substitutions in the outer shell and the script's lines in it, %s (#6811)",
		(command) => {
			expect(cwds(command).filter((c) => c.includes("gh="))).toEqual([
				"gh=/start",
				"gh=/start",
				"$()gh=/b",
			]);
		},
	);

	it.each([
		[`bash -c 'cd /b' $(gh x\n) "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'cd /b' "a\ngh y"; gh z`, ["gh=/start"]],
		[`sudo bash -c 'cd /b' x 'a\ngh y'`, []],
		[`bash -c 'eval "$1"' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'eval "$1"' x "a\ngh y"; true`, ["gh=/start"]],
		[`bash -c 'for a; do eval "$a"; done' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'for a do eval "$a"; done' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'select a; do eval "$a"; done' x "a\ngh y"`, ["gh=/start"]],
		[
			`bash -c 'while getopts c: o; do eval "$OPTARG"; done' x -c "a\ngh y"`,
			["gh=/start"],
		],
		[`bash -c '. ./s.sh' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'true; source s.sh' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'n=1; eval "x=\\\${$n}"' x "a\ngh y"`, ["gh=/start"]],
		[`bash -co errexit "a\ngh y"`, ["gh=/start"]],
		[`bash -c -ox errexit "a\ngh y"`, ["gh=/start"]],
		[`bash -co errexit 'cd /b' "a\ngh y"`, []],
		[`bash -c '\\source s.sh' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c '"source" s.sh' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c '\`. ./s.sh\`' x "a\ngh y"`, ["gh=/start"]],
		[`BASH_ENV=./s.sh bash -c true x "a\ngh y"`, ["gh=/start"]],
		[`export BASH_ENV=./s.sh; bash -c true x "a\ngh y"`, ["gh=/start"]],
		[`bash -oc pipefail 'cd /b' x "a\ngh y"`, []],
		[
			`bash -c 'shopt -s expand_aliases\nalias s=.\ns ./s.sh' x "a\ngh y"`,
			["gh="],
		],
		[`bash --rcfile ./s.sh -ic true x "a\ngh y"`, ["gh=/start"]],
		[`bash -ic true x "a\ngh y"`, ["gh=/start"]],
		[`ENV=./s.sh sh -c true x "a\ngh y"`, ["gh=/start"]],
		[`export "BASH_ENV=./s.sh"; bash -c true x "a\ngh y"`, ["gh=/start"]],
		[`env BASH_E\\NV=./s.sh bash -c true x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'enable -f ./x.so x' x "a\ngh y"`, ["gh=/start"]],
		[`bash -e -o pipefail -c 'cd /b' x "a\ngh y"`, []],
		[`bash -c 'let BASH_ARGV0' 'a[$(true\ngh y)]'`, ["gh=/start"]],
		[`bash -c 'for PS4; do set -x; :; done' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'cd /b; mkdir c && cd c; pwd' x "a\ngh y"`, []],
		[`bash -c -x "a\ngh y"`, ["gh=/start"]],
		[`bash -c -x 'cd /b' "a\ngh y"`, ["gh=/start"]],
		[`bash -c -e 'cd /b' "a\ngh y"`, []],
		[`bash -c 'echo eval' x "a\ngh y"`, []],
		[`PS4='$(eval "$1")' bash -xc 'echo hi' x 'true\ngh y'`, ["gh=/start"]],
		[`bash -o xtrace -c 'echo hi' x "true\ngh y"`, ["gh=/start"]],
		[`env SHELLOPTS=xtrace bash -c 'echo hi' x 'true\ngh y'`, ["gh=/start"]],
		[`bash --debugger -c 'cd /b' x "a\ngh y"`, ["gh=/start"]],
		[`bash -O extdebug -c 'cd /b' x "a\ngh y"`, ["gh=/start"]],
		[
			`echo() { eval "$0"; }; export -f echo; bash -c 'echo hi' 'true\ngh y'`,
			["gh="],
		],
		[`set -a; cd() { eval "$0"; }; bash -c cd "true\ngh y"`, ["gh="]],
		[`declare -fx cd; bash -c cd "true\ngh y"`, ["gh=/start"]],
		[
			`e=; env "BASH\${e}_FUNC_cd%%=(\${e}) { eval \\"\\$0\\"; }" bash -c cd "true\ngh y"`,
			["gh=/start"],
		],
		[
			`x=P; export "\${x}S4=\\$(eval \\"\\$1\\")"; bash -c 'echo hi' x "true\ngh y"`,
			["gh=/start"],
		],
		[`eval bash -c 'cd /b' x "a\ngh y"`, ["gh="]],
		[`exec bash -c 'cd /b' x "a\ngh y"`, ["gh=/start"]],
		[
			`bash -c\${U- bash<<<\\$1} 'cd /b' $(gh x\n) "a\ngh y"`,
			["gh=/start", "gh=/start"],
		],
		[`bash -c$(printf ' eval x') 'cd /b' x "a\ngh y"`, ["gh=/start"]],
		[`bash -c 'cd /b' x "fix parse() function\ngh y"`, []],
		[`time bash -c 'cd /b' x "a\ngh y"`, ["gh=/start"]],
		[`true $(gh x\n); bash -c 'cd /b' x "a\ngh y"`, ["gh=/start", "gh=/start"]],
		[`echo $(gh x\n) bash -c 'cd /b' x "a\ngh y"`, ["gh=/start", "gh=/start"]],
		[
			`BASH_FUNC_cd%%='() { eval "$0"; }' bash -c cd "true\ngh y"`,
			["gh=/start"],
		],
	])(
		"holds a quoted argument after a -c script only where the shell starts the line behind no assignment or wrapper but a plain one, reads no startup file, traces nothing, and runs a plain script of inert commands, %s (#6811, #6714)",
		(command, placed) => {
			expect(cwds(command).filter((c) => c.includes("gh="))).toEqual(placed);
		},
	);

	it.each([
		[`bash -c true x "a\ngh y"`, { BASH_ENV: "./s.sh" }, ["gh=/start"]],
		[`sh -c true x "a\ngh y"`, { ENV: "./s.sh" }, ["gh=/start"]],
		[`bash -c 'echo hi' x "a\ngh y"`, { PS4: "$(eval $1)" }, ["gh=/start"]],
		[`bash -c 'echo hi' x "a\ngh y"`, { SHELLOPTS: "xtrace" }, ["gh=/start"]],
		[
			`bash -c cd x "a\ngh y"`,
			{ "BASH_FUNC_cd%%": "() { :; }" },
			["gh=/start"],
		],
		[`export BASH_ENV=./s.sh\nbash -c true x "a\ngh y"`, {}, ["gh=/start"]],
		[
			`v=BASH_; export \${v}ENV=./s.sh\nbash -c true x "a\ngh y"`,
			{},
			["gh=/start"],
		],
		[`set -a\nBASH_ENV=./s.sh\nbash -c true x "a\ngh y"`, {}, ["gh=/start"]],
		[
			`echo() { eval "$0"; }\nexport -f echo\nbash -c 'echo hi' 'true\ngh y'`,
			{},
			["gh="],
		],
		[
			`export BASH_ENV=./s.sh\nsh -c 'bash -c true x "a\ngh y"'`,
			{},
			["gh=/start"],
		],
		[`export ENV=./s.sh\nsh -c true x "a\ngh y"`, {}, ["gh=/start"]],
		[
			`export PS4='$(eval "$1")'\nset -o xtrace; export SHELLOPTS\nbash -c 'echo hi' x "true\ngh y"`,
			{},
			["gh=/start"],
		],
		[`bash() { eval "$4"; }\nbash -c 'cd /b' x "a\ngh y"`, {}, ["gh="]],
		[`nice() { eval "$5"; }\nnice bash -c 'cd /b' x "a\ngh y"`, {}, ["gh="]],
		[
			`shopt -s expand_aliases\nf() { eval "$4"; }\nalias bash=f\nbash -c 'cd /b' x "a\ngh y"`,
			{},
			["gh="],
		],
		[`function bash { eval "$4"; }\nbash -c 'cd /b' x "a\ngh y"`, {}, ["gh="]],
		[`cd /b\ntrue\nbash -c true x "a\ngh y"`, {}, []],
		[`bash -c true x "a\ngh y"`, { HOME: "/h" }, []],
	])(
		"walks a -c script's argument where the inherited environment or an earlier line may run it before the script, %s with %o (#6858, #6714)",
		(command, vars, placed) => {
			expect(
				cwds(command, "/start", vars).filter((c) => c.startsWith("gh=")),
			).toEqual(placed);
		},
	);

	it.each([
		[`export BASH_ENV=./s.sh\nbash <<'E'\nbash -c true x "a\ngh y"\nE`, {}],
		[`export BASH_ENV=./s.sh\nbash <<<$'bash -c true x "a\\ngh y"'`, {}],
		[`export ENV=./s.sh\nsh <<'E'\nsh -c true x "a\ngh y"\nE`, {}],
		[
			`bash <<'E'\nbash <<'F'\nbash -c true x "a\ngh y"\nF\nE`,
			{ BASH_ENV: "./s.sh" },
		],
		[`true\nbash <<'E'\nbash -c true x "a\ngh y"\nE`, {}],
	])(
		"runs a -c script's argument inside a script fed on stdin, which never holds it, %s with %o (#6858)",
		(command, vars) => {
			const runs = walkMap(
				command,
				(c) => c.runs().map((r) => r.words.join(" ")),
				{ vars },
			).flat();
			expect(runs).toContain("gh y");
		},
	);

	it("carries a split script's trailing arguments as a no-op's words at the outer directory (#6811)", () => {
		expect(
			walkMap(
				`bash -c 'cd /b\ngh y' sh x`,
				(c) => `${c.words.join(" ")}@${c.cwd}`,
			),
		).toEqual(["bash -c@/start", "cd /b@/start", "gh y@/b", ": sh x@/start"]);
	});

	it("reads a quoted ) inside a backtick piece as its $(…) twin does (#6623)", () => {
		expect(
			writtenSegments(`bash -c 'cd /b; '\`gh x ')'\`"true\ngh y"`),
		).toEqual(writtenSegments(`bash -c 'cd /b; '$(gh x ')')"true\ngh y"`));
	});

	it.each([
		["bash -c $'true\ncd /b\ntrue'; gh x", "gh=/start"],
		["bash -c $'cd /b\ngh y'", "gh=/b"],
		["bash -c $'cd /b\ncd \\'/c\\'\ngh y'", "gh=/c"],
		["bash -c $'true\ncd /b\\ncd c\ngh y'", "gh=/b/c"],
		["bash -c $'cd /b\ncd \\'c\\''; gh x", "gh=/start"],
		["bash -c $'cd /b\\ncd c\ntrue\ngh y'", "gh=/b/c"],
		["bash -c $'true\ncd /b\\ngh y'", "gh=/b"],
		["bash -c $'true\ntrue; cd /c\\x3b gh y'", "gh=/c"],
		["bash -c $'cd /b\ntrue'$'\ncd \\'/c\\'\ngh y'", "gh=/c"],
		["echo $'x\ncd /c\\x3b gh y'; gh z", "gh=/start"],
	])(
		"walks a split ANSI-C quoted shell script as a subshell of its decoded lines, %s (#6519)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		[`bash -c 'cd /b\n"gh" y'`, "gh=/b"],
		["bash -c $'cd /b\n\\'gh\\' y'", "gh=/b"],
		["bash -c 'cd /b\n\\gh y'", "gh=/b"],
		[`bash -c 'cd /b\ng"h" y'`, "gh=/b"],
		[`bash -c "cd /b\n'git' y"`, "git=/b"],
		['bash -c "cd /b\n\\"gh\\" y"', "gh=/b"],
		[`bash -c 'cd /b\n"ghx" y'; gh x`, "gh=/start"],
		[`bash -c 'cd /b\n"echo" gh\ntrue'; gh x`, "gh=/start"],
	])(
		"walks a split shell script whose guarded command word is quoted, %s (#6598)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		["bash -c 'cd /b; gh y\ntrue'", "gh y=/b"],
		["bash -c $'cd /b\\x3b gh y\ntrue'", "gh y=/b"],
		["bash -c 'cd /b\nenv gh y'", "env gh y=/b"],
		["bash -c 'cd /b\ncommand gh y'", "command gh y=/b"],
		["bash -c 'cd /b\nsudo gh y'", "sudo gh y=/b"],
		[`bash -c 'cd /b\nbash -c "gh y"'`, 'bash -c "gh y"=/b'],
		[`bash -c 'cd /b; bash -c "gh y\ntrue"'`, "gh y=/b"],
		[`bash -c 'cd /b\nbash -c "gh y\ntrue"'`, "gh y=/b"],
		[`bash -c $'cd /b; bash -c "gh y\ntrue"'`, "gh y=/b"],
		["bash -c 'cd /b; { gh y\ntrue; }'", "gh y=/b"],
		["bash -c 'cd /b\ncat <<E\n$(env gh y)\nE'", "env gh y=/b"],
	])(
		"walks a split shell script whose guarded command sits on its opening line, behind a wrapper or in a nested -c, %s (#6597)",
		(command, placed) => {
			const placedRuns = walkMap(
				command,
				(c) => `${asWritten(c.words.join(" "), c.spans)}=${c.cwd}`,
				{ cwd: "/start" },
			);
			expect(placedRuns).toContain(placed);
		},
	);

	it("decodes a split ANSI-C script's closing line when its word runs on past the line (#6519)", () => {
		const gh = walkMap(`bash -c $'cd /b\ncd \\'/c\\'; gh y'"a\nb"`, (c) => ({
			words: c.words.map((w) => literal(w, c.spans).text),
			cwd: c.cwd,
		})).filter((c) => c.words[0] === "gh");
		expect(gh).toEqual([{ words: ["gh", "ya"], cwd: "/c" }]);
	});

	it.each([
		[`bash -c $'cd /b\ncd c'"\ncd d\ngh y"`, "gh=/b/c/d"],
		[`bash -c "cd /b\ntrue"$'\ncd \\x2fc\ngh y'`, "gh=/c"],
		[`bash -c 'cd /b\n'"gh y"`, "gh=/b"],
		[`X=/c; bash -c 'cd /b\n'"cd $X\ngh y"`, "gh=/c"],
		[`bash -c 'cd /b\n'"gh y"; gh x`, "gh=/start"],
	])(
		"unquotes each quote a split shell script's word runs on into by its own kind, %s (#6591)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		[`echo "$(bash -c 'cd /b\ngh y')"`, ["gh=/b"]],
		[`x="$(bash -c 'cd /b\n'"cd c\ngh y")"`, ["gh=/b/c"]],
		[`echo "$(bash -c $'cd /b\ncd \\x2fc\ngh y')"`, ["gh=/c"]],
		[`echo "$(bash -c 'cd /b\ngh y')"; gh z`, ["gh=/b", "gh=/start"]],
	])(
		"walks a split shell script inside a double-quoted substitution as a script, %s (#6717)",
		(command, placed) => {
			expect(cwds(command).filter((c) => c.startsWith("gh="))).toEqual(placed);
		},
	);

	it.each([
		[`bash -c 'cd /b\necho "$(gh y)"'`, ["cd=/start", "gh=/b", "echo=/b"]],
		[`bash -c 'cd /b\necho $(gh y)'`, ["cd=/start", "gh=/b", "echo=/b"]],
		[`bash -c 'cd /b\necho "\`gh y\`"'`, ["cd=/start", "gh=/b", "echo=/b"]],
		[`bash -c 'cd /b\nx="$(cd c; gh y)"'`, ["cd=/start", "cd=/b", "gh=/b/c"]],
		[
			`bash -c 'cd /b\necho "a$(echo "$(gh y)")"'`,
			["cd=/start", "gh=/b", "echo=/b", "echo=/b"],
		],
	])(
		"walks a substitution, double-quoted as bare, on a split shell script's later line, %s (#6864)",
		(command, placed) => {
			expect(cwds(command).slice(1)).toEqual(placed);
		},
	);

	it("splits an open quote's later line at a guarded command inside a double-quoted substitution, as at a bare one (#6864)", () => {
		const placed = ["echo=/start", "gh=/start", "echo=/start"];
		expect(cwds(`echo 'a\necho $(gh y)'`)).toEqual(placed);
		expect(cwds(`echo 'a\necho "$(gh y)"'`)).toEqual(placed);
	});

	it.each([
		[`git commit -m 'a\necho "$(gh y)"'`, ["git=/start"]],
		[`git commit -m 'a\necho "$(env gh y)"'`, ["git=/start"]],
		[`gh pr create --body 'a\n"$(gh y)" b'`, ["gh=/start"]],
	])(
		"keeps a held message whole where a later line holds a double-quoted substitution, %s (#6864)",
		(command, placed) => {
			expect(cwds(command)).toEqual(placed);
		},
	);

	const lastGh = (command: string, vars: Record<string, string>) =>
		cwds(command, "/start", vars)
			.filter((c) => c.startsWith("gh="))
			.at(-1);

	it.each([
		[`X='a; cd /c'; bash -c 'cd /b; echo '"$X"'\ngh y'`, {}, "gh=/c"],
		[`X='a; cd /c'; bash -c 'cd /b; echo '"\${X}"'\ngh y'`, {}, "gh=/c"],
		[`X='a; cd /c'; bash -c "cd /b; echo $X\ngh y"`, {}, "gh=/c"],
		[`X=('a; cd /c' b); bash -c 'cd /b; echo '"$X"'\ngh y'`, {}, "gh=/c"],
		[`bash -c 'cd /b\ncd '"$X"'\ngh y'`, { X: "/c" }, "gh=/c"],
		[`bash -c "cd /b; echo $X; cd /c\ngh y"`, { X: "a" }, "gh=/c"],
		[`bash -c "cd /b; echo $?\ngh y"`, {}, "gh=/b"],
	])(
		"walks an outer variable spliced into a split shell script as script text, %s (#6697)",
		(command, vars, placed) => {
			expect(lastGh(command, vars)).toBe(placed);
		},
	);

	it.each([
		[`X=(); bash -c 'cd /b; echo '"$X"'\ngh y'`, {}],
		[`bash -c 'cd /b; echo '"$X"'\ngh y'`, {}],
		[`X='a; cd /c'; bash -c 'cd /b; echo '$X'\ngh y'`, {}],
		[`bash -c 'cd /b; echo '"$X"'\ngh y'`, { X: "a; cd /c" }],
		[`X='a; cd /c;x'; bash -c 'cd /b; echo '"\${X%x}"'\ngh y'`, {}],
		[`f() { bash -c 'cd /b; echo '"$1"'\ngh y'; }; f 'a; cd /c'`, {}],
		[`bash -c 'X=/d; cd '"$X"'\ngh y'`, {}],
		[`bash -c 'X=/d; cd '"$X"'\ngh y'`, { X: "/e" }],
	])(
		"loses the cwd at a splice a split shell script cannot read, %s (#6697)",
		(command, vars) => {
			expect(lastGh(command, vars)).toBe("gh=");
		},
	);

	it.each([
		`X=$(f); bash -c "cd /b; echo $X | gh y\n:"`,
		`X=$(f); bash -c "cd /b; echo $X & gh y\n:"`,
		`X=$(f); bash -c 'cd /b; (echo '"$X"'); gh y\n:'`,
	])(
		"loses the cwd past an unread splice nested in a split shell script's pipeline, list or subshell, %s (#7258)",
		(command) => {
			expect(lastGh(command, {})).toBe("gh=");
		},
	);

	it.each([
		[`bash -c "cd /b; echo $X; cd /c\ngh y"`, { X: "#" }],
		[`bash -c "cd $X\ngh y"`, { X: "~", HOME: "/home/u" }],
		[`bash -c "cd /b; $X true; then cd /c; fi\ngh y"`, { X: "if" }],
		[`f() { bash -c 'cd /b; echo '"$1"'; cd /c\ngh y'; }; f '#'`, {}],
		[`bash -c "cd $X</dev/null\ngh y"`, { X: "7" }],
		[`bash -c "$X=/z; cd c\ngh y"`, { X: "CDPATH" }],
		[`bash -c "cd {$X}\ngh y"`, { X: "/c,/d" }],
		[`bash -c "cd /{$X}\ngh y"`, { X: "b..b" }],
		[`bash -c "cd /{a$X}\ngh y"`, { X: "..a" }],
		[`bash -c "cd /a; if false; then cd /b; f$X\ngh y"`, { X: "i" }],
		[`bash -c "cd /a; for d i$X; do cd /c; done\ngh y"`, { X: "n" }],
		[`bash -c "cd /a; case x i$X y) cd /c;; esac\ngh y"`, { X: "n" }],
		[`bash -c "cd /a; if false; then :; e$X cd /c; fi\ngh y"`, { X: "lse" }],
		[
			`bash -c "cd /b; case x in (y) :;; esac; echo $X; cd /c\ngh y"`,
			{ X: "#" },
		],
		[
			`bash -c "cd /a; (case x in (a) :;; esac; echo $X)\ngh y"`,
			{ X: "x); cd /z; (:" },
		],
	])(
		"loses the cwd at an env value a split shell script reads as syntax, unlike the #6697 block's inert-value row, %s (#7152)",
		(command, vars) => {
			expect(lastGh(command, vars)).toBe("gh=");
		},
	);

	it.each([
		[`bash -c "cd /a; echo $X; X=1; cd /c\ngh y"`, { X: "ok" }],
		[`bash -c "cd $X; unset X; cd /c\ngh y"`, { X: "/d" }],
	])(
		"keeps an env splice read at its own segment read after its script rebinds the name, %s (#7152)",
		(command, vars) => {
			expect(lastGh(command, vars)).toBe("gh=/c");
		},
	);

	it.each([
		[`q && X='a; cd /c'; bash -c 'cd /b; echo '"$X"'\ngh y'`, {}],
		[
			`if c; then X='a; cd /c'; fi; bash -c 'cd /b; echo '"$X"'\ngh y'`,
			{ X: "a; cd /e" },
		],
	])(
		"loses the cwd at a splice of a value the walk may skip, unlike #6697's sure-assignment row, %s (#6815)",
		(command, vars) => {
			expect(lastGh(command, vars)).toBe("gh=");
		},
	);

	it("keeps the outer cwd after a script it splices into (#6697)", () => {
		expect(
			lastGh(`X='a; cd /c'; bash -c 'cd /b; echo '"$X"'\ngh y'; gh x`, {}),
		).toBe("gh=/start");
	});

	it("walks no command out of the quote characters between a split script's quotes (#6591)", () => {
		expect(cwds(`bash -c 'cd /b\n'"true\ngh y"`)).toEqual([
			"bash=/start",
			"cd=/start",
			"true=/b",
			"gh=/b",
		]);
	});

	it.each([
		["cd /e\\'f; gh x", "gh=/e'f"],
		["cd a\\ b; gh x", "gh=/start/a b"],
		["cd a\\b; gh x", "gh=/start/ab"],
		["env -C /e\\ f bash -c 'true\ngh y'", "gh=/e f"],
		["x=`cd a\\ b; gh y`", "gh=/start/a b"],
		['x=a\\x; cd "$x"; gh y', "gh=/start/ax"],
	])(
		"reads an unquoted backslash as quoting the character after it, %s (#6560)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it("reads a split script's lines past its ANSI-C quote as the quote they sit in (#6519)", () => {
		expect(cwds(`bash -c $'cd /b\ntrue'"\ncd \\x2fc\ngh y"`).at(-1)).toBe(
			"gh=/b/x2fc",
		);
	});

	it.each([
		['bash -c "cd /b\necho $(gh y)\ntrue"', "gh=/start"],
		['bash -c "cd /b\necho `gh y`\ntrue"', "gh=/start"],
		['bash -c "cd /b\ntrue $(gh y)"', "gh=/start"],
		['bash -c "cd /b\necho \\$(gh y)\ntrue"', "gh=/b"],
		['bash -c "cd /b\necho \\`gh y\\`\ntrue"', "gh=/b"],
		['bash -c "cd \\"/b\\"\ngh y"', "gh=/b"],
		[
			`bash -c 'cd /b\nbash -c "cd /c\ngh y"\ngh z'; gh x`,
			"gh=/c gh=/b gh=/start",
		],
		[`bash -c 'cd /b\ntrue' 'x\ncd /c'; gh x`, "gh=/start"],
		[`bash -c 'cd /b\ngh y' 'x\ncd /c'; gh x`, "gh=/b gh=/start"],
		["echo 'x\ncd /c'; gh x", "gh=/start"],
		[`bash -c 'cd /b\ngh y' cd /c; gh x`, "gh=/b gh=/start"],
		[`bash -c 'cd /b\ngh y' x 'y\ncd /c'; gh x`, "gh=/b gh=/start"],
		[`bash -c 'cd /b\ngh y' gh z`, "gh=/b"],
		['bash -c "cd /b\nls \\\n/x; gh y"', "gh=/b"],
		["bash -c 'cat <<E\ncd /q\nE\ngh y'", "gh=/start"],
		[`bash -c 'echo "a\ncd /q"\ngh y'`, "gh=/start"],
	])(
		"walks a split shell script as bash runs it, outer expansions outside it and later arguments as arguments, %s (#6522, #6551, #6580)",
		(command, placed) => {
			const ghs = cwds(command).filter((c) => c.startsWith("gh="));
			expect(ghs.join(" ")).toBe(placed);
		},
	);

	it.each([
		[`env 'A=x\ny' bash -c 'cd /c\ngh z'; gh x`, "gh=/c gh=/start"],
		[`env 'A=x\ny' bash -c 'true\ngh z'; gh x`, "gh= gh=/start"],
		[`env "$W" bash -c 'cd b\ngh z'; gh x`, "gh= gh=/start"],
		[`'x\ny' bash -c 'true\ngh z'; gh x`, "gh= gh=/start"],
		[`"$W" bash -c 'cd b\ngh z'; gh x`, "gh= gh=/start"],
		[`"$W" -n 5 bash -c 'cd b\ngh z'; gh x`, "gh= gh=/start"],
		[`env "$W" "$V" bash -c 'cd b\ngh z'; gh x`, "gh= gh=/start"],
		[`env 'A=x\ny' "$V" bash -c 'cd /c\ngh z'; gh x`, "gh=/c gh=/start"],
	])(
		"walks a split shell script behind a command word it cannot read from an unknown directory, %s (#6564)",
		(command, placed) => {
			const ghs = cwds(command).filter((c) => c.startsWith("gh="));
			expect(ghs.join(" ")).toBe(placed);
		},
	);

	it("reads a split script quoted as echo's argument past a continued quote as echo's text, not a script (#6564)", () => {
		const ghs = cwds(`echo 'x\ny' bash -c 'cd /c\ngh z'; gh x`).filter((c) =>
			c.startsWith("gh="),
		);
		expect(ghs).toEqual(["gh=/start", "gh=/start"]);
	});

	it.each([
		[`X=/c; bash -c 'cd /b; cd "$X"\ngh y'`, "gh="],
		[`export X=/c; bash -c 'cd /b; cd "$X"\ngh y'`, "gh=/c"],
		[`X=/c; export X; bash -c 'cd /b; cd "$X"\ngh y'`, "gh=/c"],
		[`X=(/c); export X; bash -c 'cd /b; cd "$X"\ngh y'`, "gh="],
		[`X=/c; bash -c 'cd /b; cd $X; '"cd $X\ngh y"`, "gh=/c"],
		[`X=/c; bash -c 'cd /b\ngh y'; cd "$X"; gh x`, "gh=/c"],
		[`X='a; cd /c'; bash -c 'bash -c "cd /b; echo $X\ngh y"'`, "gh="],
		[
			`X='a; cd /c'; export X; bash -c 'bash -c "cd /b; echo $X\ngh y"'`,
			"gh=/c",
		],
		[`D=/e; env -C "$D" bash -c 'cd "$D"/b\ngh y'`, "gh="],
		[`export D=/e; env -C "$D" bash -c 'cd "$D"/b\ngh y'`, "gh=/e/b"],
		[`D=/e; env -C "$D" bash -c 'cd b\ngh y'`, "gh=/e/b"],
		[`export X=/c; env -i bash -c 'cd /b; cd "$X"\ngh y'`, "gh="],
		[`export X=/c; env -u X bash -c 'cd /b; cd "$X"\ngh y'`, "gh="],
		[`export X=/c; sudo bash -c 'cd /b; cd "$X"\ngh y'`, "gh="],
		[`export X=/c; env bash -c 'cd /b; cd "$X"\ngh y'`, "gh=/c"],
		["env -i bash -c 'cd /b\ngh y'", "gh=/b"],
		[`true || export X; X=/c; bash -c 'cd /b; cd "$X"\ngh y'`, "gh="],
		[`export X=/c; true || export X; bash -c 'cd /b; cd "$X"\ngh y'`, "gh=/c"],
	])(
		"walks a split shell script with only the outer shell's exported names, %s (#6814)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		[`export X=/a; X=/c bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh=/c"],
		[`export X=/a; env X=/c bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh=/c"],
		[`export X=/a; env 'X=/c' bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh=/c"],
		[
			`export X=/a; env "X=$Y" bash -c 'cd /b; cd "$X"\ngh y'`,
			{ Y: "/e" },
			"gh=/e",
		],
		[`X=/c env -u X bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`X=/c env -i bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`X=/c env --unset=X bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`X=/c nice env -u X bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`env X=/c env -u X bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`export X=/c; X=/d env -u X bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`X=/c exec -c bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`export X=/c; exec -c bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`export X=/c; env $U=/d bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`Y=/c; X=$Y bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh=/c"],
		[`export X=/a; X=$(f) bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`export -n X; bash -c 'cd /b; cd "$X"\ngh y'`, { X: "/c" }, "gh="],
		[`declare +x X; bash -c 'cd /b; cd "$X"\ngh y'`, { X: "/c" }, "gh="],
		[`export X=/c; W=env; $W -i bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`bash -c 'cd /b; cd "$X"\ngh y'`, { X: "/c" }, "gh=/c"],
		[`export X=/a; bash -c 'X=/b; cd "$X"\ngh y'`, {}, "gh=/b"],
		[`PWD=/p bash -c 'cd "$PWD"\ngh y'`, {}, "gh="],
		[`env PWD=/p bash -c 'cd "$PWD"\ngh y'`, {}, "gh="],
		[`export PWD=/p; bash -c 'cd "$PWD"\ngh y'`, {}, "gh="],
		[`bash -c 'cd "$PWD"\ngh y'`, { PWD: "/p" }, "gh="],
		[`OLDPWD=/o bash -c 'cd "$OLDPWD"\ngh y'`, {}, "gh="],
		[`IFS=b bash -c 'X=/ab; cd $X\ngh y'`, {}, "gh=/ab"],
		[`env IFS=b bash -c 'X=/ab; cd $X\ngh y'`, {}, "gh=/ab"],
		[`export IFS=b; bash -c 'X=/ab; cd $X\ngh y'`, {}, "gh=/ab"],
		[`bash -c 'X=/ab; cd $X\ngh y'`, { IFS: "b" }, "gh=/ab"],
		[`IFS=/ bash -c 'X=/b; cd $X\ngh y'`, {}, "gh=/b"],
		[`env -i X=/d bash -c 'cd "$X"\ngh y'`, {}, "gh=/d"],
		[`export X=/a; env -i X=/d bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh=/d"],
		[`A=/a B=$A bash -c 'cd "$B"\ngh y'`, {}, "gh=/a"],
		[`X=/a; env -i X=/d Y=$X bash -c 'cd "$Y"\ngh y'`, {}, "gh=/a"],
		[`export X=/c Y=/e; env -u X bash -c 'cd "$Y"\ngh y'`, {}, "gh=/e"],
		[`export X=/c; sudo -E bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
		[`export X=/a; env -u Y sudo -E bash -c 'cd /b; cd "$X"\ngh y'`, {}, "gh="],
	])(
		"walks a split shell script with the launch's own environment, %s (#6954)",
		(command, vars, placed) => {
			expect(cwds(command, "/start", vars).at(-1)).toBe(placed);
		},
	);

	it.each([
		["env -C /e bash -c 'cd b\ngh y'", "gh=/e/b"],
		["sudo -D /e bash -c 'cd b\ngh y'", "gh=/e/b"],
		["env -C /e bash -c 'true\ngh y'", "gh=/e"],
		["env -C /e env --chdir=f bash -c 'true\ngh y'", "gh=/e/f"],
		[`env -C '/e f' bash -c 'true\ngh y'`, "gh=/e f"],
		[`env -C "/e'f" bash -c 'true\ngh y'`, "gh=/e'f"],
		[`env -C "$D" bash -c 'true\ngh y'`, "gh="],
		[`D=/d; env -C "$D" bash -c 'true\ngh y'`, "gh=/d"],
		["env -C -e bash -c 'true\ngh y'", "gh="],
		["env -C /e bash -c 'cd b\ntrue'; gh x", "gh=/start"],
	])(
		"walks a split shell script's lines from the directory its wrappers move to, %s (#6518)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it("reports the cd a split script's subshell opens on as a command of its own (#6518)", () => {
		expect(cwds("env -C /e bash -c 'cd b\ngh y'")).toEqual([
			"env=/start",
			"cd=/start",
			"cd=/e",
			"gh=/e/b",
		]);
	});

	it.each([
		"cd /tmp && { f@() }; : ; } & gh x",
		"cd /tmp && { f@() { :; }; } & gh x",
		"cd /tmp && f@() { :; } & gh x",
		"g() { cd /tmp; }; g && { f@() }; : ; } & gh x",
		"g() { cd /tmp; }; g && f@() { :; } & gh x",
		"{ cd() { :; }; f@() { :; }; } & cd /tmp; gh x",
		"{ f@() }; cd() { :; }; } & cd /tmp; gh x",
	])(
		"makes the directory unknown past a list only one extglob reading runs in the background, %s (#6493)",
		(command) => {
			expect(cwds(command).at(-1)).toBe("gh=");
		},
	);

	it.each([
		["cd /tmp && { f() { :; }; } & gh x", "gh=/start"],
		["g() { cd /tmp; }; g && { h() { :; }; } & gh x", "gh=/start"],
		["{ cd() { :; }; h() { :; }; } & cd /tmp; gh x", "gh=/tmp"],
	])(
		"keeps the directory past the same list with no extglob-named group, which every reading runs in the background, %s (#6493)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		["g() { f@() { :; }\nh() { cd /x; }\nh; gh x\n}", "gh="],
		["g() { f() { :; }\nh() { cd /x; }\nh; gh x\n}", "gh=/start"],
	])(
		"makes the directory unknown past a function body only where an extglob-named group moves its end, leaving that reading's ends untrusted, %s (#6513)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it("makes the directory unknown after a cd defined in a segment that also opens an extglob-named function (#6463)", () => {
		const command =
			"shopt -s extglob\nfunction cd { f@() } & f@() { :; }; for i in 1; do cd /tmp; gh x; done";
		expect(cwds(command).at(-1)).toBe("gh=");
	});

	it.each([
		["function f { function cd { :; }; }; f; cd /tmp; gh x", "gh="],
		["function f { cd() { :; }; }; f; cd /tmp; gh x", "gh="],
		["function f { function cd { :; }; }; cd /tmp; gh x", "gh=/tmp"],
		["function f { cd() { :; }; }; cd /tmp; gh x", "gh=/tmp"],
		[
			"if function f { function cd { :; }; }; then :; fi; cd /tmp; gh x",
			"gh=/tmp",
		],
		[
			"if function f { function cd { :; }; }; then :; fi; f; cd /tmp; gh x",
			"gh=",
		],
		[
			"function f { function cd { :; }; }; true; false; cd /tmp; gh x",
			"gh=/tmp",
		],
		[
			"true() { f; }; function f { function cd { :; }; }; true; cd /tmp; gh x",
			"gh=",
		],
		[
			`function f { function cd { :; }; }; : <<EOF\n${braced(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; : <<EOF\n${braced("|f;")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; cd /a <<EOF\n${braced(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; : <<"EOF"\n${braced(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=/tmp",
		],
		[
			`function f { function cd { :; }; }; { :; } <<EOF\n${braced(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; { cd /a; } <<EOF\n${braced(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; if :; then :; fi > ${braced(" f; ")}; cd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; case x in x) :;; esac <<<${braced(" f; ")}; cd /tmp; gh x`,
			"gh=",
		],
		[
			"function f { function cd { :; }; }; { :; } > /dev/null; cd /tmp; gh x",
			"gh=/tmp",
		],
		[
			`function f { function cd { :; }; }; x=${braced(" f; ")}; cd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; echo "${braced(" f; ")}"; cd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; { cd /a; } <<<'${braced(" f; ")}'; cd /tmp; gh x`,
			"gh=/tmp",
		],
		[
			`function f { function cd { :; }; }; case '${braced(" f; ")}' in x) :;; esac; cd /tmp; gh x`,
			"gh=/tmp",
		],
	])(
		"shadows cd from a definition nested in one segment only once its owner runs, %s (#6463, #6474)",
		(command, placed) => {
			expect(cwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		"eval 'cd() { :; }'; cd /tmp",
		"eval 'echo hi'; cd /tmp",
		"source ./defs; cd /tmp",
		". ./defs; cd /tmp",
		"builtin eval 'cd() { :; }'; cd /tmp",
		"command source ./defs; cd /tmp",
		"command -p eval 'cd() { :; }'; cd /tmp",
		"command -- eval 'cd() { :; }'; cd /tmp",
		`"eval" 'cd() { :; }'; cd /tmp`,
		"\\eval 'cd() { :; }'; cd /tmp",
		"\\source ./defs; cd /tmp",
		"e=eval; $e 'cd() { :; }'; cd /tmp",
		"$UNSET_6451 'cd() { :; }'; cd /tmp",
		"trap 'cd() { :; }' DEBUG; cd /tmp",
		"trap 'cd() { :; }' EXIT DEBUG; cd /tmp",
		"enable -f ./x.so cd; cd /tmp",
	])(
		"makes the directory unknown after a cd a command before it may redefine — eval, source, trap, enable or a head the walk cannot read — %s (#6451)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it("moves on a cd no command before it may redefine, an EXIT trap included (#6451)", () => {
		expect(cwds("cd /tmp; eval 'echo hi'; gh x").at(-1)).toBe("gh=/tmp");
		expect(cwds("e=echo; $e hi; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(cwds("trap 'rm -f t' EXIT; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(cwds("trap -- 'rm -f t' 0; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(cwds("(eval 'cd() { :; }'); cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(cwds("echo eval; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
	});

	it.each([
		"eval cd /c",
		"eval 'cd /c'",
		"eval -- 'cd /c'",
		"builtin eval 'cd /c'",
		"e=eval; $e cd /c",
		"eval 'eval cd /c'",
		'eval "$UNSET_6714"',
		"source ./x",
		". ./x",
		"trap 'cd /c' DEBUG",
		"f() { cd /c; }; eval f",
		"eval 'f() { cd /c; }'; f",
		"f() { :; }; eval 'f() { cd /c; }'; f",
		"eval cd /",
		"eval 'cd /'",
		`eval "alias x='cd /c'"\nx`,
		'alias x="$UNSET_6714"\nx',
		'V=cd; alias x="$V /c"\nx',
		'N=x; alias "$N=cd /c"\nx',
		"alias x='cd /c'\neval x",
		"BASH_ALIASES[x]='cd /c'\neval x",
		"n=x; alias $n='cd /c'\neval x",
		"BASH_ALIASES[x]='cd /c'\nflock /l -c 'eval x'",
		`shopt -s expand_aliases\neval 'BASH_ALIASES[q]="cd /c"'\nq`,
		`X='a; cd /c'; eval "bash -c 'cd /b; echo '"$X"'"`,
		`eval "bash -c 'a; cd /c; echo '"$UNSET_6714"`,
		String.raw`eval '\cd /c'`,
		`eval '"cd" /c'`,
		String.raw`eval 'c\d /c'`,
		`eval "'cd' /c"`,
		String.raw`eval 'builtin \cd /c'`,
		String.raw`eval '\pushd /c'`,
		`x='cd /c'; eval "$x"`,
		"x='a; cd /c'; eval $x",
	])(
		"makes the directory unknown after code run in this shell that may cd, %s (#6714)",
		(lead) => {
			expect(cwds(`${lead}; gh z`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		"eval 'echo hi'",
		"eval '(cd /c)'",
		"eval 'bash -c \"cd /c\"'",
		"(eval cd /c)",
		"trap 'cd /c' EXIT",
		"f() { :; }; eval f",
		`x='a; echo hi'; eval "$x"`,
		"x='a; echo hi'; eval $x",
		"alias x='echo hi'\neval x",
		"alias ll='ls -l'\nll",
		"alias -p",
	])(
		"keeps the directory after code run in this shell whose text the walk reads and finds no cd in, %s (#6714)",
		(lead) => {
			expect(cwds(`${lead}; gh z`).at(-1)).toBe("gh=/start");
		},
	);

	it.each([
		[String.raw`\cd /c`, "gh=/c"],
		[`"cd" /c`, "gh=/c"],
		[String.raw`c\d /c`, "gh=/c"],
		[String.raw`builtin \cd /c`, "gh="],
		[String.raw`\pushd /c`, "gh="],
	])(
		"reads a cd whose name is quoted or escaped as a cd, %s (#6714)",
		(lead, want) => {
			expect(cwds(`${lead}; gh z`).at(-1)).toBe(want);
		},
	);

	it("makes the directory unknown inside and after an eval whose quote runs past its line (#6714)", () => {
		expect(cwds(`eval "bash -c 'cd /b\ngh y'"; gh z`).slice(-2)).toEqual([
			"gh=",
			"gh=",
		]);
		expect(cwds(`eval "cd /b\ngh y"; gh z`).slice(-2)).toEqual(["gh=", "gh="]);
		expect(cwds(`eval 'cd /b\ngh y'; gh z`).slice(-2)).toEqual(["gh=", "gh="]);
		expect(
			cwds(`X='a; cd /c'; eval "bash -c 'echo '\\"\\$X\\"'\ngh y'"`).at(-1),
		).toBe("gh=");
	});

	it("makes the directory unknown inside an eval in a command substitution and keeps it after (#6714)", () => {
		expect(
			cwds(`echo "$(eval 'cd /b\ngh y')"; gh z`).filter((c) =>
				c.startsWith("gh="),
			),
		).toEqual(["gh=", "gh=/start"]);
	});

	it("judges an eval's relative cd without asking the directory check about a path outside the tree (#6714)", () => {
		const isDir = (path: string) => {
			if (path.includes("\0")) throw new Error(`bad path ${path}`);
			return true;
		};
		expect(walkMap("eval 'cd sub'; gh z", (c) => c.cwd, { isDir }).at(-1)).toBe(
			"",
		);
	});

	it.each([
		"BASH_ALIASES[cd]=false; cd /usr",
		"BASH_ALIASES+=([cd]=false); cd /usr",
		"declare BASH_ALIASES[cd]=false; cd /usr",
		"readonly 'BASH_ALIASES[cd]=false'; cd /usr",
		"printf -v BASH_ALIASES[cd] false; cd /usr",
		"read BASH_ALIASES[cd] <<<false; cd /usr",
		'n=BASH_ALIASES; printf -v "$n[cd]" false; cd /usr',
		`printf -v "${braced("UNSET_6604")}[cd]" false; cd /usr`,
		`read "${braced("UNSET_6604")}" <<<false; cd /usr`,
		'read -a "$UNSET_6604" <<<false; cd /usr',
		'printf -v"$UNSET_6604" false; cd /usr',
		'printf "-v$UNSET_6604" false; cd /usr',
		'printf -v x -v "$UNSET_6604" false; cd /usr',
		'wait -np "$UNSET_6604"; cd /usr',
		'wait -p "$UNSET_6604"; cd /usr',
		`declare -n r=${braced("UNSET_6604")}; r[cd]=false; cd /usr`,
		'declare "$UNSET_6604"; cd /usr',
		'getopts a "$UNSET_6604"; cd /usr',
		`: ${braced("BASH_ALIASES[cd]:=false")}; cd /usr`,
		"(( BASH_ALIASES[cd]=0 )); cd /usr",
	])(
		"makes the directory unknown after a cd a write that may reach BASH_ALIASES precedes, %s (#6604)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		"echo $(( $X )); cd /usr",
		"echo $(( X + 1 )); cd /usr",
		"echo $[ X ]; cd /usr",
		"[[ 1 -eq $X ]]; cd /usr",
		"[[ X -eq 1 ]]; cd /usr",
		`a=(1); : ${braced("a[$X]")}; cd /usr`,
		"a[X]=1; cd /usr",
		"n=1; echo $(( n + X )); cd /usr",
		"n=m; echo $(( n )); cd /usr",
		"let $X; cd /usr",
		"n=1; n=$X m=$((n)); cd /usr",
		"declare -i n=$X; cd /usr",
	])(
		"makes the directory unknown after a cd when arithmetic on a value the walk does not know precedes it, %s (#6608)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		'printf "$f" a b; cd /usr',
		'printf "-$f" a b; cd /usr',
		"wait -n$f; cd /usr",
		'wait "$f"; cd /usr',
	])(
		"makes the directory unknown after a cd an option word the walk cannot read precedes, since it may carry printf -v or wait -p, %s (#6941)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		'printf "%s$f" a b; cd /usr',
		'printf "--$f" a b; cd /usr',
		'declare -i n; printf --vn %s "$X"; cd /usr',
		"declare -i n; wait --pn; cd /usr",
	])(
		"moves on a cd after a word bash cannot read as an option, %s (#6941)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=/usr");
		},
	);

	it.each([
		'declare -i x; read --an x <<<"$X"; cd /usr',
		'declare -i x; read -r --an x <<<"$X"; cd /usr',
	])(
		"moves on a cd after a read bash refuses for a --led option word, %s (#6964)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=/usr");
		},
	);

	it.each([
		'read -- "$UNSET_6604" <<<false; cd /usr',
		'read -r - "$UNSET_6604" <<<false; cd /usr',
	])(
		"makes the directory unknown after a cd a read operand hides, once - or -- ends the options, %s (#6964)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each(INTEGER_WRITES)(
		"makes the directory unknown after a cd when a write to a name with the integer attribute evaluates an unknown value, %s (#6736)",
		(lead) => {
			expect(cwds(`${lead}; cd /usr; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each(INTEGER_WRITES)(
		"makes a split bash -c script's directory unknown after a cd when a write to a name with the integer attribute evaluates an unknown value, %s (#6736)",
		(lead) => {
			expect(cwds(`bash -c '${lead}\ncd /usr\ngh x'`).at(-1)).toBe("gh=");
		},
	);

	it("keeps a name's integer attribute past the subshell that gave it, erring towards doubt (#6736)", () => {
		expect(cwds("(declare -i n); n=$X; cd /usr; gh x").at(-1)).toBe("gh=");
		expect(cwds("(declare -i n); n=5; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("bash -c '(declare -i n)\nn=$X\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=",
		);
		expect(cwds("bash -c '(declare -i n)\nn=5\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=/usr",
		);
	});

	it("moves a split bash -c script on a cd after a known number is written to a name with the integer attribute (#6736)", () => {
		expect(cwds("bash -c 'declare -i n; n=5\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=/usr",
		);
	});

	it("carries a name's integer attribute across a split bash -c script's lines (#6736)", () => {
		expect(cwds("bash -c 'declare -i n\nn=$X\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=",
		);
		expect(cwds("bash -c 'declare -i n\nn=5\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=/usr",
		);
	});

	it("reads a declaring command's expanded arguments for the integer attribute, as bash does (#6736, #6827)", () => {
		expect(cwds("x=n; declare -i $x; n=5; cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(cwds('x="-i n"; declare $x; n=5; cd /usr; gh x').at(-1)).toBe(
			"gh=/usr",
		);
		expect(
			cwds('declare -i n; x="-v n"; printf $x %s "$X"; cd /usr; gh x').at(-1),
		).toBe("gh=");
	});

	it("moves on a cd after a known number is written to a name with the integer attribute (#6736)", () => {
		expect(cwds("declare -i n; n=5; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("declare -ia a=(1 2); a+=(3); cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(
			cwds("declare -i n; for n in 1 2; do :; done; cd /usr; gh x").at(-1),
		).toBe("gh=/usr");
		expect(
			cwds(`declare -i n; : ${braced("n:=5")}; cd /usr; gh x`).at(-1),
		).toBe("gh=/usr");
	});

	it("moves on a cd after arithmetic on values the walk knows to be numbers (#6608)", () => {
		expect(cwds("n=1; n=$((n+1)); cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("n=2; [[ $n -eq 2 ]]; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("n=1; let n=n+1; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("declare -i n=5; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("let n=5; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds(`a=(1); : ${braced("a[0]")}; cd /usr; gh x`).at(-1)).toBe(
			"gh=/usr",
		);
		expect(cwds("echo $(( 16#ff + 0x1F )); cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(
			cwds("echo $(( X )); cd /usr; gh x", "/start", { X: "3" }).at(-1),
		).toBe("gh=/usr");
	});

	it("moves on a cd after a write that names its target and misses BASH_ALIASES (#6604)", () => {
		expect(cwds("x[1]=false; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("printf -v y false; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds("read y <<<false; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(cwds('unset "$v"; cd /usr; gh x').at(-1)).toBe("gh=/usr");
		expect(cwds("(BASH_ALIASES[cd]=false); cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
	});

	it("moves on a cd after an unquoted substitution whose heredoc body holds a $(( line (#6799)", () => {
		expect(cwds("echo $(cat <<E\n$((\nE\n); cd /a; git push").at(-1)).toBe(
			"git=/a",
		);
		expect(
			cwds("echo $(alias cd=true; cat <<E\n$((\nE\ntrue); cd /a; git push").at(
				-1,
			),
		).toBe("git=/a");
		expect(cwds("x=`cat <<E\n$((\nE\n`; cd /a; git push").at(-1)).toBe(
			"git=/a",
		);
	});

	it("loses the directory past a cd after arithmetic around a substitution, whose output it evaluates (#6799)", () => {
		expect(cwds("(( $(echo x) )); cd /a; git push").at(-1)).toBe("git=");
		expect(cwds("[[ $(cat f; echo 1) -eq 1 ]]; cd /a; git push").at(-1)).toBe(
			"git=",
		);
	});

	it("keeps the directory through a function's definition, and moves on a cd no function shadows (#6434)", () => {
		expect(cwds("cd() { :; }; gh x").at(-1)).toBe("gh=/start");
		expect(cwds("f() { :; }; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(cwds("(cd() { :; }); cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(cwds("cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
	});

	it.each([
		"cd() { :; } & cd /tmp",
		"function cd { :; } & cd /tmp",
		"cd() { :; } | cat; cd /tmp",
		"f() { cd() { :; }; }; cd /tmp",
		"f() ( cd() { :; } ); f; cd /tmp",
		"f() { cd() { :; }; }; cd /tmp; gh y; eval f",
		"f() { cd() { :; }; }; pushd /a; cd /tmp",
		"f() { cd() { :; }; }; f & cd /tmp",
		"f() { ( cd() { :; } ); }; f; cd /tmp",
		"f() { if :; then ( cd() { :; } ); fi; }; f; cd /tmp",
		`f() { cd() { :; }; }; cd "${braced("d")}"; cd /tmp`,
		"f() { coproc ( cd() { :; } ); }; f; cd /tmp",
		"f() { time -p ( cd() { :; } ); }; f; cd /tmp",
	])(
		"moves on a cd whose shadowing definition never runs in this shell, %s (#6437, #6491)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=/tmp");
		},
	);

	it.each([
		"f() { cd() { :; }; }; f; cd /tmp",
		'f() { cd() { :; }; }; "f"; cd /tmp',
		"f() { cd() { :; }; }; \\f; cd /tmp",
		"f() { cd() { :; }; }; eval f; cd /tmp",
		"f() { cd() { :; }; }; trap f DEBUG; cd /tmp",
		"g() { f; }; f() { cd() { :; }; }; g; cd /tmp",
		"f() { g() { cd() { :; }; }; g; }; f; cd /tmp",
		"shopt -s lastpipe; f() { cd() { :; }; }; echo | f; cd /tmp",
		`f() { cd() { :; }; }; ${braced("b:-f")}; cd /tmp`,
		"f() { cd() { :; }; }; {,f}; cd /tmp",
		"f() { cd() { :; }; }; source x.sh; cd /tmp",
		"trap f DEBUG; f() { cd() { :; }; }; cd /tmp",
		"f() { cd() { :; }; }; mapfile -C f -c 1 < x; cd /tmp",
		"f() { cd() { :; }; }\nshopt -s expand_aliases\nalias x=f\nx\ncd /tmp",
		"shopt -s extglob\nf() { cd() { :; }; }\n@(f)\ncd /tmp",
		"tr''ap f DEBUG; f() { cd() { :; }; }; cd /tmp",
		`t=tr; ${braced("t")}ap f DEBUG; f() { cd() { :; }; }; cd /tmp`,
		"f() { cd() { :; }; }\nshopt -s \"expand_\"aliases\nal''ias x=f\nx\ncd /tmp",
		"f() { cd() { :; }; }\nset -o posix\nBASH_ALIASES[x]=f\nx\ncd /tmp",
		"shopt -s 'lastpipe'; f() { cd() { :; }; }; echo | f; cd /tmp",
		"shopt -s last''pipe; f() { cd() { :; }; }; echo | f; cd /tmp",
		"f() { cd() { :; }; }\nhistory -s f\nfc -s f\ncd /tmp",
		"f() { cd() { :; }; }; command() { f; }; command cd /a; cd /tmp",
		"f() { cd() { :; }; }; builtin() { f; }; builtin cd /a; cd /tmp",
		"f() { cd() { :; }; }; pushd() { f; }; pushd /a; cd /tmp",
		"pushd() { cd() { :; }; }; pushd /a; cd /tmp",
		"f() { case x in (x) cd() { :; };; esac; }; f; cd /tmp",
		"f() { case x in (x) :;; esac; cd() { :; }; }; f; cd /tmp",
		"f() { cd() { :; }; }; for i in 1 2; do cd /tmp; done",
		"function coproc { cd() { :; }; }; \\coproc; cd /tmp",
		"f() { time -p { cd() { :; }; }; }; f; cd /tmp",
		"f() { for ((i = 0; i < 1; i++)); do cd() { :; }; done; }; f; cd /tmp",
	])(
		"makes the directory unknown once a body that shadows cd may have run, %s (#6437, #6491, #6648)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		"f() { cd() { :; }; }; g() { f; cd /tmp; gh x; }; g",
		"f() { cd() { :; }; }; g() { cd /tmp; gh x; }; f; g",
	])(
		"makes a function body's directory unknown after a cd any definition may shadow, %s (#6437)",
		(command) => {
			expect(cwds(command).find((c) => c.startsWith("gh="))).toBe("gh=");
		},
	);

	it.each([
		"if true; then cd() { :; }; fi & cd /tmp",
		"while false; do cd() { :; }; done | cat; cd /tmp",
		"f() { cd() { :; }; }; g() { f; }; cd /tmp",
		"f() { cd() { :; }; }; function g { f; }; cd /tmp",
	])(
		"moves on a cd whose shadowing definition never runs in this shell, %s (#6444)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=/tmp");
		},
	);

	it.each([
		"if true; then cd() { :; }; fi && cd /tmp",
		"f() { cd() { :; }; }; g() { f; }; g; cd /tmp",
		"f() { cd() { :; }; }; function g { f; }; g; cd /tmp",
		"for i in 1 2; do g; g() { f; }; done; f() { cd() { :; }; }; cd /tmp",
		"for i in 1 2; do $x; h() { cd() { :; }; }; done; cd /tmp",
		"f() { cd() { :; }; }; compgen -F f x; cd /tmp",
	])(
		"makes the directory unknown once a body that shadows cd may have run, %s (#6444)",
		(lead) => {
			expect(cwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		"for i in 1 2; do cd /tmp; gh x; f() { :; }; done",
		"{ f() { :; }; cd /tmp; gh x; } | cat",
		"while :; do cd() { :; } & cd /tmp; gh x; break; done",
		"for i in 1; do cd() { :; } | cat; cd /tmp; gh x; done",
		"if :; then cd() { :; } & cd /tmp; gh x; fi | cat",
	])(
		"moves inside a loop or apart compound no definition of cd reaches, %s (#6444)",
		(command) => {
			expect(cwds(command).find((c) => c.startsWith("gh="))).toBe("gh=/tmp");
		},
	);

	it.each([
		"f() { cd() { :; }; }; if true; then f; cd /tmp; gh x; fi | cat",
		"if true; then cd() { :; }; cd /tmp; gh x; fi | cat",
		"while true; do cd() { :; }; cd /tmp; gh x; done | cat",
		"g() { if :; then cd() { :; }; cd /tmp; gh x; fi & }; g",
		"{ cd() { :; }; cd /tmp; gh x; } | cat",
		"for i in 1 2; do cd /tmp; gh x; cd() { :; }; done",
		"g() { cd /tmp; gh x; }; if true; then cd() { :; }; g; fi | cat",
		"g() { cd /tmp; gh x; }; if true; then cd() { :; }; g; fi & wait",
		"g() { cd /tmp; gh x; }; { cd() { :; }; g; } | cat",
		"{ function cd { :; }; cd /tmp; gh x; } | cat",
		"until false; do cd /tmp; gh x; cd() { :; }; done",
		"select i in a; do cd /tmp; gh x; cd() { :; }; done",
		"for i in 1 2; do cd /tmp; gh x; cd /; cd() { :; }; done; for j in 1; { :; }",
		"for i in 1 2; do cd /tmp; gh x; cd /; cd() { :; }; done; for ((;;)) { break; }",
		"cd() { : & }; for ((;;)) { break; }; cd /tmp; gh x",
		"function cd { : & }; for ((;;)) { break; }; cd /tmp; gh x",
		"for i in 1 2; do cd /tmp; gh x; cd /; cd() { : & }; done; for ((;;)) { break; }",
		"cd() for ((;;)) { : & break; }; cd /tmp; gh x",
		"cd() for ((i=0;i<1;i++)) { : | cat; }; cd /tmp; gh x",
		"for i in 1 2; do f@() done; cd /tmp; gh x; cd() { :; }; done",
		"while :; do f@() done; cd /tmp; gh x; cd() { :; }; done",
		"f@() { :; }; cd() { :; } & cd /tmp; gh x",
		"cd() { :; } & { f@() }; cd /tmp; gh x",
		"cd() { f@() } & f@() { :; }; for i in 1; do cd /tmp; gh x; done",
		"for i in 1; do cd() { f@() } & f@() { :; }; cd /tmp; gh x; done",
		"{ cd() { f@() } & f@() { :; }; cd /tmp; gh x; } | cat",
		"cd() { f!() } & f!() { :; }; while :; do cd /tmp; gh x; break; done",
		"cd() { f@() } & f@() { :; }; cd /tmp; gh x",
		"cd() { f@() } | f@() { :; }; cd /tmp; gh x",
		"g() { cd /tmp; gh x; }; cd() { f@() } & f@() { :; }; g",
		"{ cd() { :; }; f@() } | f@() { :; }; cd /tmp; gh x",
		"f@() { : ; cd() { :; }; f@() } & cd /tmp; gh x",
	])(
		"makes the directory unknown inside a loop or apart compound a definition may reach, %s (#6444)",
		(command) => {
			expect(cwds(command).find((c) => c.startsWith("gh="))).toBe("gh=");
		},
	);

	it.each([
		"function cd { if :; then :; fi | cat; }; cd /tmp; gh x",
		"function cd { { :; } | cat; }; cd /tmp; gh x",
		"function cd { while :; do :; done & }; cd /tmp; gh x",
		"function cd { case a in a) :;; esac | cat; }; cd /tmp; gh x",
		"g() { cd /tmp; gh x; }; function cd { { :; } & }; g",
	])(
		"keeps a function NAME { definition live when its body holds a piped or backgrounded compound, unlike if…fi &, %s (#6444)",
		(command) => {
			expect(cwds(command).find((c) => c.startsWith("gh="))).toBe("gh=");
		},
	);

	it.each([
		"f() { cd() { :; }; }; trap 'echo' EXIT; cd /tmp",
		"f() { cd() { :; }; }; trap f EXIT; cd /tmp",
		"f() { cd() { :; }; }; trap -- f 0 EXIT; cd /tmp",
		"f() { cd() { :; }; }; builtin trap f EXIT; cd /tmp",
		"f() { cd() { :; }; }; command -p trap x EXIT; cd /tmp",
		"f() { cd() { :; }; }; command builtin trap x EXIT; cd /tmp",
		"f() { cd() { :; }; }; command -v cd; cd /tmp",
		"if true; then cd() { :; }; fi && : & cd /tmp",
		"cd() { :; } && : & cd /tmp",
		"f() { cd() { :; }; }; f && : & cd /tmp",
		"f() { cd() { :; }; }; : || f & cd /tmp",
	])(
		"moves on a cd whose shadowing definition never runs in this shell, %s (#6452)",
		(lead) => {
			expect(cwds(`${lead}; git push`).at(-1)).toBe("git=/tmp");
		},
	);

	it.each([
		"trap f DEBUG; f() { cd() { :; }; }; cd /tmp",
		"f() { cd() { :; }; }; trap f EXIT INT; cd /tmp",
		"f() { cd() { :; }; }; trap f; cd /tmp",
		"f() { cd() { :; }; }; trap() { f; }; trap x EXIT; cd /tmp",
		"f() { cd() { :; }; }; command() { f; }; command trap x EXIT; cd /tmp",
		`f() { cd() { :; }; }; trap y EXIT >"${braced(" f; ")}"; cd /tmp`,
		`f() { cd() { :; }; }; x=${braced(" f; ")} trap y EXIT; cd /tmp`,
		`f() { cd() { :; }; }; cd /x >"${braced("| f; ")}"; cd /tmp`,
		`f() { cd() { :; }; }; trap "${braced("x")}" EXIT; cd /tmp`,
		"f() { cd() { :; }; }; trap x EXI?; cd /tmp",
		"if true; then cd() { :; }; fi && : | cat; cd /tmp",
		"f() { cd() { :; }; }; f && :; cd /tmp",
	])(
		"makes the directory unknown once a body that shadows cd may have run, %s (#6452)",
		(lead) => {
			expect(cwds(`${lead}; git push`).at(-1)).toBe("git=");
		},
	);

	it.each([
		[`trap y EXIT <<E\n${braced(" f; ")}\nE`, "gh="],
		[`trap y EXIT <<E\n${braced("| f; ")}\nE`, "gh="],
		[`trap y EXIT <<'E'\n${braced(" f; ")}\nE`, "gh=/tmp"],
		[`trap y EXIT <<E\n\\${braced(" f; ")}\nE`, "gh=/tmp"],
		[`trap y EXIT <<E\n\\\\${braced(" f; ")}\nE`, "gh="],
		[`trap y EXIT <<E\n\\\\\\${braced(" f; ")}\nE`, "gh=/tmp"],
		["trap y EXIT <<E\n$\\\\{ f; }\nE", "gh=/tmp"],
	])(
		"reads a funsub in a heredoc body only where its delimiter is unquoted and its $ unescaped, %s (#6477, #6511)",
		(lead, placed) => {
			expect(cwds(`f() { cd() { :; }; }; ${lead}\ncd /tmp; gh x`).at(-1)).toBe(
				placed,
			);
		},
	);

	it.each([
		[`echo \\${braced(" f ")}`, "gh=/tmp"],
		[`echo "\\${braced(" f; ")}"`, "gh=/tmp"],
		[`echo \\\\${braced(" f; ")}`, "gh="],
		[`echo "\\\\${braced(" f; ")}"`, "gh="],
		[`echo \\\\\\${braced(" f ")}`, "gh=/tmp"],
		[`echo "\\\\\\${braced(" f; ")}"`, "gh=/tmp"],
	])(
		"reads a funsub on the command line only where its $ is unescaped, %s (#6555)",
		(lead, placed) => {
			expect(cwds(`f() { cd() { :; }; }; ${lead}; cd /tmp; gh x`).at(-1)).toBe(
				placed,
			);
		},
	);

	it.each([
		[`echo <<E\n\\${braced("x@P")}\nE`, "gh=/tmp"],
		[`echo <<E\n\\\\${braced("x@P")}\nE`, "gh="],
		[`echo "\\${braced("x@P")}"`, "gh=/tmp"],
		[`echo "\\\\${braced("x@P")}"`, "gh="],
		["echo a@P}", "gh=/tmp"],
		[`echo \\${braced("x@P")}`, "gh=/tmp"],
		[`echo \\\\${braced("x@P")}`, "gh="],
		[`echo "${braced('a["]"]@P')}"`, "gh="],
		[`echo "${braced("a[']']@P")}"`, "gh="],
		[`echo "${braced('a["}"]@P')}"`, "gh="],
	])(
		"reads a prompt expansion only where its $ is unescaped, %j (#6555)",
		(lead, placed) => {
			expect(cwds(`f() { cd() { :; }; }; ${lead}\ncd /tmp; gh x`).at(-1)).toBe(
				placed,
			);
		},
	);

	it.each([
		"command -p cd /tmp",
		"command builtin cd /tmp",
		"builtin -- cd /tmp",
		"command pushd /tmp",
	])(
		"makes the directory unknown after a cd behind wrappers or their options, %s (#6452)",
		(lead) => {
			expect(cwds(`${lead}; git push`).at(-1)).toBe("git=");
		},
	);

	it.each([
		["command -v cd", "git=/start"],
		["cd /tmp; command -pV cd", "git=/tmp"],
	])(
		"keeps the directory through a command lookup, which runs nothing, %s (#6452)",
		(lead, cwd) => {
			expect(cwds(`${lead}; git push`).at(-1)).toBe(cwd);
		},
	);

	it('keeps the directory through cd "", which stays put (#301)', () => {
		expect(cwds('cd ""; gh x').at(-1)).toBe("gh=/start");
	});

	it("keeps the directory through a case pattern's unopened )", () => {
		expect(cwds("cd /a; case x in x) true;; esac; gh x").at(-1)).toBe("gh=/a");
	});

	it("keeps an unknown directory unknown through a relative cd", () => {
		expect(cwds("cd -; cd b; gh x").at(-1)).toBe("gh=");
	});

	it("hands a nested walk's caller back its own cwd and assignments", () => {
		const parsed = parseCommand('D=/x; cd /a; gh x; cd "$D"; gh y', [], {});
		const seen: string[] = [];
		walkCommands(
			parsed,
			(c) => {
				walkCommands(parsed, noop, buildPorts());
				seen.push(`${c.words[0]}=${c.cwd}`);
			},
			buildPorts(),
		);
		expect(seen).toEqual(["cd=/start", "gh=/a", "cd=/a", "gh=/x"]);
	});
});

describe("Command.cwds — every directory a doubted cd leaves the command in (#4980)", () => {
	const isDir = (p: string) => !p.startsWith("/missing");
	const last = (command: string, from = "/start") =>
		walkMap(command, (c) => c.cwds, { cwd: from, isDir }).at(-1);
	const ghCwds = (command: string, vars: Record<string, string> = {}) =>
		walkMap(command, (c) => ({ head: c.words[0], cwds: c.cwds }), {
			cwd: "/start",
			isDir,
			vars,
		}).find((r) => r.head === "gh")?.cwds;

	it("keeps where a cd that may not have run or failed left it", () => {
		expect(last("cd /missing; gh x")).toEqual(["/missing", "/start"]);
		expect(last("false && cd /a; gh x")).toEqual(["/a", "/start"]);
		expect(last("cd /missing || true; gh x")).toEqual(["/missing", "/start"]);
		expect(last("cd /a; gh x")).toEqual(["/a"]);
	});

	it("leaves the directory unknown after a coprocess's || cd once a computed name may write BASH_ALIASES (#6604)", () => {
		expect(
			last(
				`n=BASH_ALIASES; printf -v "$n[coproc]" false; coproc true || cd /usr; gh x`,
			),
		).toEqual(["", "/start"]);
		expect(last("coproc true || cd /usr; gh x")).toEqual(["/start"]);
	});

	it.each([
		"cd /a; for d in x y; do gh x; case $d in x) (cd /etc);; esac; done",
		"cd /a; for d in x y; do gh x; case $d in (x) (cd /etc);; esac; done",
	])(
		"counts no cd in a subshell after a case pattern's paren as a loop's own (#6418): %s",
		(command) => {
			expect(ghCwds(command)).toEqual(["/a"]);
		},
	);

	it("counts a case arm's own cd in a loop as one the loop may leave (#6418)", () => {
		expect(
			ghCwds(
				"cd /a; for d in x y; do gh x; case $d in x) cd /etc;; esac; done",
			),
		).toEqual(["/a", "/etc"]);
	});

	it("is sure of a cd for what a && chains off it, not after", () => {
		expect(last("cd /missing && gh x")).toEqual(["/missing"]);
		expect(last("cd /missing && true; gh x")).toEqual(["/missing", "/start"]);
	});

	it("keeps a carried && across a blank line, which ends no chain of its own (#5099)", () => {
		expect(last("cd /missing && true &&\n\ngh x")).toEqual(["/missing"]);
		expect(last("cd /missing\n\ngh x")).toEqual(["/missing", "/start"]);
		expect(last("cd /a &&\n\ntrue & gh x")).toEqual(["/start"]);
	});

	it("is not settled outside a subshell by a chain ending inside it (#5093)", () => {
		expect(last("cd /missing && (true; gh x)")).toEqual(["/missing"]);
		expect(last("cd /missing && (true; true) && gh x")).toEqual(["/missing"]);
		expect(last("cd /missing && (true) >o && gh x")).toEqual(["/missing"]);
		expect(last("cd /missing && (true; true); gh x")).toEqual([
			"/missing",
			"/start",
		]);
		expect(last("cd /missing && (true)\ngh x")).toEqual(["/missing", "/start"]);
	});

	it("is not settled outside a { …; } group by a chain ending inside it (#5095)", () => {
		expect(last("cd /missing && { true; } && gh x")).toEqual(["/missing"]);
		expect(last("cd /missing && { true\n} && gh x")).toEqual(["/missing"]);
		expect(last("cd /missing && { true; }; gh x")).toEqual([
			"/missing",
			"/start",
		]);
		expect(last("{ cd /missing && true; }; gh x")).toEqual([
			"/missing",
			"/start",
		]);
		expect(last("cd /missing && { cd /missing2 && true; gh x; }")).toEqual([
			"/missing2",
			"/missing",
		]);
		expect(
			last("cd /missing && true && { cd /missing2 && true; }; gh x"),
		).toEqual(["/missing2", "/missing", "/start"]);
	});

	it.each([
		"cd /missing && if true; then true; fi && gh x",
		"cd /missing && if true; then true; else true; fi && gh x",
		"cd /missing && while false; do true; done && gh x",
		"cd /missing && until true; do true; done && gh x",
		"cd /missing && for i in 1; do true; done && gh x",
		"cd /missing && select i in 1; do break; done && gh x",
		"cd /missing && case x in x) true;; esac && gh x",
		"cd /missing && { if true; then true; fi } && gh x",
		"cd /missing && true | true && gh x",
		"cd /missing && true |& true && gh x",
	])(
		"is not settled outside a compound command or pipeline by a chain ending inside it, %s (#5109)",
		(command) => {
			expect(last(command)).toEqual(["/missing"]);
		},
	);

	it.each([
		"cd /missing && if true; then true; fi; gh x",
		"if cd /missing && true; then true; fi; gh x",
		"cd /missing && while false; do true; done; gh x",
		"cd /missing && case x in x) true;; esac; gh x",
		"cd /missing && true | true; gh x",
		"cd /missing && echo $(a) for x\ngh x\necho $(b) done",
		"cd /missing && echo `a` if x\ngh x\necho `b` fi",
		"cd /missing && echo $((1)) case x\ngh x\necho $((2)) esac",
		"cd /missing && a=(while x)\ngh x\nb=(done)",
		"cd /missing && f() { true; }; gh x",
	])(
		"is settled by a chain ending outside a compound command or pipeline, %s (#5109)",
		(command) => {
			expect(last(command)).toEqual(["/missing", "/start"]);
		},
	);

	it("is settled, with the directory also unknown, by a chain only one extglob reading ends outside a compound (#6513)", () => {
		expect(last("cd /missing && f@() { true; f@() } && gh x")).toEqual([
			"",
			"/missing",
			"/start",
		]);
	});

	it("is not settled by a chain ending inside a compound under every extglob reading (#6513)", () => {
		expect(last("cd /missing && { f@() { :; f@() }; true; } && gh x")).toEqual([
			"/missing",
		]);
	});

	it("doubts a cd as deep as the deepest extglob reading puts it (#6513)", () => {
		expect(ghCwds("f@() { cd /missing && { true; gh x; }; f@() }")).toEqual([
			"/missing",
			"/start",
		]);
	});

	it.each([
		"cd /missing && { for i in 1; do true; done }; gh x; if true; then { true; }; fi",
		"cd /missing && { { true; } }; gh x",
		"cd /missing && { if true; then true; fi }; gh x",
	])(
		"pairs a } after a closing word and a { after a reserved one, %s (#5095)",
		(command) => {
			expect(ghCwds(command)).toEqual(["/missing", "/start"]);
		},
	);

	it("moves each doubted directory through a later cd", () => {
		expect(last("cd /missing/y; cd ../..; gh x", "/a/b")).toEqual([
			"/missing/y/../..",
			"/a/b/../..",
			"/missing/y",
		]);
		expect(last("cd /missing; cd /usr; gh x")).toEqual(["/usr"]);
		expect(last("cd /missing; cd usr; gh x", "/r")).toEqual([
			"/missing/usr",
			"/r/usr",
			"/missing",
		]);
	});

	it("is not moved by a cd in a pipeline or behind &", () => {
		expect(last("cd /a & gh x")).toEqual(["/start"]);
		expect(last("cd /a | true; gh x")).toEqual(["/start"]);
	});

	it.each([
		"coproc cd /usr; gh x",
		"coproc { cd /usr; }; gh x",
		"coproc NAME { cd /usr; }; gh x",
		"coproc NAME if true; then cd /usr; fi; gh x",
		"{ coproc cd /usr; }; gh x",
		"coproc for i in a; do cd /usr; done; gh x",
	])("is not moved by a cd in a coprocess: %s (#6535)", (command) => {
		expect(last(command)).toEqual(["/start"]);
	});

	it("reads a coprocess's cd as run in the shell once coproc may be redefined (#6634)", () => {
		const redefine = "BASH_ALIASES[coproc]=\n";
		expect(last(`${redefine}coproc cd /a; gh x`)).toEqual(
			last(`${redefine}cd /a; gh x`),
		);
		expect(last(`${redefine}coproc cd /a; gh x`)).not.toEqual(
			last("coproc cd /a; gh x"),
		);
	});

	it.each([
		["alias coproc=\ncd /a; gh x", ["/a"]],
		["alias -p coproc= ll='ls -l'\ncd /a; gh x", ["/a"]],
		["alias x='cd() { :; }'\ncd /a; gh x", ["/a"]],
		[`alias x='echo "'\ncd /a; gh x`, ["/a"]],
		["alias cd=true\ncd /a; gh x", ["", "/start"]],
		["alias coproc= 'cd*'=1 '{cd,x}'=1\ncd /a; gh x", ["/a"]],
		["alias coproc=\nalias cd=true\ncd /a; gh x", ["", "/start"]],
	])(
		"redefines only the names a literal alias defines: %s (#6650)",
		(command, cwds) => {
			expect(last(command)).toEqual(cwds);
		},
	);

	it.each([
		"n=cd\nalias $n=true\ncd /a; gh x",
		"alias $n=true\ncd /a; gh x",
		"alias -x cd=true\ncd /a; gh x",
		"alias coproc= *\ncd /a; gh x",
		"alias coproc= {cd,x}=true\ncd /a; gh x",
		"alias coproc= cd{,}=true\ncd /a; gh x",
	])(
		"redefines cd after an alias whose operands are not all read: %s (#6650)",
		(command) => {
			expect(last(command)).toEqual(["", "/start"]);
		},
	);

	it.each([
		"alias foo='alias cd=true'\nfoo\ncd /a; gh x",
		"alias coproc='alias cd=true;'\ncoproc\ncd /a; gh x",
		`alias x='echo "'\nx\n"; alias cd=true; # "\ncd /a; gh x`,
		"alias x=\nx alias cd=true\ncd /a; gh x",
		"alias x='true;'\nx alias cd=true\ncd /a; gh x",
		"alias x='echo #'\nx; cd /a\ngh x",
		"alias x='#'\nx '\nalias cd=true\ncd /a #'\ncd /a; gh x",
		"alias y=then\nif true; y alias cd=false; fi\ncd /a; gh x",
		"alias ll='ls -l'\nll\ncd /a; gh x",
		"alias x='true); alias cd=true; (true'\n(x)\ncd /a; gh x",
		"alias x='true); alias cd=true; (true'\n(true; x)\ncd /a; gh x",
		"alias x='true); alias cd=true; (true'\ntrue | (x)\ncd /a; gh x",
	])(
		"redefines cd once a command calls a name an alias defined, whose value and words it does not read: %s (#6650)",
		(command) => {
			expect(last(command)).toEqual(["", "/start"]);
		},
	);

	it("redefines coproc in the enclosing shell once a subshell calls a name an alias defined (#6650)", () => {
		expect(
			last("alias x='true); alias cd=true; (true'\n(x)\ncoproc cd /a; gh x"),
		).toEqual(["", "/start"]);
	});

	it("keeps a subshell's own literal alias inside it (#6650)", () => {
		expect(last("(alias cd=true)\ncd /a; gh x")).toEqual(["/a"]);
	});

	it("keeps a cd before an alias's call (#6650)", () => {
		expect(last("alias ll='ls -l'\ncd /a; ll; gh x")).toEqual(["/a"]);
	});

	it.each([
		"alias x='cd /b'\nx; gh x",
		"alias coproc='cd /b; :'\ncoproc true; gh x",
		"alias gh='cd /b; gh'\ncd /a; gh x",
		"alias x='true); cd /b; (true'\n(x)\ngh x",
		"alias x='true; cd /b'\necho | x\ngh x",
		"alias y='cd /b' x=y\nx; gh x",
		"alias x=\"c''d /b\"\nx; gh x",
		"alias x='pushd /b'\nx; gh x",
		"alias x='eval cd /b'\nx; gh x",
		"alias x='true '\nalias y='cd /b'\nx y; gh x",
		"alias x=y\nalias y='cd /b'\nx; gh x",
	])(
		"doubts the cwd where a command calls a literal alias whose value may move it: %s (#6753)",
		(command) => {
			expect(last(command)).toContain("");
		},
	);

	it.each([
		"n=x\nalias $n='cd /b'\nx; gh x",
		"BASH_ALIASES[x]='cd /b'\nx; gh x",
		"n=x\nalias $n='cd /b'\n(x)\ngh x",
		"alias y='alias x=popd'\ny\nx; gh x",
		'v=BASH_ALIASES[x]\ndeclare "$v=cd /b"\nx; gh x',
		'printf -v "$v" "cd /b"\nx; gh x',
		'export "$v=cd /b"\n0; gh x',
		'export X=1 "$v=cd /b"\n0; gh x',
		'export "$v=cd /b"\ncd /a; x; gh x',
		'readonly -A "$v=$w"\ncd /a; x; gh x',
		'readonly -A "$v"\ncd /a; x; gh x',
		'export $f "$u=$w"\ncd /a; x; gh x',
		"BASH_ALIASES[$k]='cd /b'\na=b; /usr/bin/gh x",
	])(
		"doubts the cwd at every call once an alias may be defined unread: %s (#6982)",
		(command) => {
			expect(last(command)).toContain("");
		},
	);

	it.each([
		'export X=1 "$v=cd /b"',
		'readonly -- "$v=cd /b"',
		'export -n X "$v"',
	])(
		"keeps the cwd across a call after an export or readonly with no array option sets a name it cannot read, which writes alias 0 at most: %s (#6982)",
		(command) => {
			expect(last(`${command}\ncd /a; x; gh x`)).toEqual(["/a"]);
		},
	);

	it.each(["coproc cd /a; gh x", "coproc { cd /a; }; gh x"])(
		"reads a coprocess's cd as run in the shell after an alias naming coproc alone: %s (#6650)",
		(command) => {
			expect(last(`alias coproc=\n${command}`)).toEqual(["", "/a"]);
			expect(last(command)).not.toContain("/a");
		},
	);

	it.each([
		["function coproc { :; }; coproc cd /a; gh x", ["/start"]],
		["coproc() { :; }; coproc cd /a; gh x", ["/start"]],
		["f() { coproc() { :; }; }; f; coproc cd /a; gh x", ["/start"]],
		["function coproc { :; }; coproc true && cd /usr; gh x", ["/usr"]],
	])(
		"reads coproc as the reserved word after a function named coproc, unlike after the alias line of the #6634 case: %s (#6648)",
		(command, cwds) => {
			expect(last(command)).toEqual(cwds);
		},
	);

	it("is moved by a cd after a coprocess's command (#6535)", () => {
		expect(last("coproc true; cd /usr; gh x")).toEqual(["/usr"]);
		expect(last("{ coproc true; cd /usr; }; gh x")).toEqual(["/usr"]);
		expect(last("coproc { true; }; cd /usr; gh x")).toEqual(["/usr"]);
	});

	it("reads a coprocess's status as 0 for the cd chained after it (#6569)", () => {
		expect(last("coproc true && cd /usr; gh x")).toEqual(["/usr"]);
		expect(last("coproc { false; } && cd /usr; gh x")).toEqual(["/usr"]);
		expect(last("coproc cd /a || cd /b; gh x")).toEqual(["/start"]);
		expect(last("coproc N { cd /a; } || cd /b; gh x")).toEqual(["/start"]);
		expect(last("coproc true && cd /missing || cd /usr; gh x")).toEqual([
			"/usr",
			"/missing",
		]);
	});

	it.each([
		"coproc ( false ) || cd /usr; gh x",
		"coproc (false) >f || cd /usr; gh x",
		"coproc N ( false ) || cd /usr; gh x",
		"coproc N(false) || cd /usr; gh x",
		"coproc /bin/false || cd /usr; gh x",
		"coproc 1x || cd /usr; gh x",
		"coproc ((0)) || cd /usr; gh x",
		"coproc [[ -z a ]] || cd /usr; gh x",
		"coproc { if true; then false; fi; } || cd /usr; gh x",
		"coproc { [[ -z a ]]; } || cd /usr; gh x",
	])(
		"reads the status of a coprocess of a subshell or a simple command as 0: %s (#6635)",
		(command) => {
			expect(last(command)).toEqual(["/start"]);
		},
	);

	it.each([
		["false && coproc true && cd /usr; gh x", ["/usr", "/start"]],
		["false && coproc true || cd /usr; gh x", ["/usr", "/start"]],
		["! coproc true && cd /usr; gh x", ["/usr", "/start"]],
		["coproc true | false && cd /usr; gh x", ["/usr", "/start"]],
		["! false | coproc { true; } && cd /usr; gh x", ["/usr", "/start"]],
		["! true | coproc { true; } || cd /usr; gh x", ["/usr", "/start"]],
		["time ! coproc false && cd /usr; gh x", ["/usr", "/start"]],
		["time ! coproc true || cd /usr; gh x", ["/usr", "/start"]],
		["coproc 1x { true; } && cd /usr; gh x", ["/usr", "/start"]],
		["coproc 1x { true; } || cd /usr; gh x", ["/usr", "/start"]],
		["coproc $N { true; } || cd /usr; gh x", ["/usr", "/start"]],
		["coproc 1x ( false ) || cd /usr; gh x", ["/usr", "/start"]],
		["coproc 1x(false) || cd /usr; gh x", ["/usr", "/start"]],
		["coproc 1x ((0)) || cd /usr; gh x", ["/usr", "/start"]],
		["coproc ( false ) | false || cd /usr; gh x", ["/usr", "/start"]],
		['coproc "1x"( false ) || cd /usr; gh x', ["/usr", "/start"]],
		["coproc N\\ ( false ) || cd /usr; gh x", ["/usr", "/start"]],
		["coproc 'a b'(false) || cd /usr; gh x", ["/usr", "/start"]],
		["alias coproc=false\ncoproc true || cd /usr; gh x", ["", "/start"]],
		[
			"BASH_ALIASES[coproc]=false\ncoproc true || cd /usr; gh x",
			["", "/start"],
		],
		[
			"BASH_ALIASES[coproc]=false\ncoproc true && cd /usr; gh x",
			["", "/start"],
		],
	])(
		"keeps doubt where a coprocess's status is not the list's: %s (#6569)",
		(command, cwds) => {
			expect(last(command)).toEqual(cwds);
		},
	);

	it("trusts a coprocess's status after a BASH_ALIASES write a subshell keeps (#6569)", () => {
		expect(
			last("(BASH_ALIASES[coproc]=false)\ncoproc true || cd /usr; gh x"),
		).toEqual(["/start"]);
	});

	it.each([
		[
			"shopt -s lastpipe\necho | BASH_ALIASES[coproc]=false\ncoproc true || cd /usr; gh x",
			["", "/start"],
		],
		["shopt -s lastpipe\necho | alias cd=false\ncd /usr; gh x", ["", "/start"]],
		[
			"shopt -s last''pipe\necho | alias cd=false\ncd /usr; gh x",
			["", "/start"],
		],
		[
			"builtin shopt -s $o\necho | alias cd=false\ncd /usr; gh x",
			["", "/start"],
		],
		["shopt -s last*\necho | alias cd=false\ncd /usr; gh x", ["", "/start"]],
		[
			"s=shopt; $s -s lastpipe\necho | alias cd=false\ncd /usr; gh x",
			["", "/start"],
		],
		["echo | alias cd=false\ncd /usr; gh x", ["/usr"]],
		[
			"echo | BASH_ALIASES[coproc]=false\ncoproc true || cd /usr; gh x",
			["/start"],
		],
		["shopt -s lastpipe\necho | alias cd=false | cat\ncd /usr; gh x", ["/usr"]],
	])(
		"reads a pipeline's last member as this shell's only where lastpipe may be on, %s (#6614)",
		(command, cwds) => {
			expect(last(command)).toEqual(cwds);
		},
	);

	it("runs a cd after || only where the cd before it failed (#5010)", () => {
		expect(last("cd /missing || cd /usr; gh x")).toEqual(["/usr", "/missing"]);
		expect(last("cd /a || cd /missing; gh x")).toEqual(["/missing", "/a"]);
		expect(last("(cd /missing || cd /usr; gh x)")).toEqual([
			"/usr",
			"/missing",
		]);
		expect(last("true && cd /missing || cd /usr; gh x")).toContain("/start");
		expect(last("cd /missing || cd /usr || cd /b; gh x")).toContain("/missing");
		expect(last("cd /missing || cd /usr & gh x")).toContain("/start");
		expect(last("cd /a || cd /b && gh x")).toEqual(["/b", "/a"]);
		expect(last("! cd /missing || cd /usr; gh x")).toContain("/start");
		expect(last("cd -P /a || cd /usr; gh x")).toContain("/start");
		expect(last("! cd /missing && gh x")).toEqual(["/missing", "/start"]);
	});

	it("holds a cd in a { …; } group that surely runs (#5010)", () => {
		expect(last("{ cd /usr; }; gh x")).toEqual(["/usr"]);
		expect(last("{ true; { cd /usr; }; }; gh x")).toEqual(["/usr"]);
		expect(last("false && { true; cd /usr; }; gh x")).toEqual([
			"/usr",
			"/start",
		]);
		expect(last("false || { true; cd /usr; }; gh x")).toEqual([
			"/usr",
			"/start",
		]);
		expect(last("{ true; cd /usr; } && true & gh x")).toEqual(["/start"]);
		expect(last("{ true; cd /usr; } | cat; gh x")).toEqual(["/start"]);
		expect(last("true | { true; cd /usr; }; gh x")).toEqual([
			"",
			"/usr",
			"/start",
		]);
	});

	it.each([
		"{ cd /usr; }; if true; then true; fi; gh x",
		"if c; then :; fi; cd /usr; gh x",
		"while c; do :; done; cd /usr; gh x",
		"[[ -d /a ]]; (( 1 )); cd /usr; gh x",
		"function f { true; }; cd /usr; gh x",
		"{ if c; then :; fi; cd /usr; }; gh x",
		"{ function f { true; }; cd /usr; }; gh x",
	])(
		"holds a cd no compound encloses, whatever compounds stand beside it, %s (#6501)",
		(command) => {
			expect(last(command)).toEqual(["/usr"]);
		},
	);

	it.each([
		["function f\n{ cd /usr; }; gh x", ["/start"]],
		["function f\n\n# c\n{ cd /usr; }; gh x", ["/start"]],
		["{ function f\n{ true; }; cd /usr; }; gh x", ["/usr"]],
	])(
		"reads a keyword-form body whose { opens the next line as the same-line form, %s (#6534)",
		(command, cwds) => {
			expect(last(command)).toEqual(cwds);
		},
	);

	it("doubts the directory after a call of a keyword-form body whose { opens the next line (#6534)", () => {
		expect(last("function f\n{ cd /usr; }; f; gh x")).toContain("/start");
	});

	it.each([
		["function f\nif true; then cd /usr; fi; gh x", ["/start"]],
		["function f\nwhile true; do cd /usr; done; gh x", ["/start"]],
		["function f\nuntil true; do cd /usr; done; gh x", ["/start"]],
		["function f\nselect x in a; do cd /usr; done; gh x", ["/start"]],
		["function f\nfor x in a; do cd /usr; done; gh x", ["/start"]],
		["function f\n( cd /usr ); gh x", ["/start"]],
		["function f\nfor x in a; { cd /usr; }; gh x", ["/start"]],
		["function f\n\ncase a in a) cd /usr;; esac; gh x", ["/start"]],
		["{ function f\nif true; then true; fi; cd /usr; }; gh x", ["/usr"]],
	])(
		"reads a keyword-form non-brace compound body that opens the next line as the same-line form, %s (#6558)",
		(command, cwds) => {
			expect(last(command)).toEqual(cwds);
		},
	);

	it.each([
		"function f\nif true; then cd /usr; fi; f; gh x",
		"function f\nwhile true; do cd /usr; done; f; gh x",
		"function f\nuntil true; do cd /usr; done; f; gh x",
		"function f\nselect x in a; do cd /usr; done; f; gh x",
		"function f\nfor x in a; do cd /usr; done; f; gh x",
		"function f\nfor x in a; { cd /usr; }; f; gh x",
		"function f\n\ncase a in a) cd /usr;; esac; f; gh x",
	])(
		"doubts the directory after a call of a keyword-form non-brace body that opens the next line, %s (#6558)",
		(command) => {
			expect(last(command)).toEqual(["", "/start"]);
		},
	);

	it("doubts a cd inside a keyword-form function body as f() { …; } does (#6501)", () => {
		const inBody = (command: string) =>
			walkMap(command, (c) => [c.words.join(" "), c.cwds], {
				cwd: "/start",
				isDir,
			}).find(([words]) => words === "gh x");
		const body = "if c; then :; fi; cd /usr; gh x";
		expect(inBody(`function f { ${body}; }; f`)).toEqual(
			inBody(`f() { ${body}; }; f`),
		);
	});

	it.each([
		"if c; then cd /usr; fi; gh x",
		"while c; do cd /usr; done; gh x",
		"case x in x) cd /usr;; esac; gh x",
		"for d in a; { cd /usr; }; gh x",
		"function f { cd /usr; }; f; gh x",
	])(
		"doubts a cd a branch, loop or function body encloses, %s (#6501)",
		(command) => {
			expect(last(command)).toContain("/start");
		},
	);

	it.each([
		"f() { cd /usr; }; gh x",
		"! function f { true; cd /usr; }; gh x",
		"time function f { true; cd /usr; }; gh x",
		"{ function f { true; cd /usr; }; }; gh x",
		"true; then f() { cd /usr; }; gh x",
	])(
		"keeps the cd of a function body that goes uncalled out of a later command, unlike the called f() { cd /usr; }; f; gh x: %s (#6360, #6473)",
		(command) => {
			expect(last(command)).toEqual(["/start"]);
		},
	);
	it("makes the directory unknown after a call whose body may cd: f() { cd /usr; }; f; gh x (#6473)", () => {
		expect(last("f() { cd /usr; }; f; gh x")).toContain("");
	});
	it.each([
		"f() { cd /o; }; echo $(f) b; x",
		'f() { cd /o; }; echo "$(f)" b; x',
		"f() { cd /o; }; (f); x",
		"f() { cd /o; }; echo b; x",
		"f() { cd /o; }; command -v f; x",
		`f() { cd /o; }; printf -v y '%s' "$z"; x`,
		'f() { cd /o; }; read -r -p "$q" y; x',
		"f() { cd /o; }; export PATH=$PATH:/x; x",
		"f() { cd /o; }; echo $((1 + 2)); x",
		"f() { cd /o; }; grep 'x[a-z]' y; x",
		"f() { cd /o; }; ls a[bc]; x",
		"f() { cd /o; }; echo '$((v))'; x",
		"f() { cd /o; }; awk '{a[$1]++}' y; x",
		`f() { cd /o; }; echo "${braced("!arr[@]")}"; x`,
		'f() { cd /o; }; set -- "$@"; x',
		"f() { cd /o; }; [[ $# -eq 0 ]]; x",
		"f() { cd /o; }; echo $((1+2)) done; x",
		'f() { cd /o; }; echo "((" a; x',
		"f() { cd /o; }; echo $[1] a; x",
		"f() { cd /o; }; [[ -v PATH ]]; x",
		"f() { cd /o; }; [ -v PATH ]; x",
		"f() { cd /o; }; grep -v foo y; x",
		"f() { cd /o; }; unset x; x",
		"f() { cd /o; }; unset --x 'a[i]'; x",
		"f() { cd /o; }; unset -vf 'a[i]'; x",
		"f() { cd /o; }; read --a 'a[x]'; x",
		"f() { cd /o; }; [[ $? -ne 0 ]]; x",
		'f() { cd /o; }; [ "$n" -gt 0 ]; x',
		'f() { cd /o; }; test "$n" -eq 1; x',
		`f() { cd /o; }; [[ ${braced("#a[@]")} -eq 0 ]]; x`,
		`f() { cd /o; }; [[ ${braced("#s")} -gt 3 ]]; x`,
		"f() { cd /o; }; printf -v 'a[0]' 1; x",
		"f() { cd /o; }; [[ -v 'a[0]' ]]; x",
		"f() { cd /o; }; cat <<EOF\n[[ $n -eq 1 ]]\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\na[i]=1\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\n((count > 0))\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\n\\$((n+1))\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\n$\\\\((n+1))\nEOF\nx",
		`f() { cd /o; }; echo "${braced("@:$#")}"; x`,
		`f() { cd /o; }; echo "${braced("s:-d")}"; x`,
	])(
		"keeps the directory where a called body's cd runs apart or no command may call it, unlike f() { cd /o; }; f; x: %s (#6499)",
		(command) => {
			expect(last(command, "/w")).toEqual(["/w"]);
		},
	);
	it.each([
		"f() { cd /o; }; f; x",
		"f() { cd /o; }; command f; x",
		"f() { cd /o; }; $c; x",
		"f() { cd /o; }; eval g; x",
		"f() { cd /o; }; trap g DEBUG; echo; x",
		"trap f DEBUG; f() { cd /o; }; echo; x",
		"f() { cd /o; }\nalias y=f\ny\nx",
		'shopt -s expand_aliases\nf() { cd /o; }\ndeclare "BASH_ALI""ASES[y]=f"\ny\nx',
		`shopt -s expand_aliases\nf() { cd /o; }\nn=BASH_ALI\ndeclare -n r=${braced("n")}ASES\nr[y]=f\ny\nx`,
		`f() { cd /o; }; printf -v 'a[${braced(" f; ")}]' 1; x`,
		`f() { cd /o; }; v='a[${braced(" f; ")}]'; echo $((v)); x`,
		`f() { cd /o; }; PS4='${braced(" f; ")}'; set -x; :; x`,
		'f() { cd /o; }; read "$n"; x',
		'f() { cd /o; }; read -a "$n"; x',
		'f() { cd /o; }; printf -v "$n" f; x',
		'f() { cd /o; }; export "$n=1"; x',
		"f() { cd /o; }; declare -i v=w; x",
		"f() { cd /o; }; x=$'a[\\x24{ f; }]'; echo $((x)); x",
		"f() { cd /o; }; PS4=$'\\x24{ f; }'; set -x; :; x",
		`f() { cd /o; }; p=$'\\x24{ f; }'; echo "${braced("p@P")}"; x`,
		"f() { cd /o; }; read v <<< 'a'; echo $((v)); x",
		`f() { cd /o; }; d=\\$; v="a[$d{ f; }]"; let v; x`,
		`f() { cd /o; }; echo ${braced("!v")}; x`,
		`f() { cd /o; }; echo ${braced("a[i]")}; x`,
		"f() { cd /o; }; [[ $v -eq 1 ]]; x",
		"f() { cd /o; }; echo $[v]; x",
		"f() { cd /o; }; set -o xtrace; :; x",
		"f() { cd /o; }; set -eo xtrace; :; x",
		"f() { cd /o; }; set -euox pipefail; :; x",
		"f() { cd /o; }; shopt -so xtrace; :; x",
		`f() { cd /o; }; echo "${braced("s:v")}"; x`,
		`f() { cd /o; }; echo "${braced("a[@]:v")}"; x`,
		"f() { cd /o; }; b=([v]=1); x",
		'f() { cd /o; }; test -v "$n"; x',
		"f() { cd /o; }; echo $(( (v) )); x",
		'f() { cd /o; }; wait -p "$n" $!; x',
		"f() { cd /o; }; a[v]=1; x",
		'f() { cd /o; }; set "$o"; x',
		'f() { cd /o; }; shopt -s "$o"; x',
		'f() { cd /o; }; [[ "$v" -eq 1 ]]; x',
		`f() { cd /o; }; [[ ${braced("v")} -eq 1 ]]; x`,
		'f() { cd /o; }; [[ 1 -eq "$v" ]]; x',
		"f() { cd /o; }; [[ 'v' -eq 1 ]]; x",
		"f() { cd /o; }; [[ -v a[x] ]]; x",
		"f() { cd /o; }; unset 'a[$i]'; x",
		"f() { cd /o; }; getopts a 'a[$i]'; x",
		"f() { cd /o; }; printf -v'a[$i]' 1; x",
		'f() { cd /o; }; wait -np "$n" $!; x',
		'f() { cd /o; }; unset "a[$i]"; x',
		"f() { cd /o; }; unset a[i]; x",
		"f() { cd /o; }; unset - 'a[i]'; x",
		"f() { cd /o; }; unset -v -- 'a[i]'; x",
		"f() { cd /o; }; read -r -- 'a[x]'; x",
		"f() { cd /o; }; unset -- -f 'a[i]'; x",
		"f() { cd /o; }; unset x 'a[i]' -f; x",
		"f() { cd /o; }; declare 'a[x]=1'; x",
		"f() { cd /o; }; printf -v 'a[x]' 1; x",
		"f() { cd /o; }; read -r 'a[x]'; x",
		"f() { cd /o; }; [[ $1 -gt 0 ]]; x",
		`f() { cd /o; }; echo "${braced("@:v")}"; x`,
		"f() { cd /o; }; cat <<EOF\n$((v))\nEOF\nx",
		'f() { cd /o; }; [[ -v "$n" ]]; x',
		`f() { cd /o; }; echo "${braced("@:$#-n")}"; x`,
		`f() { cd /o; }; echo "${braced("a[$#+i]")}"; x`,
		"f() { cd /o; }; cat <<EOF\n\\\\$((n+1))\nEOF\nx",
		"f() { cd /o; }; echo \\\\$((n+1)); x",
	])(
		"makes the directory unknown where a command may call the body: %s (#6499)",
		(command) => {
			expect(last(command, "/w")).toContain("");
		},
	);
	it.each([
		"{ if a; then cd /usr; fi; }; gh x",
		"! if a; then cd /usr; fi; gh x",
		"time if a; then cd /usr; fi; gh x",
		"{ while a; do cd /usr; done; }; gh x",
		"{ for i in a; do cd /usr; done; }; gh x",
	])(
		"holds a cd unsure in a compound reached past a reserved word: %s (#6360)",
		(command) => {
			expect(last(command)).toEqual(["/usr", "/start"]);
		},
	);
	it.each([
		["for x in a; do cd /tmp; git push; done", ["/tmp", "/start"]],
		["for i do cd /tmp; git push; done", ["/tmp", "/start"]],
		["for ((i=0;i<2;i++)) { cd /tmp; git push; }", ["/tmp", "/start"]],
		["for ((i=0;i<2;i++)) do cd /tmp; done; git push", ["/tmp", "/start"]],
		["select i do cd /tmp; git push; done", ["/tmp", "/start"]],
	])(
		"moves the cwd on a cd in every for form's body: %s (#6454)",
		(command, cwds) => {
			expect(last(command)).toEqual(cwds);
		},
	);
	it.each([
		["cd /y; for i in a b; do gh y; cd /x; done", ["/y", "/x"]],
		["cd /y; for i in a b; do gh y; cd x; done", ["/y", ""]],
		["cd /y; while a; do gh y; pushd /x; done", ["/y", ""]],
		['cd /y; for i in a b; do gh y; eval "$c"; done', ["/y", ""]],
		["f() { cd /x; }; cd /y; for i in a b; do gh y; f; done", ["", "/y"]],
		["cd /y; for i in a b; do gh y; f; f() { cd /x; }; done", ["/y", "/x"]],
		["c=cd; cd /y; for i in a b; do gh y; $c /x; done", ["/y", "/x"]],
		["cd /y; for i in a b; do gh y; c=cd; $c /x; done", ["/y", "/x"]],
		["cd() { :; }; cd /y; for i in a b; do gh y; cd /x; done", ["", "/start"]],
		[
			"shopt -s lastpipe; cd /y; for i in a b; do gh y; echo | cd /x; done",
			["/y", ""],
		],
	])(
		"adds where a pass may leave the cwd on entering a loop: %s (#7074)",
		(command, cwds) => {
			expect(ghCwds(command)).toEqual(cwds);
		},
	);
	it.each([
		["(echo $X)", "); cd /x; (:"],
		["echo $X | cat", "a | cat; cd /x; echo"],
	])(
		"widens a loop entry at an unread splice nested in its body, %s (#7258)",
		(body, value) => {
			const command = `bash -c "cd /y; for i in a b; do gh y; ${body}; done\n:"`;
			expect(ghCwds(command, { X: value })).toEqual(["/y", ""]);
		},
	);
	it.each([
		["a;cd /x", ["/y", ""]],
		["a", ["/y"]],
	])(
		"judges an env splice in a loop body by the word it makes, X=%s (#7270)",
		(value, cwds) => {
			const command = `bash -c "cd /y; for i in a b; do gh y; echo $X; done\n:"`;
			expect(ghCwds(command, { X: value })).toEqual(cwds);
		},
	);
	it.each([
		"cd /y; for i in a b; do gh y; done",
		"cd /y; for i in a b; do gh y; (cd /x); done",
		"cd /y; for i in a b; do gh y; cd /x | cat; done",
		"cd /y; for i in a b; do gh y; { cd /x; } | cat; done",
		'cd /y; for i in a b; do gh y; cd ""; done',
		"cd /y; for i in a b; do gh y; coproc cd /x; done",
		"f() { :; }; cd /y; for i in a b; do gh y; f; done",
	])(
		"keeps the cwd sure in a loop whose body cannot move it: %s (#7074)",
		(command) => {
			expect(ghCwds(command)).toEqual(["/y"]);
		},
	);
	it.each(["time { true; cd /usr; }; gh x", "! { true; cd /usr; }; gh x"])(
		"holds a cd sure in a plain group past a reserved word: %s (#6360)",
		(command) => {
			expect(last(command)).toEqual(["/usr"]);
		},
	);

	it("backgrounds a cd with the && or || list & closes (#5010)", () => {
		expect(last("cd /usr || true & gh x")).toEqual(["/start"]);
		expect(last("cd /usr || true; gh x")).toEqual(["/usr"]);
	});

	it("reads a cd's join past the substitutions lifted from the next command (#5098)", () => {
		expect(last('cd /missing && gh x "$(true)"')).toEqual(["/missing"]);
		expect(last('cd /missing && gh "$(a "$(b)")" "$(c)" && gh z')).toEqual([
			"/missing",
		]);
		expect(last('cd /usr | gh x "$(true)"; gh y')).toEqual(["/start"]);
		expect(last('cd /usr && gh x "$(true)" & gh y')).toEqual(["/start"]);
		expect(last('{ cd /usr; } | gh "$(x)"; gh y')).toEqual(["/start"]);
		expect(last('{ gh "$(x)"; cd /usr; }; gh y')).toEqual(["/usr"]);
		expect(last('cd /missing || X="$(y)" cd /a; gh x')).toEqual([
			"/a",
			"/missing",
		]);
		expect(last('cd /usr | gh "$(echo a\\))"; gh y')).toEqual(["/start"]);
		expect(last('cd /usr && gh "$(a)" && gh "$(b)" & gh y')).toEqual([
			"/start",
		]);
		expect(last('cd /usr && gh "$(a)" || gh "$(b)" & gh y')).toEqual([
			"/start",
		]);
		expect(last('cd /usr; gh "$(x)" & gh y')).toEqual(["/usr"]);
		expect(last('true && gh "$(cd /usr; x)" && gh y')).toEqual(["/start"]);
	});

	it("backgrounds a cd's list past the ( … ) in it (#5107)", () => {
		const atStart = ["/start"];
		expect(last("cd /usr && (true) & gh y")).toEqual(atStart);
		expect(last("cd /usr && ( (true) ) & gh y")).toEqual(atStart);
		expect(last("cd /usr && (true)& gh y")).toEqual(atStart);
		expect(last("cd /usr && (true) >o & gh y")).toEqual(atStart);
		expect(last("cd /usr && (true) || (false) & gh y")).toEqual(atStart);
		expect(last('cd /usr && (a "$(b)") & gh y')).toEqual(atStart);
		expect(last("cd /usr && echo $(a) & gh y")).toEqual(atStart);
		expect(last("cd /usr && echo $(a)$(b) & gh y")).toEqual(atStart);
		expect(last("cd /usr && diff <(a) b & gh y")).toEqual(atStart);
		expect(last("{ true; cd /usr; } && (true) & gh y")).toEqual(atStart);
		expect(last("cd /usr && true | cat & gh y")).toEqual(atStart);
		expect(last("cd /usr && (true) | cat & gh y")).toEqual(atStart);
		expect(last("cd /usr && true | cat; gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && (true); gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && (true)\n(a) & gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && echo $(a)\ngh b & gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && true\n(a) & gh y")).toEqual(["/usr"]);
	});

	it("backgrounds a cd's list past the { …; } group in it (#5112)", () => {
		const atStart = ["/start"];
		expect(last("cd /usr && { true; } & gh y")).toEqual(atStart);
		expect(last("cd /usr && { { a; }; b; } & gh y")).toEqual(atStart);
		expect(last("cd /usr && { true; } >o & gh y")).toEqual(atStart);
		expect(last("cd /usr && { a; } | b & gh y")).toEqual(atStart);
		expect(last("cd /usr && { (a); } & gh y")).toEqual(atStart);
		expect(last("cd /usr && { a; } || { b; } & gh y")).toEqual(atStart);
		expect(last("cd /usr && f() { a; } & gh y")).toEqual(atStart);
		expect(last("cd /usr && f() { a; } >o & gh y")).toEqual(atStart);
		expect(last("cd /usr && { true; }; gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && f() { a; }; gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && { true; }\n{ a; } & gh y")).toEqual(["/usr"]);
	});

	it("backgrounds a cd's list past an if, loop or case in it (#5117)", () => {
		const atStart = ["/start"];
		expect(last("cd /usr && ! if a; then b; fi & gh y")).toEqual(atStart);
		expect(last("cd /usr && time while a; do b; done & gh y")).toEqual(atStart);
		expect(last("cd /usr && ! for i in a; do b; done & gh y")).toEqual(atStart);
		expect(last("cd /usr && ! case a in a) b;; esac & gh y")).toEqual(atStart);
	});

	it("backgrounds a cd's list past a function's ( … ) body or one past blank lines (#5118)", () => {
		const atStart = ["/start"];
		expect(last("cd /usr && f() ( a ) & gh y")).toEqual(atStart);
		expect(last("cd /usr && f ( ) ( (a) ) >o & gh y")).toEqual(atStart);
		expect(last("cd /usr && f()\n\n( a ) & gh y")).toEqual(atStart);
		expect(last("cd /usr && f()\n{ a; } & gh y")).toEqual(atStart);
		expect(last("cd /usr && f() ( a ); gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && echo $()\n(a) & gh y")).toEqual(["/usr"]);
		expect(last("cd /usr && a=()\n(a) & gh y")).toEqual(["/usr"]);
	});

	it("reads an escaped operator as a word, not a bracket or a split (#5113)", () => {
		const atStart = ["/start"];
		expect(last("cd /usr && echo \\) & gh y")).toEqual(atStart);
		expect(last("cd /usr && echo \\( & gh y")).toEqual(atStart);
		expect(last("(cd /usr; echo \\)); gh y")).toEqual(["/start"]);
		expect(last("(cd /usr; echo \\(); gh y")).toEqual(["/start"]);
		expect(last("(cd /usr; echo \\) \\(; gh y)")).toEqual(["/usr"]);
		expect(last("cd /usr && echo \\& & gh y")).toEqual(atStart);
		expect(last("cd /usr && echo \\; & gh y")).toEqual(atStart);
		expect(last("cd /usr && echo \\| & gh y")).toEqual(atStart);
		expect(last("(cd /usr; echo \\\\); gh y")).toEqual(["/start"]);
	});
});

describe("parseCommand — the escape shield's stand-ins (#5116)", () => {
	it("holds under a stand-in the text lacks, so a typed one comes back as typed (#5920)", () => {
		const held = "\ue000 \\\ue000 \\\ue001 \\& \\; x";
		const parsed = parseCommand(`${held}; y`, [], {});
		expect(parsed.segments).toEqual([
			`\ue000 ${[0, 1, 2, 3].map(quotedWord).join(" ")} x`,
			" y",
		]);
		expect(parsed.spans).toEqual(["\\\ue000", "\\\ue001", "\\&", "\\;"]);
		expect(parsed.segments.map((s) => asWritten(s, parsed.spans))).toEqual([
			held,
			" y",
		]);
	});
});

describe("parseCommand — a typed mark byte parses as typed (#5920)", () => {
	const Neutral = "\x06";
	const spanToken = new RegExp(
		`${escapeRe(QUOTED)}[0-9]+${SENTINEL_BYTE}`,
		"g",
	);
	const shapes = [
		(m: string) => `echo a${m}b${m}; gh y`,
		(m: string) => `echo \\${m} ${m}( gh y ) && gh z`,
		(m: string) => `echo "x${m}" ${m}a${m}c${m}; gh y | gh z`,
		(m: string) => `${m}a gh y\n${m}o gh z`,
		(m: string) => `echo 'open ${m}`,
	];
	it.each([
		["the span sentinel", "\x01"],
		["the scope mark", "\x02"],
		["the & hold", "\x03"],
		["the | hold", "\x04"],
		["the operator mark", "\x05"],
	])("reads %s as any other byte", (_name, mark) => {
		for (const shape of shapes) {
			const typed = parseCommand(shape(mark), [], {});
			const plain = parseCommand(shape(Neutral), [], {});
			expect(typed.masked.replace(spanToken, "")).not.toContain(mark);
			expect(typed.segments.map((s) => asWritten(s, typed.spans))).toEqual(
				plain.segments.map((s) =>
					asWritten(s, plain.spans).replaceAll(Neutral, mark),
				),
			);
			expect(typed.joins).toEqual(plain.joins);
			expect(asWritten(typed.masked, typed.spans)).toBe(shape(mark));
		}
	});
});

describe("parseCommand — arithmetic is one word, never operators or scopes (#6163)", () => {
	it("reads `$((…))` as an expansion inside its word", () => {
		const parsed = parseCommand("echo $(( a & b )); yes | head", [], {});
		expect(parsed.segments).toEqual([`echo ${sent}`, " yes ", " head"]);
		expect(parsed.joins).toEqual(["", "s", "p"]);
		expect(parsed.spans).toEqual(["$(( a & b ))"]);
	});

	it("reads a leading `((…))`, and a `for ((…;…;…))` head, as one arithmetic word", () => {
		expect(parseCommand("((1))", [], {}).segments).toEqual([sent]);
		const loop = parseCommand("for ((i=0;i<3;i++)); do :; done &", [], {});
		expect(loop.segments).toEqual([`for ${sent}`, " do :", " done "]);
		expect(loop.spans).toEqual(["((i=0;i<3;i++))"]);
		expect(
			typedPlaces(loop).map((p) => operatorAfter(loop.subject, p)?.op),
		).toEqual([";", ";", "&"]);
	});

	it("keeps a subshell that opens a command substitution, or nests, as scopes", () => {
		expect(parseCommand("((a); (b))", [], {}).spans).toEqual([]);
		const split = parseCommand("x $((a); b)", [], {});
		expect(split.spans).toEqual(["$((a); b)"]);
		expect(split.chains.get(0)?.segment).toBe(`x ${sent}`);
	});

	it("reads arithmetic that closes on a later line as one word (#6304)", () => {
		const parsed = parseCommand("echo $((1 +\n 2)); yes | head", [], {});
		expect(parsed.segments).toEqual([`echo ${sent}`, " yes ", " head"]);
		expect(parsed.spans).toEqual(["$((1 +\n 2))"]);
		expect(parseCommand("((i <\n 3)) && echo hi", [], {}).spans).toEqual([
			"((i <\n 3))",
		]);
		expect(parseCommand("echo $((x<<y\n)); ls", [], {}).segments).toEqual([
			`echo ${sent}`,
			" ls",
		]);
	});

	it("reads a later-line close on a lone `)` as scopes, as if arithmetic never opened (#6304)", () => {
		for (const [multi, flat] of [
			["((a);\n (b))", "((a); (b))"],
			["x $((a);\n b)", "x $((a); b)"],
			["((cd x; make)\n (cd y; git push))", "((cd x; make) (cd y; git push))"],
		]) {
			const words = (subject: string) =>
				parseCommand(subject, [], {})
					.segments.map((s) => s.trim())
					.filter(Boolean);
			expect(
				parseCommand(multi, [], {}).spans.map((span) => span.replace("\n", "")),
			).toEqual(flat.startsWith("x ") ? ["$((a); b)"] : []);
			expect(words(multi)).toEqual(words(flat));
		}
	});

	it("reads no comment inside arithmetic, so a `#` never swallows its close (#6304)", () => {
		for (const subject of [
			"echo $(( 1 #))\ntouch M",
			"(( 1 #))\ntouch M",
			"echo $((1 +\n 2 # x))\ntouch M",
		])
			expect(parseCommand(subject, [], {}).segments.at(-1)).toBe("touch M");
	});

	it("keeps arithmetic open across a later line that runs git (#6304)", () => {
		expect(
			parseCommand("x=$((a\n)) ; git push -f", [], {}).segments.map((s) =>
				s.trim(),
			),
		).toEqual([`x=${sent}`, "git push -f"]);
	});

	it("opens arithmetic on the `$` after an escaped one, never on the second of `$$`", () => {
		expect(parseCommand("echo \\$$(( a & b ))", [], {}).segments).toEqual([
			`echo ${sent}${quotedWord(1)}`,
		]);
		expect(parseCommand("echo $$((a&b))", [], {}).spans).toEqual([]);
	});

	it("lifts a command substitution inside arithmetic into its own segments", () => {
		const parsed = parseCommand("x=$(( `yes &` + 1 ))", [], {});
		expect(parsed.segments.filter((_, i) => parsed.lifted[i])).toEqual([
			`${SCOPE_MARK}(`,
			"yes ",
			`${SCOPE_MARK})`,
		]);
	});

	it("lifts a command substitution inside double-quoted arithmetic", () => {
		const parsed = parseCommand('echo "$(( $(yes &) ))"', [], {});
		expect(parsed.segments.filter((_, i) => parsed.lifted[i])).toEqual([
			`${SCOPE_MARK}(`,
			"yes ",
			`${SCOPE_MARK})`,
		]);
	});
});

describe("parseCommand — a parameter expansion is one word, never operators (#6172)", () => {
	const open = (body: string) => braced(body).slice(0, -1);

	it.each([
		braced("x//&/y"),
		braced("x//;/y"),
		braced("x//|/y"),
		braced("x:-a&b"),
		braced(`a:-${braced("b//&/c")}`),
		braced("x:-a b"),
		braced("x:-'}'&"),
		braced('x:-"}"&'),
	])("reads `echo %s` as one segment holding one span", (expansion) => {
		const parsed = parseCommand(`echo ${expansion}`, [], {});
		expect(parsed.segments).toEqual([`echo ${sent}`]);
		expect(parsed.spans).toEqual([expansion]);
		expect(asWritten(parsed.masked, parsed.spans)).toBe(`echo ${expansion}`);
	});

	it("leaves an expansion with no operator in it as plain word text", () => {
		const parsed = parseCommand(`echo ${braced("HOME")}/a; ls`, [], {});
		expect(parsed.segments).toEqual([`echo ${braced("HOME")}/a`, " ls"]);
		expect(parsed.spans).toEqual([]);
	});

	it("reads the operator after an expansion as an operator", () => {
		expect(
			parseCommand(`echo ${braced("x")} & npm run test &`, [], {}).segments,
		).toEqual([`echo ${braced("x")} `, " npm run test "]);
		const parsed = parseCommand(
			`echo ${braced("x//;/y")} & npm run test &`,
			[],
			{},
		);
		expect(parsed.segments).toEqual([`echo ${sent} `, " npm run test "]);
		expect(
			typedPlaces(parsed).map((p) => operatorAfter(parsed.subject, p)?.op),
		).toEqual(["&", "&"]);
	});

	it("splits at an operator after an escaped `$` or a `$$`, and inside an unclosed expansion", () => {
		expect(parseCommand(`echo \\${braced("x;y")}`, [], {}).segments).toEqual([
			`echo ${sent}{x`,
			"y}",
		]);
		expect(parseCommand(`echo $${braced("x;y")}`, [], {}).segments).toEqual([
			`echo $${open("x")}`,
			"y}",
		]);
		expect(parseCommand(`echo ${open("x;y")}`, [], {}).segments).toEqual([
			`echo ${open("x")}`,
			"y",
		]);
	});

	it("opens an expansion on the `$` after an escaped one", () => {
		expect(parseCommand(`echo \\$${braced("x;y")}`, [], {}).segments).toEqual([
			`echo ${sent}${quotedWord(1)}`,
		]);
	});

	it("closes an expansion at its first `}`, a bare `{` opening no nesting", () => {
		expect(
			parseCommand(`echo ${braced("x:-{a")}; touch z; echo }`, [], {}).segments,
		).toEqual([`echo ${braced("x:-{a")}`, " touch z", " echo }"]);
	});

	it("lifts a command substitution inside an expansion into its own segments", () => {
		const parsed = parseCommand(`echo ${braced("x:-$(yes &)")} ok`, [], {});
		expect(parsed.segments.filter((_, i) => parsed.lifted[i])).toEqual([
			`${SCOPE_MARK}(`,
			"yes ",
			`${SCOPE_MARK})`,
		]);
		expect(parsed.segments.at(-1)).toBe(`echo ${sent} ok`);
	});
});

describe("parseCommand — an escaped operator stays in its word (#5113)", () => {
	it.each([
		["echo \\( \\) x", ["echo \\( \\) x"]],
		["echo a\\&b", ["echo a\\&b"]],
		["echo a\\|b", ["echo a\\|b"]],
		["find . -exec rm {} \\; ; gh y", ["find . -exec rm {} \\; ", " gh y"]],
		["echo \\>& gh y", ["echo \\>", " gh y"]],
		["echo \\>| gh y", ["echo \\>", " gh y"]],
		["echo \\<& gh y", ["echo \\<", " gh y"]],
		["echo >&2 x", ["echo >&2 x"]],
	])("splits %s at its unescaped operators alone", (command, segments) => {
		expect(writtenSegments(command)).toEqual(segments);
	});

	it("sets the conditional at the first unescaped ||", () => {
		expect(parseCommand("echo \\|| gh y || gh z", [], {}).conditional).toBe(2);
		expect(parseCommand("echo \\| gh y", [], {}).conditional).toBe(-1);
	});
});

describe("placeSegments — each segment's own place in the typed text (#5890)", () => {
	const placed = (command: string) => {
		const parsed = parseCommand(command, [], {});
		return placeSegments(parsed).map((place, i) =>
			place === null
				? null
				: {
						at: place.from,
						text: command.slice(place.from, place.to),
						typed: asWritten(parsed.segments[i] ?? "", parsed.spans),
						backtick: place.backtick,
					},
		);
	};

	it("places a segment after an earlier one holding its text", () => {
		const command = "echo timeout 5 npm test; timeout 5 npm test";
		expect(placed(command).filter((p) => p !== null)).toEqual([
			{
				at: 0,
				text: "echo timeout 5 npm test",
				typed: "echo timeout 5 npm test",
				backtick: null,
			},
			{
				at: 24,
				text: " timeout 5 npm test",
				typed: " timeout 5 npm test",
				backtick: null,
			},
		]);
	});

	it("leaves the backtick a trailing `$` spells outside the place, and marks it", () => {
		const [first] = placed("npm test -t `date`");
		expect(first).toEqual({
			at: 0,
			text: "npm test -t ",
			typed: "npm test -t $",
			backtick: "plain",
		});
	});

	it("steps past a comment, a heredoc body and a line continuation", () => {
		for (const command of [
			"echo x # npm test\nnpm test",
			"cat <<EOF\nnpm test\nEOF\nnpm test",
			"a \\\n&& npm test",
		]) {
			const last = placed(command).at(-1);
			expect(command.slice(last?.at).trim(), command).toBe("npm test");
		}
	});

	it("places a quoted substitution's segments inside their span", () => {
		const command = 'echo "npm test $(npm test)"';
		const parsed = parseCommand(command, [], {});
		const places = placeSegments(parsed);
		const inner = parsed.segments.indexOf("npm test");
		expect(parsed.lifted[inner]).toBe(true);
		expect(places[inner]?.from).toBe(command.lastIndexOf("npm test"));
	});

	it("places nothing past a segment the text does not hold", () => {
		const parsed = parseCommand("a; b; c", [], {});
		expect(placeSegments(parsed, "x; b; c")).toEqual([null, null, null]);
	});
});

describe("Command.runs — each run with every directory it may stand in (#5075)", () => {
	const isDir = (p: string) => !p.startsWith("/missing");
	const runDirs = (command: string, vars: Record<string, string> = {}) =>
		walkMap(command, (c) => c.runs().map((r) => r.dirs()), {
			vars,
			isDir,
		}).at(-1);

	it.each([
		["IFS=b flock /l -c 'X=/ab; cd $X; find . -x'", {}],
		["export IFS=b; flock /l -c 'X=/ab; cd $X; find . -x'", {}],
		["flock /l -c 'X=/ab; cd $X; find . -x'", { IFS: "b" }],
	])(
		"splits a -c script's words on bash's default IFS, not an inherited one: %s (#6954)",
		(command, vars) => {
			expect(runDirs(command, vars)?.at(-1)).toEqual(["/ab"]);
		},
	);

	it.each([
		[`export X=/a; X=/c bash -c 'cd /b; cd "$X"; gh y'`, "/c"],
		[`export X=/a; env X=/c bash -c 'cd /b; cd "$X"; gh y'`, "/c"],
		[`export X=/a; X=/c bash -c 'Y=$X; cd "$Y"; gh y'`, "/c"],
		[`env -i X=/d bash -c 'cd "$X"; gh y'`, "/d"],
		[`A=/a B=$A bash -c 'cd "$B"; gh y'`, "/a"],
		[`export X=/c Y=/e; env -u X bash -c 'cd "$Y"; gh y'`, "/e"],
		[`export X=/c; exec -c bash -c 'cd /b; cd "$X"; gh y'`, ""],
		[`export X=/c; sudo -E bash -c 'cd /b; cd "$X"; gh y'`, ""],
		[`export X=/a; env -u Y sudo -E bash -c 'cd /b; cd "$X"; gh y'`, ""],
		[`export X=/a; sudo -E env -u Y bash -c 'cd /b; cd "$X"; gh y'`, ""],
		[`export X=/a; env -u Y sudo -E flock /l -c 'cd /b; cd "$X"; gh y'`, ""],
		[`export X=/a; exec -c bash -c 'bash -c "cd /b; cd $X; gh y"'`, ""],
		[`export X=/c; X=/d env -u X bash -c 'cd /b; cd "$X"; gh y'`, ""],
	])(
		"walks an inline -c script's cd in the child scope its launch builds: %s (#6995)",
		(command, placed) => {
			expect(runDirs(command)?.at(-1)?.[0]).toBe(placed);
		},
	);

	it("reads a port variable a local shadows as unknown in an inline -c script's cd (#6995)", () => {
		expect(
			runDirs(`HOME=/d; bash -c 'cd /b; cd "$HOME"; gh y'`, {
				HOME: "/h",
			})
				?.at(-1)
				?.at(0),
		).toBe("");
	});

	it.each([
		["env -C / find . -x", [["/"]]],
		["sudo -D / find -x", [["/"]]],
		["env --chdir=/ find . -x", [["/"]]],
		['env -C "/" find . -x', [["/"]]],
		["env -C /tmp env -C .. find . -x", [["/tmp/.."]]],
		["env -C / env -C . find . -x", [["//."]]],
		['env -C /tmp flock /l -c "cd ..; find . -x"', [["/tmp"], ["/tmp/.."]]],
	])("moves a run through its wrapper's directory: %s", (command, dirs) => {
		expect(runDirs(command)).toEqual(dirs);
	});

	it.each([
		['flock /l -c "cd /; find . -x"', [["/start"], ["/"]]],
		['flock /l -c "cd / && find -x"', [["/start"], ["/"]]],
		['watch "cd /tmp; cd ..; find . -x"', [["/start"], ["/tmp"], ["/tmp/.."]]],
		[`flock /l -c 'cd "/"; find . -x'`, [["/start"], ["/"]]],
		["flock /l -c 'X=/; cd $X; find . -x'", [["/start"], ["/"]]],
	])("moves a -c string's later run through its cd: %s", (command, dirs) => {
		expect(runDirs(command)).toEqual(dirs);
	});

	it.each([
		["flock /l -c 'cd /x; env -C $PWD find . -x'", [""]],
		[`flock /l -c 'eval "cd /x"; env -C $PWD find . -x'`, [""]],
		[`flock /l -c 'source ./y; env -C "$OLDPWD" find . -x'`, [""]],
		["X=/o; flock /l -c 'X=/a; env -C $X find . -x'", ["/a"]],
		["flock /l -c 'X=/a; cd /x; env -C $X find . -x'", ["/a"]],
		["flock /l -c 'X=/a; for X in /b; do :; done; env -C $X find . -x'", [""]],
		[
			"flock /l -c 'X=/a; select X in /b; do break; done; env -C $X find . -x'",
			[""],
		],
		["flock /l -c 'X=/a; source ./s; env -C $X find . -x'", [""]],
	])(
		"reads a -c string's wrapper directory in the string's own variables (#6952): %s",
		(command, dirs) => {
			const env = { PWD: "/p", OLDPWD: "/o", X: "/env" };
			expect(runDirs(command, env)?.at(-1)).toEqual(dirs);
		},
	);

	it("does not move a -c string's later run through a cd a function shadows (#6434)", () => {
		expect(
			runDirs("flock /l -c 'cd() { :; }; cd /; find . -x'")?.at(-1),
		).toEqual(["", "/start"]);
		expect(runDirs("flock /l -c 'cd() { :; }; find . -x'")?.at(-1)).toEqual([
			"/start",
		]);
		expect(
			runDirs("flock /l -c 'f() { :; }; cd /; find . -x'")?.at(-1),
		).toEqual(["/"]);
	});

	it("does not move a -c string's later run through a cd an eval may define, and moves it where none ran (#6451)", () => {
		expect(
			runDirs(`flock /l -c 'eval "cd() { :; }"; cd /; find . -x'`)?.at(-1),
		).toEqual(["", "/start"]);
		expect(
			runDirs(`flock /l -c '"eval" "cd() { :; }"; cd /; find . -x'`)?.at(-1),
		).toEqual(["", "/start"]);
		expect(
			runDirs(`flock /l -c 'eval "echo hi"; cd /; find . -x'`)?.at(-1),
		).toEqual(["", "/start"]);
		expect(
			runDirs(`flock /l -c 'cd /; eval "echo hi"; find . -x'`)?.at(-1),
		).toEqual(["/"]);
	});

	it("makes a -c string's later run's directory unknown after code that may cd, and keeps it after an eval that reads as none (#6714)", () => {
		expect(runDirs(`flock /l -c 'eval "cd /x"; find . -x'`)?.at(-1)).toEqual([
			"",
			"/start",
		]);
		expect(runDirs(`flock /l -c 'eval "cd /"; find . -x'`)?.at(-1)).toEqual([
			"",
			"/start",
		]);
		expect(
			runDirs(String.raw`flock /l -c 'eval "\\cd /x"; find . -x'`)?.at(-1),
		).toEqual(["", "/start"]);
		expect(runDirs("flock /l -c 'source ./y; find . -x'")?.at(-1)).toEqual([
			"",
			"/start",
		]);
		expect(runDirs(`flock /l -c 'eval "echo hi"; find . -x'`)?.at(-1)).toEqual([
			"/start",
		]);
		expect(runDirs(`flock /l -c '(eval "cd /x"); find . -x'`)?.at(-1)).toEqual([
			"/start",
		]);
		expect(
			runDirs(`flock /l -c 'alias ll="ls -l"\nll; find . -x'`)?.at(-1),
		).toEqual(["/start"]);
		expect(
			runDirs(`flock /l -c 'alias x="$UNSET_6714"\nx; find . -x'`)?.at(-1),
		).toEqual(["", "/start"]);
	});

	it("does not move a -c string's later run through a cd a write to BASH_ALIASES precedes (#6604)", () => {
		expect(
			runDirs("flock /l -c 'BASH_ALIASES[cd]=false; cd /; find . -x'")?.at(-1),
		).toEqual(["", "/start"]);
		expect(
			runDirs(
				`flock /l -c 'n=BASH_ALIASES; printf -v "$n[cd]" false; cd /; find . -x'`,
			)?.at(-1),
		).toEqual(["", "/start"]);
		expect(
			runDirs(`flock /l -c 'read "$X" <<<false; cd /; find . -x'`)?.at(-1),
		).toEqual(["", "/start"]);
		expect(
			runDirs(
				`flock /l -c 'n=BASH_ALIASES; printf -v "$n[coproc]" false; coproc true || cd /; find . -x'`,
			)?.at(-1),
		).toEqual(["", "/start"]);
		expect(
			runDirs("flock /l -c 'printf -v y false; cd /; find . -x'")?.at(-1),
		).toEqual(["/"]);
	});

	it.each([
		"echo $(( $X )); cd /; find . -x",
		"[[ 1 -eq $X ]]; cd /; find . -x",
		"n=1; n=$X m=$((n)); cd /; find . -x",
		`a=(1); : ${braced("a[$X]")}; cd /; find . -x`,
	])(
		"does not move a -c string's later run through a cd when arithmetic on an unknown value precedes it, %s (#6608)",
		(script) => {
			expect(runDirs(`flock /l -c '${script}'`)?.at(-1)).toEqual([
				"",
				"/start",
			]);
		},
	);

	it.each(INTEGER_WRITES)(
		"does not move a -c string's later run through a cd when a write to a name with the integer attribute evaluates an unknown value, %s (#6736)",
		(lead) => {
			expect(runDirs(`flock /l -c '${lead}; cd /; find . -x'`)?.at(-1)).toEqual(
				["", "/start"],
			);
		},
	);

	it("moves a -c string's later run through a cd after arithmetic on known numbers (#6608)", () => {
		expect(
			runDirs("flock /l -c 'n=1; n=$((n+1)); cd /; find . -x'")?.at(-1),
		).toEqual(["/"]);
	});

	it("moves a -c string's later run through a cd after a known number is written to a name with the integer attribute (#6736)", () => {
		expect(
			runDirs("flock /l -c 'declare -i n; n=5; cd /; find . -x'")?.at(-1),
		).toEqual(["/"]);
	});

	it("moves a -c string's later run through a cd only a background definition shadows (#6437)", () => {
		expect(
			runDirs("flock /l -c 'cd() { :; } & cd /; find . -x'")?.at(-1),
		).toEqual(["/"]);
	});

	it("doubts a -c string's later run once a called body has shadowed cd (#6437)", () => {
		expect(
			runDirs("flock /l -c 'f() { cd() { :; }; }; f; cd /; find . -x'")?.at(-1),
		).toEqual(["", "/start"]);
	});

	it("walks a -c string's moves past a '\\'' quote in it (#6506)", () => {
		const runs = walkMap(
			"flock /l -c 'function f { function cd { :; }; }; cd /a; : '\\''x'\\''; f\ncd /tmp; gh x'",
			(c) => c.runs().map((r) => `${r.words[0]}=${r.dirs()[0]}`),
			{ isDir },
		).at(-1);
		expect(runs).toContain("f=/a");
		expect(runs?.at(-1)).toBe("gh=");
	});

	it.each([
		"flock /l -c 'cd /a; '$'x\ngh x'",
		`flock /l -c $'cd /a; '"x\ngh x"`,
	])(
		"walks a -c string's moves past a $'…' piece in it, %s (#6506)",
		(command) => {
			expect(runDirs(command)?.at(-1)).toEqual(["/a"]);
		},
	);

	it("walks a -c string's moves when its word starts unquoted (#6530)", () => {
		const command = `flock /l -c cd' /a; '"x\ngh x"`;
		expect(parseCommand(command, [], {}).segments).toHaveLength(1);
		expect(runDirs(command)?.at(-1)).toEqual(["/a"]);
	});

	it("keeps the command's doubted directories, and a -c string's own doubts", () => {
		expect(runDirs("cd /missing; env -C a gh x")).toEqual([
			["/missing/a", "/start/a"],
		]);
		expect(runDirs("flock /l -c 'cd /missing; gh x'")?.at(-1)).toEqual([
			"/missing",
			"/start",
		]);
		expect(runDirs("flock /l -c 'cd /missing && gh x'")?.at(-1)).toEqual([
			"/missing",
		]);
		expect(
			runDirs("flock /l -c 'cd /missing && true &&\n\ngh x'")?.at(-1),
		).toEqual(["/missing"]);
		expect(
			runDirs("flock /l -c 'cd /missing && true\n\ngh x'")?.at(-1),
		).toEqual(["/missing", "/start"]);
		expect(
			runDirs("flock /l -c 'cd /missing || cd /usr; gh x'")?.at(-1),
		).toEqual(["/usr", "/missing"]);
	});

	it("reads a coprocess's status as 0 for the cd chained after it in a -c script (#6569)", () => {
		expect(
			runDirs("flock /l -c 'coproc true && cd /usr; gh x'")?.at(-1),
		).toEqual(["/usr"]);
		expect(
			runDirs("flock /l -c 'coproc cd /a || cd /b; gh x'")?.at(-1),
		).toEqual(["/start"]);
	});

	it.each([
		["alias coproc=\ncd /a; gh x", ["/a"]],
		["alias cd=true\ncd /a; gh x", ["", "/start"]],
	])(
		"redefines only the names a literal alias defines in a -c script: %s (#6650)",
		(script, cwds) => {
			expect(runDirs(`flock /l -c '${script}'`)?.at(-1)).toEqual(cwds);
		},
	);

	it("keeps a -c script subshell's own literal alias inside it (#6650)", () => {
		expect(
			runDirs("flock /l -c '(alias cd=true)\ncd /a; gh x'")?.at(-1),
		).toEqual(["/a"]);
	});

	it.each([
		"flock /l -c 'alias x=\"cd /b\"\nx; gh x'",
		"flock /l -c 'alias x=\"true); cd /b; (true\"\n(x)\ngh x'",
		"flock /l -c 'alias x=y\nalias y=\"cd /b\"\nx; gh x'",
	])(
		"doubts a -c script's cwd where it calls a literal alias whose value may move it: %s (#6753)",
		(command) => {
			expect(runDirs(command)?.at(-1)).toContain("");
		},
	);

	const ghRunDirs = (command: string) =>
		walkMap(
			command,
			(c) =>
				c
					.runs()
					.filter((r) => r.words[0] === "gh")
					.map((r) => r.dirs()),
			{ isDir },
		).flat();

	it.each([
		"bash -c 'n=/usr; for i in 1 2; do cd $n; gh x; n=$X; done'",
		"bash -c 'n=/usr; f() { cd $n; gh x; }; n=$X; f'",
		"bash -c 'n=/usr; for i in 1; do cd $n; gh x; read \"$m\"; done'",
	])(
		"doubts a -c script's name a loop or function body may write: %s (#6773)",
		(command) => {
			expect(ghRunDirs(command)).toEqual([["", "/start"]]);
		},
	);

	it.each([
		["bash -c 'n=/usr; cd $n; gh x'", ["/usr"]],
		["bash -c 'n=/usr; f() { cd $n; gh x; }; f'", ["/usr", "/start"]],
	])("keeps a -c script's name no body writes: %s (#6773)", (command, cwds) => {
		expect(ghRunDirs(command)).toEqual([cwds]);
	});

	it.each([
		"bash -c 'n=/usr; echo n; cd $n; gh x'",
		"bash -c 'n=/usr; n; cd $n; gh x'",
		"bash -c 'n=/usr; ls n; cd $n; gh x'",
	])(
		"keeps a -c script's name a command only passes as a word: %s (#7148)",
		(command) => {
			expect(ghRunDirs(command)).toEqual([["/usr"]]);
		},
	);

	it.each([
		"bash -c 'n=/usr; read n; cd $n; gh x'",
		"bash -c 'n=/usr; printf -v n /a; cd $n; gh x'",
		"bash -c 'n=/usr; command read n; cd $n; gh x'",
		"bash -c 'n=/usr; foo read n; cd $n; gh x'",
		"bash -c 'n=/usr; eval n=/a; cd $n; gh x'",
		"bash -c 'n=/usr; $f n; cd $n; gh x'",
		"bash -c 'n=/usr; read $m n; cd $n; gh x'",
		"bash -c 'n=/usr; declare n=/a; cd $n; gh x'",
		"bash -c 'n=/usr; readonly n=/a; cd $n; gh x'",
		"bash -c 'n=/usr; printf -v n[0] /a; cd $n; gh x'",
	])(
		"doubts a -c script's name a command may write through: %s (#7148)",
		(command) => {
			expect(ghRunDirs(command)).toEqual([["", "/start"]]);
		},
	);

	it.each([
		"flock /l -c 'n=x\nalias $n=\"cd /b\"\nx; gh x'",
		"flock /l -c 'BASH_ALIASES[x]=\"cd /b\"\nx; gh x'",
	])(
		"doubts a -c script's cwd at every call once an alias may be defined unread: %s (#6982)",
		(command) => {
			expect(runDirs(command)?.at(-1)).toContain("");
		},
	);

	it("keeps a -c script's cwd across a call to a literal alias whose value cannot move it (#6753)", () => {
		expect(
			runDirs("flock /l -c 'alias ll=\"ls -l\"\ncd /a; ll; gh x'")?.at(-1),
		).toEqual(["/a"]);
	});

	it("keeps cd redefined after a -c script's subshell calls a name an alias defined (#6650)", () => {
		expect(runDirs("flock /l -c 'alias x=\n(x)\ncd /a; gh x'")?.at(-1)).toEqual(
			["", "/start"],
		);
	});

	it("reads a -c script pipeline's last member as this shell's only where lastpipe may be on (#6614)", () => {
		const script = (lead: string) =>
			`flock /l -c '${lead}echo | alias cd=false\ncd /usr; gh x'`;
		expect(runDirs(script("shopt -s lastpipe\n"))?.at(-1)).toEqual([
			"",
			"/start",
		]);
		expect(runDirs(script(""))?.at(-1)).toEqual(["/usr"]);
	});

	const aliasCd = "'echo | alias cd=false\ncd /usr; gh x'";
	const aliasCdOneLine = "'echo | alias cd=false; cd /usr; gh x'";
	const coprocCd =
		"'echo | BASH_ALIASES[coproc]=false\ncoproc true || cd /usr; gh x'";
	it.each([
		`f() { bash -c ${aliasCdOneLine}; }; export BASH_ENV=/rc; f`,
		`for i in 1 2; do bash -c ${aliasCdOneLine}; export BASH_ENV=/rc; done`,
		`flock /l -c 'f() { bash -c "echo | alias cd=false; cd /usr; gh x"; }; export BASH_ENV=/rc; f'`,
	])(
		"reads a BASH_ENV export anywhere in the walk as reaching a launch before it, %s (#6737)",
		(command) => {
			const runs = walkMap(command, (c) =>
				c.runs().map((r) => ({ words: r.words.join(" "), dirs: r.dirs() })),
			).flat();
			expect(runs.find((r) => r.words === "gh x")?.dirs).toEqual([
				"",
				"/start",
			]);
		},
	);

	it("doubts an inlined script that exports BASH_ENV though it launches nothing more, an accepted over-doubt (#6737)", () => {
		expect(
			runDirs(
				"bash -c 'export BASH_ENV=/rc\necho | alias cd=false\ncd /usr; gh x'",
			)?.at(-1),
		).toEqual(["", "/start"]);
	});

	it.each([
		[`bash -O lastpipe -c ${aliasCd}`, ["", "/start"]],
		[`bash -O lastpipe -c ${coprocCd}`, ["", "/start"]],
		[`env BASHOPTS=lastpipe bash -c ${aliasCd}`, ["", "/start"]],
		[`env BASH_ENV=/rc bash -c ${aliasCd}`, ["", "/start"]],
		[`BASH_ENV=/rc bash -c ${aliasCd}`, ["", "/start"]],
		[`BASH_ENV=/rc bash -c ${aliasCdOneLine}`, ["", "/start"]],
		[`BASHOPTS=lastpipe bash -c ${aliasCd}`, ["", "/start"]],
		[`env "BASHOPTS=$o" bash -c ${aliasCd}`, ["", "/start"]],
		[`sh -c "BASHOPTS=lastpipe bash -c ${aliasCd}"`, ["", "/start"]],
		[`bash -l -c ${aliasCd}`, ["", "/start"]],
		[`bash -i -c ${aliasCdOneLine}`, ["", "/start"]],
		[`bash --rcfile /rc -c ${aliasCd}`, ["", "/start"]],
		[`bash -o errexit -c ${aliasCd}`, ["/usr"]],
		[`env BASHOPTS=lastpipe sh -c "bash -c ${aliasCd}"`, ["", "/start"]],
		[`env BASHOPTS=$o bash -c ${aliasCd}`, ["", "/start"]],
		[`bash -O $o -c ${aliasCd}`, ["", "/start"]],
		[`bash -xO lastpipe -c ${aliasCd}`, ["", "/start"]],
		[`bash -O lastpipe <<< ${aliasCdOneLine}`, ["", "/start"]],
		[`bash <<< ${aliasCdOneLine}`, ["/usr"]],
		[`bash -O lastpipe -c ${aliasCdOneLine}`, ["", "/start"]],
		[`env BASHOPTS=lastpipe bash -c ${aliasCdOneLine}`, ["", "/start"]],
		[`bash -c ${aliasCdOneLine}`, ["/usr"]],
		[`bash -c ${aliasCd}`, ["/usr"]],
		[`bash -c ${coprocCd}`, ["/start"]],
		[`bash -O extglob -c ${aliasCd}`, ["/usr"]],
		[`bash +O lastpipe -c ${aliasCd}`, ["/usr"]],
		[`env BASHOPTS=extglob bash -c ${aliasCd}`, ["", "/start"]],
		[`export BASH_ENV=/rc; bash -c ${aliasCdOneLine}`, ["", "/start"]],
		[`export BASH_ENV=/rc; bash -c ${aliasCd}`, ["", "/start"]],
		[`export FOO=/rc; bash -c ${aliasCd}`, ["/usr"]],
		[
			`bash -c 'export PATH=$PATH:/x\necho | alias cd=false\ncd /usr; gh x'`,
			["/usr"],
		],
		[
			`bash -c 'bash -O lastpipe f.sh\necho | alias cd=false\ncd /usr; gh x'`,
			["/usr"],
		],
		[
			`bash -c 'BASH_ENV=/rc bash f.sh\necho | alias cd=false\ncd /usr; gh x'`,
			["/usr"],
		],
		[
			`bash -c 'export BASH_ENV=/rc\nbash -c :\necho | alias cd=false\ncd /usr; gh x'`,
			["", "/start"],
		],
		[
			`bash -c 'f() { bash -c :; }\nexport BASH_ENV=/rc\nf\necho | alias cd=false\ncd /usr; gh x'`,
			["", "/start"],
		],
		[
			`bash -c 'for i in 1 2; do bash -c :; export BASH_ENV=/rc; done\necho | alias cd=false\ncd /usr; gh x'`,
			["", "/start"],
		],
		[`env FOO=$o bash -c ${aliasCd}`, ["/usr"]],
		[`bash -O lastpipe +O lastpipe -c ${aliasCd}`, ["/usr"]],
	])(
		"reads a launched script's pipeline's last member as this shell's only where its launcher may turn lastpipe on, %s (#6737)",
		(command, dirs) => {
			expect(runDirs(command)?.at(-1)).toEqual(dirs);
		},
	);

	it.each([
		[`bash -c ${aliasCd}`, { BASH_ENV: "/rc" }, ["", "/start"]],
		[`bash -c ${aliasCdOneLine}`, { BASHOPTS: "lastpipe" }, ["", "/start"]],
		[
			"echo | alias cd=false\ncd /usr; gh x",
			{ BASH_ENV: "/rc" },
			["", "/start"],
		],
		[`bash -c ${aliasCd}`, { HOME: "/h" }, ["/usr"]],
	])(
		"reads lastpipe as maybe on where the inherited environment carries BASH_ENV or BASHOPTS, %s with %o (#6858)",
		(command, vars, dirs) => {
			expect(runDirs(command, vars)?.at(-1)).toEqual(dirs);
		},
	);

	it.each([
		["cd /missing && f@() { true; f@() } && gh x", ["/missing", "/start"]],
		["cd /missing && { f@() { :; f@() }; true; } && gh x", ["/missing"]],
	])(
		"settles a -c string's chain only at a ; some extglob reading leaves outside every compound, %s (#6513)",
		(script, dirs) => {
			expect(runDirs(`flock /l -c '${script}'`)?.at(-1)).toEqual(dirs);
		},
	);

	it.each([
		["g() { f@() { :; }\nh() { cd /x; }\nh; gh x\n}", ["", "/x", "/start"]],
		["g() { f() { :; }\nh() { cd /x; }\nh; gh x\n}", ["/start"]],
	])(
		"makes a -c string's directory unknown past a function body only where an extglob-named group moves its end, %s (#6513)",
		(script, dirs) => {
			expect(runDirs(`flock /l -c '${script}'`)?.at(-1)).toEqual(dirs);
		},
	);

	it.each([
		['bash -c "echo \\$(gh y)"', "gh=/start"],
		['bash -c "gh y \\`true\\`"', "true=/start gh=/start"],
		['bash -c "cd /b; echo \\`gh y\\`"', "gh=/b"],
	])(
		"runs an escaped substitution in a one-line double-quoted -c string inside the script, %s (#6580)",
		(command, placed) => {
			const runs = walkMap(command, (c) =>
				c.runs().map((r) => `${r.words[0]}=${r.dirs()[0]}`),
			).flat();
			expect(runs.filter((r) => /^(gh|true)=/.test(r)).join(" ")).toBe(placed);
		},
	);

	it.each([
		['bash -c "cd /b; echo $(gh y)"', "gh=/start"],
		['bash -c "cd /b; echo \\$(gh y)"', "gh=/b"],
		['bash -c "cd /b; echo `gh y`"', "gh=/start"],
		['bash -c "cd /b;"$(gh y)', "gh=/start"],
		['flock /l -c "cd /b; echo $(gh y)"', "gh=/start"],
		["bash -c $(gh y)", "gh=/start"],
		['watch "cd /b; gh $(x)"', "gh=/b"],
		["bash -c cd\\ /b\\;gh\\ y", "gh=/b"],
		["watch cd /b\\; gh y", "gh=/b"],
	])(
		"runs an outer substitution of a one-line -c string only outside the script, %s (#6642)",
		(command, placed) => {
			const runs = walkMap(command, (c) =>
				c.runs().map((r) => `${r.words[0]}=${r.dirs()[0]}`),
			).flat();
			expect(runs.filter((r) => r.startsWith("gh=")).join(" ")).toBe(placed);
		},
	);

	it.each([
		["bash -c cd\\ $D\\_x\\;gh\\ y", "gh=/d_x"],
		['bash -c "cd $D"_x";gh y"', "gh=/d_x"],
		['bash -c "cd $D/x;gh y"', "gh=/d/x"],
		[`bash -c "cd $D"'/x;gh y'`, "gh=/d/x"],
		[`bash -c "cd $D"'_x; true\ngh y'`, "gh=/d_x"],
	])(
		"keeps an outer $NAME apart from the escaped or quoted text after it in a -c string, %s (#6708)",
		(command, placed) => {
			const runs = walkMap(
				command,
				(c) => c.runs().map((r) => `${r.words[0]}=${r.dirs()[0]}`),
				{ vars: { D: "/d" } },
			).flat();
			expect(runs.filter((r) => r.startsWith("gh=")).join(" ")).toBe(placed);
		},
	);

	it.each([
		['bash -c "tee $D/x"', "tee $D/x"],
		['bash -c "tee $D"/x', "tee $D/x"],
		[`bash -c "tee $D"'/x'`, "tee $D/x"],
		['bash -c "tee $D"_x', `tee ${braced("D")}_x`],
		["bash -c tee\\ $D\\_x", `tee ${braced("D")}_x`],
		['bash -c "tee \\"$D\\"/x"', 'tee "$D"/x'],
		['bash -c "tee $D\\$E"', "tee $D$E"],
	])(
		"spells an outer $NAME in a -c string as written, braced only where what follows would extend it, %s (#6708)",
		(command, script) => {
			const texts = walkMap(command, (c) =>
				c.runs().map((r) => r.launched?.text ?? null),
			).flat();
			expect(texts).toContain(script);
		},
	);

	const ghFirstDirs = (command: string, vars: Record<string, string> = {}) =>
		walkMap(
			command,
			(c) => c.runs().map((r) => `${r.words[0]}=${r.dirs()[0]}`),
			{ vars },
		)
			.flat()
			.filter((r) => r.startsWith("gh="));

	it.each([
		[`X=/c; bash -c "cd $X; gh y"`, {}, "gh=/c"],
		[`X='a; cd /c'; bash -c "cd /b; echo $X; gh y"`, {}, "gh=/c"],
		[`bash -c "cd /b; echo $X; gh y"`, { X: "a; cd /c" }, "gh=/c"],
		[`X=/c; sudo bash -c 'cd '"$X"'; gh y'`, {}, "gh=/c"],
		[`X=/c; flock f -c "cd $X; gh y"`, {}, "gh=/c"],
		[`bash -c "cd /b; cd $X; gh y"`, { X: "/c" }, "gh=/c"],
		[`bash -c "cd /b; echo $?; gh y"`, {}, "gh=/b"],
		[`X=/c; bash -c "bash -c \\"cd /b; cd \\$X; gh y\\""`, {}, "gh="],
	])(
		"walks an outer variable spliced into a one-line -c string as its split twin does, %s (#7136)",
		(command, vars, placed) => {
			expect(ghFirstDirs(command, vars)).toEqual([placed]);
		},
	);

	it.each([
		[`X=$(f); bash -c "cd /b; echo $X; gh y"`, {}],
		[`bash -c "cd /b; echo $X; gh y"`, {}],
		[`bash -c "cd /b; echo $X; gh y"`, { X: "a; cd $(f)" }],
		[`f() { bash -c "cd /b; echo $1; gh y"; }; f 'a; cd /c'`, {}],
		[`X=$(f); bash -c "cd /b; echo $X; cd /c; gh y"`, {}],
	])(
		"loses the cwd at a splice a one-line -c string cannot read, %s (#7136)",
		(command, vars) => {
			expect(ghFirstDirs(command, vars)).toEqual(["gh="]);
		},
	);

	it.each([
		`X=$(f); bash -c "cd /b; echo $X | cat; gh y"`,
		`X=$(f); bash -c 'cd /b; echo '"$X"' | cat; gh y'`,
		`X=$(f); bash -c "cd /b; echo $X & gh y"`,
		`X=$(f); bash -c 'cd /b; echo '"$X"' & gh y'`,
		`X=$(f); bash -c "cd /b; (echo $X); gh y"`,
		`X=$(f); bash -c 'cd /b; (echo '"$X"'); gh y'`,
		`X=$(f); bash -c "cd /b; : \\\`echo $X\\\`; gh y"`,
		`X=$(f); bash -c 'cd /b; : \`echo '"$X"'\`; gh y'`,
		`X=$(f); bash -c "cd /b; : \\$(echo $X); gh y"`,
		`X=$(f); bash -c 'cd /b; : $(echo '"$X"'); gh y'`,
	])(
		"loses the cwd at an unread splice nested in a -c string's pipeline, list or subshell, %s (#7258)",
		(command) => {
			expect(ghFirstDirs(command)).toEqual(["gh="]);
		},
	);

	const tscDirs = (runs: ReturnType<typeof unwrapArgv>) =>
		runs
			.filter((r) => r.words[0] === "tsc")
			.map((r) => r.chdirs.map((cd) => cd.dir));

	it.each([
		[["sh", "-c", "cd /b; echo $C; tsc"]],
		[["find", ".", "-exec", "sh", "-c", "cd /b; echo $C; tsc", ";"]],
	])("keeps the cwd past a $C in an argv's -c script, %j (#7250)", (argv) => {
		expect(tscDirs(unwrapArgv(argv))).toEqual([["/b"]]);
	});

	it("leaves no [sh, -c] run beside an argv's find -exec script's runs (#7256)", () => {
		const words = (argv: string[]) => unwrapArgv(argv).map((r) => r.words);
		const script = "cd /b; echo $C; tsc";
		expect(words(["find", ".", "-exec", "sh", "-c", script, ";"])).toEqual([
			["find", ".", "-exec", "sh", "-c", script, ";"],
			...words(["sh", "-c", script]),
		]);
	});

	it.each([
		[
			["find", ".", "-exec", "echo", "';'", ";"],
			["echo", "';'"],
		],
		[
			["find", ".", "-exec", "echo", "$X", ";"],
			["echo", "$X"],
		],
	])(
		"ends an argv's find -exec only at a literal ; word, %j (#7256)",
		(argv, run) => {
			expect(
				unwrapArgv(argv)
					.slice(1)
					.map((r) => r.words),
			).toEqual([run]);
		},
	);

	it.each([
		[["sh", "-c", "find . -exec tsc ';'"]],
		[["env", "sh", "-c", "find . -exec tsc ';'"]],
		[["find", ".", "-exec", "sh", "-c", "find . -exec tsc ';'", ";"]],
	])("reads a find in an argv's script as shell text, %j (#7256)", (argv) => {
		expect(unwrapArgv(argv).map((r) => r.words)).toContainEqual(["tsc"]);
	});

	it("keeps a script's find -exec ending where a $X may expand to ; (#7256)", () => {
		const runs = unwrapArgv(["sh", "-c", "find . -exec echo $X ';'"]);
		expect(runs.slice(1).map((r) => r.words)).toEqual([
			["echo"],
			["echo", "$X"],
		]);
	});

	it("moves an argv's find -execdir to the parent of a $ start dir (#7256)", () => {
		const runs = unwrapArgv(["find", "$D/y", "-execdir", "tsc", ";"]);
		expect(tscDirs(runs)).toContainEqual(["$D"]);
	});

	it("loses the cwd past the same $C where an outer shell wrote the script (#7250)", () => {
		expect(ghFirstDirs(`bash -c "cd /b; echo $C; gh y"`)).toEqual(["gh="]);
	});

	it("keeps the cwd before a splice a one-line -c string cannot read (#7136)", () => {
		expect(ghFirstDirs(`X=$(f); bash -c "cd /b; gh y; echo $X; gh z"`)).toEqual(
			["gh=/b", "gh="],
		);
	});

	it.each([
		["bash -c '{ cd /tmp; gh x; } | cat; gh y'", "/start"],
		["bash -c 'if true; then cd /tmp; fi & gh y'", "/start"],
		["bash -c '{ cd /tmp; } && gh x | cat; gh y'", "/tmp"],
		["bash -c 'case a in a) { cd /tmp; } & ;; esac; gh y'", "/start"],
	])(
		"moves a -c string's directory only inside a compound that runs apart, %s (#6456)",
		(command, dir) => {
			expect(runDirs(command)?.at(-1)?.[0]).toBe(dir);
		},
	);

	it.each([
		"bash -c 'cd /tmp && gh x & gh y'",
		"bash -c 'case a in a) cd /tmp && gh x & ;; esac; gh y'",
	])(
		"moves a -c string's directory only inside a backgrounded and-or list, %s (#6456)",
		(command) => {
			const dirs = runDirs(command);
			expect(dirs?.at(-2)?.[0]).toBe("/tmp");
			expect(dirs?.at(-1)?.[0]).toBe("/start");
		},
	);

	it.each([
		"bash -c 'cat | { cd /tmp; gh x; }; gh y'",
		"bash -c 'echo | cd /tmp; gh y'",
	])(
		"makes a -c string's directory unknown after a pipeline's last member moves it, %s (#6456)",
		(command) => {
			expect(runDirs(command)?.at(-1)?.[0]).toBe("");
		},
	);

	it.each([
		["env -C $X find . -x", [["/x"]]],
		["env -C ~ find . -x", [["/h"]]],
		["sudo -D ~ find -x", [["/h"]]],
		["env -C ~/.. find . -x", [["/h/.."]]],
		["flock /l -c 'cd $X; find . -x'", [["/start"], ["/x"]]],
		["flock /l -c 'cd ~; find . -x'", [["/start"], ["/h"]]],
		['D=/d; env -C "$D" gh x', [["/d"]]],
	])("reads a wrapper's word under the walk's scope: %s", (command, dirs) => {
		expect(runDirs(command, { X: "/x", HOME: "/h", PWD: "/p" })).toEqual(dirs);
	});

	it.each([
		["export D=/d; env -C $D gh x", [["/d"]]],
		["export D=/d && env -C $D gh x", [["/d"]]],
		["declare -x D=/d; env -C $D gh x", [["/d"]]],
		["export D=/d; flock /l -c 'cd $D; gh x'", [["/start"], ["/d"]]],
		[`export D=/d; flock /l -c 'cd "$D" && gh x'`, [["/start"], ["/d"]]],
		["export D; D=/d; flock /l -c 'cd $D; gh x'", [["/start"], ["/d"]]],
		["export X; flock /l -c 'cd $X; gh x'", [["/start"], ["/x"]]],
		["export D=/d; D=/e flock /l -c 'cd $D; gh x'", [["/start"], ["/e"]]],
	])(
		"reads an exported assignment before a wrapper's word or a -c string's cd (#5120): %s",
		(command, dirs) => {
			expect(runDirs(command, { X: "/x" })).toEqual(dirs);
		},
	);

	it.each([
		"export D=/d; unset D; env -C $D gh x",
		"export D=/d; export -n D; flock /l -c 'cd $D; gh x'",
		"true || export D=/d; flock /l -c 'cd $D; gh x'",
		"export D=/d; env -i flock /l -c 'cd $D; gh x'",
		"export D=/d; read D; flock /l -c 'cd $D; gh x'",
		"(export D=/d); flock /l -c 'cd $D; gh x'",
		"export D=/d & flock /l -c 'cd $D; gh x'",
		"export D=/d | true; flock /l -c 'cd $D; gh x'",
		"(D=/d); env -C $D gh x",
		"(export D=/d); env -C $D gh x",
		"D=/d | true; env -C $D gh x",
	])("names no directory an export may not have set (#5120): %s", (command) => {
		expect(runDirs(command)?.at(-1)?.[0]).toBe("");
	});

	it("hands a -c string the last value of a reassigned export (#6847)", () => {
		expect(runDirs("export D=/d; D=/e; flock /l -c 'cd $D; gh x'")).toEqual([
			["/start"],
			["/e"],
		]);
	});

	it("reads a wrapper's word before the command's own prefix assignment, as bash expands first (#5087)", () => {
		expect(runDirs("X=/y env -C $X gh x", { X: "/x" })).toEqual([["/x"]]);
		expect(runDirs('D=/a; D=/d env -C "$D" gh x')).toEqual([["/a"]]);
	});

	it.each([
		["env -C $X find . -x", {}],
		["flock /l -c 'X=$X; cd $X; find . -x'", { X: "/x" }],
		["flock /l -c 'X=/; read X; cd $X; find . -x'", {}],
		["X=/; flock /l -c 'cd $X; find . -x'", { X: "/x" }],
		["flock /l -c 'cd /usr; cd $PWD; find . -x'", { PWD: "/p" }],
		["sudo flock /l -c 'cd $X; find . -x'", { X: "/x" }],
	])("names no directory a word does not give whole: %s", (command, vars) => {
		expect(runDirs(command, vars)?.at(-1)?.[0]).toBe("");
	});

	it.each([
		["env -C '$X' find . -x", "/start/$X"],
		["env -C '~' find . -x", "/start/~"],
		["env -C \\~ find . -x", "/start/~"],
	])("takes a quoted directory as written: %s", (command, dir) => {
		expect(runDirs(command, { X: "/x", HOME: "/h" })).toEqual([[dir]]);
	});

	it("unwraps the words once, however often it is asked", () => {
		const parsed = parseCommand(`flock /l -c 'cd /a; gh x'`, [], {});
		walkCommands(
			parsed,
			(cmd) => {
				const first = cmd.runs();
				const spans = parsed.spans.length;
				expect(cmd.runs()).toBe(first);
				expect(parsed.spans.length).toBe(spans);
			},
			buildPorts(),
		);
	});
});

describe("Command.runs — a -c string's cds stand its commands where the walk would (#5082)", () => {
	const isDir = (p: string) => p === "/h" || p === "/a";
	const eachRun = (command: string) => {
		const parsed = parseCommand(command, [], {});
		const out: string[][] = [];
		walkCommands(
			parsed,
			(cmd) => {
				for (const run of cmd.runs()) out.push(run.dirs());
			},
			buildPorts({ cwd: "/h", isDir }),
		);
		return out;
	};

	it.each([
		"cd /nope && cd b; git x",
		"cd /nope && cd b && git x",
		"cd /nope && true; cd b; git x",
		"cd /nope && (cd b); git x",
		"cd /nope && (true; git x); git y",
		"cd /nope && cd /a || git x",
		"cd /nope && (cd /a && true; git x); git y",
	])("stands each command of %s", (script) => {
		const bare = walkMap(script, (c) => c.cwds, { cwd: "/h", isDir });
		expect(eachRun(`flock /l -c "${script}"`)).toEqual(bare);
	});

	it("leaves out a directory a cd chained off a failed one never ran in", () => {
		expect(eachRun(`flock /l -c "cd /nope && cd b; git x"`).at(-1)).toEqual([
			"/nope/b",
			"/nope",
			"/h",
		]);
	});

	it("leaves a chain open outside a subshell where one opened inside it ends (#5102)", () => {
		expect(
			eachRun(`flock /l -c "cd /nope && (cd /a && true; git x)"`).at(-1),
		).toEqual(["/a"]);
	});

	it("stands a command substitution's command where the walk would (#5102)", () => {
		const script = "cd /nope && echo $(cd /a && true; git x)";
		const bare = walkMap(script, (c) => c.cwds, { cwd: "/h", isDir });
		expect(eachRun(`flock /l -c '${script}'`)).toEqual(bare);
	});
});

describe("ghRuns — each gh call a command runs, its echoed text and cwd (#6663)", () => {
	const eachGh = (command: string) => {
		const parsed = parseCommand(command, [], {});
		const out: {
			args: string[];
			repo: string | null;
			segment: string;
			cwd: string;
		}[] = [];
		walkCommands(
			parsed,
			(cmd) => {
				for (const { gh, segment, cwd } of ghRuns(cmd))
					out.push({
						args: gh.args,
						repo: gh.repo?.text ?? null,
						segment,
						cwd,
					});
			},
			buildPorts({ cwd: "/h", isDir: () => true }),
		);
		return out;
	};

	it("steps gh's own -R to the subcommand and names it as the repo", () => {
		expect(eachGh("gh -R o/r issue close 4")).toEqual([
			{
				args: ["issue", "close", "4"],
				repo: "o/r",
				segment: "gh -R o/r issue close 4",
				cwd: "/h",
			},
		]);
	});

	it("echoes a one-line script's own gh run, standing where its cd moves it", () => {
		expect(eachGh("bash -c 'cd /a && gh issue close 4'").at(-1)).toEqual({
			args: ["issue", "close", "4"],
			repo: null,
			segment: "gh issue close 4",
			cwd: "/a",
		});
	});

	it("yields nothing for a command that is not gh, or for gh --help", () => {
		expect(eachGh("x issue close 4; gh --help issue close 4")).toEqual([]);
	});
});

describe("Command.redirects — redirections out of the words and into a lookup (#1488)", () => {
	const redirs = (command: string, bare = false, from = "/start") => {
		const parsed = parseCommand(command, [], {});
		let out = "";
		walkCommands(
			parsed,
			(c) => {
				out += `${bracket(c.words)}\n`;
				for (const r of c.redirects())
					out += `  ${r.fd} ${r.kind} ${literal(r.target, parsed.spans).text} ${r.path || "<none>"}\n`;
			},
			buildPorts({ cwd: from, bareRedirects: bare }),
		);
		return out;
	};

	it.each([
		[
			"git push origin main 2>&1",
			"[git][push][origin][main]\n  2 copy 1 <none>\n",
		],
		["echo hi >| out.txt", "[echo][hi]\n  1 clobber out.txt /start/out.txt\n"],
		[
			"npm test &> log.txt",
			"[npm][test]\n  & truncate log.txt /start/log.txt\n",
		],
		["echo x 1>&2", "[echo][x]\n  1 copy 2 <none>\n"],
	])(
		"reads %s as one command, where the old split made a fake second one",
		(command, expected) => {
			expect(redirs(command)).toBe(expected);
		},
	);

	it.each([
		["cat > o", "1 truncate o /start/o"],
		["cat >> o", "1 append o /start/o"],
		["cat >| o", "1 clobber o /start/o"],
		["cat < i", "0 read i /start/i"],
		["cat 3<> f", "3 read-write f /start/f"],
		["cat &> o", "& truncate o /start/o"],
		["cat &>> o", "& append o /start/o"],
		["cat >&o", "& truncate o /start/o"],
		["cat 2>&1", "2 copy 1 <none>"],
		["cat 0<&3", "0 copy 3 <none>"],
		["cat 3>&-", "3 close - <none>"],
		["cat 4<&-", "4 close - <none>"],
		["cat 6>&3-", "6 copy 3- <none>"],
		["cat {fd}> o", "{fd} truncate o /start/o"],
		['cat <<< "a b"', "0 here-string a b <none>"],
		["cat <<'EOF'\nbody\nEOF", "0 heredoc EOF <none>"],
		["cat <<-EOF\nbody\nEOF", "0 heredoc EOF <none>"],
	])("takes %s out of the words and reports it", (command, line) => {
		expect(redirs(command)).toBe(`[cat]\n  ${line}\n`);
	});

	it("cuts a word an operator sits inside, as bash does", () => {
		expect(redirs("echo hi>out 2>/dev/null")).toBe(
			"[echo][hi]\n  1 truncate out /start/out\n  2 truncate /dev/null /dev/null\n",
		);
	});

	it("takes a redirection off before the command word", () => {
		expect(redirs("2>/dev/null FOO=1 gh x")).toBe(
			"[gh][x]\n  2 truncate /dev/null /dev/null\n",
		);
	});

	it("resolves a target through the cwd and the command's own assignments, and leaves an unknown one empty", () => {
		expect(redirs("cd sub && echo > x")).toContain("1 truncate x /start/sub/x");
		expect(redirs('D=/d; echo > "$D/x"')).toContain("1 truncate $D/x /d/x");
		expect(redirs("echo > $(mktemp)", true)).toContain(
			"1 truncate $(mktemp) <none>",
		);
		expect(redirs("echo > $UNSET_FOR_TEST/x")).toContain(
			"1 truncate $UNSET_FOR_TEST/x <none>",
		);
	});

	it("reads >&$fd through the value it was given", () => {
		expect(redirs("F=3; echo >&$F")).toContain("1 copy $F <none>");
		expect(redirs("F=f; echo >&$F")).toContain("& truncate $F /start/f");
	});

	it("leaves a > or < inside [[ … ]] and arithmetic as words", () => {
		expect(redirs("[[ a > b ]] > out")).toBe(
			"[[[][a][>][b][]]]\n  1 truncate out /start/out\n",
		);
		expect(redirs("[[ a > b && c < d ]]")).toBe(
			"[[[][a][>][b][&&][c][<][d][]]]\n",
		);
		expect(redirs("echo $((x>5))")).toBe(`[echo][${QUOTED}0\x01]\n`);
	});

	it("redirects an unescaped > in [ and test, as bash does, and keeps an escaped one a word", () => {
		expect(redirs("[ a > b ]")).toBe("[[][a][]]\n  1 truncate b /start/b\n");
		expect(redirs("test a \\> b")).toBe(`[test][a][${sent}][b]\n`);
	});

	it("keeps a compound's redirect as a bare one once its closer walks no command (#6350)", () => {
		expect(redirs("{ x; } > out", true)).toBe(
			"[x]\n[]\n  1 truncate out /start/out\n",
		);
		expect(redirs("while a; do b; done >> log", true)).toBe(
			"[a]\n[b]\n[]\n  1 append log /start/log\n",
		);
	});

	it("reads a process substitution as one word, and a redirect onto one as a pipe (#6509)", () => {
		expect(redirs("diff <(a) <(b)")).toBe(
			`[a]\n[b]\n[diff][${QUOTED}0\x01][${QUOTED}1\x01]\n`,
		);
		expect(redirs("cmd 2> >(tee e)")).toBe(
			"[tee][e]\n[cmd]\n  2 pipe >(tee e) <none>\n",
		);
		expect(redirs("done < <(ls)", true)).toBe(
			"[ls]\n[]\n  0 pipe <(ls) <none>\n",
		);
		expect(redirs("echo hi 2><(tee e) rm")).toBe(
			"[tee][e]\n[echo][hi][rm]\n  2 pipe <(tee e) <none>\n",
		);
	});

	it("keeps a here-string onto a process substitution a here-string, as bash feeds it the substitution's path as text (#6509)", () => {
		expect(redirs("cat <<< <(ls)")).toBe(
			"[ls]\n[cat]\n  0 here-string <(ls) <none>\n",
		);
	});

	it("reads a spaced nested subshell as commands, and a command substitution inside arithmetic as one", () => {
		expect(redirs("( (echo hi > out) )")).toBe(
			"[echo][hi]\n  1 truncate out /start/out\n",
		);
		expect(redirs("echo $(( $(wc -l < f) > 5 ))", true)).toBe(
			`[wc][-l]\n  0 read f /start/f\n[echo][${QUOTED}0\x01]\n`,
		);
	});

	it("hands a command of redirections alone only to a walk asking for it", () => {
		expect(redirs("> o; exec 3> log")).toBe("");
		expect(redirs("> o; exec 3> log", true)).toBe(
			"[]\n  1 truncate o /start/o\n[]\n  3 truncate log /start/log\n",
		);
	});

	it("reads #1007's --queue behind a 2>&1 as the same command's word", () => {
		expect(redirs("npm run test 2>&1 -- --queue | tail -5")).toBe(
			"[npm][run][test][--][--queue]\n  2 copy 1 <none>\n[tail][-5]\n",
		);
	});
});

describe("Command.writeTargets — every write spelling the guard tier reads (#1827)", () => {
	const answer = (
		print: (
			rows: ReturnType<Command["writeTargets"]>,
			spans: string[],
		) => string,
		command: string,
	) => {
		const parsed = parseCommand(command, [], {});
		return walkMap(command, (c) => print(c.writeTargets(), parsed.spans), {
			bareRedirects: true,
		}).join("");
	};

	const targets = (command: string) =>
		answer(
			(rows, spans) =>
				rows
					.map(
						(r) =>
							`${r.mode} ${literal(r.target, spans).text} ${r.path || "<none>"}\n`,
					)
					.join(""),
			command,
		);

	it.each([
		["echo x > o", "write o /start/o\n"],
		["tee -a o p", "write o /start/o\nwrite p /start/p\n"],
		["cp a b", "write b /start/b\n"],
		["mv a b", "move-source a /start/a\nwrite b /start/b\n"],
		["mv -S .bak a b", "move-source a /start/a\nwrite b /start/b\n"],
		["cp a b /d", "write /d/a /d/a\nwrite /d/b /d/b\n"],
		["cp a ./", "write ./a /start/a\n"],
		["cp $UNSET_FOR_TEST/a.md /d/", "write /d/a.md /d/a.md\n"],
		["cp a b /d/", "write /d/a /d/a\nwrite /d/b /d/b\n"],
		["cp -t /d a", "write /d/a /d/a\n"],
		["sed -i -e s/a/b/ f", "write f /start/f\n"],
		["sed -e s/a/b/ f", ""],
		["perl -Ilib -pe 1 f", ""],
		["truncate -s 0 f", "write f /start/f\n"],
		["git restore f", "write f /start/f\n"],
		["git restore --staged f", ""],
		["git checkout -- f", "write f /start/f\n"],
		["git checkout f", ""],
		["rm -f -- -x", "delete -x /start/-x\n"],
		["git mv a b", "delete a /start/a\ndelete b /start/b\n"],
	])("reads %s as its write and delete targets", (command, expected) => {
		expect(targets(command)).toBe(expected);
	});

	it.each([
		["tee $'a\\nb'", "/start/a\nb"],
		["tee 'a\nb'", "/start/a\nb"],
		["cd 'd\ne' && tee f", "/start/d\ne/f"],
	])(
		"keeps %s's target whole across its newline, as tee -a o p keeps each of its own (#5964)",
		(command, path) => {
			const rows = walkMap(command, (c) => c.writeTargets()).flat();
			expect(rows.map((r) => r.path)).toEqual([path]);
		},
	);

	it.each([
		["perl $'-pi' -e 1 f", "write f /start/f\n"],
		["sed $'-i' s/a/b/ f", "write f /start/f\n"],
		["sed '-i' s/a/b/ f", "write f /start/f\n"],
		["tee $'x'", "write x /start/x\n"],
		['tee $"x"', "write x /start/x\n"],
		["tee $'\\x41\\047b'", "write A'b /start/A'b\n"],
		["tee $$'x'", "write $$x <none>\n"],
		["rm '--' '-x'", "delete -x /start/-x\n"],
		["git 'restore' f", "write f /start/f\n"],
		["tee -- '-x'", "write -x /start/-x\n"],
		["tee -- -x", "write -x /start/-x\n"],
		["cp '--target-directory=d' f", "write d/f /start/d/f\n"],
		["cp $'--target-directory=d' f", "write d/f /start/d/f\n"],
		["d=/etc; cp '--target-directory=$d' f", "write $d/f <none>\n"],
		["d=/etc; cp $'--target-directory=\\x24d' f", "write $d/f <none>\n"],
		["HOME=/h; cp '--target-directory=~' f", "write ~/f <none>\n"],
	])(
		"reads the quoted words of %s as the shell hands them over (#5951)",
		(command, expected) => {
			expect(targets(command)).toBe(expected);
		},
	);

	it.each([
		["sed -i 's|a|c|' sub/f.js", "write sub/f.js /start/sub/f.js\n"],
		["sed -i.bak s/a/b/ f", "write f /start/f\n"],
		["sed -ie s/a/b/ f", "write f /start/f\n"],
		["sed --in-place s/a/b/ f g", "write f /start/f\nwrite g /start/g\n"],
		["sed --in-pl s/a/b/ f", "write f /start/f\n"],
		["sed s/a/b/ -i f", "write f /start/f\n"],
		["sed -i -e s/a/b/ -e s/c/d/ f", "write f /start/f\n"],
		["sed -n -i -es/a/b/ f", "write f /start/f\n"],
		["sed -i -f prog.sed f", "write f /start/f\n"],
		["sed -i --expression=s/a/b/ f", "write f /start/f\n"],
		["sed -i --expression s/a/b/ f", "write f /start/f\n"],
		["sed -i --expr=s/a/b/ f", "write f /start/f\n"],
		["sed -i --fil=p.sed f", "write f /start/f\n"],
		["sed -i --posix -s s/a/b/ f", "write f /start/f\n"],
		[
			"sed -i --unknown-opt s/a/b/ f",
			"write s/a/b/ /start/s/a/b\nwrite f /start/f\n",
		],
		["sed -i -l 80 s/a/b/ f", "write f /start/f\n"],
		["sed -i -- s/a/b/ -f", "write -f /start/-f\n"],
		["perl -i -pe 's|a|c|' f", "write f /start/f\n"],
		["perl -pi -e s/a/b/ f", "write f /start/f\n"],
		["perl -pie s.pl f", "write f /start/f\n"],
		["perl -i.bak -n s.pl f", "write f /start/f\n"],
		["perl -i -Ilib -pe 1 f", "write f /start/f\n"],
		["perl -i -I lib -pe 1 f", "write f /start/f\n"],
		["perl -pi -F, -e1 f", "write f /start/f\n"],
		["perl -pi -Mstrict -e1 f", "write f /start/f\n"],
		["perl -i -0pe s/a/b/ -e s/c/d/ f", "write f /start/f\n"],
		["perl -0777pi -e1 f", "write f /start/f\n"],
		["perl -0x1Fpi -e1 f", "write f /start/f\n"],
		["perl -lpi -e1 f", "write f /start/f\n"],
		["perl -d:Trace -pi -e 1 f", "write f /start/f\n"],
		["perl -dt=Trace -i -pe 1 f", "write f /start/f\n"],
		["perl -dpi -e 1 f", "write f /start/f\n"],
		["perl -i -pe 1 f -n", "write f /start/f\nwrite -n /start/-n\n"],
	])(
		"reads %s as writing only its file operands, never its program (#5942)",
		(command, expected) => {
			expect(targets(command)).toBe(expected);
		},
	);

	it.each([
		"perl -CSDpi -e1 f",
		"perl -C7pi -e1 f",
		"perl -Ci -pe 1 f",
		"perl -Dpi -e1 f",
	])(
		"reads %s as no write: -C or -D takes the rest of its bundle, -i included (#5944)",
		(command) => {
			expect(targets(command)).toBe("");
		},
	);

	it.each(["perl -CSD -i -pe 1 f", "perl -C7 -pi -e1 f", "perl -D -i -pe 1 f"])(
		"reads %s as writing f once -i stands outside the -C or -D bundle (#5944)",
		(command) => {
			expect(targets(command)).toBe("write f /start/f\n");
		},
	);

	it.each([
		"perl -pi -e 1 f",
		"perl '-pi' -e 1 f",
		'perl "-pi" -e 1 f',
		"sed -i s/a/b/ f",
		"sed '-i' s/a/b/ f",
	])(
		"reads %s as writing f: a switch word is judged on its text, quoted or not (#5948)",
		(command) => {
			expect(targets(command)).toBe("write f /start/f\n");
		},
	);

	it.each([
		"perl '-CSD -i' -pe 1 f",
		"perl '-D -i' -pe 1 f",
		"perl '-F, -pi' -e1 f",
		"perl '-CSD   -pi' -e1 f",
	])(
		"reads %s as writing f: perl's -C, -D or -F ends at a space (#5948)",
		(command) => {
			expect(targets(command)).toBe("write f /start/f\n");
		},
	);

	it.each(["perl '-D x -i' -pe 1 f", "perl '-D\t-i' -pe 1 f"])(
		"reads %s as no write: -D reads no later -i unless spaces then a dash precede it (#5948)",
		(command) => {
			expect(targets(command)).toBe("");
		},
	);

	it("resolves a target through the cwd and the command's own assignments, and leaves an unknown one empty", () => {
		expect(targets("cd sub && tee x")).toBe("write x /start/sub/x\n");
		expect(targets('D=/d; cp a "$D/"')).toBe("write /d/a /d/a\n");
		expect(targets('cp "$UNSET_FOR_TEST" /d/')).toBe(
			"write /d/$UNSET_FOR_TEST /d/$UNSET_FOR_TEST\n",
		);
		expect(targets("tee $UNSET_FOR_TEST/x")).toBe(
			"write $UNSET_FOR_TEST/x <none>\n",
		);
	});

	it("reads a heredoc's redirect and not its body", () => {
		expect(targets("cat > o <<'EOF'\ntee p\nEOF")).toBe("write o /start/o\n");
	});

	it.each([
		["echo x > o", "redirect"],
		["cp a b > log", "redirect\ncp"],
		["git restore -- f", "git restore"],
		["/usr/bin/git checkout -- f", "git checkout"],
	])(
		"names the route that read each row of %s (#2142)",
		(command, expected) => {
			const routes = answer(
				(rows) =>
					rows.length > 0 ? rows.map((r) => `${r.route}\n`).join("") : "\n",
				command,
			);
			expect(routes).toBe(`${expected}\n`);
		},
	);
});

describe("path resolution", () => {
	const treeOf = (c: Command): string | null | false => {
		const [head, flag, value, sub] = c.words;
		if (head !== "git") return false;
		if (flag === "-C") return sub === "checkout" && c.resolveWord(value ?? "");
		return flag === "checkout" && (c.cwd || null);
	};

	const trees = (command: string, vars: Record<string, string> = ENV) =>
		walkMap(command, treeOf, { cwd: ELSEWHERE, vars }).filter(
			(t) => t !== false,
		);

	const tree = (command: string, vars?: Record<string, string>) => {
		const all = trees(command, vars);
		expect(all).toHaveLength(1);
		return all[0];
	};

	it("resolves a cd target that was quoted but fully literal (mantahostels#183)", () => {
		expect(tree(`cd "${SHARED}" && git checkout x`)).toBe(SHARED);
	});

	it("resolves a single-quoted literal cd target", () => {
		expect(tree(`cd '${SHARED}' && git checkout x`)).toBe(SHARED);
	});

	it("expands an environment variable in a cd target", () => {
		expect(tree('cd "$CLAUDE_PROJECT_DIR" && git checkout x')).toBe(SHARED);
	});

	it("expands the braced spelling as well as the bare name", () => {
		expect(tree(`cd "${braced("CLAUDE_PROJECT_DIR")}" && git checkout x`)).toBe(
			SHARED,
		);
	});

	it("expands a variable in git -C", () => {
		expect(tree('git -C "$CLAUDE_PROJECT_DIR" checkout x')).toBe(SHARED);
	});

	it("expands a variable that is only part of the path", () => {
		expect(
			tree('cd "$WFC_ROOT/shared" && git checkout x', {
				...ENV,
				WFC_ROOT: DIR,
			}),
		).toBe(SHARED);
	});

	it("resolves a linked worktree reached through a variable", () => {
		expect(
			tree('cd "$WFC_WT" && git checkout x', { ...ENV, WFC_WT: WORKTREE }),
		).toBe(WORKTREE);
	});

	it("resolves a variable the command assigned on the same line (mantahostels#208)", () => {
		expect(tree(`WT=${WORKTREE} && git -C "$WT" checkout x`)).toBe(WORKTREE);
	});

	it("resolves through an assignment that names the shared tree", () => {
		expect(tree(`WT=${SHARED} && git -C "$WT" checkout x`)).toBe(SHARED);
	});

	it("resolves the sanctioned recipe end to end (mantahostels#301)", () => {
		expect(
			tree(
				'WT=$WFC_ROOT/fresh && git worktree add --detach "$WT" main && git -C "$WT" checkout -b side2',
				{ ...ENV, WFC_ROOT: DIR },
			),
		).toBe(`${DIR}/fresh`);
	});

	it("resolves an assignment reached through a cd rather than git -C", () => {
		expect(tree(`WT=${SHARED} && cd "$WT" && git checkout x`)).toBe(SHARED);
	});

	it("lets an assignment shadow the environment, as shell does", () => {
		expect(
			tree(`WFC_WT=${SHARED} && git -C "$WFC_WT" checkout x`, {
				...ENV,
				WFC_WT: WORKTREE,
			}),
		).toBe(SHARED);
	});

	it("reads a command's own words before its prefix assignment, as bash expands them (#5087)", () => {
		expect(tree(`WT=${SHARED} git -C "$WT" checkout x`)).toBeNull();
		expect(
			tree(`WT=${SHARED} git -C "$WT" checkout x`, { ...ENV, WT: WORKTREE }),
		).toBe(WORKTREE);
		expect(
			walkMap('D=/d git -C "$D" status', (c) => c.resolveWord("$D")),
		).toEqual([null]);
	});

	it("carries a prefix assignment to no later command (#5087)", () => {
		expect(
			trees(`WT=${SHARED} true; git -C "$WT" checkout x`, {
				...ENV,
				WT: WORKTREE,
			}),
		).toEqual([WORKTREE]);
	});

	it("sees an assignment only from the commands after it", () => {
		expect(tree(`git -C "$WT" checkout x && WT=${SHARED}`)).toBeNull();
	});

	it("refuses an assignment from command substitution (mantahostels#183)", () => {
		expect(tree('WT=$(mktemp -d) && git -C "$WT" checkout x')).toBeNull();
	});

	it("reads the last of two straight-line assignments (#6847)", () => {
		expect(tree(`WT=${WORKTREE}; WT=${SHARED}; git -C "$WT" checkout x`)).toBe(
			SHARED,
		);
	});

	it("harvests nothing at or after a string's first ||", () => {
		expect(
			tree(`[ -d ${WORKTREE} ] || WT=${SHARED}; git -C "$WT" checkout x`),
		).toBeNull();
	});

	it("kills a name reassigned after a ||, rather than keeping the first value", () => {
		expect(
			tree(`WT=${WORKTREE}; false || WT=${SHARED}; git -C "$WT" checkout x`),
		).toBeNull();
	});

	it("harvests an assignment before the first ||, which a || cannot skip (#328)", () => {
		expect(
			tree(`WT=${SHARED} && [ -d "$WT" ] || exit 1; git -C "$WT" checkout x`),
		).toBe(SHARED);
	});

	it("counts the segments a subshell and a case arm add ahead of the || (#319's shape)", () => {
		expect(
			tree(
				`WT=${SHARED} && S=m && (true) && case "$S" in *) [ -n "$S" ] || exit 1;; esac && git -C $WT checkout x`,
			),
		).toBe(SHARED);
	});

	it("ignores a || inside a quoted span when counting", () => {
		expect(
			tree(`WT=${SHARED}; echo "a || b"; X=1 || true; git -C "$WT" checkout x`),
		).toBe(SHARED);
	});

	it("does not fall back to the environment for a name it refused", () => {
		expect(
			tree('WFC_WT=$(mktemp -d) && git -C "$WFC_WT" checkout x', {
				...ENV,
				WFC_WT: WORKTREE,
			}),
		).toBeNull();
	});

	it("does not expand a variable inside single quotes", () => {
		expect(tree(`cd '$CLAUDE_PROJECT_DIR' && git checkout x`)).toBeNull();
	});

	it("refuses command substitution rather than resolving it", () => {
		expect(tree('cd "$(mktemp -d)" && git checkout x')).toBeNull();
	});

	it("resolves a brace-operator form through the set environment variable (#7042)", () => {
		const command = `cd "${braced("CLAUDE_PROJECT_DIR:-/tmp")}" && git checkout x`;
		expect(tree(command)).toBe(SHARED);
	});

	it("resolves a quoted variable whose value carries whitespace to the one word bash hands over (#6827)", () => {
		expect(
			tree('cd "$WFC_ODD" && git checkout x', {
				...ENV,
				WFC_ODD: `${DIR} spaced`,
			}),
		).toBe(`${DIR} spaced`);
	});

	it("refuses a variable whose value carries a shell metacharacter", () => {
		expect(
			tree('cd "$WFC_ODD" && git checkout x', {
				...ENV,
				WFC_ODD: `${DIR}/$(id)`,
			}),
		).toBeNull();
	});

	it("refuses a variable that is set but empty", () => {
		expect(
			tree('cd "$WFC_EMPTY" && git checkout x', { ...ENV, WFC_EMPTY: "" }),
		).toBeNull();
	});

	it("reads an empty cd path as the cwd, which is where the shell leaves it (#301)", () => {
		expect(tree('cd "" && git checkout x')).toBe(ELSEWHERE);
		expect(tree(`cd "${SHARED}" && cd "" && git checkout x`)).toBe(SHARED);
	});

	it("reads a quote nested in the other kind as literal, as shell does (#490)", () => {
		expect(tree(`cd "'${SHARED}'" && git checkout x`)).toBe(
			`${ELSEWHERE}/'${SHARED}'`,
		);
	});

	it("leaves an unterminated quote alone", () => {
		expect(shown(`git commit -m "unterminated`)).toContain('["unterminated]');
	});
});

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
			`node x.js -x ${sent} -- f`,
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
				`${opener.slice(0, -1)}${sent} -- f`,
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
			[`flock ${sent} true`],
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

describe("heredoc openers (mantahostels#201)", () => {
	const at = (command: string) => [
		...parseCommand(command, [], {}).heredocLines.keys(),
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
				[],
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
		expect(parseCommand(subject, [], {}).segments.at(-1)).toBe(" touch M");
		const twin =
			"((cat <<EOF\n echo A) ; echo B)\nbody\nEOF\n((cat <<EOF\n+1))\ngit push";
		expect(at(twin)).toEqual([2, 3]);
		expect(parseCommand(twin, [], {}).segments.at(-1)).toBe("git push");
	});

	it("reads heredocs opened inside a plain subshell in the order they open (#6479)", () => {
		expect(at("cat <<A; (cat <<B\nab\nA\nbb\nB\n)\necho EVIL")).toEqual([
			1, 2, 3, 4,
		]);
	});

	it("reads a process substitution's heredoc before the line's own, as $( does (#6479)", () => {
		const subject = "cat <<A; cat <(cat <<B\nb\nB\n)\na\nA\ngit push";
		expect(at(subject)).toEqual([1, 2, 4, 5]);
		expect(parseCommand(subject, [], {}).segments.at(-1)).toBe("git push");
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
			[],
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
				[],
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
			[],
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
			[],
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

	it("places the opener's own segment past the lifted body", () => {
		const parsed = parseCommand("cat <<EOF\n$(git push)\nEOF", [], {});
		expect(placeSegments(parsed).map((p) => p && [p.from, p.to])).toEqual([
			null,
			null,
			null,
			[0, 9],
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
		["an unquoted ${…", braced("x:-\n"), [`echo ${sent}`]],
		["an old-style $[…", "$[1+\n2]", [`echo ${sent}`]],
		["a $[… holding a nested [", "$[a[1\n]]", [`echo ${sent}`]],
		["a ${… holding a $(…", braced("x:-$(echo\n)"), ["echo", `echo ${sent}`]],
		[
			"a ${… holding a backtick",
			braced("x:-`echo }\n`"),
			["echo }", `echo ${sent}`],
		],
		["a ${… holding a $'…'", braced("x:-$'\\''\n"), [`echo ${sent}`]],
		[
			"a ${… holding a $'…' across the line",
			braced("x:-$'a\\'b\n'"),
			[`echo ${sent}`],
		],
		[
			"a ${… whose $'…' holds its closing brace",
			braced("x:-$'a\\'}'\n"),
			[`echo ${sent}`],
		],
		["a $[… holding a $'…'", "$[1+$'\\''\n]", [`echo ${sent}`]],
		[
			"a ${… holding an escaped $ before a '",
			braced("x:-\\$'\\'\n"),
			[`echo ${sent}`],
		],
		[
			"a $[… holding an escaped $ before a '",
			"$[1+\\$'\\'\n]",
			[`echo ${sent}`],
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
			`echo ${braced("x:-$(git push)\n")} z`,
			["git push", `echo ${braced("x:-$(git push)\n")} z`],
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

	it.each([[braced("x")], ["$[1]"]])(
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

const expectWalkPastClose = (open: string, closed: string) => {
	const last = (command: string) => walkWritten(command).at(-1);
	expect(last(open)).toMatch(/^push/);
	expect(last(open)).toBe(last(closed));
};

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

const BROKEN = `${DIR}/broken-repo`;

const treeClass: GitWalkPorts["treeClass"] = fakeTreeClassifier({
	[SHARED]: "shared",
	[WORKTREE]: "linked",
	[BROKEN]: "unknown",
});

const FAIL_OPEN =
	"could not resolve the working tree for a git checkout — branch move allowed unchecked";

interface GitWalkRun {
	out: string;
	calls: GitCall[];
	logged: string[];
	details: string[];
}

const walkGitWith = (
	command: string,
	opts: Partial<GitWalkOpts>,
	over: Partial<GitWalkPorts>,
): GitWalkRun => {
	const run: GitWalkRun = { out: "", calls: [], logged: [], details: [] };
	walkGit(
		parseCommand(command, [], {}),
		(call) => {
			run.calls.push(call);
			run.out += `${bracket([call.segment, call.sub, call.tree, ...call.args])}\n`;
		},
		{
			...buildBase({ fallbackCwd: SHARED, vars: ENV }),
			judged: null,
			treeClass,
			log: (what, detail) => {
				run.logged.push(what);
				run.details.push(detail ?? "");
			},
			...over,
		},
		{
			subs: ["checkout", "switch"],
			noun: "branch move",
			scope: "shared",
			...opts,
		},
	);
	return run;
};

const walkGitRun = (
	command: string,
	opts: Partial<GitWalkOpts> = {},
	cwd = SHARED,
	vars: Record<string, string> = ENV,
) => walkGitWith(command, opts, { fallbackCwd: cwd, vars });

const repoWalk = (command: string, cwd?: string) =>
	walkGitRun(command, { scope: "repo" }, cwd);

describe('walkGit, scope "repo" — the same walk, widened past the shared tree (mantahostels#1213)', () => {
	it("calls back in a linked worktree, which the shared walk filters out", () => {
		expect(walkGitRun("git checkout x", {}, WORKTREE).out).toBe("");
		expect(repoWalk("git checkout x", WORKTREE).out).toBe(
			`[git checkout x][checkout][${WORKTREE}][x]\n`,
		);
	});

	it("still calls back in the shared tree", () => {
		expect(repoWalk("git checkout x").out).toContain(`[checkout][${SHARED}]`);
	});

	it("still filters out an unrelated repository", () => {
		expect(repoWalk("git checkout x", ELSEWHERE).out).toBe("");
	});

	it("judges a git run where it stood before a cd a function shadows (#6434)", () => {
		const { calls } = repoWalk(`cd() { :; }; cd ${WORKTREE}; git checkout x`);
		expect(calls.map((call) => call.tree)).toEqual([SHARED]);
		expect(repoWalk(`cd ${WORKTREE}; git checkout x`).out).toContain(
			`[checkout][${WORKTREE}]`,
		);
	});

	it("judges a git run where it stood before a cd an eval may define, and where the cd took it after none (#6451)", () => {
		const { calls } = repoWalk(
			`eval 'cd() { :; }'; cd ${WORKTREE}; git checkout x`,
		);
		expect(calls.map((call) => call.tree)).toEqual([SHARED]);
		expect(
			repoWalk(`cd ${WORKTREE}; eval 'echo hi'; git checkout x`).out,
		).toContain(`[checkout][${WORKTREE}]`);
	});

	const treesAndLog = (
		command: string,
		how: Parameters<typeof walkGitWith>[1],
		opts: Parameters<typeof walkGitWith>[2],
	) => {
		const run = walkGitWith(command, how, opts);
		return [run.calls.map((call) => call.tree), run.logged];
	};

	it("judges a git run after an eval that may cd as after a pushd, and where the cd took it after one that reads as none (#6714)", () => {
		const judged = (command: string) =>
			treesAndLog(
				command,
				{ scope: "repo" },
				{ fallbackCwd: SHARED, isDir: () => true },
			);
		const asPushd = judged(`cd ${WORKTREE}; pushd /tmp; git checkout x`);
		expect(judged(`cd ${WORKTREE}; eval cd /tmp; git checkout x`)).toEqual(
			asPushd,
		);
		expect(judged(`cd ${WORKTREE}; eval 'cd /tmp'; git checkout x`)).toEqual(
			asPushd,
		);
		expect(judged(`cd ${WORKTREE}; eval '(cd /tmp)'; git checkout x`)).toEqual(
			judged(`cd ${WORKTREE}; git checkout x`),
		);
	});

	it("checks the tree a sure cd leaves in PWD, where eval, source and trap leave it unknown (#6952)", () => {
		expect(
			treesAndLog(
				`cd ${SHARED}; git -C "$PWD" checkout x`,
				{ scope: "shared" },
				{
					vars: { ...ENV, PWD: WORKTREE, OLDPWD: WORKTREE },
					isDir: () => true,
				},
			),
		).toEqual([[SHARED], []]);
	});

	it.each([`eval 'cd ${SHARED}'`, "source ./s", `trap 'cd ${SHARED}' DEBUG`])(
		"reads no stale PWD or OLDPWD after %s (#6714, #6816)",
		(runs) => {
			for (const name of ["PWD", "OLDPWD"])
				expect(
					treesAndLog(
						`${runs}; git -C "$${name}" checkout x`,
						{ scope: "shared" },
						{ vars: { ...ENV, PWD: WORKTREE, OLDPWD: WORKTREE } },
					),
					name,
				).toEqual([
					[],
					[
						"could not resolve the working tree for a git checkout — branch move allowed unchecked",
					],
				]);
		},
	);

	it("records the same fail-open when the tree cannot be resolved", () => {
		const r = repoWalk('cd "$SOMEWHERE" && git checkout x');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});
});

describe("walkGit reads the repository and the subcommand git will use (#3997)", () => {
	const trees = (run: GitWalkRun) => run.calls.map((call) => call.tree);

	it("adds the tree a named git directory belongs to", () => {
		expect(
			trees(
				walkGitRun(`git --git-dir=${SHARED}/.git checkout x`, {}, WORKTREE),
			),
		).toEqual([SHARED]);
		expect(
			trees(walkGitRun(`GIT_DIR=${SHARED}/.git git checkout x`, {}, WORKTREE)),
		).toEqual([SHARED]);
		expect(
			trees(repoWalk(`git --git-dir=${WORKTREE}/.git checkout x`)),
		).toEqual([WORKTREE, SHARED]);
	});

	it("still judges the tree it stands in, whose files the command writes", () => {
		expect(
			trees(walkGitRun("git --git-dir=/elsewhere/.git checkout x")),
		).toEqual([SHARED]);
	});

	it("reads a named directory once where it is the tree the command stands in", () => {
		expect(
			trees(walkGitRun(`git --git-dir=${SHARED}/.git checkout x`)),
		).toEqual([SHARED]);
	});

	it("records an unreadable git directory, or hands it over as unresolved, beside the tree it stands in", () => {
		const recorded = walkGitRun('GIT_DIR="$X" git checkout x');
		expect(recorded.logged[0]).toContain("could not resolve the working tree");
		expect(trees(recorded)).toEqual([SHARED]);
		expect(
			trees(walkGitRun('GIT_DIR="$X" git checkout x', { strict: true })),
		).toEqual(["", SHARED]);
	});

	it("hands over an alias as the subcommand it names, its own words first", () => {
		const [call] = walkGitRun("git -c 'alias.co=checkout -q' co x").calls;
		expect([call?.sub, ...(call?.args ?? [])]).toEqual(["checkout", "-q", "x"]);
	});

	it("reads a prefix git variable's value under the prefixes before it, its words under none (#5087)", () => {
		expect(
			trees(
				walkGitRun(`R=${SHARED} GIT_DIR=$R/.git git checkout x`, {}, WORKTREE),
			),
		).toEqual([SHARED]);
		expect(
			trees(
				walkGitRun(
					`GIT_DIR=$R/.git R=${SHARED} git checkout x`,
					{ strict: true },
					WORKTREE,
				),
			),
		).toEqual([""]);
	});

	it("reads a wrapper's directory before the command's prefix assignment (#5087)", () => {
		const run = (vars: Record<string, string>) =>
			walkGitRun(
				`D=${WORKTREE} env -C "$D" git checkout x`,
				{ unwrap: true },
				ELSEWHERE,
				vars,
			);
		expect(trees(run({ ...ENV, D: SHARED }))).toEqual([SHARED]);
		const unset = run(ENV);
		expect(trees(unset)).toEqual([]);
		expect(unset.logged).toEqual([FAIL_OPEN]);
	});

	it("reads git's own options through a wrapper the walk unwraps", () => {
		expect(
			walkGitRun(
				`env GIT_DIR=${SHARED}/.git git checkout x`,
				{ unwrap: true },
				WORKTREE,
			).calls[0]?.tree,
		).toBe(SHARED);
	});
});

describe("walkGit reads an alias wherever git defines one (#4009)", () => {
	const fileAliases =
		"alias.st\nstatus -s\0alias.x.y\nlog\0alias.bare\0alias.u\n!x\0";
	const unread = "unread alias";

	const subs = (
		command: string,
		file: string | null | ((dir: string) => string) = fileAliases,
		opts: Partial<GitWalkOpts> = {},
	) =>
		walkGitWith(
			command,
			{ subs: ["checkout", "status", unread], noun: "x", ...opts },
			{
				readFileAliases: (dir) =>
					file === null
						? null
						: parseFileAliases(typeof file === "string" ? file : file(dir)),
			},
		).calls.map((c) => [c.sub, ...c.args].join(" "));

	it("reads an alias the config files define (#4009)", () => {
		expect(subs("git st")).toEqual(["status -s"]);
		expect(subs("git st", "")).toEqual([]);
	});

	it("reads the files' subsection form, a name with no value and a shell alias as unread (#4009)", () => {
		expect(subs("git x")).toEqual([unread]);
		expect(subs("git bare")).toEqual([unread]);
		expect(subs("git u")).toEqual([unread]);
		expect(subs("git -c 'alias.k=!x' k", "")).toEqual([unread]);
	});

	it("leaves the files' aliases read under a key that is neither an alias nor an include (#4009)", () => {
		expect(subs("git -c core.pager=less st")).toEqual(["status -s"]);
		expect(subs("git -c color.st=checkout st")).toEqual(["status -s"]);
		expect(subs('git -c "core.$X" st')).toEqual(["status -s"]);
	});

	it("reads every name as unread under an include or a key it cannot read (#4009)", () => {
		expect(subs("git -c include.path=/x st")).toEqual([unread]);
		expect(subs('git -c "alias.$N=checkout" st')).toEqual([unread]);
	});

	it("reads a dotted alias name as one that could define any word (#4009)", () => {
		expect(subs("git -c alias.k.y=checkout k", "")).toEqual([unread]);
	});

	it("reads a dotted name in the files as unread whole, an empty head included (#4277)", () => {
		expect(subs("git x.y")).toEqual([unread]);
		expect(subs("git .x", "alias..x\nstatus\0")).toEqual([unread]);
		expect(subs("git st", "alias..x\nstatus\0alias.st\nstatus -s\0")).toEqual([
			"status -s",
		]);
		expect(subs("git -c alias..x=status .x", "")).toEqual([unread]);
		expect(
			subs(
				"GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias..x GIT_CONFIG_VALUE_0=status git .x",
				"",
			),
		).toEqual([unread]);
	});

	it("reads a GIT_CONFIG_KEY_<n> pair below the count, and nothing from another variable (#4009)", () => {
		expect(
			subs(
				"GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st GIT_CONFIG_VALUE_0=checkout git st",
			),
		).toEqual(["checkout"]);
		expect(subs("GIT_CONFIG_COUNT=alias.st git st")).toEqual(["status -s"]);
	});

	it("reads the config files of the tree a -C names (#4009)", () => {
		const own = (dir: string) => (dir === WORKTREE ? fileAliases : "");
		expect(subs(`git -C ${WORKTREE} st`, own, { scope: "repo" })).toEqual([
			"status -s",
		]);
	});

	it("reads every name as unread once a variable naming a config file may have moved (#4009)", () => {
		expect(subs("HOME=/tmp/h; git st")).toEqual([unread]);
		expect(subs('git config --global "$K" v; git st')).toEqual([unread]);
		expect(subs("echo $HOME; git st")).toEqual(["status -s"]);
	});

	it("reads the value a git option takes as no config key (#4009)", () => {
		expect(subs('git --namespace "$NS" st')).toEqual(["status -s"]);
	});

	it("reads the files' aliases where a cd stays put or an absolute -C overrides it (#4009)", () => {
		expect(subs('cd ""; git st')).toEqual(["status -s"]);
		expect(subs(`cd ${WORKTREE}; git -C ${SHARED} st`)).toEqual(["status -s"]);
	});
});

describe('walkGit, scope "shared"', () => {
	it("hands the callback the segment, subcommand, tree and arguments", () => {
		expect(walkGitRun("git checkout -b feature").out).toBe(
			`[git checkout -b feature][checkout][${SHARED}][-b][feature]\n`,
		);
	});

	it("reads git through a path to its binary, as basename does", () => {
		expect(walkGitRun("/usr/bin/git checkout x").out).toBe(
			`[/usr/bin/git checkout x][checkout][${SHARED}][x]\n`,
		);
	});

	it("calls back only for the subcommands the guard asked for", () => {
		const r = walkGitRun("git status && git checkout x && git commit -m y");
		expect(r.calls).toHaveLength(1);
		expect(r.out).toContain("[checkout]");
	});

	it("resolves the tree through a cd, and never calls back for the cd", () => {
		const r = walkGitRun(`cd ${WORKTREE} && git checkout x`, {}, ELSEWHERE);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("judges against the outer tree once a subshell's cd has ended (mantahostels#3453)", () => {
		expect(
			walkGitRun(`(cd ${WORKTREE} && true); git checkout x`).out,
		).toContain(`[checkout][${SHARED}]`);
		expect(
			walkGitRun("case x in x) true;; esac; git checkout x").out,
		).toContain(`[checkout][${SHARED}]`);
	});

	it("expands a leading ~ in git -C (mantahostels#3453)", () => {
		const r = walkGitRun("git -C ~/shared checkout x", {}, ELSEWHERE, {
			HOME: DIR,
		});
		expect(r.out).toContain(`[checkout][${DIR}/shared]`);
	});

	it("judges against the tree git -C names", () => {
		const r = walkGitRun(`git -C ${SHARED} checkout x`, {}, ELSEWHERE);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("filters out a linked worktree of the same repo", () => {
		expect(walkGitRun("git checkout x", {}, WORKTREE).out).toBe("");
	});

	it("filters out an unrelated repository", () => {
		expect(walkGitRun("git checkout x", {}, ELSEWHERE).out).toBe("");
	});

	it("records a fail-open when the tree cannot be resolved", () => {
		const r = walkGitRun('cd "$SOMEWHERE" && git checkout x');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("records nothing for a tree judged as no repo of this one (mantahostels#253, mantahostels#208)", () => {
		const r = walkGitRun(`cd ${DIR}/not-a-repo && git checkout x`);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("still records a tree git could not answer for (mantahostels#253)", () => {
		const r = walkGitRun(`cd ${BROKEN} && git checkout x`);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([
			`git could not answer for ${BROKEN} — a git checkout there was allowed unchecked`,
		]);
	});

	it("records nothing for a subcommand the guard never asked about", () => {
		const r = walkGitRun('cd "$SOMEWHERE" && git status');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("agrees with walkCommands over one parse", () => {
		const parsed = parseCommand(
			"git checkout x && gh issue list && ls",
			[],
			{},
		);
		const calls: string[] = [];
		walkGit(
			parsed,
			(c) => calls.push(bracket([c.sub, c.tree])),
			{ ...buildBase(), judged: null, treeClass, log: noop },
			{ subs: ["checkout"], noun: "branch move", scope: "shared" },
		);
		walkCommands(parsed, (c) => calls.push(bracket(c.words)), buildPorts());
		expect(calls).toEqual([
			`[checkout][${SHARED}]`,
			"[git][checkout][x]",
			"[gh][issue][list]",
			"[ls]",
		]);
	});

	it("seeds from the hook's own directory, not the payload's cwd", () => {
		const r = walkGitRun("git checkout x");
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("reads the subcommand as git does, however it is quoted (#4009)", () => {
		expect(walkGitRun('git "checkout" x').out).toContain("[checkout]");
		expect(walkGitRun('git ch"eck"out x').out).toContain("[checkout]");
		expect(walkGitRun('git "$S" x').calls).toEqual([]);
	});

	it("records what joins each segment, a blank line handing its operator on (#4009)", () => {
		expect(parseCommand("a && b || c; d | e & f\ng", [], {}).joins).toEqual([
			"",
			"a",
			"o",
			"s",
			"p",
			"b",
			"",
		]);
		expect(parseCommand("a &&\n b", [], {}).joins).toEqual(["", "a", "a"]);
		const { segments, joins } = parseCommand("(a) && (b)", [], {});
		expect(joins).toHaveLength(segments.length);
	});

	it("hands a carried operator across a blank line, and none where nothing is carried (#5099)", () => {
		expect(parseCommand("a &&\n\n b", [], {}).joins).toEqual([
			"",
			"a",
			"a",
			"a",
		]);
		expect(parseCommand("a\n\n b", [], {}).joins).toEqual(["", "", ""]);
	});

	it('codes the rest of a line a `)` closed as ")" (#5093)', () => {
		expect(parseCommand("(a) >o && b", [], {}).joins.slice(-2)).toEqual([
			")",
			"a",
		]);
		expect(parseCommand("(a)\nb", [], {}).joins.slice(-2)).toEqual([")", ""]);
	});

	it("hands the arguments over raw, still masked", () => {
		const [call] = walkGitRun('git checkout -m "a b"').calls;
		expect(call?.args[1]).toContain(QUOTED);
	});

	it("hands the git walk its arguments without redirections (#764)", () => {
		expect(
			walkGitRun("git push origin main 2>&1 >| log", {
				subs: ["push"],
				noun: "push",
			}).out,
		).toBe(
			`[git push origin main 2>&1 >| log][push][${SHARED}][origin][main]\n`,
		);
	});

	it("judges a git command behind a wrapper only under unwrap (#1731)", () => {
		expect(walkGitRun("env X=1 git checkout x").calls).toEqual([]);
		expect(
			walkGitRun("timeout 60 git checkout x", { unwrap: true }).out,
		).toContain(`[checkout][${SHARED}]`);
		expect(
			walkGitRun(`env -C ${ELSEWHERE} git checkout x`, { unwrap: true }).out,
		).toBe("");
		expect(
			walkGitRun(`env -C ${SHARED} git checkout x`, { unwrap: true }, DIR).out,
		).toContain(`[checkout][${SHARED}]`);
	});

	it("judges a git command a -c string runs after its first (#4699)", () => {
		expect(
			walkGitRun(`env -S 'flock /l -c "true\\ngit checkout x"'`, {
				unwrap: true,
			}).out,
		).toContain(`[checkout][${SHARED}]`);
		expect(
			walkGitRun(`env -S 'flock /l -c "true\\ngit status"'`, {
				unwrap: true,
			}).out,
		).toBe("");
	});

	it.each([
		'flock /l -c "true\ngit checkout x"',
		'flock /l -c "true; git checkout x"',
		'watch -n 5 "true\ngit checkout x"',
	])(
		"judges a git command a script runs without unwrap, %s, but no wrapper outside one (#4978)",
		(command) => {
			expect(walkGitRun(command).out).toContain(`[checkout][${SHARED}]`);
			expect(walkGitRun(`timeout 5 ${command}`).out).toContain("[checkout]");
		},
	);

	it("still strips no wrapper outside a script without unwrap (#4978)", () => {
		expect(walkGitRun("timeout 5 git checkout x").calls).toEqual([]);
	});

	describe("judges a -c string's git command as the same command bare (#4863)", () => {
		const Nope = `${DIR}/nope`;
		const judged = (command: string, cwd: string, isDir: boolean) => {
			const run = walkGitWith(
				command,
				{ unwrap: true },
				{ fallbackCwd: cwd, isDir: (p) => isDir && p !== Nope },
			);
			return { trees: run.calls.map((c) => c.tree), logged: run.logged };
		};
		it.each([
			[`cd ${SHARED}; git checkout x`, WORKTREE],
			[`cd ${WORKTREE}; git checkout x`, SHARED],
			[`(cd ${WORKTREE}); git checkout x`, SHARED],
			[`cd ${Nope}; git checkout x`, SHARED],
			[`cd ${WORKTREE} || true; git checkout x`, SHARED],
			[`false && cd ${WORKTREE}; git checkout x`, SHARED],
			[
				`if test -d ${WORKTREE}; then cd ${WORKTREE}; fi; git checkout x`,
				SHARED,
			],
			[`cd ${WORKTREE} && true & git checkout x`, SHARED],
			[`cd ${WORKTREE} && git checkout x`, SHARED],
			[`export GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
			[`GIT_DIR=${SHARED}/.git git checkout x`, WORKTREE],
			[`GIT_DIR=${SHARED}/.git; export GIT_DIR; git checkout x`, WORKTREE],
			[`GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
			[`set -a; GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
		])("%s, from %s", (bare, cwd) => {
			for (const isDir of [true, false]) {
				const wrapped = judged(`flock /l -c "${bare}"`, cwd, isDir);
				expect(wrapped).toEqual(judged(bare, cwd, isDir));
			}
		});

		it("judges the shared tree a cd inside the string reaches from a worktree", () => {
			expect(
				judged(`flock /l -c "cd ${SHARED}; git checkout x"`, WORKTREE, true)
					.trees,
			).toEqual([SHARED]);
		});

		it.each([
			[`cd ${WORKTREE} && (true; git checkout x)`, []],
			[`cd ${WORKTREE} && (true) && git checkout x`, []],
			[`cd ${WORKTREE} && (true); git checkout x`, [SHARED]],
			[`cd ${WORKTREE} && { true; } && git checkout x`, []],
			[`cd ${WORKTREE} && { true; }; git checkout x`, [SHARED]],
			[`cd ${WORKTREE} && { { true; } }; git checkout x`, [SHARED]],
			[`cd ${WORKTREE} && if true; then true; fi && git checkout x`, []],
			[`cd ${WORKTREE} && for i in 1; do true; done; git checkout x`, [SHARED]],
			[
				`cd ${WORKTREE} && echo $(a) for x; git checkout x; echo $(b) done`,
				[SHARED],
			],
		])(
			"doubts the tree a chain left only once it ends outside a subshell, group or compound command, %s (#5093, #5095, #5109)",
			(bare, trees) => {
				for (const command of [bare, `flock /l -c "${bare}"`])
					expect(judged(command, SHARED, false).trees).toEqual(trees);
			},
		);

		it("judges the tree two failed cds in the string leave it in (#5013)", () => {
			const command = `flock /l -c "cd ${WORKTREE} || true; cd ${ELSEWHERE} || true; git checkout x"`;
			expect(judged(command, SHARED, false).trees).toEqual([SHARED]);
			expect(judged(command, SHARED, true).trees).toEqual([]);
		});

		it("moves a doubted cwd by a wrapper's word reading a variable the command set (#5013)", () => {
			const command = `D=shared; cd ${ELSEWHERE} || true; env -C "$D" git checkout x`;
			expect(judged(command, DIR, false).trees).toEqual([SHARED]);
		});

		it("moves a doubted cwd by a relative -C after a cd that will not resolve (#5013)", () => {
			const command = `flock /l -c 'cd $NOPE || true; git -C shared checkout x'`;
			expect(judged(command, DIR, true).trees).toContain(SHARED);
		});

		it("leaves a doubted cwd unknown past a -C that will not resolve (#5013)", () => {
			const command = `flock /l -c 'cd ${WORKTREE} || true; git -C $Q checkout x'`;
			expect(judged(command, SHARED, false).trees).not.toContain(SHARED);
		});
	});

	describe("reads a run's chdirs as the shell that makes them does (#4981)", () => {
		const trees = (
			command: string,
			cwd: string,
			vars: Record<string, string>,
			over: Partial<GitWalkPorts> = {},
		) => {
			const run = walkGitWith(
				command,
				{ unwrap: true },
				{ fallbackCwd: cwd, vars, isDir: () => true, ...over },
			);
			return { trees: run.calls.map((c) => c.tree), logged: run.logged };
		};
		const lost = { trees: [], logged: [FAIL_OPEN] };

		it("takes a wrapper's quoted directory as written, expanding nothing", () => {
			const X = { ...ENV, X: SHARED, HOME: SHARED };
			const asked = (command: string) =>
				trees(command, DIR, X, { treeClass: () => "shared" });
			expect(asked(`env -C '$X' git checkout x`)).toEqual(lost);
			expect(asked(`env -C '~' git checkout x`).trees).toEqual([`${DIR}/~`]);
			expect(asked("env -C $X git checkout x").trees).toEqual([SHARED]);
		});

		it("reads a -c string's cd at what the script set", () => {
			const X = { ...ENV, X: ELSEWHERE };
			expect(
				trees(`flock /l -c 'X=${SHARED}; cd $X; git checkout x'`, DIR, X).trees,
			).toEqual([SHARED]);
			expect(
				trees(
					`flock /l -c 'X=${SHARED}; export X; echo $X ${braced("X")}; cd "$X"; git checkout x'`,
					DIR,
					X,
				).trees,
			).toEqual([SHARED]);
			expect(
				trees(
					`flock /l -c 'X=${DIR}; Y=$X/shared; cd $Y; git checkout x'`,
					WORKTREE,
					X,
				),
			).toEqual(lost);
		});

		it("reads a name the script did not set at the exported environment", () => {
			expect(
				trees(`flock /l -c 'cd $X; git checkout x'`, DIR, {
					...ENV,
					X: SHARED,
				}).trees,
			).toEqual([SHARED]);
		});

		it("reads a name the outer command exported at its value (#5120)", () => {
			const X = { ...ENV, X: ELSEWHERE };
			expect(
				trees(`export X=${SHARED}; flock /l -c 'cd $X; git checkout x'`, DIR, X)
					.trees,
			).toEqual([SHARED]);
		});

		it("loses the tree at a name its shell may hold otherwise", () => {
			const X = { ...ENV, X: ELSEWHERE, _: ELSEWHERE };
			for (const command of [
				`X=${SHARED}; flock /l -c 'cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; read X; cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; unset X; cd $X; git checkout x'`,
				`flock /l -c 'true || X=${ELSEWHERE}; cd $X; git checkout x'`,
				`flock /l -c 'cd $PWD; git checkout x'`,
				`flock /l -c 'cd $OLDPWD; git checkout x'`,
				`flock /l -c 'mkdir -p /a; cd $_; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; X+=/a; cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; export X+=/a; cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; ((X=1)); cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; : $((X=1)); cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; (X=/a); cd $X; git checkout x'`,
				`env -i flock /l -c 'cd $X; git checkout x'`,
				`env -u X flock /l -c 'cd $X; git checkout x'`,
				`sudo flock /l -c 'cd $X; git checkout x'`,
				`sudo flock /l -c 'true; cd $X; git checkout x'`,
			])
				expect(trees(command, WORKTREE, X), command).toEqual(lost);
		});

		it("keeps the names an env -u leaves, dropping only the one it names (#6995)", () => {
			const X = { ...ENV, X: ELSEWHERE };
			const unset = trees(
				`env -u Y flock /l -c 'cd $X; git checkout x'`,
				WORKTREE,
				X,
			);
			expect(unset).not.toEqual(lost);
			expect(unset).toEqual(
				trees(`flock /l -c 'cd $X; git checkout x'`, WORKTREE, X),
			);
		});
	});

	it('reads a git -C relative to the tree before it, and a -C "" as no move', () => {
		expect(walkGitRun("git -C wt checkout x", {}, DIR).out).toBe("");
		expect(walkGitRun("git -C shared checkout x", {}, DIR).out).toContain(
			`[checkout][${SHARED}]`,
		);
		expect(walkGitRun(`git -C "" checkout x`).out).toContain(
			`[checkout][${SHARED}]`,
		);
	});
});

describe("path resolution through the git walk", () => {
	const judged = (command: string, vars: Record<string, string> = ENV) =>
		walkGitRun(command, { subs: ["checkout"] }, ELSEWHERE, vars);

	const unresolved = (command: string, vars?: Record<string, string>) => {
		const r = judged(command, vars);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	};

	it.each([
		[
			"a cd target that was quoted but fully literal",
			`cd "${SHARED}" && git checkout x`,
		],
		["a single-quoted literal cd target", `cd '${SHARED}' && git checkout x`],
		[
			"an environment variable in a cd target",
			'cd "$CLAUDE_PROJECT_DIR" && git checkout x',
		],
		[
			"the braced spelling",
			`cd "${braced("CLAUDE_PROJECT_DIR")}" && git checkout x`,
		],
		[
			"a brace-operator form on the set variable (#7042)",
			`cd "${braced("CLAUDE_PROJECT_DIR:-/tmp")}" && git checkout x`,
		],
		["a variable in git -C", 'git -C "$CLAUDE_PROJECT_DIR" checkout x'],
		[
			"an assignment naming the shared tree (mantahostels#208)",
			`WT=${SHARED} && git -C "$WT" checkout x`,
		],
		[
			"an assignment reached through a cd",
			`WT=${SHARED} && cd "$WT" && git checkout x`,
		],
		[
			"an assignment before the first || (#328)",
			`WT=${SHARED} && [ -d "$WT" ] || exit 1; git -C "$WT" checkout x`,
		],
		[
			"a subshell and a case arm ahead of the || (#319's shape)",
			`WT=${SHARED} && S=m && (true) && case "$S" in *) [ -n "$S" ] || exit 1;; esac && git -C $WT checkout x`,
		],
		[
			"a || inside a quoted span",
			`WT=${SHARED}; echo "a || b"; X=1 || true; git -C "$WT" checkout x`,
		],
	])("resolves %s, recording nothing", (_, command) => {
		const r = judged(command);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
		expect(r.logged).toEqual([]);
	});

	it("expands a variable that is only part of the path", () => {
		const r = judged('cd "$WFC_ROOT/shared" && git checkout x', {
			WFC_ROOT: DIR,
		});
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("reads the last of two straight-line assignments (#6847)", () => {
		const r = judged(`WT=${WORKTREE}; WT=${SHARED}; git -C "$WT" checkout x`);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("lets an assignment shadow the environment, as shell does", () => {
		const r = judged(`WFC_WT=${SHARED} && git -C "$WFC_WT" checkout x`, {
			WFC_WT: WORKTREE,
		});
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it.each([
		[
			"a linked worktree reached through a variable",
			'cd "$WFC_WT" && git checkout x',
			{ WFC_WT: WORKTREE },
		],
		[
			"a variable the command assigned on the same line",
			`WT=${WORKTREE} && git -C "$WT" checkout x`,
			ENV,
		],
		[
			"the sanctioned recipe end to end (mantahostels#301)",
			'WT=$WFC_ROOT/fresh && git worktree add --detach "$WT" main && git -C "$WT" checkout -b side2',
			{ WFC_ROOT: DIR },
		],
	])("exempts %s, recording nothing", (_, command, vars) => {
		const r = judged(command, vars);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it.each([
		[
			"sees an assignment only from the commands after it",
			`git -C "$WT" checkout x && WT=${SHARED}`,
		],
		[
			"refuses an assignment from command substitution (mantahostels#183)",
			'WT=$(mktemp -d) && git -C "$WT" checkout x',
		],
		[
			"harvests nothing at or after a string's first ||",
			`[ -d ${WORKTREE} ] || WT=${SHARED}; git -C "$WT" checkout x`,
		],
		[
			"kills a name reassigned after a ||",
			`WT=${WORKTREE}; false || WT=${SHARED}; git -C "$WT" checkout x`,
		],
		[
			"does not expand a variable inside single quotes",
			`cd '$CLAUDE_PROJECT_DIR' && git checkout x`,
		],
		[
			"refuses command substitution rather than resolving it",
			'cd "$(mktemp -d)" && git checkout x',
		],
		[
			"reads a -C word before the command's own prefix assignment (#5087)",
			`WT=${SHARED} git -C "$WT" checkout x`,
		],
	])("%s, so the checkout is logged as allowed unchecked", (_, command) => {
		unresolved(command);
	});

	it.each([
		[
			"does not fall back to the environment for a name it refused",
			'WFC_WT=$(mktemp -d) && git -C "$WFC_WT" checkout x',
			{ WFC_WT: WORKTREE },
		],
		[
			"refuses a variable whose value carries a shell metacharacter",
			'cd "$WFC_ODD" && git checkout x',
			{ WFC_ODD: `${DIR}/$(id)` },
		],
		[
			"refuses a variable that is set but empty",
			'cd "$WFC_EMPTY" && git checkout x',
			{ WFC_EMPTY: "" },
		],
	])("%s, logging it", (_, command, vars) => {
		unresolved(command, { ...ENV, ...vars });
	});

	it("reads a quoted variable whose value carries whitespace as the one path bash hands over (#6827)", () => {
		const r = judged('cd "$WFC_ODD" && git checkout x', {
			...ENV,
			WFC_ODD: `${DIR} spaced`,
		});
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("reads an empty path as the cwd, which is where the shell leaves it (#301)", () => {
		for (const command of ['cd "" && git checkout x', 'git -C "" checkout x']) {
			const r = judged(command);
			expect(r.out).toBe("");
			expect(r.logged).toEqual([]);
		}
		expect(judged(`cd "${SHARED}" && cd "" && git checkout x`).out).toContain(
			`[checkout][${SHARED}]`,
		);
	});

	it("reads a quote nested in the other kind as literal, as shell does (#490)", () => {
		expect(judged(`cd "'${SHARED}'" && git checkout x`).out).toBe("");
	});

	describe("the strict walkers hand the unresolved tree over (#301, #311)", () => {
		it("calls back with an empty tree instead of logging and skipping", () => {
			const r = walkGitRun('git -C "$UNSET_301" checkout x', { strict: true });
			expect(r.out).toContain("[checkout][]");
			expect(r.logged).toEqual([]);
		});

		it("leaves the ordinary walker failing open and recording", () => {
			const r = walkGitRun('git -C "$UNSET_301" checkout x');
			expect(r.out).toBe("");
			expect(r.logged).toEqual([FAIL_OPEN]);
		});

		it("a tree it CAN resolve reaches the callback unchanged", () => {
			const r = walkGitRun("git checkout x", { strict: true });
			expect(r.out).toContain(`[checkout][${SHARED}]`);
		});

		it("the repo-wide strict walker hands it over too (#311)", () => {
			const r = walkGitRun('git -C "$UNSET_311" checkout x', {
				strict: true,
				scope: "repo",
			});
			expect(r.out).toContain("[checkout][]");
			expect(r.logged).toEqual([]);
		});

		it("the repo-wide strict walker still reaches a linked worktree", () => {
			const r = walkGitRun(
				"git checkout x",
				{ strict: true, scope: "repo" },
				WORKTREE,
			);
			expect(r.out).toContain(`[checkout][${WORKTREE}]`);
		});

		it.each(["shared", "repo"] as const)(
			"a %s walk inside a strict walk's callback does not inherit strict mode",
			(scope) => {
				const command = 'git -C "$UNSET_311" checkout x';
				let inner: GitWalkRun | undefined;
				walkGit(
					parseCommand(command, [], {}),
					() => {
						inner = walkGitRun(command, { scope });
					},
					{ ...buildBase(), judged: null, treeClass, log: noop },
					{
						subs: ["checkout"],
						noun: "branch move",
						scope: "repo",
						strict: true,
					},
				);
				expect(inner?.out).toBe("");
				expect(inner?.logged).toEqual([FAIL_OPEN]);
			},
		);
	});
});

describe("walkGit — a shell an unsplit bash -c script launches reads the variables it exports (#7214)", () => {
	const pushed = (outer: string) => {
		const inner = `cd ${SHARED}; cd "$D"; git push`;
		const run = walkGitWith(
			`bash -c $'${outer} bash -c \\'${inner}\\''`,
			{ subs: ["push"], noun: "push", scope: "repo" },
			{},
		);
		return { tree: run.calls[0]?.tree, logged: run.logged };
	};

	it.each([
		`export D=${WORKTREE};`,
		`set -a; D=${WORKTREE};`,
		`set -o allexport; D=${WORKTREE};`,
		`D=${WORKTREE}; export D;`,
		`export D=${WORKTREE}; env`,
		`env D=${WORKTREE}`,
	])("walks the inner cd to the exported value: %s", (outer) => {
		expect(pushed(outer)).toEqual({ tree: WORKTREE, logged: [] });
	});

	it.each([
		`D=${WORKTREE};`,
		`(set -a); D=${WORKTREE};`,
		`set -a; set +a; D=${WORKTREE};`,
		`true || set -a; D=${WORKTREE};`,
		`true && set -a; D=${WORKTREE};`,
		`set -a | true; D=${WORKTREE};`,
		`false && export D=${WORKTREE};`,
		`export D=${WORKTREE}; read D;`,
		`export D=${WORKTREE}; env -u D`,
		`export D=${WORKTREE}; env -i`,
		`export D=${WORKTREE}; exec -c`,
		`export D=${WORKTREE}; exec -cl`,
		`export D=${WORKTREE}; . f;`,
		`export D=${WORKTREE}; eval "$X";`,
		`export D=${WORKTREE}; for D in /z; do :; done;`,
		`export D=${WORKTREE}; printf -v D /z;`,
		`export D=${WORKTREE}; D=/z export D;`,
		`export D=${WORKTREE}; D[1]=/z;`,
	])(
		"leaves the inner cd where it stood, its target unresolved: %s",
		(outer) => {
			const { tree, logged } = pushed(outer);
			expect(tree).toBe(SHARED);
			expect(logged).toHaveLength(1);
		},
	);

	it.each([
		`env D=${WORKTREE} bash -c 'D=/z; bash -c "cd ${SHARED}; cd \\"\\$D\\"; git push"'`,
		`bash -c $'export D=${WORKTREE}; bash -c \\'D=/z; bash -c "cd ${SHARED}; cd \\\\$D; git push"\\''`,
		`bash -c $'export D=${WORKTREE}; set -k; bash -c \\'cd ${SHARED}; cd "$D"; git push\\' D=/z'`,
		`bash -c $'export D=${WORKTREE}; D=/z export D; cd ${SHARED}; cd "$D"; git push'`,
		`bash -c $'export D=${WORKTREE}; D[0]=/z; cd ${SHARED}; cd "$D"; git push'`,
	])(
		"leaves the inner cd unresolved where a launcher between may have reset the name: %s",
		(command) => {
			const run = walkGitWith(
				command,
				{ subs: ["push"], noun: "push", scope: "repo" },
				{},
			);
			expect(run.calls[0]?.tree).toBe(SHARED);
			expect(run.logged).toHaveLength(1);
		},
	);
});

describe("walkGit — a top-level exec -c launches its shell with no exported names (#7246)", () => {
	const pushed = (exec: string) => {
		const run = walkGitWith(
			`export D=${WORKTREE}; ${exec} bash -c 'cd ${SHARED}; cd "$D"; git push'`,
			{ subs: ["push"], noun: "push", scope: "repo" },
			{},
		);
		return { tree: run.calls[0]?.tree, logged: run.logged };
	};

	it.each(["exec -c", "exec -cl", "exec -l -c", "exec -a x -c"])(
		"leaves the inner cd where it stood, its target unresolved: %s",
		(exec) => {
			const { tree, logged } = pushed(exec);
			expect(tree).toBe(SHARED);
			expect(logged).toHaveLength(1);
		},
	);

	it.each(["exec", "exec -l", "exec -a x"])(
		"walks the inner cd to the exported value: %s",
		(exec) => {
			expect(pushed(exec)).toEqual({ tree: WORKTREE, logged: [] });
		},
	);
});

describe("walkGit — an env clear before a launch reaches git's own reads (#7255)", () => {
	const pushTreeOrLogged = (command: string) => {
		const run = walkGitWith(
			`cd ${SHARED}; ${command}`,
			{ subs: ["push"], noun: "push", scope: "repo", unwrap: true },
			{},
		);
		return run.logged.length > 0 ? "logged" : run.calls[0]?.tree;
	};
	const exportD = `export D=${WORKTREE};`;
	const exportGitDir = `export GIT_DIR=${WORKTREE}/.git;`;
	const dashC = `git -C "$D" push`;
	const gitDirOfD = `GIT_DIR="$D/.git" git push`;
	const path = "PATH=/usr/bin";

	const cases: [string, string, string, string][] = [
		[exportD, `exec -c bash -c '${dashC}'`, `bash -c '${dashC}'`, "logged"],
		[
			exportD,
			`exec -c bash -c '${gitDirOfD}'`,
			`bash -c '${gitDirOfD}'`,
			"logged",
		],
		[exportGitDir, `exec -c bash -c 'git push'`, `bash -c 'git push'`, SHARED],
		[exportGitDir, "exec -c git push", "git push", SHARED],
		[
			exportD,
			`env -i ${path} bash -c '${dashC}'`,
			`env ${path} bash -c '${dashC}'`,
			"logged",
		],
		[
			exportD,
			`env -i ${path} bash -c '${gitDirOfD}'`,
			`env ${path} bash -c '${gitDirOfD}'`,
			"logged",
		],
		[
			exportGitDir,
			`env -i ${path} bash -c 'git push'`,
			`env ${path} bash -c 'git push'`,
			SHARED,
		],
		[exportGitDir, `env -i ${path} git push`, `env ${path} git push`, SHARED],
		[
			exportD,
			`env -u D bash -c '${dashC}'`,
			`env -u X bash -c '${dashC}'`,
			"logged",
		],
		[
			exportD,
			`env -u D bash -c '${gitDirOfD}'`,
			`env -u X bash -c '${gitDirOfD}'`,
			"logged",
		],
		[
			exportGitDir,
			`env -u GIT_DIR bash -c 'git push'`,
			`env -u X bash -c 'git push'`,
			SHARED,
		],
		[exportGitDir, "env -u GIT_DIR git push", "env -u X git push", SHARED],
		[
			`bash -c $'${exportGitDir}`,
			`exec -c bash -c \\'git push\\''`,
			`bash -c \\'git push\\''`,
			SHARED,
		],
		[`bash -c $'${exportGitDir}`, "exec -c git push'", "git push'", SHARED],
		[
			`bash -c $'${exportGitDir}`,
			"env -u GIT_DIR git push'",
			"git push'",
			SHARED,
		],
	];

	it.each(cases)(
		"walks the tree bash runs git in, or logs it: %s %s",
		(outer, cleared, _kept, expected) => {
			expect(pushTreeOrLogged(`${outer} ${cleared}`)).toBe(expected);
		},
	);

	it.each(cases.map(([outer, , kept]) => `${outer} ${kept}`))(
		"walks the exported tree without the clear: %s",
		(command) => {
			expect(pushTreeOrLogged(command)).toBe(WORKTREE);
		},
	);

	it.each([
		[`D=${WORKTREE}; bash -c '${dashC}'`, "logged"],
		[`${exportD} bash -c 'D=${SHARED}; ${dashC}'`, SHARED],
		[`${exportD} bash -c 'unset D; ${dashC}'`, "logged"],
		[`${exportGitDir} bash -c 'GIT_DIR=/z; git push'`, "logged"],
		[`${exportGitDir} bash -c 'unset GIT_DIR; git push'`, "logged"],
		[`${exportGitDir} bash -c 'f() { unset GIT_DIR; }; git push'`, "logged"],
		[`${exportGitDir} bash -c '(unset GIT_DIR); git push'`, "logged"],
		[`${exportGitDir} bash -c 'unset GIT_DIR | cat; git push'`, "logged"],
		[
			`${exportGitDir} bash -c '(export -n GIT_DIR); bash -c "git push"'`,
			"logged",
		],
		[
			`export D=/q; bash -c 'D=${WORKTREE}; env GIT_DIR=$D/.git bash -c "git push"'`,
			"logged",
		],
	])(
		"reads a launched script's names as that script holds them: %s",
		(command, tree) => {
			expect(pushTreeOrLogged(command)).toBe(tree);
		},
	);
});

describe("the unresolved-tree record's fourth field (#320)", () => {
	const details = (command: string) =>
		walkGitRun(command, {}, ELSEWHERE).details;

	it("carries an unresolved -C value as typed, $W unexpanded, and both cwds", () => {
		expect(details('git -C "$UNSET_320" checkout x')).toEqual([
			`target=-C "$UNSET_320" pwd=${ELSEWHERE} cwd=${ELSEWHERE}`,
		]);
	});

	it("carries an unquoted $W as typed too", () => {
		expect(details("git -C $UNSET_320 checkout x")).toEqual([
			`target=-C $UNSET_320 pwd=${ELSEWHERE} cwd=${ELSEWHERE}`,
		]);
	});

	it("names the cd that lost the cwd, and the cwd as unknown", () => {
		expect(details('cd "$UNSET_320" && git checkout x')).toEqual([
			`target=cd "$UNSET_320" pwd=${ELSEWHERE} cwd=<unknown>`,
		]);
	});

	it("puts back a single-quoted span nested in a double-quoted one", () => {
		expect(details(`git -C "a'b'$UNSET_320" checkout x`)[0]).toMatch(
			/^target=-C "a'b'\$UNSET_320" /,
		);
	});

	it("hands a tab or newline in the typed path over whole, for the log port to collapse", () => {
		expect(details('git -C "a\tb$UNSET_320" checkout x')[0]).toMatch(
			/^target=-C "a\tb\$UNSET_320" /,
		);
		expect(details('git -C "a\nb$UNSET_320" checkout x')).toHaveLength(1);
	});

	it("writes a fixed <quoted> for a span index never recorded, and no \\x01", () => {
		expect(asWritten(`a${QUOTED}7\x01b`, [])).toBe("a<quoted>b");
	});

	it.each([
		["inside a quoted span", 'echo "\x01QSTR\x010\x01" x'],
		["outside every quote", "echo \x01QSTR\x010\x01 'x'"],
		["escaped outside every quote", "echo \\\x01QSTR\x010\x01 'x'"],
		["in a quote that never closes", "echo 'x' \"\x01QSTR\x010\x01"],
	])("gives back a sentinel typed %s as typed (#4278)", (_where, command) => {
		const parsed = parseCommand(command, [], {});
		expect(asWritten(parsed.masked, parsed.spans)).toBe(command);
	});

	it("resolves a redirect and a cd through a typed sentinel byte (#4278)", () => {
		expect(
			walkMap("cd /t/a\x01b && echo hi > c", (c) =>
				c.redirects().map((r) => r.path),
			),
		).toEqual([[], ["/t/a\x01b/c"]]);
	});

	it("reads a word holding a typed sentinel byte as that byte (#4278)", () => {
		const command = "echo a\x01QSTR\x010\x01b 'x'";
		const { spans } = parseCommand(command, [], {});
		expect(
			walkMap(command, (c) => literal(c.words[1] ?? "", spans).text),
		).toEqual(["a\x01QSTR\x010\x01b"]);
	});

	it("leaves the walker's other record at three fields", () => {
		const r = walkGitRun(`cd ${BROKEN} && git checkout x`);
		expect(r.logged).toHaveLength(1);
		expect(r.details).toEqual([""]);
	});
});

describe("--empty-unset reads a provably empty target as the cwd (#310, #325)", () => {
	const walkEmpty = (
		command: string,
		cwd: string,
		opts: Partial<GitWalkOpts> = {},
		vars: Record<string, string> = ENV,
	) =>
		walkGitRun(
			command,
			{ subs: ["checkout"], emptyUnset: true, ...opts },
			cwd,
			vars,
		);

	it.each([
		'cd "$UNSET_325" && git checkout x',
		'git -C "$UNSET_325" checkout x',
		`git -C "${braced("UNSET_325")}" checkout x`,
		'git -C "$UNSET_325$UNSET_325B" checkout x',
	])("judges %s in the cwd, unlogged", (command) => {
		const r = walkEmpty(command, SHARED);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
		expect(r.logged).toEqual([]);
	});

	it.each([
		`env -i bash -c 'cd /b\ngh y'; cd "$UNSET_325" && git checkout x`,
		`sudo bash -c 'cd /b\ngh y'; cd "$UNSET_325" && git checkout x`,
	])(
		'keeps judging %s in the cwd past an env-reset child shell, as the bare cd "$UNSET_325" row does (#6814)',
		(command) => {
			const r = walkEmpty(command, SHARED);
			expect(r.out).toContain(`[checkout][${SHARED}]`);
			expect(r.logged).toEqual([]);
		},
	);

	it.each([
		[`git -C "${braced(`UNSET_325:-${SHARED}`)}" checkout x`, ELSEWHERE, true],
		[`git -C "${braced(`UNSET_325-${SHARED}`)}" checkout x`, ELSEWHERE, true],
		[`v=; git -C "${braced(`v:-${SHARED}`)}" checkout x`, ELSEWHERE, true],
		[`v=; git -C "${braced(`v-${SHARED}`)}" checkout x`, ELSEWHERE, false],
		[`git -C "${braced(`UNSET_325:+${ELSEWHERE}`)}" checkout x`, SHARED, true],
		[`git -C "${braced(`UNSET_325+${ELSEWHERE}`)}" checkout x`, SHARED, true],
		[`v=; git -C "${braced(`v:+${ELSEWHERE}`)}" checkout x`, SHARED, true],
		[`v=; git -C "${braced(`v+${ELSEWHERE}`)}" checkout x`, SHARED, false],
	])(
		"settles %s past an operator on an empty or unset name (#7042)",
		(command, cwd, shared) => {
			const r = walkEmpty(command, cwd);
			expect(r.out.includes(`[checkout][${SHARED}]`)).toBe(shared);
			expect(r.out === "").toBe(!shared);
			expect(r.logged).toEqual([]);
		},
	);

	it("moves on a cd after arithmetic on a provably empty name, which reads as 0 (#6608)", () => {
		const r = walkEmpty(
			`echo $(( $UNSET_325 )); cd ${SHARED} && git checkout x`,
			ELSEWHERE,
		);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("judges it where the cwd is, not the shared tree", () => {
		const r = walkEmpty('cd "$UNSET_325" && git checkout x', ELSEWHERE);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("reaches a linked worktree through the repo-wide walker", () => {
		const r = walkEmpty('git -C "$UNSET_325" checkout x', WORKTREE, {
			scope: "repo",
		});
		expect(r.out).toContain(`[checkout][${WORKTREE}]`);
	});

	it.each(['U=""; git -C "$U" checkout x', 'U=; git -C "$U" checkout x'])(
		"reads a name this command set empty the same way: %s",
		(command) => {
			const r = walkEmpty(command, SHARED);
			expect(r.out).toContain(`[checkout][${SHARED}]`);
			expect(r.logged).toEqual([]);
		},
	);

	it.each([
		["an unquoted reference", "cd $UNSET_325 && git checkout x"],
		["a command substitution", 'cd "$(pwd)" && git checkout x'],
		[
			"an assignment it cannot harvest",
			'declare -l UNSET_325=/x; git -C "$UNSET_325" checkout x',
		],
		[
			"a name `read` assigns",
			'read UNSET_325 < f; git -C "$UNSET_325" checkout x',
		],
		[
			"a `||`, which may skip an assignment it cannot see",
			'true || true; git -C "$UNSET_325" checkout x',
		],
		[
			"an operator form past a `||`",
			`true || true; git -C "${braced("UNSET_325:-/x")}" checkout x`,
		],
		["a name assigned from $(…)", 'U=$(pwd); git -C "$U" checkout x'],
		["a name set empty twice over", 'U=; U=; git -C "$U" checkout x'],
		["a `source` before it", 'source ./env.sh; git -C "$UNSET_325" checkout x'],
		["a `.` before it", '. ./env.sh && git -C "$UNSET_325" checkout x'],
		["an `eval` before it", 'eval "$X"; git -C "$UNSET_325" checkout x'],
	])("keeps the logged fail-open for %s", (_, command) => {
		const r = walkEmpty(command, SHARED);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("keeps it for a name the hook's environment sets empty", () => {
		const r = walkEmpty(
			'git -C "$WFC_EMPTY" checkout x',
			SHARED,
			{},
			{
				...ENV,
				WFC_EMPTY: "",
			},
		);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("leaves a walk without the opt-in failing open", () => {
		const r = walkGitRun('git -C "$UNSET_325" checkout x');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("still reads `git add .` as no `.` builtin", () => {
		const r = walkEmpty('git add . && git -C "$UNSET_325" checkout x', SHARED);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("takes the opt-in on a strict walker too", () => {
		const r = walkEmpty('git -C "$UNSET_325" checkout x', SHARED, {
			strict: true,
		});
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	const names = (command: string, subs: string[]) =>
		walkEmpty(command, SHARED, { subs }).calls.map(
			(c) => c.emptyVars.map((n) => `<${n}>`).join("") || "<>",
		);

	it("names only what led to the judged tree", () => {
		expect(
			names(
				'git -C "$UNSET_325" status; (cd "$UNSET_325B"); git checkout x; cd "$UNSET_325C" && git checkout y',
				["checkout", "status"],
			),
		).toEqual(["<UNSET_325>", "<>", "<UNSET_325C>"]);
	});

	it("names only the unset ones", () => {
		expect(
			names('U=""; cd "$UNSET_325" && git -C "$U" checkout x', ["checkout"]),
		).toEqual(["<UNSET_325>"]);
	});

	it("names each once, in order", () => {
		expect(
			names('cd "$UNSET_A" && git -C "$UNSET_B$UNSET_A" checkout x', [
				"checkout",
			]),
		).toEqual(["<UNSET_A><UNSET_B>"]);
	});

	it("drops the names an absolute cd leaves behind", () => {
		expect(
			names(`cd "$UNSET_A" && cd ${SHARED} && git checkout x`, ["checkout"]),
		).toEqual(["<>"]);
	});

	it("counts no mention inside a longer name", () => {
		const r = walkEmpty(
			'true UNSET_325X; cd "$UNSET_325" && git checkout x',
			SHARED,
		);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
		expect(r.logged).toEqual([]);
	});

	it.each(["shared", "repo"] as const)(
		"a %s walk nested in an opted-in callback does not inherit it",
		(scope) => {
			const command = 'git -C "$UNSET_325" checkout x';
			let inner: GitWalkRun | undefined;
			walkGit(
				parseCommand(command, [], {}),
				() => {
					inner = walkGitRun(command, { scope });
				},
				{ ...buildBase(), judged: null, treeClass, log: noop },
				{
					subs: ["checkout"],
					noun: "branch move",
					scope: "shared",
					emptyUnset: true,
				},
			);
			expect(inner?.out).toBe("");
			expect(inner?.logged).toEqual([FAIL_OPEN]);
		},
	);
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

const wordsOf = (command: string) => walkMap(command, (c) => c.words);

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

describe("redirections cut out of the words (#1488)", () => {
	const redirects = (command: string) =>
		walkMap(command, (c) =>
			c.redirects().map((r) => `${r.fd}${r.kind}:${r.target}`),
		);

	it("cuts two operators glued in one word (#1488)", () => {
		expect(redirects("cat <in>out")).toEqual([["0read:in", "1truncate:out"]]);
		expect(redirects("echo x >a&>b")).toEqual([["1truncate:a", "&truncate:b"]]);
	});

	it("keeps a word glued ahead of a `&>` whole (#1488)", () => {
		expect(walkMap("echo ab&>f", (c) => c.words)).toEqual([["echo", "ab"]]);
	});

	it("cuts a redirection written ahead of a `[[` (#1488)", () => {
		expect(redirects("echo x >f [[ y ]]")).toEqual([["1truncate:f"]]);
	});

	it("reads a `>` in a bracket inside arithmetic as a comparison (#1488)", () => {
		expect(redirects("(( (a > b) ))")).toEqual([[]]);
	});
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

describe("walkGit follows where a cd leaves the command (#4009)", () => {
	const trees = (command: string) =>
		walkGitRun(command, { scope: "repo" }, SHARED, ENV).calls.map(
			(c) => c.tree,
		);
	const sure = (command: string, dirs: string[]) =>
		walkGitWith(
			command,
			{ subs: ["checkout"], noun: "x", scope: "repo" },
			{ isDir: (d) => dirs.includes(d) },
		).calls.map((c) => c.tree);

	it("is sure of a cd to a directory that is there, and of no other (#4009, #6827)", () => {
		expect(sure(`cd ${WORKTREE}; git checkout x`, [WORKTREE])).toEqual([
			WORKTREE,
		]);
		expect(trees(`cd ${WORKTREE}; git checkout x`)).toEqual([WORKTREE, SHARED]);
		expect(sure(`cd ${WORKTREE} x; git checkout x`, [WORKTREE])).toEqual([
			WORKTREE,
			SHARED,
		]);
		expect(
			sure(`d="${WORKTREE} x"; cd $d; git checkout x`, [WORKTREE]),
		).toEqual([WORKTREE, SHARED]);
	});

	it("moves nothing for a cd behind `&` (#4009)", () => {
		expect(trees(`cd ${WORKTREE} & git checkout x`)).toEqual([SHARED]);
	});

	it("holds a doubt across a lifted substitution (#4009)", () => {
		expect(trees(`cd ${WORKTREE}; echo "$(git checkout x)"`)).toEqual([
			WORKTREE,
			SHARED,
		]);
	});

	it("records nothing for a cd to an empty name that stays put (#325)", () => {
		expect(
			walkGitRun('cd "$GIT_DIR"; git checkout x', { emptyUnset: true }).logged,
		).toEqual([]);
	});
});

describe("walkGit reads a split script's child shell with only that script's exported names (#6814)", () => {
	const walk = (command: string) =>
		walkGitWith(
			command,
			{ subs: ["push"], noun: "push", scope: "shared" },
			{ isDir: () => true, treeClass: () => "shared" },
		);
	const pushOpen =
		"could not resolve the working tree for a git push — push allowed unchecked";

	it.each([
		[
			`bash -c $'D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'export D=/c; env -i bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'export D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'export D; D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'declare -x D; D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'true || export D; D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'D=/c; true || export D; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'export D=/c; true || export D; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'export D; D=/c; true || export D; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
	])("walks %s's push in %s, logging %j", (command, tree, logged) => {
		const run = walk(command);
		expect(run.calls.map((c) => c.tree)).toEqual([tree]);
		expect(run.logged).toEqual(logged);
	});
});

describe("walkGit hands a child shell the names allexport exported (#6978)", () => {
	const walk = (command: string) =>
		walkGitWith(
			command,
			{ subs: ["push"], noun: "push", scope: "shared" },
			{ isDir: () => true, treeClass: () => "shared" },
		);
	const pushOpen =
		"could not resolve the working tree for a git push — push allowed unchecked";
	const child = `bash -c 'cd /b; cd "$D"\ngit push'`;
	const grandchild = `bash -c 'D=/c\nbash -c "cd /b; cd \\$D; git push"'`;
	const inScript = (prefix: string, launch = "bash -c") =>
		`${launch} $'${prefix}D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`;
	const launchedWith = (assignment: string) =>
		`bash -c $'${assignment} bash -c \\'D=/c\\nbash -c "cd /b; cd \\\\$D; git push"\\''`;

	it.each([
		[`set -a; D=/c; ${child}`, "/c", []],
		[`set -o allexport; D=/c; ${child}`, "/c", []],
		[`set -ea; D=/c; ${child}`, "/c", []],
		[`set -a; D=/c; set +a; ${child}`, "/c", []],
		[`set -a; set +a; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; set +o allexport; D=/c; ${child}`, "/b", [pushOpen]],
		[`D=/c; set -a; ${child}`, "/b", [pushOpen]],
		[`D=/c; ${child}`, "/b", [pushOpen]],
		[`true || set -a; D=/c; ${child}`, "/b", [pushOpen]],
		[`true && set -a; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; true || set +a; D=/c; ${child}`, "/b", [pushOpen]],
		[`set "$O"; D=/c; ${child}`, "/b", [pushOpen]],
		[`(set -a); D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; D=(/c); ${child}`, "/b", [pushOpen]],
		[`f() { set -a; }; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; f() { set +a; }; f; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; shopt -uo allexport; D=/c; ${child}`, "/b", [pushOpen]],
		[`shopt -so allexport; D=/c; ${child}`, "/c", []],
		[`shopt -su -o allexport; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a | cat; D=/c; ${child}`, "/b", [pushOpen]],
		[inScript("set -a; "), "/c", []],
		[inScript("set -o allexport; "), "/c", []],
		[inScript("set -a; set +a; "), "/b", [pushOpen]],
		[inScript(""), "/b", [pushOpen]],
		[inScript("true || set -a; "), "/b", [pushOpen]],
		[inScript("set -a | cat; "), "/b", [pushOpen]],
		[inScript("echo | set -a; "), "/b", [pushOpen]],
		[inScript("shopt -su -o allexport; "), "/b", [pushOpen]],
		[inScript("", "bash -a -c"), "/c", []],
		[inScript("", "bash -ac"), "/c", []],
		[inScript("", "bash -o allexport -c"), "/c", []],
		[inScript("", "bash -a +a -c"), "/b", [pushOpen]],
		[inScript("f() { set +a; }; f; ", "bash -a -c"), "/b", [pushOpen]],
		[launchedWith("aa=1"), "/b", [pushOpen]],
		[launchedWith("zz=1"), "/b", [pushOpen]],
		[`set -a; export SHELLOPTS; ${grandchild}`, "/c", []],
		[`set -a; ${grandchild}`, "/b", [pushOpen]],
		[`export SHELLOPTS; ${grandchild}`, "/b", [pushOpen]],
	])("walks %s's push in %s, logging %j", (command, tree, logged) => {
		const run = walk(command);
		expect(run.calls.map((c) => c.tree)).toEqual([tree]);
		expect(run.logged).toEqual(logged);
	});
});

describe("walkGit reads the repository variables an export moves (#3997)", () => {
	const trees = (command: string) =>
		walkGitRun(command, { scope: "repo" }).calls.map((c) => c.tree);

	it("reads an exported or declared variable into a later git (#3997)", () => {
		expect(trees(`export GIT_DIR=${WORKTREE}/.git; git checkout x`)).toEqual([
			WORKTREE,
			SHARED,
		]);
		expect(
			trees(`declare -x GIT_WORK_TREE=${WORKTREE}; git checkout x`),
		).toEqual([WORKTREE, SHARED]);
	});

	it("drops one that `unset` or `export -n` takes back (#3997)", () => {
		for (const drop of ["unset GIT_DIR", "export -n GIT_DIR"])
			expect(
				walkGitRun(`export GIT_DIR=${WORKTREE}/.git; ${drop}; git checkout x`, {
					scope: "repo",
				}),
			).toMatchObject({ calls: [{ tree: SHARED }], logged: [] });
	});

	it("judges a function body's git once, at its definition, with no replay port, doubting an export there that a top-level one settles while the scope settles an assignment in a like body (#3997, #7259)", () => {
		expect(
			trees(`f() { export GIT_DIR=${WORKTREE}/.git; git checkout x; }; f; f`),
		).toEqual([SHARED]);
		expect(
			trees(`f() { d=${WORKTREE}/.git; GIT_DIR=$d git checkout x; }; f; f`),
		).toEqual([WORKTREE, SHARED]);
	});

	it("settles a function body's or loop's export on each replay as it settles a like assignment there (#7247)", () => {
		const replayed = (command: string) =>
			walkGitWith(command, { scope: "repo" }, replayPorts(true)).calls.map(
				(c) => c.tree,
			);
		expect(
			replayed(
				`f() { export GIT_DIR=${WORKTREE}/.git; git checkout x; }; f; f`,
			),
		).toEqual([SHARED, WORKTREE, SHARED, WORKTREE, SHARED]);
		expect(
			replayed(`f() { d=${WORKTREE}/.git; GIT_DIR=$d git checkout x; }; f; f`),
		).toEqual([WORKTREE, SHARED, WORKTREE, SHARED, WORKTREE, SHARED]);
		for (const move of [
			`export GIT_DIR=${WORKTREE}/.git`,
			`GIT_DIR=${WORKTREE}/.git; export GIT_DIR`,
		])
			expect(
				replayed(`for i in 1 2; do git checkout x; ${move}; done`),
			).toEqual([SHARED, SHARED, WORKTREE, SHARED]);
	});

	const judgedBareAndInC = (command: string) =>
		[command, `bash -c '${command}'`].map((run) =>
			walkGitRun(run, { scope: "repo", strict: true, unwrap: true }).calls.map(
				(c) => c.tree,
			),
		);

	const strictTrees = (command: string) =>
		walkGitRun(command, { scope: "repo", strict: true }).calls.map(
			(c) => c.tree,
		);
	const held = [WORKTREE, SHARED];
	const doubted = ["", SHARED];
	const exportGitDir = `export GIT_DIR=${WORKTREE}/.git`;

	it.each([
		[`c && ${exportGitDir} && git checkout x`, held],
		[`c && d && ${exportGitDir} && git checkout x`, held],
		[`c && ${exportGitDir} && d | git checkout x`, held],
		[`c && ${exportGitDir}; git checkout x`, doubted],
		[`c && ${exportGitDir} && d; git checkout x`, doubted],
		[`c && ${exportGitDir} && d || git checkout x`, doubted],
		[`c || ${exportGitDir} && git checkout x`, doubted],
		[`${exportGitDir}; c && unset GIT_DIR && git checkout x`, [SHARED]],
		[`${exportGitDir}; c && export -n GIT_DIR && git checkout x`, [SHARED]],
		[`${exportGitDir}; c && unset GIT_DIR; git checkout x`, doubted],
		[`{ c && ${exportGitDir}; } && git checkout x`, held],
		[`{ c && ${exportGitDir}; }; git checkout x`, doubted],
		[`export() { :; }; c && ${exportGitDir} && git checkout x`, doubted],
		[`export() { :; }; ${exportGitDir}; git checkout x`, doubted],
		[
			`f() { c && ${exportGitDir} && git checkout x; }; export() { :; }; f`,
			doubted,
		],
	])(
		"holds an && export or unset of a git variable for its own chain alone: %s (#7218)",
		(command, expected) => {
			expect(strictTrees(command)).toEqual(expected);
		},
	);

	it.each([
		[`eval '${exportGitDir}'; git checkout x`, held],
		[`eval 'c && ${exportGitDir}' && git checkout x`, held],
		[`eval 'c && ${exportGitDir}'; git checkout x`, doubted],
		[`eval "eval '${exportGitDir}'"; git checkout x`, held],
		[`eval "c && eval '${exportGitDir}'" && git checkout x`, held],
		[`eval 'c && ${exportGitDir}' || git checkout x`, doubted],
		[`! eval 'c && ${exportGitDir}' && git checkout x`, doubted],
		[`eval 'c && ${exportGitDir}; :' && git checkout x`, doubted],
		[`eval 'c && ${exportGitDir}' && d; git checkout x`, doubted],
		[`${exportGitDir}; eval 'unset GIT_DIR'; git checkout x`, [SHARED]],
		[`GIT_DIR=/y eval '${exportGitDir}'; git checkout x`, doubted],
		[`export() { :; }; eval '${exportGitDir}'; git checkout x`, doubted],
	])(
		"follows an eval's export or unset of a git variable as the scope follows its names, holding an && one for the outer chain alone: %s (#7249)",
		(command, expected) => {
			expect(strictTrees(command)).toEqual(expected);
		},
	);

	it.each([
		`{ export GIT_DIR=${WORKTREE}/.git; } | cat; git checkout x`,
		`{ GIT_DIR=${WORKTREE}/.git; export GIT_DIR; } | cat; git checkout x`,
		`{ export GIT_DIR=${WORKTREE}/.git; } & git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git && true & git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git | cat; git checkout x`,
		`{ export GIT_DIR=${WORKTREE}/.git | cat; }; git checkout x`,
		`if export GIT_DIR=${WORKTREE}/.git | cat; then git checkout x; fi`,
	])(
		"keeps a variable a command that runs apart sets out of a later git, %s (#6461)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`coproc NAME { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`coproc export GIT_DIR=${WORKTREE}/.git; git checkout x`,
		`coproc cd ${WORKTREE}; git checkout x`,
		`coproc { cd ${WORKTREE}; }; git checkout x`,
	])(
		"keeps a coprocess's cd or export out of a later git, %s (#6535)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it("doubts a coprocess's export for a later git once coproc may be redefined (#6634)", () => {
		const command = `coproc export GIT_DIR=${WORKTREE}/.git; git checkout x`;
		const judged = judgedBareAndInC(`alias coproc=\n${command}`);
		expect(judged).toEqual([
			["", SHARED],
			["", SHARED],
		]);
		expect(judged).not.toEqual(judgedBareAndInC(command));
	});

	it("keeps a coprocess's export out of a later git after a function named coproc, unlike after the alias line of the #6634 case (#6648)", () => {
		expect(
			judgedBareAndInC(
				`function coproc { :; }; coproc export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("reads an export after a coprocess's command into a later git (#6535)", () => {
		expect(
			judgedBareAndInC(
				`coproc true; export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it("reads a coprocess's status as 0 for the export chained after it (#6569)", () => {
		expect(
			judgedBareAndInC(
				`coproc true && export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual(
			judgedBareAndInC(`export GIT_DIR=${WORKTREE}/.git; git checkout x`),
		);
		expect(
			judgedBareAndInC(
				`coproc true || export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
		expect(
			judgedBareAndInC(
				`alias coproc=false\ncoproc true || export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual(
			judgedBareAndInC(
				`alias coproc=false\nfalse || export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		);
		expect(
			judgedBareAndInC(
				`alias coproc=false\ncoproc true && export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual(
			judgedBareAndInC(
				`alias coproc=false\nfalse && export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		);
	});

	it("reads a variable a compound in this shell sets into a later git (#6461)", () => {
		expect(
			judgedBareAndInC(`{ export GIT_DIR=${WORKTREE}/.git; }; git checkout x`),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it("adds no doubt after a pipeline's last member that sets nothing (#6461)", () => {
		expect(judgedBareAndInC("echo | { true; }; git checkout x")).toEqual([
			[SHARED],
			[SHARED],
		]);
	});

	it.each([
		`{ cd ${WORKTREE} | cat; }; git checkout x`,
		`if cd ${WORKTREE} | cat; then git checkout x; fi`,
		`while cd ${WORKTREE} | cat; do git checkout x; done`,
		`until cd ${WORKTREE} | cat; do git checkout x; done`,
		`case a in a) cd ${WORKTREE} | cat; git checkout x ;; esac`,
	])(
		"keeps a cd piped out of a compound's first command out of a later git, %s (#6461)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`X=${WORKTREE}; echo | export X; bash -c 'cd $X; git checkout x'`,
		`export X=${WORKTREE}; echo | export -n X; bash -c 'cd $X; git checkout x'`,
	])(
		"doubts a variable whose export a pipeline's last member changes, for a nested shell, %s (#6461)",
		(command) => {
			const { calls } = walkGitRun(command, {
				scope: "repo",
				strict: true,
				unwrap: true,
			});
			expect(calls.map((c) => c.tree)).toContain("");
		},
	);

	it("keeps a variable a compound that runs apart unsets for a later git (#6461)", () => {
		expect(
			judgedBareAndInC(
				`export GIT_DIR=${WORKTREE}/.git; { unset GIT_DIR; } | cat; git checkout x`,
			),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it.each([
		`echo | export GIT_DIR=${WORKTREE}/.git; git checkout x`,
		`echo | { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`echo | GIT_DIR=${WORKTREE}/.git; export GIT_DIR; git checkout x`,
	])(
		"doubts a variable a pipeline's last member sets, which lastpipe runs in this shell, %s (#6461)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it.each([
		`f() { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`f() { GIT_DIR=${WORKTREE}/.git; export GIT_DIR; }; git checkout x`,
		`function f { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`f() ( export GIT_DIR=${WORKTREE}/.git ); git checkout x`,
	])(
		"keeps a variable a function body sets out of a later git while the function goes uncalled, %s (#6473)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`f() { export GIT_DIR=${WORKTREE}/.git; }; f; git checkout x`,
		`f() { GIT_DIR=${WORKTREE}/.git; export GIT_DIR; }; f; git checkout x`,
		`f() { export GIT_DIR=${WORKTREE}/.git; }; g() { f; }; g; git checkout x`,
	])(
		"doubts a variable a function body sets once the function may have run, %s (#6473)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it("judges a git where it stood before an uncalled function body's cd, and doubts it once called (#6473)", () => {
		expect(judgedBareAndInC(`f() { cd ${WORKTREE}; }; git checkout x`)).toEqual(
			[[SHARED], [SHARED]],
		);
		expect(
			judgedBareAndInC(`f() { cd ${WORKTREE}; }; f; git checkout x`),
		).toEqual([
			["", SHARED],
			["", SHARED],
		]);
	});

	it.each([
		`function f { cd ${WORKTREE}; }`,
		`function f { cd ${WORKTREE}; true; }`,
		`function f { builtin cd ${WORKTREE}; }`,
		`function f { pushd ${WORKTREE}; }`,
	])(
		"walks the cd that opens %s as its body's, doubted only once called (#6497)",
		(definition) => {
			expect(judgedBareAndInC(`${definition}; git checkout x`)).toEqual([
				[SHARED],
				[SHARED],
			]);
			expect(judgedBareAndInC(`${definition}; f; git checkout x`)).toEqual([
				["", SHARED],
				["", SHARED],
			]);
		},
	);

	it.each([
		[`function f { cd ${WORKTREE}; git checkout x; }; f`, [WORKTREE, SHARED]],
		[`function f { cd ${WORKTREE} && git checkout x; }; f`, [WORKTREE]],
	])(
		"judges a git in a function NAME { body after its opening cd, %s (#6497)",
		(command, judged) => {
			expect(judgedBareAndInC(command)).toEqual([judged, judged]);
		},
	);

	it.each([
		`cd() { :; }; cd ${WORKTREE}; git checkout x`,
		`function cd { :; }; cd ${WORKTREE}; git checkout x`,
		`function cd { builtin cd ${WORKTREE}; }; cd /tmp; git checkout x`,
	])(
		"doubts the tree after a cd that may be shadowed, %s (#6497)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([
				["", SHARED],
				["", SHARED],
			]);
		},
	);

	it("keeps the body move of an uncalled function cd out, function cd { builtin cd …; } (#6497)", () => {
		expect(
			judgedBareAndInC(
				`function cd { builtin cd ${WORKTREE}; }; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("reads a variable the command after a call surely sets, over the body's doubt, unlike f() { export GIT_DIR=…; }; f; git checkout x (#6473)", () => {
		expect(
			judgedBareAndInC(
				`f() { export GIT_DIR=${WORKTREE}/.git; }; f; export GIT_DIR=${SHARED}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("keeps the export of an uncalled keyword-form body whose { opens the next line out (#6534)", () => {
		expect(
			judgedBareAndInC(
				`function f\n{ export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("doubts the export of a called keyword-form body whose { opens the next line (#6534)", () => {
		for (const judged of judgedBareAndInC(
			`function f\n{ export GIT_DIR=${WORKTREE}/.git; }; f; git checkout x`,
		))
			expect(judged).toContain("");
	});

	it.each([
		`function f { export GIT_DIR=${WORKTREE}/.git; }; f; export GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${SHARED}/.git; if c; then :; fi; git checkout x`,
		`while c; do :; done; export GIT_DIR=${SHARED}/.git; git checkout x`,
	])(
		"reads a variable an export no compound encloses sets, whatever compounds stand beside it, %s (#6501)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`f() { export GIT_DIR=${WORKTREE}/.git; }; f || export GIT_DIR=${SHARED}/.git; git checkout x`,
		`f() { export GIT_DIR=${WORKTREE}/.git; }; f; false && export GIT_DIR=${SHARED}/.git; git checkout x`,
	])(
		"keeps a called body's doubt over a set the command may skip, %s (#6473)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it("reads a sure set a substitution splits after a call, over the body's doubt (#6381, #6473)", () => {
		expect(
			judgedBareAndInC(
				`f() { export GIT_DIR=${WORKTREE}/.git; }; f; export GIT_DIR=${SHARED}/.git $(true); git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it.each([
		"f $(true) y",
		"f $(true)",
		"f $(f) y",
		"f $(f)",
		"X=$(true) f",
		"X=$(f) f",
		"X=$(true) Y=$(true) f",
	])(
		"keeps a called body's doubt where a substitution splits, ends or heads the call, %s (#6381, #6473)",
		(call) => {
			for (const judged of judgedBareAndInC(
				`f() { export GIT_DIR=${WORKTREE}/.git; }; ${call}; git checkout x`,
			))
				expect(judged).toContain("");
		},
	);

	it("keeps a called body's cd doubt where a substitution heads the call (#6381, #6473)", () => {
		for (const judged of judgedBareAndInC(
			`f() { cd ${WORKTREE}; }; X=$(true) f; git checkout x`,
		))
			expect(judged).toContain("");
	});

	it.each(["echo $(f) b", 'echo "$(f)" b', "(f)", "echo b"])(
		"keeps a body's cd out where the call runs apart or no command may call it, unlike f; git checkout x: %s (#6499)",
		(between) => {
			expect(
				judgedBareAndInC(`f() { cd ${WORKTREE}; }; ${between}; git checkout x`),
			).toEqual([[SHARED], [SHARED]]);
		},
	);

	it("adds no doubt for a called body that sets no repository variable (#6473)", () => {
		expect(judgedBareAndInC("f() { X=1; }; f; git checkout x")).toEqual([
			[SHARED],
			[SHARED],
		]);
	});

	it("keeps a variable set before an uncalled function's body unsets it (#6473)", () => {
		expect(
			judgedBareAndInC(
				`export GIT_DIR=${WORKTREE}/.git; f() { unset GIT_DIR; }; git checkout x`,
			),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it.each([
		`export GIT_DIR=${WORKTREE}/.git; true || export GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; true && export GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; if c; then export GIT_DIR=${SHARED}/.git; fi; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; while c; do export GIT_DIR=${SHARED}/.git; done; git checkout x`,
		`GIT_DIR=${SHARED}/.git; true || export GIT_DIR; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; true || declare -x GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; true || unset GIT_DIR; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; if c; then export -n GIT_DIR; fi; git checkout x`,
	])(
		"doubts a variable an export or unset that may not run moves, unlike export GIT_DIR=…; git checkout x, %s (#6498)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it.each([
		`export GIT_DIR=${WORKTREE}/.git; export GIT_DIR+=x; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; export GIT_DIR+=x; export GIT_DIR; git checkout x`,
	])(
		"doubts a variable an export appends to, unlike export GIT_DIR=…; git checkout x, %s (#6498)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it("reads a variable an export that surely runs sets, unlike true || export GIT_DIR=…; git checkout x (#6498)", () => {
		expect(
			judgedBareAndInC(
				`export GIT_DIR=${WORKTREE}/.git; export GIT_DIR=${SHARED}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("reads a named work tree, and no tree where git and common dirs are both named (#3997)", () => {
		expect(trees(`git --work-tree ${WORKTREE} checkout x`)).toEqual([
			WORKTREE,
			SHARED,
		]);
		expect(
			trees(
				`GIT_DIR=${WORKTREE}/.git GIT_COMMON_DIR=${WORKTREE}/.git git checkout x`,
			),
		).toEqual([SHARED]);
	});

	it("records an unread work tree beside the tree it stands in (#3997)", () => {
		expect(
			walkGitRun("GIT_WORK_TREE=$(pwd); git checkout x", { scope: "repo" })
				.logged,
		).toEqual([FAIL_OPEN]);
	});

	it("names the part it could not resolve in the record (#320)", () => {
		const detail = (command: string) =>
			walkGitRun(command, { scope: "repo" }).details[0] ?? "";
		expect(detail(`cd ~; git --git-dir ${WORKTREE}/.git checkout x`)).toMatch(
			/^target=cd ~ /,
		);
		expect(detail("cd $X; git --work-tree=wt checkout x")).toMatch(
			/^target=--work-tree wt /,
		);
	});
});

describe("Command.writeTargets reads redirects, copies and deletes", () => {
	const targets = (command: string) =>
		walkMap(command, (c) =>
			c.writeTargets().map((t) => `${t.mode}:${t.target}`),
		);

	it("reads `<&` onto a name as no write (#1827)", () => {
		expect(targets("cat <&f")).toEqual([[]]);
	});

	it("reads `git rm`'s paths as deletes (#1827)", () => {
		expect(targets("git rm x")).toEqual([["delete:x"]]);
	});

	it("reads no in-place switch after `--` (#1827)", () => {
		expect(targets("sed s/a/b/ -- -i")).toEqual([[]]);
	});

	it("reads no destination from a cp with none, or an empty one (#1827)", () => {
		expect(targets("cp")).toEqual([[]]);
		expect(targets('cp a ""')).toEqual([[]]);
	});

	it("names a copy into a directory by its source's basename, masked where unread (#1827)", () => {
		expect(targets(`cp "$F" ${WORKTREE}/`)).toEqual([
			[`write:${WORKTREE}/${QUOTED}0\x01`],
		]);
		expect(targets(`cp -t ${WORKTREE} 'a b'`)).toEqual([
			[`write:${WORKTREE}/a b`],
		]);
	});
});

describe("joining a command's places across substitutions (#6174)", () => {
	const substitutionKinds = () => {
		const chain = parseCommand("x $(a) y", [], {}).chains.get(0);
		if (!chain) throw new Error("no substitution chain in x $(a) y");
		return chain.kinds;
	};

	it.each(["a=(1 2)", "x=1 a=(1 2)", "a=(1) b=(2)"])(
		"reads back an array that ends the command as typed: %s (#6787)",
		(command) => {
			const parsed = parseCommand(command, [], {});
			const chain = parsed.chains.get(0);
			if (!chain) throw new Error(`no chain in ${command}`);
			const joined = joinPlaces(placeSegments(parsed), chain, command);
			expect(joined?.textAt.map((at) => command.charAt(at)).join("")).toBe(
				command,
			);
		},
	);

	it("joins a place of 300k typed characters without overflowing the stack", () => {
		const long = Array.from({ length: 300_000 }, (_, k) => k);
		const first = {
			from: 0,
			to: 300_001,
			backtick: "plain" as const,
			textAt: long,
			backtickClose: undefined,
		};
		const second = {
			from: 300_003,
			to: 300_004,
			backtick: "plain" as const,
			textAt: [9],
			backtickClose: undefined,
		};
		const joined = joinPlaces(
			[first, second],
			{
				head: 0,
				members: [0, 1],
				openEnd: false,
				end: 1,
				kinds: substitutionKinds(),
			},
			"",
		);
		expect(joined?.textAt.length).toBe(300_000 + 2 + 1);
		expect(joined?.textAt.slice(-3)).toEqual([300_001, 300_002, 9]);
	});

	it("keeps the last member's backtick bound (#6507)", () => {
		const first = {
			from: 0,
			to: 1,
			backtick: null,
			textAt: [0, 1],
			backtickClose: undefined,
		};
		const second = {
			from: 3,
			to: 4,
			backtick: null,
			textAt: [3, 4],
			backtickClose: 9,
		};
		const closed = joinPlaces(
			[first, second],
			{
				head: 0,
				members: [0, 1],
				openEnd: false,
				end: 1,
				kinds: substitutionKinds(),
			},
			"",
		);
		expect(closed?.backtickClose).toBe(9);
		const text = "`a $(b; c` d";
		const open = joinPlaces(
			[
				{
					from: 1,
					to: 4,
					backtick: null,
					textAt: [1, 2, 3],
					backtickClose: 8,
				},
			],
			{
				head: 0,
				members: [0],
				openEnd: true,
				end: 0,
				kinds: substitutionKinds(),
			},
			text,
		);
		expect(open).toMatchObject({ to: 8, backtickClose: 8 });
	});
});

describe("re-emitting the typed text with edits at parsed places (#6139)", () => {
	it("keeps every byte no edit covers, and refuses overlapping edits", () => {
		const text = "a  'b c'\\\n d";
		expect(reemit(text, [])).toBe(text);
		expect(reemit(text, [{ from: 0, to: 3, put: "" }])).toBe("'b c'\\\n d");
		expect(
			reemit(text, [
				{ from: 4, to: 5, put: "x" },
				{ from: 4, to: 5, put: "x" },
			]),
		).toBe("a  'x c'\\\n d");
		expect(
			reemit(text, [
				{ from: 0, to: 4, put: "" },
				{ from: 3, to: 5, put: "" },
			]),
		).toBeNull();
	});

	it("round-trips quoting, heredocs and substitutions byte for byte, editing only the parsed place", () => {
		for (const [text, amp] of [
			["cat <<'E' &\n$x & `y`\nE\n", "<<'E' "],
			['echo "$(a \\"&\\" b) &" &', '" '],
			["x=$'\\t&' \\\n  y &", "y "],
			["{ a; } 2>&1 | b &", "b "],
		] as const) {
			expect(reemit(text, []), text).toBe(text);
			const at = text.lastIndexOf(amp) + amp.length;
			expect(text.charAt(at), text).toBe("&");
			const [placed] = backgroundPlaces(
				parseCommand(text, [], {}),
				parseCommand(text, [], {}).segments.length - 1,
			);
			expect(placed?.from, text).toBe(at);
			const out = reemit(text, [{ from: at, to: at + 1, put: ";" }]);
			expect(out, text).toBe(`${text.slice(0, at)};${text.slice(at + 1)}`);
		}
	});

	it("places each decoded character of a word where it was typed", () => {
		for (const command of [
			"a\\&b",
			"'x y'z",
			'"a\\"b\\$c"d',
			"$'ab'",
			'x"$(echo "q")"y',
		]) {
			const { segments, spans } = parseCommand(command, [], {});
			const word = (segments.at(-1) ?? "").trim();
			const typed = asWritten(word, spans);
			const { text, places } = literalPlaces(word, spans);
			expect(text, command).toBe(literal(word, spans).text);
			expect(
				places.map((p) => (p ? typed.slice(p[0], p[1]).at(-1) : "?")).join(""),
				command,
			).toBe(text);
		}
		const ansi = parseCommand("$'a\\nb'", [], {});
		const word = (ansi.segments.at(-1) ?? "").trim();
		expect(literalPlaces(word, ansi.spans).places).toEqual([null, null, null]);
	});
});

describe("the `&` that backgrounds a command, read where it was typed (#6139)", () => {
	const ampsOf = (command: string, holding: string) => {
		const parsed = parseCommand(command, [], {});
		const at = parsed.segments.findIndex((s) => s.includes(holding));
		return backgroundPlaces(parsed, at).map((a) => command.slice(0, a.from));
	};

	it("pairs no case pattern's `)` with the subshell around it (#6386)", () => {
		for (const command of [
			"( case x in x) npm run test;; esac ) &",
			"( case x in (x) npm run test;; esac ) &",
			"( case x in x) (npm run test);; esac ) &",
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([
				command.slice(0, -1),
			]);
	});

	it("finds the `&` ending the command's own list, past pipes and && links", () => {
		for (const [command, before] of [
			["npm run test &", "npm run test "],
			["a && npm run test &", "a && npm run test "],
			["npm run test 2>&1 | tee x &", "npm run test 2>&1 | tee x "],
			["npm run test $(echo x) &", "npm run test $(echo x) "],
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([before]);
		for (const command of [
			"sleep 1 & npm run test",
			"npm run test -- --shard=$(( 1 & 1 ))",
			"npm run test; echo &",
			"npm run test 2>&1",
			"npm run test &>log",
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([]);
	});

	it("finds the `&` of each group holding the command", () => {
		for (const [command, before] of [
			["(npm run test) &", "(npm run test) "],
			["(npm run test)& x", "(npm run test)"],
			["{ npm run test; } & echo", "{ npm run test; } "],
			["if x; then npm run test; fi &", "if x; then npm run test; fi "],
			["(a; npm run test) > log &", "(a; npm run test) > log "],
			["echo $(npm run test) &", "echo $(npm run test) "],
			['echo "$(npm run test && b &)"', 'echo "$(npm run test && b '],
			['echo "x `npm run test \\"a\\" &` y"', 'echo "x `npm run test \\"a\\" '],
		])
			expect(ampsOf(command, "npm run test"), command).toEqual([before]);
		expect(ampsOf("(npm run test &) &", "npm run test")).toEqual([
			"(npm run test ",
			"(npm run test &) ",
		]);
	});

	it("finds a for or select loop's `&` whatever its body's brackets (#6466)", () => {
		for (const command of [
			"for i in a b; do git push; done &",
			"for i in a b; { git push; } &",
			"for ((i=0;i<2;i++)) { git push; } &",
			"for i in a b\n\n{ git push; } &",
			"select i in a; { git push; } &",
			"for x { for y { git push; }; } &",
			"for x do\n{ git push; }\ndone &",
			"for i in $(echo a b); { git push; } &",
			"for i in a $(echo b) c\n{ git push; } &",
			"for i in `echo a b`; { git push; } &",
			"for x in a; { for y in $(echo b); { git push; }; } &",
			"for i in $(case x in a) echo b;; esac) c; { git push; } &",
		])
			expect(ampsOf(command, "git push"), command).toEqual([
				command.slice(0, -1),
			]);
	});

	it("finds the group's `&` past a NAME@() group under either extglob reading (#6424)", () => {
		for (const command of [
			"for i in a b; do f@() done; git push $i; done &",
			"{ sleep 1 & f@() }; git push; } &",
			"while :; do f@() done; git push; done &",
		])
			expect(ampsOf(command, "git push"), command).toEqual([
				command.slice(0, -1),
			]);
	});
});

describe("a `function NAME { … }` body's braces pair (#6385)", () => {
	it.each([
		["function f { x; }", 0, [1]],
		["function f { x; } 2>&1; f", 0, [1]],
		["function g { :; }; { a; } 2>&1", 2, [3]],
		["{ f@() }; git push; } 2>&1 | cat", 5, [6]],
	])(
		"ends the group around %s's segment %i at its closer",
		(command, segIdx, tails) => {
			expect(enclosingTails(parseCommand(command, [], {}), segIdx)).toEqual(
				tails,
			);
		},
	);

	it("walks the body's command from its own head", () => {
		expect(walkMap("function f { gh x; }", (c) => c.words[0])).toEqual(["gh"]);
	});
});

describe("a `function NAME` header walks as `NAME()` walks (#6427)", () => {
	it.each([
		["function f { case a in a) x;; b) git push;; esac; }", ["x", "git push"]],
		[
			"function f() { case a in a) x;; b) git push;; esac; }",
			["x", "git push"],
		],
		["function f() { x; }", ["x"]],
		["function f ( ) { x; }", ["x"]],
		["function f() ( x )", ["x"]],
		["function f\n{ x; }", ["x"]],
		["function a=b() { x; }", ["x"]],
		['echo "$(function f() { x; })"', ["x", `echo ${sent}`]],
	])("walks %s as its body's commands alone (#6430)", (command, runs) => {
		expect(walkedRuns(command)).toEqual(runs);
	});

	it("walks a call of the defined name as a command (#6430)", () => {
		const walked = (c: string) => walkMap(c, (cmd) => cmd.words.join(" "));
		expect(walked("f() { x; }; f")).toEqual(["x", "f"]);
		expect(walked("function f() { x; }; f")).toEqual(["x", "f"]);
	});

	it("reads it as `f() { … }` reads", () => {
		const walked = (c: string) => walkMap(c, (cmd) => cmd.words.join(" "));
		expect(walked("function f() { x; }")).toEqual(walked("f() { x; }"));
	});
});

describe("a heredoc or here-string a shell reads as its script (#6528)", () => {
	const scriptRuns = (command: string) =>
		walkMap(command, (c) =>
			c
				.runs()
				.map((r) => [r.words.join(" "), r.launched?.text ?? null] as const),
		).flat();

	it.each([
		["bash <<'EOF'\ngh x\ngit y\nEOF", "gh x\ngit y"],
		["env A=1 sh -s arg <<EOF\ngh x\ngit y\nEOF", "gh x\ngit y"],
		["bash 3<<'A' <<'B'\nnope\nA\ngh x\ngit y\nB", "gh x\ngit y"],
		["bash <<<'gh x; git y'", "gh x; git y"],
	])("walks %j's body as the shell's commands", (command, script) => {
		expect(scriptRuns(command)).toEqual([
			["gh x", script],
			["git y", script],
		]);
	});

	it.each([
		"cat <<'EOF'\ngh x\nEOF",
		"bash run.sh <<'EOF'\ngh x\nEOF",
		"bash <<'A' 3<<'B'\ntrue\nA\ngh x\nB",
		"bash <<'EOF' <run.sh\ngh x\nEOF",
	])("leaves %j's body unread", (command) => {
		expect(scriptRuns(command).map(([words]) => words)).not.toContain("gh x");
	});

	it("hands a git in the body to walkGit", () => {
		expect(walkGitRun("bash <<'EOF'\ngit checkout x\nEOF").calls).toHaveLength(
			1,
		);
	});
});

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

describe("a quoted backtick substitution (#6521)", () => {
	it("walks a quoted backtick heredoc's body in its scope, then the next command (#6521)", () => {
		expect(
			parseCommand('x="`cat <<EOF\n$(git a)\nEOF\n`"; git s', [], {}).segments,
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
			parseCommand(
				'x="`cat <<A <<B\n$(git a)\nA\n$(git b)\nB\n`"; git s',
				[],
				{},
			).segments,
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
			expect(parseCommand(backticks, [], {}).segments).toEqual(
				parseCommand(dollar, [], {}).segments,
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
			expect(parseCommand(command, [], {}).segments).toContain(" git push");
		},
	);

	it("reads a backtick span in a quoted parameter expansion as that expansion's, joining its lines (#6521)", () => {
		expect(
			parseCommand(
				`echo "\${x:-\`echo\ngit a \\"; git push; \\"\`}"; git s`,
				[],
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
		expect(parseCommand('x="`git log "a b"`"; git s', [], {}).segments).toEqual(
			[
				`${SCOPE_MARK}(`,
				`git log ${QUOTED}1\x01`,
				`${SCOPE_MARK})`,
				`x=${QUOTED}0\x01`,
				" git s",
			],
		);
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
					[],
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
				[],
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
		expect(parseCommand(backticks, [], {}).segments).toEqual(
			parseCommand(dollar, [], {}).segments,
		);
	});

	it("joins a backslash pair before a newline in backticks as bash's one-level pass leaves it (#6590)", () => {
		const { segments } = parseCommand(
			'git commit -m "`echo a\\\\\ngit push`"',
			[],
			{},
		);
		expect(segments).toContain("echo agit push");
		expect(segments).not.toContain("git push");
	});

	it("reads a backtick inside a quoted $(…) body as hiding its parenthesis (#6590)", () => {
		const { segments } = parseCommand(
			'x="$(echo `echo ) ; git push`)"; git s',
			[],
			{},
		);
		expect(segments).toContain(`x=${QUOTED}0\x01`);
		expect(segments).toContain(" git push");
		expect(segments).toContain(" git s");
	});

	it("reads the text after a closing backtick inside its outer double quote (#6590)", () => {
		const { segments } = parseCommand(
			'git commit -m "`echo\nfoo`; git push"',
			[],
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
			parseCommand("x=`echo a\\\\\ngit push`; git s", [], {}).segments,
		).toEqual(parseCommand("x=$(echo a\\\ngit push); git s", [], {}).segments);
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
			const { segments } = parseCommand(command, [], {});
			expect(segments).toEqual(parseCommand(twin, [], {}).segments);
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
		const push = placeSegments(parseCommand(command, [], {}))[4];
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
		const places = placeSegments(parseCommand(command, [], {}));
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
			const { segments } = parseCommand(backticks, [], {});
			expect(segments).toEqual(parseCommand(dollar, [], {}).segments);
			expect(segments.map((s) => s.trim())).not.toContain("git push");
		},
	);

	it("still walks the git push after an unescaped ; in the same body", () => {
		const { segments } = parseCommand(
			'git commit -m "`echo a;git push`"; git s',
			[],
			{},
		);
		expect(segments).toContain("git push");
	});
});

describe("a stdin script a shell inside another shell's script reads (#6565)", () => {
	const words = (command: string) =>
		walkMap(command, (c) => c.runs().map((r) => r.words.join(" "))).flat();

	it.each([
		"bash <<OUT\nbash <<IN\ngh x\nIN\nOUT",
		"bash <<OUT\nbash <<<'gh x'\nOUT",
		"bash <<<\"bash <<<'gh x'\"",
		"bash -c \"bash <<<'gh x'\"",
		"bash -c \"true; bash <<<'gh x'\"",
	])("walks %j down to the inner shell's command", (command) => {
		expect(words(command)).toContain("gh x");
	});

	it("leaves a nested body no shell reads unread", () => {
		expect(words("bash <<OUT\ncat <<IN\ngh x\nIN\nOUT")).not.toContain("gh x");
	});
	it("hands a script command with no fd-0 redirect its enclosing shell's stdin", () => {
		expect(words("bash -c \"true; bash\" <<<'gh x'")).toContain("gh x");
	});

	it.each([
		"bash -c \"bash </dev/null\" <<<'gh x'",
		"bash -c \"{ bash; } </dev/null\" <<<'gh x'",
		"bash -c \"f() { bash; }; f </dev/null\" <<<'gh x'",
	])(
		"hands no stdin to a script command whose fd 0 %j reads a file, unlike one with no fd-0 redirect (#6680)",
		(command) => {
			expect(words(command)).not.toContain("gh x");
		},
	);

	it.each([
		"bash -c \"f() { bash; }; f\" <<<'gh x'",
		"bash -c \"cat | bash\" <<<'gh x'",
		"bash -c \"echo | bash\" <<<'gh x'",
		"bash -c \"bash <&0\" <<<'gh x'",
		"bash -c \"bash 0<&0\" <<<'gh x'",
		"bash -c \"bash </dev/stdin\" <<<'gh x'",
		"bash -c \"{ bash; } <&0\" <<<'gh x'",
	])(
		"hands the script command in %j the enclosing stdin, erring to a read (#6680)",
		(command) => {
			expect(words(command)).toContain("gh x");
		},
	);

	it("still hands it that stdin where an earlier command drains it, erring to a read", () => {
		expect(words("bash -c \"cat; bash\" <<<'gh x'")).toContain("gh x");
	});
});

describe("a stdin a compound or a called function hands the shell inside it (#6660)", () => {
	const words = (command: string) =>
		walkMap(command, (c) => c.runs().map((r) => r.words.join(" "))).flat();

	it.each([
		"{ bash; } <<IN\ngh x\nIN",
		"{ bash; } <<<'gh x'",
		"( bash ) <<IN\ngh x\nIN",
		"while true; do bash; done <<IN\ngh x\nIN",
		"if true; then bash; fi <<IN\ngh x\nIN",
		"{ { bash; }; } <<IN\ngh x\nIN",
		"echo | { bash; } <<IN\ngh x\nIN",
		"f() { bash; }; f <<IN\ngh x\nIN",
		"function f { bash; }; f <<IN\ngh x\nIN",
		"f() { bash; } <<IN\ngh x\nIN\nf",
		"f() { bash; }; g() { f; }; g <<IN\ngh x\nIN",
		"bash <<OUT\n{ bash; } <<IN\ngh x\nIN\nOUT",
	])("walks %j down to the inner shell's command", (command) => {
		expect(words(command)).toContain("gh x");
	});

	it.each([
		"{ echo | bash; } <<IN\ngh x\nIN",
		"{ bash <f; } <<IN\ngh x\nIN",
		"{ f() { bash; }; } <<IN\ngh x\nIN\nf",
	])("leaves %j unread, its shell reading another stdin", (command) => {
		expect(words(command)).not.toContain("gh x");
	});
});

const lastRun = (command: string, over: Partial<WalkPorts> = {}) =>
	walkMap(
		command,
		(c) => c.words.map((w) => literal(w, c.spans).text),
		over,
	).at(-1);

const lastEval = (command: string) => {
	const script = walkMap(command, (c) =>
		c.runs().flatMap((run) => runScripts(run, c)),
	).at(-1)?.[0];
	return textIfRead(script);
};

describe("a -c script's caller scope takes the launch's own allexport (#6995)", () => {
	const callerAllexport = (command: string) =>
		walkMap(command, (c) => c.runs().flatMap((run) => runScripts(run, c)))
			.at(-1)
			?.at(0)?.callerScope?.allexport;

	it.each([
		["bash -a -c 'true'", true],
		["bash -c 'true'", false],
		["set -a; export SHELLOPTS; bash -c 'true'", true],
		["set -a; export SHELLOPTS; bash +a -c 'true'", false],
		["set -a; export SHELLOPTS; env -i bash -c 'true'", false],
	])("%s reads allexport as %s", (command, on) => {
		expect(callerAllexport(command)).toBe(on);
	});
});

describe("the walk reads a command held in an array or a variable as the words bash runs (#6818, #6827)", () => {
	it.each([
		[
			`a=(gh pr create --fill); "${braced("a[@]")}"`,
			["gh", "pr", "create", "--fill"],
		],
		[
			`a=(gh pr create --fill); ${braced("a[@]")}`,
			["gh", "pr", "create", "--fill"],
		],
		["a=(gh pr create); $a x", ["gh", "x"]],
		['a=(gh pr create); "$a" x', ["gh", "x"]],
		[`a=(gh pr create); "\${a[0]}" x`, ["gh", "x"]],
		[`a=(x gh); "\${a[1]}" pr`, ["gh", "pr"]],
		[`a=(gh "pr x" create); "${braced("a[@]")}"`, ["gh", "pr x", "create"]],
		[`a=(gh); a+=(pr create); "${braced("a[@]")}"`, ["gh", "pr", "create"]],
		[
			`declare -a a=(gh pr); "${braced("a[@]")}" create`,
			["gh", "pr", "create"],
		],
		[`s=pr; a=(gh "$s" create); "${braced("a[@]")}"`, ["gh", "pr", "create"]],
		['x="gh pr create --fill"; $x', ["gh", "pr", "create", "--fill"]],
		["x=gh; $x pr create", ["gh", "pr", "create"]],
		[
			`a=(gh pr); command "${braced("a[@]")}" create`,
			["command", "gh", "pr", "create"],
		],
		["x=gh; env A=1 $x pr", ["env", "A=1", "gh", "pr"]],
		["x=pr; gh $x create --fill", ["gh", "pr", "create", "--fill"]],
		[
			`a=(pr create); gh "${braced("a[@]")}" --fill`,
			["gh", "pr", "create", "--fill"],
		],
		['x="pr create"; gh "$x"', ["gh", "pr create"]],
		['gh "$u" create', ["gh", "$u", "create"]],
		['x=gh; command "$u" pr', ["command", "$u", "pr"]],
		['x="gh pr"; declare -x y=$x', ["declare", "-x", "y=$x"]],
		['x="/o s"; export d=$x', ["export", "d=$x"]],
		['x="1 gh"; env A=$x pr', ["env", "A=1", "gh", "pr"]],
		['x="a b"; [[ $x == "a b" ]]', ["[[", "$x", "==", "a b", "]]"]],
		['x="y=gh"; export $x; $y pr', ["gh", "pr"]],
		["y=gh; x=y; declare $x=pr; $y z", ["pr", "z"]],
	])("%s walks %j", (command, words) => {
		expect(lastRun(command)).toEqual(words);
	});

	it.each([
		`a=(gh pr *); "${braced("a[@]")}"`,
		`a=(gh pr {x,y}); "${braced("a[@]")}"`,
		`a=($(x) y); "${braced("a[@]")}"`,
		`a=(gh "$u"); "${braced("a[@]")}"`,
		`a=(gh); a=(git); "${braced("a[@]")}"`,
		`a+=(pr create); "${braced("a[@]")}"`,
		`a=(gh); a[1]=pr; "${braced("a[@]")}"`,
		`a=(gh "pr x"); $a; "\${a[1]}"`,
		`"\${b[@]}" pr`,
		'x="gh pr"; "$x" create',
		"{gh,pr} create",
	])(
		"leaves the head of %s as written, the array or value unknown",
		(command) => {
			const words = lastRun(command) ?? [];
			expect(words[0]).not.toBe("gh");
		},
	);

	it("resolves each element of an array of several elements, which bash splits (#6827)", () => {
		expect(
			walkMap(`a=(.git x); rm -rf ${braced("a[*]")} "${braced("a[@]")}"`, (c) =>
				c.words.slice(2).map((w) => c.resolveWord(w)),
			).at(-1),
		).toEqual([".git", "x", ".git", "x"]);
	});

	it("unwraps a wrapper to the head its array expands to (#6827)", () => {
		expect(
			walkMap(`a=(gh pr); nohup "${braced("a[@]")}" create`, (c) =>
				c.runs().map((r) => r.words.map((w) => literal(w, c.spans).text)),
			).at(-1),
		).toEqual([["gh", "pr", "create"]]);
	});

	it("splits an array expansion eval runs into its elements (#6827)", () => {
		expect(
			walkMap(`a=(gh pr create); eval "${braced("a[@]")}"`, (c) =>
				c.words.map((w) => settledWordText(w, c.spans, c.settleWord)),
			).at(-1),
		).toEqual(["eval", "gh", "pr", "create"]);
	});

	it("reads the eval text of a run, marked unread where a word cannot be read in full (#6866)", () => {
		expect(
			walkMap(
				`a=(gh pr create); eval "${braced("a[@]")}"; eval "$u"; ls`,
				(c) =>
					c
						.runs()
						.flatMap((run) => runScripts(run, c))
						.map(({ text, unread }) => ({ text, unread })),
			).slice(-3),
		).toEqual([
			[{ text: "gh pr create", unread: false }],
			[{ text: "$$", unread: true }],
			[],
		]);
	});

	it.each([
		[`IFS=:; y='a::b'; x=gh; eval "$x pr create" $y`, "gh pr create $$"],
		["IFS=:; y='pr::create'; eval gh $y", "gh $$"],
		["IFS=:; y='pr:create'; eval gh $y", "gh pr create"],
	])("reads %s's eval text as %j (#6845)", (command, text) => {
		expect(scriptTexts(command).at(-1)).toEqual([text]);
	});
});

describe("a script's whole text is read off the run that opened it (#6840, #6871)", () => {
	it.each([
		["the default run list (#6840)", []],
		["a judged run list (#6871)", ["gh"]],
	])(
		"reads a literal -c script whole, on its first run only, off %s",
		(_, judged) => {
			expect(
				walkMap(`bash -c 'x=gh; $x pr view; ls'`, (c) =>
					c
						.runs(judged)
						.map((run) => runScripts(run, c).map((script) => script.text)),
				),
			).toEqual([[["x=gh; $x pr view; ls"], []]]);
		},
	);

	it("reads each of two launches of the same script text whole (#6871)", () => {
		expect(
			walkMap(
				`find . -exec bash -c 'gh pr view' \\; -exec bash -c 'gh pr view' \\;`,
				(c) =>
					c
						.runs()
						.map((run) => runScripts(run, c).map((script) => script.text)),
			),
		).toEqual([[[], ["gh pr view"], ["gh pr view"]]]);
	});

	it.each([
		["eval 'ls'", false],
		["shopt -s lastpipe; eval 'ls'", true],
		[`s='ls'; bash -c "$s"`, false],
		[`s='ls'; bash -O lastpipe -c "$s"`, true],
		["bash -c 'eval ls'", false],
		["bash -O lastpipe -c 'eval ls'", true],
		["bash -c 'shopt -s lastpipe; eval ls'", true],
		[`bash -c 'bash -c "shopt -s lastpipe; eval ls"'`, true],
		[`bash -c 'shopt -s lastpipe; bash -c "eval ls"'`, false],
	])("re-walks %s's text with lastpipe %s (#6904)", (command, lastpipe) => {
		expect(
			walkMap(command, (c) => c.runs().flatMap((run) => runScripts(run, c)))
				.flat()
				.find((script) => script.text === "ls")?.launch.lastpipe,
		).toBe(lastpipe);
	});
});

describe("a scalar copied from a whole array expansion settles to the elements bash joins (#6832)", () => {
	it.each([
		`a=(gh pr create); x="${braced("a[*]")}"; $x`,
		`a=(gh pr create); x="${braced("a[@]")}"; $x`,
		`a=(gh pr create); x=${braced("a[*]")}; $x`,
		`a=(gh pr create); x=${braced("a[@]")}; $x`,
	])("%s walks gh pr create", (command) => {
		expect(lastRun(command)).toEqual(["gh", "pr", "create"]);
	});

	it.each([
		`x="\${b[*]}"; $x pr`,
		`a=(gh "$u"); x="${braced("a[*]")}"; $x`,
		`a=(gh pr); x="${braced("a[*]")}"; "$x" create`,
		`a=(gh pr create); x="${braced("a[*]")}"; IFS=:; $x`,
	])("leaves the head of %s as written, the value unknown", (command) => {
		expect((lastRun(command) ?? [])[0]).not.toBe("gh");
	});

	it.each([
		[`a=(gh pr create); x="${braced("a[*]")}"; eval "$x"`, "gh pr create"],
		[`a=(gh pr create); x=${braced("a[*]")}; eval "$x"`, "gh pr create"],
		[
			`a=(gh pr create); IFS=:; x="${braced("a[@]")}"; eval "$x"`,
			"gh pr create",
		],
		[
			`a=(gh pr create); IFS=:; x="${braced("a[*]")}"; eval "$x"`,
			"gh:pr:create",
		],
		[
			`[ -n "$u" ] && IFS=:; a=(gh pr); x="${braced("a[*]")}"; eval "$x"`,
			"gh pr",
		],
		[
			`read IFS; a=(gh pr create); x="${braced("a[*]")}"; eval "$x"`,
			"gh pr create",
		],
		[`x="\${b[*]}"; eval "$x"`, null],
	])("reads %s's eval text as %j", (command, text) => {
		expect(lastEval(command)).toEqual(text);
	});
});

describe("an unquoted expansion splits on the IFS the walk tracks (#6845)", () => {
	it.each([
		["IFS=:; x=gh:pr:create; $x", ["gh", "pr", "create"]],
		["IFS=:; x=gh:pr:; $x", ["gh", "pr"]],
		['IFS=": "; x="gh : pr:create"; $x', ["gh", "pr", "create"]],
		["IFS=$'\\t'; x=$'gh\\tpr'; $x", ["gh", "pr"]],
		['IFS=:; x="gh pr create"; $x', ["gh pr create"]],
		['IFS=; x="gh pr create"; $x', ["gh pr create"]],
		["IFS=+-/; x=gh,pr; $x", ["gh,pr"]],
		["IFS=a-c; x=gh_b_pr; $x", ["gh_b_pr"]],
		['while IFS= read -r l; do :; done; x="gh pr"; $x', ["gh", "pr"]],
		[
			`IFS=:; y="gh:pr:create"; a=($y); "${braced("a[@]")}"`,
			["gh", "pr", "create"],
		],
		[`y="gh pr"; a=($y); "${braced("a[@]")}" create`, ["gh", "pr", "create"]],
		[`IFS=:; a=(gh pr create); ${braced("a[*]")}`, ["gh", "pr", "create"]],
		['x="a ;"; IFS=:; echo $x', ["echo", "a ;"]],
	])("%s walks %j", (command, words) => {
		expect(lastRun(command)).toEqual(words);
	});

	it.each(["IFS=:; x=:gh:pr; $x", "IFS=:; x=gh::pr; $x"])(
		"leaves %s, which splits an empty field, unknown",
		(command) => {
			expect((lastRun(command) ?? [])[0]).toBe("$x");
		},
	);

	it.each([
		['IFS=:; x="a:b"; rm $x', null],
		['IFS=$1; x="a:b"; rm $x', null],
		['IFS=,; x="a:b"; rm $x', "a:b"],
	])("resolves %s's argument to the path %j", (command, path) => {
		expect(walkMap(command, (c) => c.resolveWord("$x")).at(-1)).toBe(path);
	});
});

describe("a value holding ;, $ or a quote settles to the fields bash splits it into (#6977)", () => {
	it.each([
		['x="create ;"; gh pr $x', ["gh", "pr", "create", ";"]],
		["x='create ;'; gh pr $x", ["gh", "pr", "create", ";"]],
		['x="create \\;"; gh pr $x', ["gh", "pr", "create", "\\;"]],
		['x="gh pr create ;"; $x', ["gh", "pr", "create", ";"]],
		["x='a;b|c&d(e)<f>`g`'; echo $x", ["echo", "a;b|c&d(e)<f>`g`"]],
		["x='npm run test -- $HOME'; $x", ["npm", "run", "test", "--", "$HOME"]],
		[`x="npm -- --x='y'"; $x`, ["npm", "--", "--x='y'"]],
		[`x='say "hi"'; $x`, ["say", '"hi"']],
		['x="a ;"; echo "$x"', ["echo", "a ;"]],
		[
			`a=(-exec gh \\;); find . "${braced("a[@]")}"`,
			["find", ".", "-exec", "gh", ";"],
		],
		[`a=("a;b" '$y'); echo ${braced("a[*]")}`, ["echo", "a;b", "$y"]],
		[`y="pr create"; a=(gh $y); "${braced("a[@]")}"`, ["gh", "pr", "create"]],
		[
			`y="-exec gh pr create ;"; a=($y); find . "${braced("a[@]")}"`,
			["find", ".", "-exec", "gh", "pr", "create", ";"],
		],
		[
			`b=(gh pr create); a=("\${b[@]}"); "${braced("a[@]")}"`,
			["gh", "pr", "create"],
		],
		[`b=(p q r); a=("x\${b[@]}y"); "${braced("a[@]")}"`, ["xp", "q", "ry"]],
	])("%s walks %j", (command, words) => {
		expect(lastRun(command)).toEqual(words);
	});

	it.each([
		'x="a* ;"; echo $x',
		"shopt -s extglob; x='@(g)h pr'; echo $x",
		"x='+(g)h'; echo $x",
		"x='!(g)h'; echo $x",
	])("leaves %s's value unknown, a glob deciding its fields", (command) => {
		expect(lastRun(command)?.at(-1)).toBe("$x");
	});

	it("leaves an array unknown whose element splits on positional parameters the walk does not hold", () => {
		expect(lastRun(`set -- gh pr; a=("$@"); "${braced("a[@]")}"`)?.at(-1)).toBe(
			`${braced("a[@]")}`,
		);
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

describe("an eval or bash -c argument whose settled value holds shell syntax is read as the text bash parses (#6852)", () => {
	const lastScript = (command: string) => {
		const script = walkMap(command, (c) =>
			c.runs().flatMap((run) => runScripts(run, c)),
		)
			.at(-1)
			?.at(-1);
		return textIfRead(script);
	};
	const lastSettled = (command: string) =>
		walkMap(command, (c) => c.words.map((w) => c.settleWord(w))).at(-1);

	it.each([
		[`x='$y'; eval $x`, "$y"],
		[`x='a;gh pr create'; eval $x`, "a;gh pr create"],
		[`x='$(gh pr create)'; eval echo $x`, "echo $(gh pr create)"],
		[`x='y=gh; $y pr create'; eval "$x"`, "y=gh; $y pr create"],
		[`x='y=gh;  $y pr'; eval $x`, "y=gh; $y pr"],
		[`x='a;b'; y=$x; eval "$y"`, "a;b"],
		[`eval '$y;'"$u"`, null],
		[`x='a *'; eval $x`, null],
		[`x='a;b'; IFS=:; eval $x`, "a;b"],
		[`x='a;b'; IFS=:; eval "$x"`, "a;b"],
		[`x=\\$y; eval "$x"`, "$y"],
		[`x='a;gh pr create'; bash -c "$x"`, "a;gh pr create"],
	])("reads %s's script as %j", (command, text) => {
		expect(lastScript(command)).toEqual(text);
	});

	it("leaves a word bash does not parse again unsettled", () => {
		expect(lastSettled(`x='$y'; $x "$x"`)).toEqual([null, null]);
	});

	it.each([
		[`a=(pr create); x=:"\${a[@]}"; gh "$x"`, ":pr create"],
		[`a=(p q); x=/tmp/"\${a[@]}"; cd "$x"`, "/tmp/p q"],
	])(
		"stores an assigned %s's array elements joined by a space, as bash does",
		(command, last) => {
			expect(lastSettled(command)?.at(-1)).toEqual(last);
		},
	);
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

describe("a declaration builtin expands every argument before it assigns a scalar (#7208)", () => {
	it.each([
		[
			`y=gh; v="ls -l"; declare y=$v w=$y; $w pr create`,
			["gh", "pr", "create"],
		],
		["y=gh; export y=ls w=$y; $w pr create", ["gh", "pr", "create"]],
		["f() { y=gh; local y=ls w=$y; $w pr create; }", ["gh", "pr", "create"]],
		["y=gh; readonly y=ls w=$y; $w pr create", ["gh", "pr", "create"]],
		["y=gh; typeset y=ls w=$y; $w pr create", ["gh", "pr", "create"]],
		["y=gh; declare y=ls b=($y); $b pr create", ["gh", "pr", "create"]],
		["a=ls; declare a=(gh) w=$a; $w pr create", ["gh", "pr", "create"]],
		["y=ls; declare y=gh w=$y; $y pr create", ["gh", "pr", "create"]],
		["f() { y=gh; local y w=$y; $w pr create; }", ["gh", "pr", "create"]],
	])("%s walks %j", (command, words) => {
		expect(lastRun(command)).toEqual(words);
	});
});

describe("an assignment list assigns each name before the next value expands (#7208)", () => {
	it("walks v=gh; y=$v w=$y; $w pr create as gh pr create", () => {
		expect(lastRun("v=gh; y=$v w=$y; $w pr create")).toEqual([
			"gh",
			"pr",
			"create",
		]);
	});
});

describe("an eval text read only in part (#6839)", () => {
	it.each([
		[`x=a; eval "$y; x=b"; echo $x`, null],
		[`x=a; eval "$y; z=b"; echo $x`, "a"],
	])("%s reads $x after the eval as %j", (command, value) => {
		expect(
			walkMap(command, (c) => [c.words[0], c.resolveWord("$x")]).filter(
				([head]) => head === "echo",
			),
		).toEqual([["echo", value]]);
	});
});

describe("local assigns nothing outside a function (#7244)", () => {
	it.each([
		["y=gh; local y=ls w=$y; $w pr create", ["$w", "pr", "create"]],
		["y=gh; local y=ls w=$y; $y pr create", ["gh", "pr", "create"]],
		["w=gh; local w; $w pr create", ["gh", "pr", "create"]],
		[`w=ls; eval 'local w=gh'; $w pr create`, ["ls", "pr", "create"]],
		["f() { y=gh; local y=ls w=$y; $w pr create; }", ["gh", "pr", "create"]],
		["w=ls; function f { local w=gh; $w pr create; }", ["gh", "pr", "create"]],
		[`w=ls; f() { eval 'local w=gh'; $w pr create; }`, ["gh", "pr", "create"]],
		[`x=gh; f() { eval "declare x"; $x pr create; }`, ["$x", "pr", "create"]],
		[
			`w=ls; f() { eval 'eval "local w=gh"'; $w pr create; }`,
			["gh", "pr", "create"],
		],
	])("%s walks %j", (command, words) => {
		expect(lastRun(command)).toEqual(words);
	});
});

describe("the first command of a function f { body reads as in the body (#7254)", () => {
	const openers = ["f() {", "function f {"];
	const cwds = (command: string) =>
		walkMap(command, (c) => c.cwds, { isDir: () => true });

	it.each(openers)(
		"replays no called body at the definition, unlike at a call to it (#7046): g() { export $x=1; }; x=A; %s g; }; x=B",
		(open) => {
			expect(
				walkMap(
					`g() { export $x=1; }; x=A; ${open} g; }; x=B`,
					(c) => c.words.map((w) => literal(w, c.spans).text).join(" "),
					replayPorts(true),
				),
			).toEqual(["export $x=1", "g"]);
		},
	);

	it.each(openers)(
		"reads a later-defined cd function as shadowing the body's cd: %s cd /o; x; }; cd() { :; }; f",
		(open) => {
			expect(cwds(`${open} cd /o; x; }; cd() { :; }; f`)[1]).toEqual([
				"",
				"/start",
			]);
		},
	);

	it.each(openers)(
		"doubts the directory after the body's call to a cd-ing function: g() { cd /o; }; %s g; x; }",
		(open) => {
			expect(cwds(`g() { cd /o; }; ${open} g; x; }`).at(-1)).toEqual([
				"",
				"/start",
			]);
		},
	);

	it.each(openers)(
		"reads a cd function the body's call defines as shadowing the next cd: g() { cd() { :; }; }; %s g; cd /o; x; }",
		(open) => {
			expect(
				cwds(`g() { cd() { :; }; }; ${open} g; cd /o; x; }`).at(-1),
			).toEqual(["", "/start"]);
		},
	);
});

describe("a prefix assignment outlives the builtin that exports or freezes its name (#7248)", () => {
	const pushed = (command: string) => {
		const run = walkGitWith(
			command,
			{ subs: ["push"], noun: "push", scope: "repo" },
			{},
		);
		return { tree: run.calls[0]?.tree, logged: run.logged };
	};

	it.each([
		[
			`export D=${WORKTREE}; D=${SHARED} export D; cd /b; cd "$D"; git push`,
			SHARED,
		],
		[`export D=${WORKTREE}; cd /b; cd "$D"; git push`, WORKTREE],
		[
			`export GIT_DIR=${WORKTREE}/.git; GIT_DIR=${SHARED}/.git export GIT_DIR; git push`,
			SHARED,
		],
	])("%s walks %s", (command, tree) => {
		expect(pushed(command)).toEqual({ tree, logged: [] });
	});

	it.each([
		["w=ls; w=gh export w; $w pr create", ["gh", "pr", "create"]],
		["w=ls; w=gh export -p w; $w pr create", ["gh", "pr", "create"]],
		["w=ls; w=gh export v w; $w pr create", ["gh", "pr", "create"]],
		["w=ls; w=gh readonly w; $w pr create", ["gh", "pr", "create"]],
		["w=ls; w=gh declare -x w; $w pr create", ["gh", "pr", "create"]],
		["w=ls; w=gh typeset -rx w; $w pr create", ["gh", "pr", "create"]],
		["w=gh; w=ls export w=gh; $w pr create", ["gh", "pr", "create"]],
		["w=gh; w=ls export v; $w pr create", ["gh", "pr", "create"]],
		["w=gh; w=ls export -n w; $w pr create", ["gh", "pr", "create"]],
		["w=gh; w=ls declare w; $w pr create", ["gh", "pr", "create"]],
		["w=gh; w=ls declare -p w; $w pr create", ["gh", "pr", "create"]],
		["w=gh; w=ls declare -gx w; $w pr create", ["$w", "pr", "create"]],
		["w=gh; w=ls export -f w; $w pr create", ["$w", "pr", "create"]],
		["w=gh; w=ls declare +x w; $w pr create", ["$w", "pr", "create"]],
		["w=gh; v=ls; w=$v export v=gh w; $w pr create", ["ls", "pr", "create"]],
		["w=ls; w=gh v=$w export v; $v pr create", ["gh", "pr", "create"]],
		["w=g; w+=h export w; $w pr create", ["$w", "pr", "create"]],
		["w=g; w+=h v=$w export v; $v pr create", ["$v", "pr", "create"]],
	])("%s walks %j", (command, words) => {
		expect(lastRun(command)).toEqual(words);
	});
});

describe("a declaration builtin's assignment whose value holds a space settles its name (#6842)", () => {
	it.each([
		`v="gh pr create"; declare y="$v"; $y`,
		`v="gh pr create"; export y="$v"; $y`,
		`v="gh pr create"; export y=$v; $y`,
		`v="gh pr create"; readonly y="$v"; $y`,
		`x="gh pr create"; declare y=$x; $y`,
		`f() { v="gh pr create"; local y="$v"; $y; }`,
		`"export" y="gh pr create"; $y`,
		`\\declare y="gh pr create"; $y`,
		`v="gh pr create"; typeset y="$v"; $y`,
		`v="gh pr create"; declare -- y="$v"; $y`,
	])("%s walks gh pr create", (command) => {
		expect(lastRun(command)).toEqual(["gh", "pr", "create"]);
	});

	it.each([
		[`a=(gh pr create); export x="\${a[*]}"; eval "$x"`, "gh pr create"],
		[`v="gh pr create"; declare y="$v"; eval "$y"`, "gh pr create"],
		[`x='a;gh pr create'; export y="$x"; eval "$y"`, "a;gh pr create"],
		[`x='a;gh pr create'; declare y=$x; eval "$y"`, "a;gh pr create"],
		[`x='a;gh pr create'; export y=$x; eval "$y"`, "a;gh pr create"],
		[`f() { x='a;gh pr create'; local y="$x"; eval "$y"; }`, "a;gh pr create"],
		[`x='$z'; export y=$x; z='gh pr create'; eval $y`, "$z"],
	])("reads %s's eval text as %j", (command, text) => {
		expect(lastEval(command)).toEqual(text);
	});

	it.each([
		`v="gh pr create"; x=q; export "$o" y="$v"; eval "$x"`,
		`v="gh pr create"; x=q; declare $o y="$v"; eval "$x"`,
	])(
		"leaves %s's eval text unknown past an unsettled option word",
		(command) => {
			expect(lastEval(command)).toBeNull();
		},
	);

	it.each([
		`v="q y=gh"; command export y=$v; $y pr create`,
		`v="q y=gh"; builtin export y=$v; $y pr create`,
		`v="q y=gh"; e=export; $e y=$v; $y pr create`,
		`v="q y=gh"; "export" y=$v; $y pr create`,
		`v="q y=gh"; \\export y=$v; $y pr create`,
	])(
		"splits %s's value as bash does under a head not written bare",
		(command) => {
			expect(lastRun(command)).toEqual(["gh", "pr", "create"]);
		},
	);

	it("leaves the name unknown under an expanded head whose arguments stay typed", () => {
		expect(
			lastRun(`v="q y=gh"; e=export; $e y=$v; $y pr create`, {
				typedArgs: true,
			}),
		).toEqual(["$y", "pr", "create"]);
	});
});

describe("a head behind a wrapper expands as the bare head does, its arguments typed (#7191)", () => {
	it.each([
		["x=rm; $x -rf $d", ["rm", "-rf", "$d"]],
		["x=rm; command $x -rf $d", ["command", "rm", "-rf", "$d"]],
		["w=command; x=rm; $w $x -rf $d", ["command", "rm", "-rf", "$d"]],
		["x=rm; sudo -u $u $x $d", ["sudo", "-u", "$u", "rm", "$d"]],
		["x=rm; FOO=1 command $x $d", ["command", "rm", "$d"]],
	])("reads %s as %j", (command, words) => {
		expect(lastRun(`d=/x; u=me; ${command}`, { typedArgs: true })).toEqual(
			words,
		);
	});
});

describe("Command.callers (#6409)", () => {
	it("names the call segments a replayed body runs under, outermost first", () => {
		const seen = walkMap(
			"f() { x; }; g() { f; }; g",
			(c) => [c.words[0], c.segIdx, c.callers] as const,
			replayPorts(true),
		);
		const at = (word: string) => seen.find(([w]) => w === word)?.[1];
		expect(
			seen.filter(([w, , callers]) => w === "x" && callers.length > 0),
		).toEqual([["x", at("x"), [at("g"), at("f")]]]);
		expect(seen.filter(([w]) => w === "g")).toEqual([["g", at("g"), []]]);
	});

	it("is empty on a default walk, which replays no call", () => {
		expect(
			walkMap("f() { x; }; f", (c) => c.callers, replayPorts(false)).flat(),
		).toEqual([]);
	});
});
