// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import {
	ghRuns,
	parseCommand,
	unwrapArgv,
	walkCommands,
} from "./shell-parse.js";
import { buildPorts, INTEGER_WRITES, walkMap } from "./shell-parse-testkit.ts";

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
		[`bash -c $'X=/c; bash -c \\'cd /b; cd "$X"; gh y\\''`, ""],
		[`bash -a -c $'X=/c; bash -c \\'cd /b; cd "$X"; gh y\\''`, "/c"],
		[`bash -a +a -c $'X=/c; bash -c \\'cd /b; cd "$X"; gh y\\''`, ""],
	])(
		"walks an inline -c script's cd in the child scope its launch builds: %s (#6995, #7849)",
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
		["flock /l -c 'cd /x; env -C $PWD find . -x'", ["/x"]],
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

	it.each([
		'eval "cd /x"; find . -x',
		'eval "cd /"; find . -x',
		'eval "cd /missing"; find . -x',
		'a; b; eval "cd /x" || find . -x',
		String.raw`eval "\cd /x"; find . -x`,
		'c && eval "cd /x"; find . -x',
		'a && eval "cd /x" && find . -x; find . -x',
		"X=$X; cd $X; find . -x",
		"cd /usr; cd $PWD; find . -x",
	])(
		"places a -c string's later run where the bare walk places it: %s (#7755)",
		(script) => {
			const vars = { X: "/x", PWD: "/p" };
			expect(runDirs(`flock /l -c '${script}'`, vars)?.at(-1)).toEqual(
				runDirs(script, vars)?.at(-1),
			);
		},
	);

	it("makes a -c string's later run's directory unknown after code that may cd, and keeps it after an eval that reads as none (#6714)", () => {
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
		`a=(1); : ${dollarBrace("a[$X]")}; cd /; find . -x`,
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
		expect(parseCommand(command, {}).segments).toHaveLength(1);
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
		"bash -c 'n=/usr; eval n=/a; cd $n; gh x'",
		"bash -c 'n=/usr; $f n; cd $n; gh x'",
		"bash -c 'n=/usr; read $m n; cd $n; gh x'",
		"bash -c 'n=/usr; printf -v n[0] /a; cd $n; gh x'",
		`bash -c 'n=/usr; read "n[0]"; cd $n; gh x'`,
	])(
		"doubts a -c script's name a command may write through: %s (#7148)",
		(command) => {
			expect(ghRunDirs(command)).toEqual([["", "/start"]]);
		},
	);

	it.each([
		["bash -c 'n=/usr; foo read n; cd $n; gh x'", "/usr"],
		["bash -c 'n=/usr; declare n=/a; cd $n; gh x'", "/a"],
		["bash -c 'n=/usr; readonly n=/a; cd $n; gh x'", "/a"],
	])(
		"reads a -c script's name a command writes, or cannot, as bash does: %s (#7755)",
		(command, dir) => {
			expect(ghRunDirs(command)).toEqual([[dir]]);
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
		["cd /missing && f@() { true; f@() } && gh x", ["", "/missing", "/start"]],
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
		['bash -c "tee $D"_x', `tee ${dollarBrace("D")}_x`],
		["bash -c tee\\ $D\\_x", `tee ${dollarBrace("D")}_x`],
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

	it.each([
		[["sh", "-c", "find . -exec tsc \\;"], [["tsc"]]],
		[
			["sh", "-c", "find . -exec tsc \\; -exec rm {} \\;"],
			[["tsc"], ["rm", "{}"]],
		],
		[["flock", "l", "-c", "find . -exec tsc \\;"], [["tsc"]]],
		[["watch", "find . -exec tsc \\;"], [["tsc"]]],
	])(
		"ends an argv's script find -exec at its \\;, %j (#7495)",
		(argv, runs) => {
			expect(
				unwrapArgv(argv)
					.slice(1)
					.map((r) => r.words),
			).toEqual(runs);
		},
	);

	it("keeps an argv's \\; word as written, ending no find -exec (#7495)", () => {
		const argv = ["find", ".", "-exec", "tsc", "\\;"];
		expect(unwrapArgv(argv).map((r) => r.words)).toEqual([argv]);
	});

	it("decodes a backslash in an argv's script word as the shell would (#7495)", () => {
		expect(unwrapArgv(["sh", "-c", "cd a\\ b && tsc"])[0]?.words).toEqual([
			"cd",
			"a b",
		]);
	});

	it("keeps a backslash in an argv's own word as written (#7495)", () => {
		expect(unwrapArgv(["npx", "t\\sc"])[0]?.words).toEqual(["npx", "t\\sc"]);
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
		["flock /l -c 'X=/; read X; cd $X; find . -x'", {}],
		["X=/; flock /l -c 'cd $X; find . -x'", { X: "/x" }],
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
		const parsed = parseCommand(`flock /l -c 'cd /a; gh x'`, {});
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
		const parsed = parseCommand(command, {});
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
		const parsed = parseCommand(command, {});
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
