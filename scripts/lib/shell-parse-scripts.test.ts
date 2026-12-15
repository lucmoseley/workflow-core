// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import {
	enclosingTails,
	parseCommand,
	settledWordText,
} from "./shell-parse.js";
import {
	descended,
	FIRST_QUOTED,
	lastRun,
	lastWalkedScript,
	replayPorts,
	scriptTexts,
	walkedRuns,
	walkGitRun,
	walkMap,
} from "./shell-parse-testkit.ts";
import { literal } from "./shell-words.js";

const runWords = (command: string) =>
	walkMap(command, (c) => c.runs().map((r) => r.words.join(" "))).flat();

describe("a `function NAME { … }` body's braces pair (#6385)", () => {
	it.each([
		["function f { x; }", 0, [1]],
		["function f { x; } 2>&1; f", 0, [1]],
		["function g { :; }; { a; } 2>&1", 2, [3]],
		["{ f@() }; git push; } 2>&1 | cat", 5, [6]],
	])(
		"ends the group around %s's segment %i at its closer",
		(command, segIdx, tails) => {
			expect(enclosingTails(parseCommand(command, {}), segIdx)).toEqual(tails);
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
		['echo "$(function f() { x; })"', ["x", `echo ${FIRST_QUOTED}`]],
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

describe("a stdin script a shell inside another shell's script reads (#6565)", () => {
	it.each([
		"bash <<OUT\nbash <<IN\ngh x\nIN\nOUT",
		"bash <<OUT\nbash <<<'gh x'\nOUT",
		"bash <<<\"bash <<<'gh x'\"",
		"bash -c \"bash <<<'gh x'\"",
		"bash -c \"true; bash <<<'gh x'\"",
	])("walks %j down to the inner shell's command", (command) => {
		expect(runWords(command)).toContain("gh x");
	});

	it("leaves a nested body no shell reads unread", () => {
		expect(runWords("bash <<OUT\ncat <<IN\ngh x\nIN\nOUT")).not.toContain(
			"gh x",
		);
	});
	it("hands a script command with no fd-0 redirect its enclosing shell's stdin", () => {
		expect(runWords("bash -c \"true; bash\" <<<'gh x'")).toContain("gh x");
	});

	it.each([
		"bash -c \"bash </dev/null\" <<<'gh x'",
		"bash -c \"{ bash; } </dev/null\" <<<'gh x'",
		"bash -c \"f() { bash; }; f </dev/null\" <<<'gh x'",
	])(
		"hands no stdin to a script command whose fd 0 %j reads a file, unlike one with no fd-0 redirect (#6680)",
		(command) => {
			expect(runWords(command)).not.toContain("gh x");
		},
	);

	it.each([
		"bash -c \"f() { bash; }; f\" <<<'gh x'",
		"bash -c \"cat | bash\" <<<'gh x'",
		"bash -c \"f | bash\" <<<'gh x'",
		"bash -c \"bash <&0\" <<<'gh x'",
		"bash -c \"bash 0<&0\" <<<'gh x'",
		"bash -c \"bash </dev/stdin\" <<<'gh x'",
		"bash -c \"{ bash; } <&0\" <<<'gh x'",
	])(
		"hands the script command in %j the enclosing stdin, erring to a read (#6680)",
		(command) => {
			expect(runWords(command)).toContain("gh x");
		},
	);

	it("still hands it that stdin where an earlier command drains it, erring to a read", () => {
		expect(runWords("bash -c \"cat; bash\" <<<'gh x'")).toContain("gh x");
	});
});

describe("a script a shell reads from a cat pipe or a stdin path (#7530)", () => {
	it.each([
		"cat <<IN | bash\ngh x\nIN",
		"cat - <<<'gh x' | /bin/bash",
		"cat -u -- /dev/stdin <<<'gh x' | bash",
		"cat <<<'gh x' | cat | bash",
		"bash /dev/stdin <<IN\ngh x\nIN",
		"bash -e /dev/fd/0 a <<<'gh x'",
	])("reads the script bash takes from %j", (command) => {
		expect(runWords(command)).toContain("gh x");
	});

	it.each([
		"cat f <<IN | bash\ngh x\nIN",
		"cat -n <<IN | bash\ngh x\nIN",
		"cat <<IN >f | bash\ngh x\nIN",
		"cat <<IN &>f | bash\ngh x\nIN",
	])("leaves %j unread, cat writing other text to the pipe", (command) => {
		expect(runWords(command)).not.toContain("gh x");
	});

	it("hands bash its enclosing stdin where cat is fed nothing it can read, erring to a read", () => {
		expect(runWords("bash -c \"cat f | bash\" <<<'gh x'")).toContain("gh x");
	});
});

describe("a script . or source reads from a stdin path (#7640)", () => {
	it.each([
		". /dev/stdin <<<'gh x'",
		"source /dev/stdin <<IN\ngh x\nIN",
		"source -p /x -- /dev/fd/0 a <<<'gh x'",
		"echo 'gh x' | . /proc/self/fd/0",
	])("reads the script sourced from %j", (command) => {
		expect(runWords(command)).toContain("gh x");
	});

	it("leaves a sourced file's own text to the file", () => {
		expect(runWords(". f <<<'gh x'")).toEqual([". f"]);
	});

	it("marks the script unread where nothing readable feeds it", () => {
		const unread = walkMap("cat f | . /dev/stdin", (c) =>
			c.runs().some((r) => r.stdinScriptUnread === "sourced"),
		);
		expect(unread).toContain(true);
	});
});

describe("a script a shell reads from a command-wrapped cat or into a group (#7639)", () => {
	const words = (command: string) =>
		walkMap(command, (c) => c.runs().map((r) => r.words.join(" "))).flat();

	it.each([
		"command cat <<IN | bash\ngh x\nIN",
		"command -p cat <<<'gh x' | bash",
		"command -p -- cat <<<'gh x' | bash",
		"cat() { :; }; command cat <<<'gh x' | bash",
		"cat <<IN | (bash)\ngh x\nIN",
		"cat <<IN | { bash; }\ngh x\nIN",
	])("reads the script bash takes from %j", (command) => {
		expect(words(command)).toContain("gh x");
	});

	it.each([
		"command() { :; }; command cat <<<'gh x' | bash",
		"builtin cat <<<'gh x' | bash",
		"command -v cat <<<'gh x' | bash",
	])("leaves %j unread, the wrapper not running cat", (command) => {
		expect(words(command)).not.toContain("gh x");
	});
});

describe("a script a shell reads from a group's stages (#7789)", () => {
	it.each([
		["{ cat <<IN; } | bash\ngh x\nIN", "gh x"],
		["(cat <<IN) | (bash)\ngh x\nIN", "gh x"],
		["{ echo a; cat <<<'gh x'; } | bash", "a\ngh x"],
		["(echo a; cat <<<'gh x' | cat) | bash", "a\ngh x"],
		["{ { cat <<<'gh x'; }; } | bash", "gh x"],
		["{ cat; } <<<'gh x' | bash", "gh x"],
		["{\necho a\ncat <<<'gh x'\n} | bash", "a\ngh x"],
		["( echo a\n  cat <<<'gh x' ) | bash", "a\ngh x"],
		["{ cat <<<'gh x' && echo b; } | bash", "gh x\nb"],
		["{ cat <<IN; echo b; } | bash\ngh x\nIN", "gh x\nb"],
		["{ true; :; cat <<<'gh x'; } | bash", "gh x"],
		["( (cat <<<'gh x') ) | bash", "gh x"],
		["((cat <<<'gh x') ) | bash", "gh x"],
	])("reads the script bash takes from %j", (command, script) => {
		expect(scriptTexts(command)).toContainEqual(script.split("\n"));
	});

	it.each([
		"{ cat <<<'gh x' >&2; } | bash",
		"{ cat <<<'gh x'; } >/dev/null | bash",
		"{ date; cat <<<'gh x'; } | bash",
		"{ /bin/true --help; cat <<<'gh x'; } | bash",
	])("leaves %j unread, a stage's output unknown", (command) => {
		expect(runWords(command)).not.toContain("gh x");
	});
});

describe("arithmetic piped to a shell, read as no subshell, unlike ((cmd) ) (#7882)", () => {
	it.each([
		"((1 + 1)) | bash",
		"(( x = $(cat <<<'gh x') )) | bash",
		"((a[(1)] = 2)) | bash",
	])("hands bash an empty script from %j", (command) => {
		expect(scriptTexts(command).flat()).toEqual([]);
		expect(runWords(command)).not.toContain("gh x");
	});
});

describe("a stdin a compound or a called function hands the shell inside it (#6660)", () => {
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
		expect(runWords(command)).toContain("gh x");
	});

	it.each([
		"{ echo | bash; } <<IN\ngh x\nIN",
		"{ bash <f; } <<IN\ngh x\nIN",
		"{ f() { bash; }; } <<IN\ngh x\nIN\nf",
	])("leaves %j unread, its shell reading another stdin", (command) => {
		expect(runWords(command)).not.toContain("gh x");
	});
});

describe("a -c script's caller scope takes the launch's own allexport (#6995)", () => {
	const script = `-c 'R=a; bash -c "echo \\"\\$R\\""'`;
	const innerR = (command: string) =>
		walkMap(command, (c) => c, { descend: {} })
			.filter((c) => c.nest !== null && c.words[0] === "echo")
			.map((c) => c.settleWord(c.words[1] ?? ""));

	it.each([
		[`bash -a ${script}`, true],
		[`bash ${script}`, false],
		[`set -a; export SHELLOPTS; bash ${script}`, true],
		[`set -a; export SHELLOPTS; bash +a ${script}`, false],
		[`set -a; export SHELLOPTS; env -i bash ${script}`, false],
	])("%s reads allexport as %s", (command, on) => {
		expect(innerR(command)).toEqual([on ? "a" : null]);
	});

	it("reads the same script's value where it exports the name itself, so a null above is the launch's allexport", () => {
		expect(
			innerR(`bash -c 'R=a; export R; bash -c "echo \\"\\$R\\""'`),
		).toEqual(["a"]);
	});
});

describe("the walk reads a command held in an array or a variable as the words bash runs (#6818, #6827)", () => {
	it.each([
		[
			`a=(gh pr create --fill); "${dollarBrace("a[@]")}"`,
			["gh", "pr", "create", "--fill"],
		],
		[
			`a=(gh pr create --fill); ${dollarBrace("a[@]")}`,
			["gh", "pr", "create", "--fill"],
		],
		["a=(gh pr create); $a x", ["gh", "x"]],
		['a=(gh pr create); "$a" x', ["gh", "x"]],
		[`a=(gh pr create); "\${a[0]}" x`, ["gh", "x"]],
		[`a=(x gh); "\${a[1]}" pr`, ["gh", "pr"]],
		[
			`a=(gh "pr x" create); "${dollarBrace("a[@]")}"`,
			["gh", "pr x", "create"],
		],
		[
			`a=(gh); a+=(pr create); "${dollarBrace("a[@]")}"`,
			["gh", "pr", "create"],
		],
		[
			`declare -a a=(gh pr); "${dollarBrace("a[@]")}" create`,
			["gh", "pr", "create"],
		],
		[
			`s=pr; a=(gh "$s" create); "${dollarBrace("a[@]")}"`,
			["gh", "pr", "create"],
		],
		['x="gh pr create --fill"; $x', ["gh", "pr", "create", "--fill"]],
		["x=gh; $x pr create", ["gh", "pr", "create"]],
		[
			`a=(gh pr); command "${dollarBrace("a[@]")}" create`,
			["command", "gh", "pr", "create"],
		],
		["x=gh; env A=1 $x pr", ["env", "A=1", "gh", "pr"]],
		["x=pr; gh $x create --fill", ["gh", "pr", "create", "--fill"]],
		[
			`a=(pr create); gh "${dollarBrace("a[@]")}" --fill`,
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
		`a=(gh pr *); "${dollarBrace("a[@]")}"`,
		`a=(gh pr {x,y}); "${dollarBrace("a[@]")}"`,
		`a=($(x) y); "${dollarBrace("a[@]")}"`,
		`a=(gh "$u"); "${dollarBrace("a[@]")}"`,
		`a=(gh); a=(git); "${dollarBrace("a[@]")}"`,
		`a+=(pr create); "${dollarBrace("a[@]")}"`,
		`a=(gh); a[1]=pr; "${dollarBrace("a[@]")}"`,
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
			walkMap(
				`a=(.git x); rm -rf ${dollarBrace("a[*]")} "${dollarBrace("a[@]")}"`,
				(c) => c.words.slice(2).map((w) => c.resolveWord(w)),
			).at(-1),
		).toEqual([".git", "x", ".git", "x"]);
	});

	it("unwraps a wrapper to the head its array expands to (#6827)", () => {
		expect(
			walkMap(`a=(gh pr); nohup "${dollarBrace("a[@]")}" create`, (c) =>
				c.runs().map((r) => r.words.map((w) => literal(w, c.spans).text)),
			).at(-1),
		).toEqual([["gh", "pr", "create"]]);
	});

	it("splits an array expansion eval runs into its elements (#6827)", () => {
		expect(
			walkMap(`a=(gh pr create); eval "${dollarBrace("a[@]")}"`, (c) =>
				c.words.map((w) => settledWordText(w, c.spans, c.settleWord)),
			).at(-1),
		).toEqual(["eval", "gh", "pr", "create"]);
	});

	it("reads the eval text of a run, marked unread where a word cannot be read in full (#6866)", () => {
		expect(
			descended(
				`a=(gh pr create); eval "${dollarBrace("a[@]")}"; eval "$u"; ls`,
			).slice(-3),
		).toEqual([
			{ inner: ["gh pr create"], unread: false },
			{ inner: [dollarBrace("")], unread: true },
			{ inner: [], unread: true },
		]);
	});

	it.each([
		[
			`IFS=:; y='a::b'; x=gh; eval "$x pr create" $y`,
			`gh pr create ${dollarBrace("")}`,
		],
		["IFS=:; y='pr::create'; eval gh $y", `gh ${dollarBrace("")}`],
		["IFS=:; y='pr:create'; eval gh $y", "gh pr create"],
	])("reads %s's eval text as %j (#6845)", (command, text) => {
		expect(scriptTexts(command).at(-1)).toEqual([text]);
	});
});

describe("a script's whole text is read off the run that opened it (#6840, #6871)", () => {
	it("walks a literal -c script whole, once (#6840)", () => {
		expect(scriptTexts(`bash -c 'x=gh; $x pr view; ls'`)).toEqual([
			["x=gh", "$x pr view", "ls"],
		]);
	});

	it("walks each of two launches of the same script text whole (#6871)", () => {
		expect(
			scriptTexts(
				`find . -exec bash -c 'gh pr view' \\; -exec bash -c 'gh pr view' \\;`,
			),
		).toEqual([["gh pr view", "gh pr view"]]);
	});

	const aliasCd = "echo | alias cd=false\\ncd /usr; gh x";
	const nested = (outer: string, inner: string) =>
		`bash -c '${outer}bash -c "${inner}eval \\$'"'"'${aliasCd}'"'"'"'`;
	it.each([
		[`eval $'${aliasCd}'`, false],
		[`shopt -s lastpipe; eval $'${aliasCd}'`, true],
		[`s=$'${aliasCd}'; bash -c "$s"`, false],
		[`s=$'${aliasCd}'; bash -O lastpipe -c "$s"`, true],
		[`bash -c $'eval "${aliasCd}"'`, false],
		[`bash -O lastpipe -c $'eval "${aliasCd}"'`, true],
		[`bash -c $'shopt -s lastpipe; eval "${aliasCd}"'`, true],
		[nested("", "shopt -s lastpipe; "), true],
		[nested("shopt -s lastpipe; ", ""), false],
	])("walks %s's text with lastpipe %s (#6904)", (command, lastpipe) => {
		const cwds = walkMap(command, (c) => c, { descend: {}, isDir: () => true })
			.filter((c) => c.nest !== null && c.words[0] === "gh")
			.map((c) => c.cwds);
		expect(cwds.length).toBeGreaterThan(0);
		expect(cwds).toEqual(
			cwds.map(() => (lastpipe ? ["", "/start"] : ["/usr"])),
		);
	});
});

describe("an eval or bash -c argument whose settled value holds shell syntax is read as the text bash parses (#6852)", () => {
	const lastSettled = (command: string) =>
		walkMap(command, (c) => c.words.map((w) => c.settleWord(w))).at(-1);

	it.each([
		[`x='$y'; eval $x`, "$y"],
		[`x='a;gh pr create'; eval $x`, "a; gh pr create"],
		[`x='$(gh pr create)'; eval echo $x`, "gh pr create; echo $(gh pr create)"],
		[`x='y=gh; $y pr create'; eval "$x"`, "y=gh; $y pr create"],
		[`x='y=gh;  $y pr'; eval $x`, "y=gh; $y pr"],
		[`x='a;b'; y=$x; eval "$y"`, "a; b"],
		[`eval '$y;'"$u"`, null],
		[`x='a *'; eval $x`, null],
		[`x='a;b'; IFS=:; eval $x`, "a; b"],
		[`x='a;b'; IFS=:; eval "$x"`, "a; b"],
		[`x=\\$y; eval "$x"`, "$y"],
		[`x='a;gh pr create'; bash -c "$x"`, "a; gh pr create"],
	])("walks %s's script as the commands %j", (command, text) => {
		expect(lastWalkedScript(command)).toEqual(text);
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

describe("a definition sharing its defining segment with another's replays as in the f() { form (#7493)", () => {
	const innerCall = ["cd /p", "h", "x", "f", "cd /p", "h", "cd /p", "x", "y"];
	const afterInner = [":", "x", "f", ":", "x", "y"];
	it.each([
		["f() { function h { cd /p; }; h; x; }; f; y", innerCall],
		["function f { function h { cd /p; }; h; x; }; f; y", innerCall],
		["f()\n{ function g { :; }; x; }; f; y", afterInner],
		["function f\n{ function g { :; }; x; }; f; y", afterInner],
	])("walks %j", (command, walk) => {
		expect(
			walkMap(command, (c) => c.words.join(" "), replayPorts(true)),
		).toEqual(walk);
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
