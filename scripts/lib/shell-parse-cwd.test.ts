// @vitest-environment node

import { describe, expect, it } from "vitest";
import { asWritten, parseCommand } from "./shell-parse.js";
import {
	headCwds,
	SHARED,
	walkMap,
	writtenSegments,
} from "./shell-parse-testkit.ts";
import { literal } from "./shell-words.js";

describe("Command.cwd — the directory the walk's command runs in (mantahostels#3453)", () => {
	it("seeds from the payload's cwd, else this process's own", () => {
		expect(headCwds("gh x")).toEqual(["gh=/start"]);
		expect(headCwds("gh x", null)).toEqual([`gh=${SHARED}`]);
	});

	it("keeps a quoted substitution's cd off a pipeline or background neighbour (#6406)", () => {
		expect(headCwds('echo "$(cd /x | git push)"')).toContain("git=/start");
		expect(headCwds('echo "$(cd /x & git push)"')).toContain("git=/start");
		expect(headCwds('echo "$(cd /x && git push)"')).toContain("git=/x");
	});

	it("moves after a cd, absolute or relative, and not before the cd's own callback", () => {
		expect(headCwds("cd /a && cd b/c && gh x")).toEqual([
			"cd=/start",
			"cd=/a",
			"gh=/a/b/c",
		]);
	});

	it("moves to the operand after a cd's --, and loses the cwd on a bare cd -- (#7420)", () => {
		expect(headCwds("cd -- /a && gh x")).toEqual(["cd=/start", "gh=/a"]);
		expect(headCwds("cd -- && gh x")).toEqual(["cd=/start", "gh="]);
	});

	it("reads a cd's word before its own prefix assignment (#5087)", () => {
		expect(headCwds('D=/d cd "$D"; gh x')).toEqual(["cd=/start", "gh="]);
		expect(headCwds('D=/d cd "$D"; gh x', "/start", { D: "/e" })).toEqual([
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
		expect(headCwds('D=/x; cd "$D" && gh x')).toEqual(["cd=/start", "gh=/x"]);
		expect(headCwds("cd ~/n && gh x", "/start", { HOME: "/home/u" })).toEqual([
			"cd=/start",
			"gh=/home/u/n",
		]);
		expect(
			headCwds('cd ~/"a/b"/.. && gh x', "/start", { HOME: "/home/u" }).at(-1),
		).toBe("gh=/home/u/a/b/..");
		expect(headCwds("cd '~' && gh x").at(-1)).toBe("gh=/start/~");
	});

	it.each([
		'q && X=/c; cd "$X"; gh y',
		'q || X=/c; cd "$X"; gh y',
		'if [ -n "$Y" ]; then X=/c; fi; cd $X; gh y',
		'case $Y in a) X=/c;; esac; cd "$X"; gh y',
		'while q; do X=/c; done; cd "$X"; gh y',
		'for i in $L; do X=/c; done; cd "$X"; gh y',
		'X=/d; for i in $L; do X=/c; done; cd "$X"; gh y',
		'f() { if q; then X=/c; fi; cd "$X"; gh y; }',
		'f() { case $Y in a) X=/c;; esac; cd "$X"; gh y; }',
		'f() if q; then X=/c; else cd "$X"; gh y; fi',
	])("doubts an assignment the walk may skip: %s (#6815, #7259)", (command) => {
		expect(headCwds(command).at(-1)).toBe("gh=");
		expect(headCwds(command, "/start", { X: "/e" }).at(-1)).toBe("gh=");
	});

	it.each([
		['X=/c; cd "$X"; gh y', "gh=/c"],
		['X=/c && cd "$X"; gh y', "gh=/c"],
		['{ X=/c; }; cd "$X"; gh y', "gh=/c"],
		['(X=/c; cd "$X"; gh y)', "gh=/c"],
		['q && (X=/c; cd "$X"; gh y)', "gh=/c"],
		['for i in $L; do X=/c; cd "$X"; gh y; done', "gh=/c"],
		['q || true; X=/c; cd "$X"; gh y', "gh=/c"],
		['f() { X=/c; cd "$X"; gh y; }', "gh=/c"],
	])("keeps a sure assignment sure: %s (#6815)", (command, cwd) => {
		expect(headCwds(command).at(-1)).toBe(cwd);
	});

	const walkFromCd = <T>(
		command: string,
		isDir: (p: string) => boolean,
		fn: Parameters<typeof walkMap<T>>[1],
	) => walkMap(command, fn, { vars: { PWD: "/p", OLDPWD: "/o" }, isDir });
	const headsAtCwd = (command: string, isDir: (p: string) => boolean) =>
		walkFromCd(
			command,
			isDir,
			(c) => `${literal(c.words[0] ?? "", c.spans).text}=${c.cwd}`,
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
			expect(headCwds(command, "/start", { X: "/e" }).at(-1)).toBe(cwd);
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

	it.each([
		["eval 'c && cd /x' && echo", true, [null, null]],
		["eval 'c && cd /x' && echo", false, [null, null]],
		["eval 'c && cd /x'; echo", true, [null, null]],
		["eval 'c && cd /x'; echo", false, [null, null]],
		["eval 'c' && echo", true, ["/p", "/o"]],
	])(
		"keeps PWD and OLDPWD unknown after an eval's chained cd, through the outer chain or past it, which an eval with no cd keeps (#7343): %s, isDir %s",
		(command, isDir, settled) => {
			expect(
				walkFromCd(
					command,
					() => isDir,
					(c) => [c.settleWord("$PWD"), c.settleWord("$OLDPWD")],
				).at(-1),
			).toEqual(settled);
		},
	);

	it("forgets every variable after a source it cannot read, which an unsourced walk keeps (#6952)", () => {
		expect(headCwds("X=/a; cd $X; gh y").at(-1)).toBe("gh=/a");
		expect(headCwds("X=/a; . ./s; cd $X; gh y").at(-1)).toBe("gh=");
		expect(headCwds("X=/a; source ./s; cd $X; gh y").at(-1)).toBe("gh=");
	});

	it("keeps PWD and OLDPWD where no cd ran, or a subshell's cd ended (#6816)", () => {
		const env = { PWD: "/p", OLDPWD: "/o" };
		expect(headCwds("cd $PWD; gh y", "/start", env).at(-1)).toBe("gh=/p");
		expect(headCwds("(cd /x); cd $OLDPWD; gh y", "/start", env).at(-1)).toBe(
			"gh=/o",
		);
	});

	it("ends a subshell's cd at its closing bracket", () => {
		expect(headCwds("(cd /a && gh x); gh y")).toEqual([
			"cd=/start",
			"gh=/a",
			"gh=/start",
		]);
		expect(headCwds("cd /a && echo $(cd /b) && gh y").at(-1)).toBe("gh=/a");
		expect(headCwds('cd /a && x="$(cd /b)" && gh y').at(-1)).toBe("gh=/a");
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
			expect(headCwds(command, "/start", { HOME: "h" }).at(-1)).toBe(cwd);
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
		expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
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
			expect(headCwds(command).join(" ")).toBe(placed);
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
			expect(headCwds(command).join(" ")).toBe(placed);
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
			expect(headCwds(command).join(" ")).toBe(placed);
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
			expect(headCwds(`${lead}; gh x`).at(-1)).toBe("gh=");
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command).find((c) => c.startsWith("gh="))).toBe(placed);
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command).at(-1)).toBe(placed);
		},
	);

	it("closes the case an over-read leaves open at the quote's close (#6623)", () => {
		expect(
			parseCommand("echo 'x\ncd /c; gh y\ncase a in a) b'; gh z", {}).segments,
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
			parseCommand("echo 'x\ncd /c; gh y\ncase a in a) b;; esac'; gh z", {})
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
		expect(headCwds("echo 'x\ncd /c; gh y'; gh z")).toEqual([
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
			expect(headCwds(command).filter((c) => !c.startsWith("true="))).toEqual([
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command).filter((c) => c.startsWith("gh="))).toEqual(
				placed,
			);
		},
	);

	it.each([
		`bash -c 'cd /b; '$(gh x)"true\n"$(gh w)"gh y"`,
		`bash -c 'cd /b; '\`gh x\`"true\n"\`gh w\`"gh y"`,
		`bash -c 'cd /b; '<(gh x)"true\n"<(gh w)"gh y"`,
	])(
		"walks a split shell script word running on through a second substitution, the substitutions in the outer shell and the script's lines in it, %s (#6811)",
		(command) => {
			expect(headCwds(command).filter((c) => c.includes("gh="))).toEqual([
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
			expect(headCwds(command).filter((c) => c.includes("gh="))).toEqual(
				placed,
			);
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
				headCwds(command, "/start", vars).filter((c) => c.startsWith("gh=")),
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command).at(-1)).toBe(placed);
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
			expect(headCwds(command).filter((c) => c.startsWith("gh="))).toEqual(
				placed,
			);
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
			expect(headCwds(command).slice(1)).toEqual(placed);
		},
	);

	it("splits an open quote's later line at a guarded command inside a double-quoted substitution, as at a bare one (#6864)", () => {
		const placed = ["echo=/start", "gh=/start", "echo=/start"];
		expect(headCwds(`echo 'a\necho $(gh y)'`)).toEqual(placed);
		expect(headCwds(`echo 'a\necho "$(gh y)"'`)).toEqual(placed);
	});

	it.each([
		[`git commit -m 'a\necho "$(gh y)"'`, ["git=/start"]],
		[`git commit -m 'a\necho "$(env gh y)"'`, ["git=/start"]],
		[`gh pr create --body 'a\n"$(gh y)" b'`, ["gh=/start"]],
	])(
		"keeps a held message whole where a later line holds a double-quoted substitution, %s (#6864)",
		(command, placed) => {
			expect(headCwds(command)).toEqual(placed);
		},
	);

	const lastGh = (command: string, vars: Record<string, string>) =>
		headCwds(command, "/start", vars)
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
});
