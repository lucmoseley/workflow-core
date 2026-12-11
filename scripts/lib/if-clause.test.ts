import { describe, expect, it } from "vitest";
import { clausesAdmit, expansionReadings } from "./if-clause.js";
import { keptSpawn } from "./kept-spawn.js";
import { dollarBrace, shellQuoteAlways } from "./sh-quote.mts";

describe("clausesAdmit", () => {
	it.each([
		["git status", true],
		["cd x && git commit -m a", true],
		["ls; git push", true],
		["echo a | git apply", true],
		["echo $(git rev-parse HEAD)", true],
		["echo `git rev-parse HEAD`", true],
		["  git status", true],
		["if true; then git commit -a -m x; fi", true],
		["for f in a; do git add -A; done", true],
		["{ git commit -am x; }", true],
		["! git push", true],
		["x=1 git commit -a -m y", true],
		["A='a b' B=2 git push", true],
		['A="" git status', true],
		["A=it\\'s git push", true],
		['A=a\\"b git push', true],
		['A="a\\"b" git push', true],
		["time git status", true],
		["a[1]=1 git push", true],
		["x+=1 git push", true],
		["a[1]+=1 git push", true],
		["a[x[0]]=1 git push", true],
		[`a[${dollarBrace("k")}]='v w' B=2 git push`, true],
		["a[1=1 git push", false],
		["ls .gitignore", false],
		["thenx git status", false],
		["x=1", false],
		["legitimate", false],
	])("an anchored clause on %j: %s", (command, admitted) => {
		expect(clausesAdmit(["Bash(git *)"], "Bash", command)).toBe(admitted);
	});

	it.each([
		["Bash(git *)", "x=$$'\\' git push", true],
		["Bash(git *)", "x=$$'\\' git push 'y'", true],
		[
			"Bash(gh *)",
			String.raw`bash -c 'x'$$'\'' ; '\''g'\''h issue edit 5'`,
			true,
		],
		["Bash(echo *ab)", String.raw`echo $$'\' 'a\b'`, false],
		[
			"Bash(git commit*--amend*)",
			`x $$'\\' ; git commit -m "$(cat f)" --amend`,
			true,
		],
		[
			"Bash(git commit*--amend*)",
			`x \\$'\\' ; git commit -m "$(cat f)" --amend`,
			true,
		],
	])(
		"reads $$ or an escaped $ before a quote as bash does, not as $': %s on %j admits: %s (#6702)",
		(clause, command, admitted) => {
			expect(clausesAdmit([clause], "Bash", command)).toBe(admitted);
		},
	);

	it.each([
		[`FOO="a\\\nb" rm x`, true],
		[`FOO=$'a\\\nb' rm x`, true],
		[`FOO=$"a\\\nb" rm x`, true],
		["FOO=a\\\nb rm x", true],
		[`FOO="a\\\nb" gh x`, false],
	])(
		"reads an escaped newline in an assignment value as bash's line continuation: %j admits Bash(rm *): %s (#6723)",
		(command, admitted) => {
			expect(clausesAdmit(["Bash(rm *)"], "Bash", command)).toBe(admitted);
		},
	);

	it("ends a $' quote inside an expansion where bash does: at its first unescaped ' (#6723)", () => {
		expect(expansionReadings(`echo \${x:-$'a\\'b'}; rm x`).empty).toBe(
			"echo ; rm x",
		);
	});

	it.each(["${", "$(", '"$('])(
		"reads a subscript nesting %s 20000 deep without overflowing the stack (#6670)",
		(opener) => {
			const command = `a[${opener.repeat(20_000)}; gh issue edit 5 --body x`;
			expect(clausesAdmit(["Bash(gh *)"], "Bash", command)).toBe(true);
		},
	);

	it.each([
		['""', "#2188"],
		["$'x'", "#6670"],
		['$"x"', "#6723"],
		["$$'x'", "#6723"],
	])("reads a long run of %s with no command after it (%s)", (quote) => {
		const r = keptSpawn("timeout").spawnSync(
			process.execPath,
			[
				"-e",
				`process.exit(require(${JSON.stringify(require.resolve("./if-clause.js"))}).clausesAdmit(["Bash(git *)"], "Bash", process.argv[1]) ? 1 : 0)`,
				`A=${quote.repeat(40)}`,
			],
			// guess, far above a linear read and below an exponential one, #2188
			{ timeout: 10_000 },
		);
		expect(r.signal).toBeNull();
		expect(r.status).toBe(0);
	});

	it.each([
		['"gh" issue create', true],
		['g"h" issue create', true],
		["$'gh' issue create", true],
		["$'\\x67h' issue create", true],
		["'g'h issue create", true],
		['$"gh" issue create', true],
		["\\gh issue create", true],
		['cd x && "gh" issue close 5', true],
		["gh\t-R a/b issue create", true],
		['"gh"\t-R a/b issue create', true],
		["gh>/dev/null issue create", true],
		['"gh">/dev/null issue create', true],
		["gh<<<x issue create", true],
		['"g h" issue create', false],
		["echo '$gh' x", false],
	])(
		"reads a quoted command word as bash runs it (#5976): %j",
		(command, admitted) => {
			expect(clausesAdmit(["Bash(gh *)"], "Bash", command)).toBe(admitted);
		},
	);

	it.each([
		['FOO="a;b" "gh" issue close 5', true],
		["FOO='a&&b' gh issue close 5", true],
		["FOO=$'a\\';b' \"gh\" issue close 5", true],
		['echo "a;b" && FOO="x|y" "gh" issue close 5', true],
		['echo "$(FOO="a;b" "gh" issue close 5)"', true],
		['echo `FOO="a;b" "gh" issue close 5`', true],
		['FOO="a;b" "git" status', false],
	])(
		"reads a command whole past a quoted separator in its prefix (#5979): %j",
		(command, admitted) => {
			expect(clausesAdmit(["Bash(gh *)"], "Bash", command)).toBe(admitted);
		},
	);

	it.each([
		['# it\'s a note\nFOO="a;b" "gh" issue close 5', true],
		['FOO="a;b" BAR=$(true) "gh" issue close 5', true],
		['FOO="a;b" BAR=`true` "gh" issue close 5', true],
		[`A=${dollarBrace("x:-a;b")} "gh" issue close 5`, true],
		['FOO=$(echo "a;b") "gh" issue close 5', true],
		['echo \'#\' && FOO="a;b" "gh" issue close 5', true],
		['# "gh" issue close 5', false],
	])(
		"reads a command past a comment, or a substitution or braced parameter in its prefix (#5980): %j",
		(command, admitted) => {
			expect(clausesAdmit(["Bash(gh *)"], "Bash", command)).toBe(admitted);
		},
	);

	it.each([
		[`g${dollarBrace("x")}h -R a/b issue create`, true],
		["gh$IFS-R a/b issue create", true],
		['g"$x"h -R a/b issue create', true],
		["$EDITOR issue create", false],
	])(
		"reads a parameter expansion as empty and as a word break (#5979): %j",
		(command, admitted) => {
			expect(clausesAdmit(["Bash(*gh *)"], "Bash", command)).toBe(admitted);
		},
	);

	it.each([
		[`${dollarBrace("x:-gh")} -R a/b issue create`, true],
		[`g${dollarBrace(`x:-${dollarBrace("y")}`)}h -R a/b issue create`, true],
		[`g${dollarBrace('x-"}"')}h -R a/b issue create`, true],
		["g$(true)h -R a/b issue create", true],
		["g`true`h -R a/b issue create", true],
		[`${dollarBrace("x:-vi")} issue create`, false],
	])(
		"reads a default as its operand, and a nested brace or substitution as one expansion (#5980): %j",
		(command, admitted) => {
			expect(clausesAdmit(["Bash(*gh *)"], "Bash", command)).toBe(admitted);
		},
	);

	it.each([
		[
			"nested defaults",
			`echo ${`${dollarBrace("a:-")}`.repeat(2000)}${"}".repeat(2000)}`,
		],
		["unclosed substitutions", `echo ${"a$(".repeat(3000)}`],
		["unclosed braces", `echo ${"${".repeat(3000)}`],
		["backticks", `echo ${"`".repeat(4001)}`],
		["an unclosed -c script", `bash -c ${"'".repeat(4001)}`],
		["escaped quotes after -c", `bash -c "${'\\" -c "'.repeat(4000)}`],
		["a run of -c options", `bash ${"-c ".repeat(4000)}x`],
		[
			"many -c scripts inside one script",
			`bash -c "${"x -c y ".repeat(8000)}; gh issue edit 5"`,
		],
	])(
		"reads %s without overflow or a super-linear scan (#5980)",
		(_, subject) => {
			const r = keptSpawn("timeout").spawnSync(
				process.execPath,
				[
					"-e",
					`require(${JSON.stringify(require.resolve("./if-clause.js"))}).clausesAdmit(["Bash(gh *)"], "Bash", process.argv[1])`,
					subject,
				],
				// guess, far above a linear read and below the quadratic one #5980's review measured, #2188
				{ timeout: 10_000 },
			);
			expect(r.signal).toBeNull();
			expect(r.status).toBe(0);
		},
	);

	it.each([
		['bash -c "gh issue edit 5 --body x"', true],
		["bash -c '\"gh\" issue edit 5 --body x'", true],
		["bash -c \"'gh' issue edit 5 --body x\"", true],
		["bash -c 'g\"\"h issue edit 5 --body x'", true],
		['sh -ec "cd x && \\"gh\\" issue edit 5"', true],
		['bash -c \'bash -c "\\"gh\\" issue edit 5"\'', true],
		["bash -cx '\"gh\" issue edit 5'", true],
		["bash -c -- '\"gh\" issue edit 5'", true],
		['bash -c "git status"', false],
	])(
		"reads a -c option's script as a command of its own (#6668): %j",
		(command, admitted) => {
			for (const clause of ["Bash(gh *)", "Bash(*gh *)"])
				expect(clausesAdmit([clause], "Bash", command)).toBe(admitted);
		},
	);

	it.each([
		[3, true],
		[4, false],
	])(
		"reads a gh call nested in %i bash -c scripts as %s (#6668)",
		(levels, admitted) => {
			let command = "gh issue edit 5";
			for (let i = 0; i < levels; i++)
				command = `bash -c ${shellQuoteAlways(command)}`;
			expect(clausesAdmit(["Bash(gh *)"], "Bash", command)).toBe(admitted);
		},
	);

	it("reads a -c script for every clause, not only a gh one (#6668)", () => {
		expect(clausesAdmit(["Bash(git *)"], "Bash", "bash -c 'git status'")).toBe(
			true,
		);
	});

	it.each([
		["Bash(git status)", "git status", true],
		["Bash(git status)", "git status -s", false],
		["Bash(ab*ba)", "aba", false],
		["Bash(ab*ba)", "abba", true],
		["Bash(*a*b*)", "xbxa", false],
		["Bash(*a*b*)", "xaxbx", true],
	])("reads glob %s on %j as %s", (clause, subject, admits) => {
		expect(clausesAdmit([clause], "Bash", subject)).toBe(admits);
	});

	it("matches a glob across lines", () => {
		expect(clausesAdmit(["Bash(*npm *)"], "Bash", "ls\nnpm test")).toBe(true);
	});

	it("admits on any one clause", () => {
		const clauses = ["Bash(git *)", "Bash(*commit-paths.js*)"];
		expect(clausesAdmit(clauses, "Bash", "node commit-paths.js a")).toBe(true);
		expect(clausesAdmit(clauses, "Bash", "node other.js")).toBe(false);
	});

	it("leaves a tool no clause names unnarrowed", () => {
		expect(clausesAdmit(["Bash(*sleep *)"], "Read", "")).toBe(true);
	});

	it("fails toward running on a clause it cannot read", () => {
		expect(clausesAdmit(["not a clause"], "Bash", "ls")).toBe(true);
	});
});
