// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import { walkMap } from "./shell-parse-testkit.ts";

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
		"x='*'\nalias coproc= $x\ncd /a; gh x",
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
		`f() { cd /o; }; echo "${dollarBrace("!arr[@]")}"; x`,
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
		`f() { cd /o; }; [[ ${dollarBrace("#a[@]")} -eq 0 ]]; x`,
		`f() { cd /o; }; [[ ${dollarBrace("#s")} -gt 3 ]]; x`,
		"f() { cd /o; }; printf -v 'a[0]' 1; x",
		"f() { cd /o; }; [[ -v 'a[0]' ]]; x",
		"f() { cd /o; }; cat <<EOF\n[[ $n -eq 1 ]]\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\na[i]=1\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\n((count > 0))\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\n\\$((n+1))\nEOF\nx",
		"f() { cd /o; }; cat <<EOF\n$\\\\((n+1))\nEOF\nx",
		`f() { cd /o; }; echo "${dollarBrace("@:$#")}"; x`,
		`f() { cd /o; }; echo "${dollarBrace("s:-d")}"; x`,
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
		`shopt -s expand_aliases\nf() { cd /o; }\nn=BASH_ALI\ndeclare -n r=${dollarBrace("n")}ASES\nr[y]=f\ny\nx`,
		`f() { cd /o; }; printf -v 'a[${dollarBrace(" f; ")}]' 1; x`,
		`f() { cd /o; }; v='a[${dollarBrace(" f; ")}]'; echo $((v)); x`,
		`f() { cd /o; }; PS4='${dollarBrace(" f; ")}'; set -x; :; x`,
		'f() { cd /o; }; read "$n"; x',
		'f() { cd /o; }; read -a "$n"; x',
		'f() { cd /o; }; printf -v "$n" f; x',
		'f() { cd /o; }; export "$n=1"; x',
		"f() { cd /o; }; declare -i v=w; x",
		"f() { cd /o; }; x=$'a[\\x24{ f; }]'; echo $((x)); x",
		"f() { cd /o; }; PS4=$'\\x24{ f; }'; set -x; :; x",
		`f() { cd /o; }; p=$'\\x24{ f; }'; echo "${dollarBrace("p@P")}"; x`,
		"f() { cd /o; }; read v <<< 'a'; echo $((v)); x",
		`f() { cd /o; }; d=\\$; v="a[$d{ f; }]"; let v; x`,
		`f() { cd /o; }; echo ${dollarBrace("!v")}; x`,
		`f() { cd /o; }; echo ${dollarBrace("a[i]")}; x`,
		"f() { cd /o; }; [[ $v -eq 1 ]]; x",
		"f() { cd /o; }; echo $[v]; x",
		"f() { cd /o; }; set -o xtrace; :; x",
		"f() { cd /o; }; set -eo xtrace; :; x",
		"f() { cd /o; }; set -euox pipefail; :; x",
		"f() { cd /o; }; shopt -so xtrace; :; x",
		`f() { cd /o; }; echo "${dollarBrace("s:v")}"; x`,
		`f() { cd /o; }; echo "${dollarBrace("a[@]:v")}"; x`,
		"f() { cd /o; }; b=([v]=1); x",
		'f() { cd /o; }; test -v "$n"; x',
		"f() { cd /o; }; echo $(( (v) )); x",
		'f() { cd /o; }; wait -p "$n" $!; x',
		"f() { cd /o; }; a[v]=1; x",
		'f() { cd /o; }; set "$o"; x',
		'f() { cd /o; }; shopt -s "$o"; x',
		'f() { cd /o; }; [[ "$v" -eq 1 ]]; x',
		`f() { cd /o; }; [[ ${dollarBrace("v")} -eq 1 ]]; x`,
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
		`f() { cd /o; }; echo "${dollarBrace("@:v")}"; x`,
		"f() { cd /o; }; cat <<EOF\n$((v))\nEOF\nx",
		'f() { cd /o; }; [[ -v "$n" ]]; x',
		`f() { cd /o; }; echo "${dollarBrace("@:$#-n")}"; x`,
		`f() { cd /o; }; echo "${dollarBrace("a[$#+i]")}"; x`,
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
