// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import { asWritten, parseCommand, unwrap } from "./shell-parse.js";
import {
	bracket,
	replayPorts,
	shown,
	substitutionRuns,
	walkedRuns,
	walkLeadingAndWords,
	walkMap,
	walkWritten,
} from "./shell-parse-testkit.ts";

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
		const { spans } = parseCommand(command, {});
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
		const { spans } = parseCommand(command, {});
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
		[`a[${dollarBrace("x:-]")}]=1 rm x`, ["rm", "x"]],
		[`a[${dollarBrace("x:-{")}]=1 rm x`, ["rm", "x"]],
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
			`a[${dollarBrace("x:-]")} y]=1 git push`,
			[`a[${dollarBrace("x:-]")} y]=1`],
			["git", "push"],
		],
		[
			`a[${dollarBrace("x#]")} y]=1 git push`,
			[`a[${dollarBrace("x#]")} y]=1`],
			["git", "push"],
		],
		[
			`a[${dollarBrace("x/]/")} y]=1 git push`,
			[`a[${dollarBrace("x/]/")} y]=1`],
			["git", "push"],
		],
		[
			`a[${dollarBrace("x:-[")} y]=1 git push`,
			[`a[${dollarBrace("x:-[")} y]=1`],
			["git", "push"],
		],
		[
			`a[${dollarBrace("x[0]")} y]=1 git push`,
			[`a[${dollarBrace("x[0]")} y]=1`],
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
});
