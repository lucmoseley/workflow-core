// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import { heredocEnd, Lexer, parseHeredocDelimiter } from "./shell-lexer.js";
import { asWritten, parseCommand, walkCommands } from "./shell-parse.js";
import {
	buildPorts,
	FIRST_QUOTED,
	placedTexts,
	shown,
	walkedRuns,
	walkMap,
} from "./shell-parse-testkit.ts";
import { literal } from "./shell-words.js";

describe("walkCommands", () => {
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
		["a substitution", 'echo "x $[ 1 + $(gh search issues y) ]"'],
		["a quote, then a command", `echo "x $[ ' ]" ' ]"; gh search issues y`],
	])(
		"hands over the command from a double-quoted $[ … ] holding %s (#7456)",
		(_name, command) => {
			expect(walkedRuns(command)).toContain("gh search issues y");
		},
	);

	it("runs nothing from a quote nested in a double-quoted $[ … ] (#7456)", () => {
		expect(
			walkedRuns(`true || echo "x $[ ' ]"; gh search issues y; echo ' ]"`),
		).not.toContain("gh search issues y");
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
			).toEqual(["cat", `git commit -m ${FIRST_QUOTED}`, after]);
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
			const { spans } = parseCommand(command, {});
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
		const parsed = parseCommand("echo `gh x` && echo `gh y", {});
		expect(asWritten(parsed.masked, parsed.spans)).toBe(
			"echo `gh x` && echo `gh y",
		);
	});

	it("moves the conditional past a quoted $(…)'s segments (#3375)", () => {
		expect(parseCommand('a || x="$(gh y)" && b', {}).conditional).toBe(1);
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
		["f() { x=gh; }; x=git; f && $x pr create --fill &", null],
		["f() { x=gh; }; x=git && f && $x &", null],
		["f() { x=gh; }; c && x=git && f && $x &", null],
		["x=hub; f() { x=gh; }; f & $x", "hub"],
		["x=hub; f() { x=gh; }; f && d & $x", "hub"],
		["x=hub; f() { x=gh; }; f && $x & wait; $x", "hub"],
		["x=hub; f() { x=gh; }; c && f | d && $x &", "hub"],
	])(
		"reads a function's writes for the rest of its own backgrounded list alone: %s (#7488)",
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
		[`x=gh; ${dollarBrace("x:-zz")}`, "gh"],
		[`x=gh; ${dollarBrace("x-zz")}`, "gh"],
		[`x=gh; ${dollarBrace("x:+zz")}`, "zz"],
		[`x=gh; ${dollarBrace("x+zz")}`, "zz"],
		[`y=gh; x=1; ${dollarBrace("x:+$y")}`, "gh"],
		[`y=gh; x=1; ${dollarBrace(`x:+${dollarBrace("y")}`)}`, "gh"],
		[`y=gh; x=1; ${dollarBrace(`x:+${dollarBrace("x:+$y")}`)}`, "gh"],
		[`c && x=gh; ${dollarBrace("x:-zz")}`, null],
		[`c && x=gh; ${dollarBrace("x:+zz")}`, null],
		[dollarBrace("x:-zz"), null],
		[`x=1; ${dollarBrace("x:+'zz'")}`, null],
		[`x=1; ${dollarBrace("x:+~")}`, null],
		[`x=1; ${dollarBrace("x:+*")}`, null],
		[`x=1; ${dollarBrace("x:+$1")}`, null],
		[`x=gh; ${dollarBrace("x:-$(date)")}`, null],
	])("reads %s through its operator as %s (#7042)", (command, settled) => {
		expect(
			walkMap(command, (c) => c.settleWord(c.words.at(-1) ?? "")).at(-1),
		).toBe(settled);
	});

	it("reads an operator on a name eval has emptied as unknown or empty, where x=gh reads it as its operand (#7042)", () => {
		const command = `x=gh; eval x=; gh pr ${dollarBrace("x:+view")}`;
		expect([null, ""]).toContain(
			walkMap(command, (c) => c.settleWord(c.words.at(-1) ?? "")).at(-1),
		);
	});

	it("splits an unquoted operand into fields (#7042)", () => {
		expect(
			walkMap(`x=1; echo ${dollarBrace("x:+a b")}`, (c) => c.words).at(-1),
		).toEqual(["echo", "a", "b"]);
	});

	it("lets a callback accumulate across segments", () => {
		let n = 0;
		walkCommands(
			parseCommand("a && b && c", {}),
			() => {
				n++;
			},
			buildPorts(),
		);
		expect(n).toBe(3);
	});
});
