// @vitest-environment node

import { describe, expect, it } from "vitest";
import { noop } from "./noop.js";
import { dollarBrace } from "./sh-quote.mts";
import { parseCommand, walkCommands } from "./shell-parse.js";
import {
	buildPorts,
	headCwds,
	INTEGER_WRITES,
	walkMap,
} from "./shell-parse-testkit.ts";

describe("Command.cwd — the directory the walk's command runs in (mantahostels#3453)", () => {
	it("walks no command out of the quote characters between a split script's quotes (#6591)", () => {
		expect(headCwds(`bash -c 'cd /b\n'"true\ngh y"`)).toEqual([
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
			expect(headCwds(command).at(-1)).toBe(placed);
		},
	);

	it("reads a split script's lines past its ANSI-C quote as the quote they sit in (#6519)", () => {
		expect(headCwds(`bash -c $'cd /b\ntrue'"\ncd \\x2fc\ngh y"`).at(-1)).toBe(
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
			const ghs = headCwds(command).filter((c) => c.startsWith("gh="));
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
			const ghs = headCwds(command).filter((c) => c.startsWith("gh="));
			expect(ghs.join(" ")).toBe(placed);
		},
	);

	it("reads a split script quoted as echo's argument past a continued quote as echo's text, not a script (#6564)", () => {
		const ghs = headCwds(`echo 'x\ny' bash -c 'cd /c\ngh z'; gh x`).filter(
			(c) => c.startsWith("gh="),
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command, "/start", vars).at(-1)).toBe(placed);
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
			expect(headCwds(command).at(-1)).toBe(placed);
		},
	);

	it("reports the cd a split script's subshell opens on as a command of its own (#6518)", () => {
		expect(headCwds("env -C /e bash -c 'cd b\ngh y'")).toEqual([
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
			expect(headCwds(command).at(-1)).toBe("gh=");
		},
	);

	it.each([
		["cd /tmp && { f() { :; }; } & gh x", "gh=/start"],
		["g() { cd /tmp; }; g && { h() { :; }; } & gh x", "gh=/start"],
		["{ cd() { :; }; h() { :; }; } & cd /tmp; gh x", "gh=/tmp"],
	])(
		"keeps the directory past the same list with no extglob-named group, which every reading runs in the background, %s (#6493)",
		(command, placed) => {
			expect(headCwds(command).at(-1)).toBe(placed);
		},
	);

	it.each([
		["g() { f@() { :; }\nh() { cd /x; }\nh; gh x\n}", "gh="],
		["g() { f() { :; }\nh() { cd /x; }\nh; gh x\n}", "gh=/start"],
	])(
		"makes the directory unknown past a function body only where an extglob-named group moves its end, leaving that reading's ends untrusted, %s (#6513)",
		(command, placed) => {
			expect(headCwds(command).at(-1)).toBe(placed);
		},
	);

	it("makes the directory unknown after a cd defined in a segment that also opens an extglob-named function (#6463)", () => {
		const command =
			"shopt -s extglob\nfunction cd { f@() } & f@() { :; }; for i in 1; do cd /tmp; gh x; done";
		expect(headCwds(command).at(-1)).toBe("gh=");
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
			`function f { function cd { :; }; }; : <<EOF\n${dollarBrace(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; : <<EOF\n${dollarBrace("|f;")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; cd /a <<EOF\n${dollarBrace(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; : <<"EOF"\n${dollarBrace(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=/tmp",
		],
		[
			`function f { function cd { :; }; }; { :; } <<EOF\n${dollarBrace(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; { cd /a; } <<EOF\n${dollarBrace(" f; ")}\nEOF\ncd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; if :; then :; fi > ${dollarBrace(" f; ")}; cd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; case x in x) :;; esac <<<${dollarBrace(" f; ")}; cd /tmp; gh x`,
			"gh=",
		],
		[
			"function f { function cd { :; }; }; { :; } > /dev/null; cd /tmp; gh x",
			"gh=/tmp",
		],
		[
			`function f { function cd { :; }; }; x=${dollarBrace(" f; ")}; cd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; echo "${dollarBrace(" f; ")}"; cd /tmp; gh x`,
			"gh=",
		],
		[
			`function f { function cd { :; }; }; { cd /a; } <<<'${dollarBrace(" f; ")}'; cd /tmp; gh x`,
			"gh=/tmp",
		],
		[
			`function f { function cd { :; }; }; case '${dollarBrace(" f; ")}' in x) :;; esac; cd /tmp; gh x`,
			"gh=/tmp",
		],
	])(
		"shadows cd from a definition nested in one segment only once its owner runs, %s (#6463, #6474)",
		(command, placed) => {
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it("moves on a cd no command before it may redefine, an EXIT trap included (#6451)", () => {
		expect(headCwds("cd /tmp; eval 'echo hi'; gh x").at(-1)).toBe("gh=/tmp");
		expect(headCwds("e=echo; $e hi; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(headCwds("trap 'rm -f t' EXIT; cd /tmp; gh x").at(-1)).toBe(
			"gh=/tmp",
		);
		expect(headCwds("trap -- 'rm -f t' 0; cd /tmp; gh x").at(-1)).toBe(
			"gh=/tmp",
		);
		expect(headCwds("(eval 'cd() { :; }'); cd /tmp; gh x").at(-1)).toBe(
			"gh=/tmp",
		);
		expect(headCwds("echo eval; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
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
			expect(headCwds(`${lead}; gh z`).at(-1)).toBe("gh=");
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
			expect(headCwds(`${lead}; gh z`).at(-1)).toBe("gh=/start");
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
			expect(headCwds(`${lead}; gh z`).at(-1)).toBe(want);
		},
	);

	it("makes the directory unknown inside and after an eval whose quote runs past its line (#6714)", () => {
		expect(headCwds(`eval "bash -c 'cd /b\ngh y'"; gh z`).slice(-2)).toEqual([
			"gh=",
			"gh=",
		]);
		expect(headCwds(`eval "cd /b\ngh y"; gh z`).slice(-2)).toEqual([
			"gh=",
			"gh=",
		]);
		expect(headCwds(`eval 'cd /b\ngh y'; gh z`).slice(-2)).toEqual([
			"gh=",
			"gh=",
		]);
		expect(
			headCwds(`X='a; cd /c'; eval "bash -c 'echo '\\"\\$X\\"'\ngh y'"`).at(-1),
		).toBe("gh=");
	});

	it("makes the directory unknown inside an eval in a command substitution and keeps it after (#6714)", () => {
		expect(
			headCwds(`echo "$(eval 'cd /b\ngh y')"; gh z`).filter((c) =>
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
		`printf -v "${dollarBrace("UNSET_6604")}[cd]" false; cd /usr`,
		`read "${dollarBrace("UNSET_6604")}" <<<false; cd /usr`,
		'read -a "$UNSET_6604" <<<false; cd /usr',
		'printf -v"$UNSET_6604" false; cd /usr',
		'printf "-v$UNSET_6604" false; cd /usr',
		'printf -v x -v "$UNSET_6604" false; cd /usr',
		'wait -np "$UNSET_6604"; cd /usr',
		'wait -p "$UNSET_6604"; cd /usr',
		`declare -n r=${dollarBrace("UNSET_6604")}; r[cd]=false; cd /usr`,
		'declare "$UNSET_6604"; cd /usr',
		'getopts a "$UNSET_6604"; cd /usr',
		`: ${dollarBrace("BASH_ALIASES[cd]:=false")}; cd /usr`,
		"(( BASH_ALIASES[cd]=0 )); cd /usr",
	])(
		"makes the directory unknown after a cd a write that may reach BASH_ALIASES precedes, %s (#6604)",
		(lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		"echo $(( $X )); cd /usr",
		"echo $(( X + 1 )); cd /usr",
		"echo $[ X ]; cd /usr",
		"[[ 1 -eq $X ]]; cd /usr",
		"[[ X -eq 1 ]]; cd /usr",
		`a=(1); : ${dollarBrace("a[$X]")}; cd /usr`,
		"a[X]=1; cd /usr",
		"n=1; echo $(( n + X )); cd /usr",
		"n=m; echo $(( n )); cd /usr",
		"let $X; cd /usr",
		"n=1; n=$X m=$((n)); cd /usr",
		"declare -i n=$X; cd /usr",
	])(
		"makes the directory unknown after a cd when arithmetic on a value the walk does not know precedes it, %s (#6608)",
		(lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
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
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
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
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=/usr");
		},
	);

	it.each([
		'declare -i x; read --an x <<<"$X"; cd /usr',
		'declare -i x; read -r --an x <<<"$X"; cd /usr',
	])(
		"moves on a cd after a read bash refuses for a --led option word, %s (#6964)",
		(lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=/usr");
		},
	);

	it.each([
		'read -- "$UNSET_6604" <<<false; cd /usr',
		'read -r - "$UNSET_6604" <<<false; cd /usr',
	])(
		"makes the directory unknown after a cd a read operand hides, once - or -- ends the options, %s (#6964)",
		(lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each(INTEGER_WRITES)(
		"makes the directory unknown after a cd when a write to a name with the integer attribute evaluates an unknown value, %s (#6736)",
		(lead) => {
			expect(headCwds(`${lead}; cd /usr; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each(INTEGER_WRITES)(
		"makes a split bash -c script's directory unknown after a cd when a write to a name with the integer attribute evaluates an unknown value, %s (#6736)",
		(lead) => {
			expect(headCwds(`bash -c '${lead}\ncd /usr\ngh x'`).at(-1)).toBe("gh=");
		},
	);

	it("keeps a name's integer attribute past the subshell that gave it, erring towards doubt (#6736)", () => {
		expect(headCwds("(declare -i n); n=$X; cd /usr; gh x").at(-1)).toBe("gh=");
		expect(headCwds("(declare -i n); n=5; cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(
			headCwds("bash -c '(declare -i n)\nn=$X\ncd /usr\ngh x'").at(-1),
		).toBe("gh=");
		expect(
			headCwds("bash -c '(declare -i n)\nn=5\ncd /usr\ngh x'").at(-1),
		).toBe("gh=/usr");
	});

	it("moves a split bash -c script on a cd after a known number is written to a name with the integer attribute (#6736)", () => {
		expect(headCwds("bash -c 'declare -i n; n=5\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=/usr",
		);
	});

	it("carries a name's integer attribute across a split bash -c script's lines (#6736)", () => {
		expect(headCwds("bash -c 'declare -i n\nn=$X\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=",
		);
		expect(headCwds("bash -c 'declare -i n\nn=5\ncd /usr\ngh x'").at(-1)).toBe(
			"gh=/usr",
		);
	});

	it("reads a declaring command's expanded arguments for the integer attribute, as bash does (#6736, #6827)", () => {
		expect(headCwds("x=n; declare -i $x; n=5; cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(headCwds('x="-i n"; declare $x; n=5; cd /usr; gh x').at(-1)).toBe(
			"gh=/usr",
		);
		expect(
			headCwds('declare -i n; x="-v n"; printf $x %s "$X"; cd /usr; gh x').at(
				-1,
			),
		).toBe("gh=");
	});

	it("moves on a cd after a known number is written to a name with the integer attribute (#6736)", () => {
		expect(headCwds("declare -i n; n=5; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(headCwds("declare -ia a=(1 2); a+=(3); cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(
			headCwds("declare -i n; for n in 1 2; do :; done; cd /usr; gh x").at(-1),
		).toBe("gh=/usr");
		expect(
			headCwds(`declare -i n; : ${dollarBrace("n:=5")}; cd /usr; gh x`).at(-1),
		).toBe("gh=/usr");
	});

	it("moves on a cd after arithmetic on values the walk knows to be numbers (#6608)", () => {
		expect(headCwds("n=1; n=$((n+1)); cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(headCwds("n=2; [[ $n -eq 2 ]]; cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(headCwds("n=1; let n=n+1; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(headCwds("declare -i n=5; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(headCwds("let n=5; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(
			headCwds(`a=(1); : ${dollarBrace("a[0]")}; cd /usr; gh x`).at(-1),
		).toBe("gh=/usr");
		expect(headCwds("echo $(( 16#ff + 0x1F )); cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
		expect(
			headCwds("echo $(( X )); cd /usr; gh x", "/start", { X: "3" }).at(-1),
		).toBe("gh=/usr");
	});

	it("moves on a cd after a write that names its target and misses BASH_ALIASES (#6604)", () => {
		expect(headCwds("x[1]=false; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(headCwds("printf -v y false; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(headCwds("read y <<<false; cd /usr; gh x").at(-1)).toBe("gh=/usr");
		expect(headCwds('unset "$v"; cd /usr; gh x').at(-1)).toBe("gh=/usr");
		expect(headCwds("(BASH_ALIASES[cd]=false); cd /usr; gh x").at(-1)).toBe(
			"gh=/usr",
		);
	});

	it("moves on a cd after an unquoted substitution whose heredoc body holds a $(( line (#6799)", () => {
		expect(headCwds("echo $(cat <<E\n$((\nE\n); cd /a; git push").at(-1)).toBe(
			"git=/a",
		);
		expect(
			headCwds(
				"echo $(alias cd=true; cat <<E\n$((\nE\ntrue); cd /a; git push",
			).at(-1),
		).toBe("git=/a");
		expect(headCwds("x=`cat <<E\n$((\nE\n`; cd /a; git push").at(-1)).toBe(
			"git=/a",
		);
	});

	it("loses the directory past a cd after arithmetic around a substitution, whose output it evaluates (#6799)", () => {
		expect(headCwds("(( $(echo x) )); cd /a; git push").at(-1)).toBe("git=");
		expect(
			headCwds("[[ $(cat f; echo 1) -eq 1 ]]; cd /a; git push").at(-1),
		).toBe("git=");
	});

	it("keeps the directory through a function's definition, and moves on a cd no function shadows (#6434)", () => {
		expect(headCwds("cd() { :; }; gh x").at(-1)).toBe("gh=/start");
		expect(headCwds("f() { :; }; cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(headCwds("(cd() { :; }); cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
		expect(headCwds("cd /tmp; gh x").at(-1)).toBe("gh=/tmp");
	});

	it.each([
		[";", "f() { :; ( cd() { :; } ); }; f; cd /tmp"],
		[
			"a case clause's ;;",
			"f() { case x in y) :;; x) ( cd() { :; } );; esac; }; f; cd /tmp",
		],
		["a newline", "f() { :\n( cd() { :; } ); }; f; cd /tmp"],
		["&&", "f() { : && ( cd() { :; } ); }; f; cd /tmp"],
		["||", "f() { : || ( cd() { :; } ); }; f; cd /tmp"],
		["|", "f() { : | ( cd() { :; } ); }; f; cd /tmp"],
		["|&", "f() { : |& ( cd() { :; } ); }; f; cd /tmp"],
		["&", "f() { : & ( cd() { :; } ); }; f; cd /tmp"],
		["(", "f() { ( ( cd() { :; } ) ); }; f; cd /tmp"],
		[
			"a case pattern's )",
			"f() { case x in x) ( cd() { :; } );; esac; }; f; cd /tmp",
		],
		["a backtick", "f() { x=`( cd() { :; } )`; }; f; cd /tmp"],
		["!", "f() { ! ( cd() { :; } ); }; f; cd /tmp"],
		["$", "f() { x=$( cd() { :; } ); }; f; cd /tmp"],
		["<", "f() { cat <( cd() { :; } ); }; f; cd /tmp"],
		[">", "f() { tee >( cd() { :; } ); }; f; cd /tmp"],
	])(
		"reads a ( after %s as a subshell, paired with the body-level f() { cd() { :; }; }; f; cd /tmp case (#7352)",
		(_, lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=/tmp");
		},
	);

	it.each([
		["a double quote", 'f() { x="$( cd() { :; } )"; }; f; cd /tmp'],
		[
			"a parameter default",
			`f() { x=${dollarBrace("y:-$( cd() { :; } )")}; }; f; cd /tmp`,
		],
		["a backtick in a double quote", 'f() { x="`cd() { :; }`"; }; f; cd /tmp'],
		["a heredoc body", "f() { cat <<E\n$( cd() { :; } )\nE\n}; f; cd /tmp"],
	])(
		"reads a substitution inside %s as a subshell, paired with the body-level f() { cd() { :; }; }; f; cd /tmp case (#7524)",
		(_, lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=/tmp");
		},
	);

	it("drops the directory past an arithmetic over a substitution, whose printed text bash evaluates again (#7524, #7761)", () => {
		expect(
			headCwds(
				"f() { x=$(( $( cd() { :; }; echo 1 ) )); }; f; cd /tmp; gh x",
			).at(-1),
		).toBe("gh=");
	});

	it.each([
		["a word", "f() { echo ( cd() { :; } ); }; f; cd /tmp"],
		["a redirect's &", "f() { echo 2>& ( cd() { :; } ); }; f; cd /tmp"],
	])(
		"reads a ( after %s, a line bash refuses, as no subshell, paired with the body-level f() { cd() { :; }; }; f; cd /tmp case (#7352)",
		(_, lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		["a substitution's )", "f() { x=$(:) ( cd() { :; } ); }; f; cd /tmp"],
		["$$", "f() { echo $$( cd() { :; } ); }; f; cd /tmp"],
	])(
		"reads a ( after %s, a line bash refuses, as a subshell, paired with the body-level f() { cd() { :; }; }; f; cd /tmp case (#7352)",
		(_, lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=/tmp");
		},
	);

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
		`f() { cd() { :; }; }; cd "${dollarBrace("d")}"; cd /tmp`,
		"f() { coproc ( cd() { :; } ); }; f; cd /tmp",
		"f() { coproc NAME ( cd() { :; } ); }; f; cd /tmp",
		"f() { coproc { cd() { :; }; }; }; f; cd /tmp",
		"f() { coproc NAME { cd() { :; }; }; }; f; cd /tmp",
		"f() { coproc { function cd { :; }; }; }; f; cd /tmp",
		"f() { coproc NAME { function cd { :; }; }; }; f; cd /tmp",
		"f() { time -p ( cd() { :; } ); }; f; cd /tmp",
	])(
		"moves on a cd whose shadowing definition never runs in this shell, %s (#6437, #6491, #7351, #7520)",
		(lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=/tmp");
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
		`f() { cd() { :; }; }; ${dollarBrace("b:-f")}; cd /tmp`,
		"f() { cd() { :; }; }; {,f}; cd /tmp",
		"f() { cd() { :; }; }; source x.sh; cd /tmp",
		"trap f DEBUG; f() { cd() { :; }; }; cd /tmp",
		"f() { cd() { :; }; }; mapfile -C f -c 1 < x; cd /tmp",
		"f() { cd() { :; }; }\nshopt -s expand_aliases\nalias x=f\nx\ncd /tmp",
		"shopt -s extglob\nf() { cd() { :; }; }\n@(f)\ncd /tmp",
		"tr''ap f DEBUG; f() { cd() { :; }; }; cd /tmp",
		`t=tr; ${dollarBrace("t")}ap f DEBUG; f() { cd() { :; }; }; cd /tmp`,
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
		"alias coproc=time\nf() { coproc { cd() { :; }; }; }; f; cd /tmp",
		"f() { function cd { coproc { :; } }; }; f; cd /tmp",
		"f() { for ((i = 0; i < 1; i++)); do cd() { :; }; done; }; f; cd /tmp",
	])(
		"makes the directory unknown once a body that shadows cd may have run, %s (#6437, #6491, #6648, #7520)",
		(lead) => {
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
		},
	);

	it.each([
		"f() { cd() { :; }; }; g() { f; cd /tmp; gh x; }; g",
		"f() { cd() { :; }; }; g() { cd /tmp; gh x; }; f; g",
	])(
		"makes a function body's directory unknown after a cd any definition may shadow, %s (#6437)",
		(command) => {
			expect(headCwds(command).find((c) => c.startsWith("gh="))).toBe("gh=");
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
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=/tmp");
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
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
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
			expect(headCwds(command).find((c) => c.startsWith("gh="))).toBe(
				"gh=/tmp",
			);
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
			expect(headCwds(command).find((c) => c.startsWith("gh="))).toBe("gh=");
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
			expect(headCwds(command).find((c) => c.startsWith("gh="))).toBe("gh=");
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
			expect(headCwds(`${lead}; git push`).at(-1)).toBe("git=/tmp");
		},
	);

	it.each([
		"trap f DEBUG; f() { cd() { :; }; }; cd /tmp",
		"f() { cd() { :; }; }; trap f EXIT INT; cd /tmp",
		"f() { cd() { :; }; }; trap f; cd /tmp",
		"f() { cd() { :; }; }; trap() { f; }; trap x EXIT; cd /tmp",
		"f() { cd() { :; }; }; command() { f; }; command trap x EXIT; cd /tmp",
		`f() { cd() { :; }; }; trap y EXIT >"${dollarBrace(" f; ")}"; cd /tmp`,
		`f() { cd() { :; }; }; x=${dollarBrace(" f; ")} trap y EXIT; cd /tmp`,
		`f() { cd() { :; }; }; cd /x >"${dollarBrace("| f; ")}"; cd /tmp`,
		`f() { cd() { :; }; }; trap "${dollarBrace("x")}" EXIT; cd /tmp`,
		"f() { cd() { :; }; }; trap x EXI?; cd /tmp",
		"if true; then cd() { :; }; fi && : | cat; cd /tmp",
		"f() { cd() { :; }; }; f && :; cd /tmp",
	])(
		"makes the directory unknown once a body that shadows cd may have run, %s (#6452)",
		(lead) => {
			expect(headCwds(`${lead}; git push`).at(-1)).toBe("git=");
		},
	);

	it.each([
		[`trap y EXIT <<E\n${dollarBrace(" f; ")}\nE`, "gh="],
		[`trap y EXIT <<E\n${dollarBrace("| f; ")}\nE`, "gh="],
		[`trap y EXIT <<'E'\n${dollarBrace(" f; ")}\nE`, "gh=/tmp"],
		[`trap y EXIT <<E\n\\${dollarBrace(" f; ")}\nE`, "gh=/tmp"],
		[`trap y EXIT <<E\n\\\\${dollarBrace(" f; ")}\nE`, "gh="],
		[`trap y EXIT <<E\n\\\\\\${dollarBrace(" f; ")}\nE`, "gh=/tmp"],
		["trap y EXIT <<E\n$\\\\{ f; }\nE", "gh=/tmp"],
	])(
		"reads a funsub in a heredoc body only where its delimiter is unquoted and its $ unescaped, %s (#6477, #6511)",
		(lead, placed) => {
			expect(
				headCwds(`f() { cd() { :; }; }; ${lead}\ncd /tmp; gh x`).at(-1),
			).toBe(placed);
		},
	);

	it.each([
		[`echo \\${dollarBrace(" f ")}`, "gh=/tmp"],
		[`echo "\\${dollarBrace(" f; ")}"`, "gh=/tmp"],
		[`echo \\\\${dollarBrace(" f; ")}`, "gh="],
		[`echo "\\\\${dollarBrace(" f; ")}"`, "gh="],
		[`echo \\\\\\${dollarBrace(" f ")}`, "gh=/tmp"],
		[`echo "\\\\\\${dollarBrace(" f; ")}"`, "gh=/tmp"],
	])(
		"reads a funsub on the command line only where its $ is unescaped, %s (#6555)",
		(lead, placed) => {
			expect(
				headCwds(`f() { cd() { :; }; }; ${lead}; cd /tmp; gh x`).at(-1),
			).toBe(placed);
		},
	);

	it.each([
		[`echo <<E\n\\${dollarBrace("x@P")}\nE`, "gh=/tmp"],
		[`echo <<E\n\\\\${dollarBrace("x@P")}\nE`, "gh="],
		[`echo "\\${dollarBrace("x@P")}"`, "gh=/tmp"],
		[`echo "\\\\${dollarBrace("x@P")}"`, "gh="],
		["echo a@P}", "gh=/tmp"],
		[`echo \\${dollarBrace("x@P")}`, "gh=/tmp"],
		[`echo \\\\${dollarBrace("x@P")}`, "gh="],
		[`echo "${dollarBrace('a["]"]@P')}"`, "gh="],
		[`echo "${dollarBrace("a[']']@P")}"`, "gh="],
		[`echo "${dollarBrace('a["}"]@P')}"`, "gh="],
	])(
		"reads a prompt expansion only where its $ is unescaped, %j (#6555)",
		(lead, placed) => {
			expect(
				headCwds(`f() { cd() { :; }; }; ${lead}\ncd /tmp; gh x`).at(-1),
			).toBe(placed);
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
			expect(headCwds(`${lead}; git push`).at(-1)).toBe("git=");
		},
	);

	it.each([
		["command -v cd", "git=/start"],
		["cd /tmp; command -pV cd", "git=/tmp"],
	])(
		"keeps the directory through a command lookup, which runs nothing, %s (#6452)",
		(lead, cwd) => {
			expect(headCwds(`${lead}; git push`).at(-1)).toBe(cwd);
		},
	);

	it('keeps the directory through cd "", which stays put (#301)', () => {
		expect(headCwds('cd ""; gh x').at(-1)).toBe("gh=/start");
	});

	it("keeps the directory through a case pattern's unopened )", () => {
		expect(headCwds("cd /a; case x in x) true;; esac; gh x").at(-1)).toBe(
			"gh=/a",
		);
	});

	it("keeps an unknown directory unknown through a relative cd", () => {
		expect(headCwds("cd -; cd b; gh x").at(-1)).toBe("gh=");
	});

	it("hands a nested walk's caller back its own cwd and assignments", () => {
		const parsed = parseCommand('D=/x; cd /a; gh x; cd "$D"; gh y', {});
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
