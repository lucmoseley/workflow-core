// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { denyOf } from "./decision-testkit.ts";
import { fakeTreeClassifier } from "./git-tree-fake.js";
import { buildToolCall, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { decide } from "./hook-escape.js";
import { fakeKitContext } from "./kit-context-fake.ts";
import { readRuleText } from "./rule-text.js";
import { dollarBrace } from "./sh-quote.mts";

const FRAMING = "This command sets a git-hook escape";

interface Over {
	ruleText?: (id: string) => string;
	corePaths?: (text: string) => string;
	log?: (what: string, detail?: string) => void;
	vars?: Record<string, string>;
}

const ctxFor = (over: Over = {}) =>
	fakeKitContext({
		isDir: () => true,
		treeClass: fakeTreeClassifier({ "/repo": "shared" }),
		...over,
	});

const denial = (command: string, over?: Over): string | null => {
	const d = decide(command, ctxFor(over));
	if (d === null) return null;
	const deny = denyOf(d);
	if (deny === undefined)
		throw new Error(`${command} drew a decision but no deny`);
	return deny;
};

describe("an agent setting a git-hook escape is refused (#916)", () => {
	it.each([
		"WFC_ALLOW_GATE_INPUT_DELETE=1 git commit -m x -- a",
		"WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"WFC_RULING_EDIT=R12-3 git commit -m x -- a",
		"export WFC_RULING_EDIT=R12-3,R4",
		"WFC_ALLOW_GATE_INPUT_DELETE=1 node scripts/commit-paths.js -m x -- a",
		'WFC_ALLOW_BRANCH="1" git commit -m x -- a',
		"FOO=bar WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"WFC_ALLOW_BRANCH+=1 git commit -m x -- a",
		"env WFC_ALLOW_GATE_INPUT_DELETE=1 git commit -m x -- a",
		"env -i PATH=/usr/bin WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"sudo WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"export WFC_ALLOW_BRANCH=1",
		"export WFC_ALLOW_GATE_INPUT_DELETE",
		"export FOO=1 WFC_ALLOW_GATE_INPUT_DELETE=1 && git commit -m x -- a",
		"WFC_ALLOW_BRANCH=1; export WFC_ALLOW_BRANCH; git commit -m x -- a",
		"declare -x WFC_ALLOW_BRANCH=1",
		"typeset -rx WFC_ALLOW_GATE_INPUT_DELETE=1",
		"git status && WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"cd /tmp && env WFC_ALLOW_GATE_INPUT_DELETE=yes git commit -m x -- a",
		"{ WFC_ALLOW_BRANCH=1 git commit -m x -- a; }",
		"git status && { WFC_ALLOW_BRANCH=1 git commit -m x -- a; }",
		"if true; then WFC_ALLOW_BRANCH=1 git commit -m x -- a; fi",
		"for f in a; do WFC_ALLOW_BRANCH=1 git commit -m x -- $f; done",
		"! WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"exec env WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"if WFC_ALLOW_BRANCH=1 git commit -m x -- a; then :; fi",
		"while WFC_ALLOW_BRANCH=1 git commit -m x -- a; do :; done",
		"time WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"WFC_ALLOW_BRANCH=1 exec git commit -m x -- a",
		"exec WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"echo 'a\nb'; WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"nohup WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"/usr/bin/env WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"sudo env WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"env WFC_ALLOW_BRANCH=1",
		"sudo export WFC_ALLOW_BRANCH=1",
		"/bin/export WFC_ALLOW_BRANCH=1",
		"export -nx WFC_ALLOW_BRANCH",
		"export -xn WFC_ALLOW_BRANCH",
		"export -n -x WFC_ALLOW_BRANCH",
		"declare -r -x WFC_ALLOW_BRANCH=1",
		"export WFC_ALLOW_BRANCH+=1",
		"WFC_ALLOW_BRANCH= git commit -m x -- a",
		"echo 'q' && WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"echo 'a\\'; WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"echo \\'; WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		'echo "it\'s"; WFC_ALLOW_BRANCH=1 git commit -m x -- a',
		'echo "a \\"it\'s"; WFC_ALLOW_BRANCH=1 git commit -m x -- a',
	])("%s", (command) => {
		const reason = denial(command);
		expect(reason).not.toBeNull();
		expect(reason).toContain(readRuleText("hook-escape"));
		expect(reason).toContain(FRAMING);
	});

	it.each([
		"x=a\\ b WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"a[x[0]]=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		`a[${dollarBrace("x:-]")}]=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a`,
		`a[${dollarBrace("x:-{")}]=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a`,
		`a[${dollarBrace("x:+{]")}1]=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a`,
		`a[${dollarBrace("x#{")}]=1 export WFC_ALLOW_BRANCH=1`,
		`sudo a[${dollarBrace("x/{/")}]=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a`,
		"env A-B=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"env -i a.b=1 WFC_ALLOW_BRANCH=1 git push",
		"env 1x=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a",
	])(
		"%s, its assignment words read whole as bash reads them (#6583)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it.each([
		"a[0\n#]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		"a[0 ]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		"a[1 + 1]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		"X=1 a[1;2]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		"X=$(echo a b) a[0 ]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		">/dev/null a[0 ]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		"{fd}>/dev/null a[0 ]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		"X=1 >f a[0 ; WFC_ALLOW_BRANCH=1 git commit -m x ; ]",
		"<(:) a[0 ; WFC_ALLOW_BRANCH=1 git commit -m x ; ]=1 y",
		">&-a a[0 ; WFC_ALLOW_BRANCH=1 git commit -m x ; ]=1 y",
		"<<E a[0\n]=1 WFC_ALLOW_BRANCH=1 git commit -m x\nE",
		":<<E; a[0\n]=1 WFC_ALLOW_BRANCH=1 git commit -m x\nE",
		"a[0\n]=1 WFC_ALLOW_BRANCH=1 git commit -m x; git log",
		"a[0\n]=1 WFC_ALLOW_BRANCH=1 git commit -m x && gh pr list",
		"b=(1 2)a[x ; WFC_ALLOW_BRANCH=1 git commit -m y ; ]=1",
		"x=$(echo)a[x ; WFC_ALLOW_BRANCH=1 git commit -m y ; ]=1",
		"x=<(:)a[x ; WFC_ALLOW_BRANCH=1 git commit -m y ; ]=1",
		"b+=(1)a[x ; WFC_ALLOW_BRANCH=1 git commit -m y ; ]=1",
		"b=()a[x ; WFC_ALLOW_BRANCH=1 git commit -m y ; ]=1",
		"b=([0]=1)a[x ; WFC_ALLOW_BRANCH=1 git commit -m y ; ]=1",
		"sh -c 'b=(1 2)a[x ; WFC_ALLOW_BRANCH=1 git commit -m y ; ]=1'",
		"a[0\n]=1 WFC_ALLOW_BRANCH=1 git commit -m x|git log",
		"a[1 +\n1]=1 WFC_ALLOW_BRANCH=1 git commit -m x; git log",
		"a[`cat <<E\nb\nE\n`]=1 x\nWFC_ALLOW_BRANCH=1 git commit -m x",
		`a[${dollarBrace("x:-]")} y]=1 WFC_ALLOW_BRANCH=1 git commit -m x`,
	])(
		"%s, its subscript read to the balancing ] as bash reads it (#6664)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it.each([
		"a[$(cat <<E; b[0\n]=1 WFC_ALLOW_BRANCH=1 git commit -m x\nx\nE\n)]=1 y",
		"a[$(cat <<E; b[0\n]=1 WFC_ALLOW_BRANCH=1 git commit -m x\nE\n)]=1 y",
		"a[$(cat <<E\nb\nE\n)]=1 x\nWFC_ALLOW_BRANCH=1 git commit -m x",
		"a[0 $(cat <<E\nb\nE\n) ]=1 x\nWFC_ALLOW_BRANCH=1 git commit -m x",
	])(
		"%s, its $(…) closed past a here-document whose body was read out (#6772)",
		(command) => {
			const reason = denial(command);
			expect(reason).toContain(FRAMING);
			expect(reason).not.toContain("rule:parse-fallback");
		},
	);

	it.each([
		"x=$'\\'' WFC_ALLOW_BRANCH=1 git commit -m x",
		"echo $'a\\'b'; WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"echo \\$'x'; WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"echo $$'\\'; WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"echo $$'\\'; x=$'\\'' WFC_ALLOW_BRANCH=1 git commit -m x",
		'echo "$\'"; WFC_ALLOW_BRANCH=1 git commit -m x -- a',
	])("%s, its $'…' and $$ read as bash reads them (#6671)", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});
});

const passesUnjudged = (command: string) => {
	const log = vi.fn();
	expect(denial(command, { log })).toBeNull();
	expect(log).toHaveBeenCalledOnce();
	const [what, segment] = log.mock.calls[0] ?? [];
	expect(what).toContain("went unjudged");
	const written = command.replaceAll("\\\n", "");
	expect(segment).toMatch(/\S/);
	expect(
		written.startsWith(segment) ||
			["; ", "'", '"'].some((opener) => written.includes(opener + segment)),
	).toBe(true);
};

describe("an escape bash runs from a quote or eval's text is refused (#6785)", () => {
	it.each([
		"bash -c 'WFC_ALLOW_BRANCH=1 git commit -m x'",
		"bash -c 'export WFC_ALLOW_BRANCH=1'",
	])("%s", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it("an escape in a script behind an unknown command word (#7833)", () => {
		expect(
			denial(`"$(pick)" bash -c 'WFC_ALLOW_BRANCH=1 git commit -m x'`),
		).toContain(FRAMING);
	});

	it.each(["X=WFC_ALLOW_BRANCH=1; eval 'export $X'"])(
		"%s, eval text reading the outer shell's variables (#6828)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it("bash -c 'X=WFC_ALLOW_BRANCH=1; export $X', a script reading its own assignment (#6840)", () => {
		expect(denial("bash -c 'X=WFC_ALLOW_BRANCH=1; export $X'")).toContain(
			FRAMING,
		);
	});

	it.each(["export e=env; bash -c '$e WFC_ALLOW_BRANCH=1 git commit'"])(
		"%s, a -c script's head read from an inherited variable, is refused (#7038)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it.each(["e=env; bash -c '$e WFC_ALLOW_BRANCH=1 git commit'"])(
		"%s, a variable the -c script does not inherit, is not read as its head (#7038)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it("SHELL=env; bash -c '$SHELL WFC_ALLOW_BRANCH=1 git commit', a local shadowing a port variable, is not read as the port value (#6995)", () => {
		const log = vi.fn();
		const command = "SHELL=env; bash -c '$SHELL WFC_ALLOW_BRANCH=1 git commit'";
		expect(denial(command, { log, vars: { SHELL: "/bin/bash" } })).toBeNull();
		expect(log).toHaveBeenCalled();
	});

	it.each([
		"export S=gh; bash -c '$S pr create'",
		`bash -c 'export x=gh; bash -c "\\$x pr create"'`,
	])(
		"%s, a -c script's head settled from an exported variable, logs nothing (#7038)",
		(command) => {
			const log = vi.fn();
			expect(denial(command, { log })).toBeNull();
			expect(log).not.toHaveBeenCalled();
		},
	);

	it.each([
		"eval $u WFC_ALLOW_BRANCH=1 git commit",
		'eval "$u WFC_ALLOW_BRANCH=1 git commit"',
		'bash -c "$u WFC_ALLOW_BRANCH=1 git commit"',
		"eval $u'$v' WFC_ALLOW_BRANCH=1 git commit",
		`bash -c "$u"'$v WFC_ALLOW_BRANCH=1 git commit'`,
	])(
		"%s, whose head expands before the text is parsed again, is refused (#7349)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it.each([
		"bash <<END\n$u WFC_ALLOW_BRANCH=1 git commit\nEND",
		`bash <<END\n${dollarBrace("u")} WFC_ALLOW_BRANCH=1 git commit\nEND`,
		"bash <<END\n$(x) WFC_ALLOW_BRANCH=1 git commit\nEND",
		"bash <<END\n`x` WFC_ALLOW_BRANCH=1 git commit\nEND",
		"u=; bash <<END\n$u WFC_ALLOW_BRANCH=1 git commit\nEND",
		'bash <<END\necho \\"; WFC_ALLOW_BRANCH=1 git commit; \\"\nEND',
		'bash <<<"$u WFC_ALLOW_BRANCH=1 git commit"',
		"bash <<<$u' WFC_ALLOW_BRANCH=1 git commit'",
	])(
		"%s, whose fed text the outer shell expands before bash parses it, is refused (#7362)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it.each([
		"bash <<'END'\n$u WFC_ALLOW_BRANCH=1 git commit\nEND",
		'bash <<"END"\n$u WFC_ALLOW_BRANCH=1 git commit\nEND',
		"bash <<END\n\\$u WFC_ALLOW_BRANCH=1 git commit\nEND",
		"u=x; bash <<END\n$u WFC_ALLOW_BRANCH=1 git commit\nEND",
		"bash <<<'$u WFC_ALLOW_BRANCH=1 git commit'",
	])(
		"%s, whose head expands only once bash parses the fed text, sets no escape (#7362)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		`eval "${dollarBrace("u")}WFC_ALLOW_BRANCH=1 git commit"`,
		`eval ${dollarBrace("u")}WFC_ALLOW_BRANCH=1 git commit`,
		`bash -c "${dollarBrace("u")}WFC_ALLOW_BRANCH=1 git commit"`,
		`bash <<END\n${dollarBrace("u")}WFC_ALLOW_BRANCH=1 git commit\nEND`,
		`eval "$u=1 git commit"`,
		`eval "WFC_$u=1 git commit"`,
		`eval "x=1 ${dollarBrace("u")}y=1 WFC_ALLOW_BRANCH=1 git commit"`,
		`eval "export ${dollarBrace("u")}WFC_ALLOW_GATE_INPUT_DELETE"`,
		'bash -c "true; export $S"',
		`eval "WFC_ALLOW_BRANCH$u git commit"`,
		`eval "WFC_ALLOW_$u git commit"`,
		'bash -c "$(x)WFC_ALLOW_BRANCH=1 git commit"',
		'eval "$(x)WFC_ALLOW_BRANCH=1 git commit"',
		"eval $(x)WFC_ALLOW_BRANCH=1 git commit",
	])(
		"%s, whose escape name an outer expansion glued to it may complete, is refused (#7531)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it.each([
		`eval '${dollarBrace("u")}WFC_ALLOW_BRANCH=1 git commit'`,
		`${dollarBrace("u")}WFC_ALLOW_BRANCH=1 git commit`,
		`eval "${dollarBrace("u")}x=1 git commit"`,
		`eval "${dollarBrace("u")}WFC_ALLOW_BRANCHES=1 git commit"`,
		`eval "$u=1"`,
		`eval "$1=\\$2"`,
		`eval "$name=\\"\\$val\\""`,
		`eval "git$u commit"`,
		`eval "$a$b git commit"`,
	])(
		"%s, whose glued word is no escape assignment once parsed, sets no escape (#7531)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		'bash -c "$(x) WFC_ALLOW_BRANCH=1 git commit"',
		'bash -c "`x` WFC_ALLOW_BRANCH=1 git commit"',
		'eval "$(x) WFC_ALLOW_BRANCH=1 git commit"',
		"eval $(x) WFC_ALLOW_BRANCH=1 git commit",
		"eval `x` WFC_ALLOW_BRANCH=1 git commit",
		'bash -c "$(echo \\"a\\") WFC_ALLOW_BRANCH=1 git commit"',
		'bash -c "`x \\$y` WFC_ALLOW_BRANCH=1 git commit"',
		'sh -c "echo hi; $(x) WFC_ALLOW_BRANCH=1 git commit"',
		'bash -c "$(x) WFC_ALLOW_BRANCH=1 git commit $((1))"',
		'bash -c "$((x); y) WFC_ALLOW_BRANCH=1 git commit"',
	])(
		"%s, whose head substitution runs before the text is parsed again, is refused (#7529)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it.each([
		"bash -c '$(x) WFC_ALLOW_BRANCH=1 git commit'",
		'bash -c "\\$(x) WFC_ALLOW_BRANCH=1 git commit"',
	])(
		"%s, whose substitution runs only once bash parses the text, sets no escape (#7529)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it('passes bash -c "$((1+2)) WFC_ALLOW_BRANCH=1 git commit", whose arithmetic head never expands to nothing (#7529)', () => {
		expect(
			denial('bash -c "$((1+2)) WFC_ALLOW_BRANCH=1 git commit"'),
		).toBeNull();
	});

	it.each([
		"$u WFC_ALLOW_BRANCH=1 git commit",
		"eval '$u WFC_ALLOW_BRANCH=1 git commit'",
	])(
		"%s, whose escape word is the command name once the head expands to nothing, sets no escape (#7349)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		"$$ WFC_ALLOW_BRANCH=1 git commit",
		"eval '$$ WFC_ALLOW_BRANCH=1 git commit'",
		"bash -c '$$ WFC_ALLOW_BRANCH=1 git commit'",
	])(
		"%s, whose head is the shell's never-empty process ID, sets no escape, where #7349's unset $u head is refused (#7361)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		'eval "$$ WFC_ALLOW_BRANCH=1 git commit"',
		'eval "$u$$ WFC_ALLOW_BRANCH=1 git commit"',
		'bash -c "$# WFC_ALLOW_BRANCH=1 git commit"',
		'eval "$? WFC_ALLOW_BRANCH=1 git commit"',
		"bash <<END\n$$ WFC_ALLOW_BRANCH=1 git commit\nEND",
		'bash <<<"$$ WFC_ALLOW_BRANCH=1 git commit"',
		"bash <<END\n$? WFC_ALLOW_BRANCH=1 git commit\nEND",
		'bash <<<"$# WFC_ALLOW_BRANCH=1 git commit"',
		`eval "${dollarBrace("$")} WFC_ALLOW_BRANCH=1 git commit"`,
	])(
		"%s, whose head the outer shell expands to a never-empty number, sets no escape (#7526)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		'eval "$! WFC_ALLOW_BRANCH=1 git commit"',
		'eval "$@ WFC_ALLOW_BRANCH=1 git commit"',
		"bash <<END\n$! WFC_ALLOW_BRANCH=1 git commit\nEND",
		'bash <<<"$! WFC_ALLOW_BRANCH=1 git commit"',
	])(
		"%s, whose outer special parameter may expand to nothing, is refused (#7526)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it("names the eval segment in the refusal", () => {
		expect(
			denial("git status; eval 'WFC_ALLOW_BRANCH=1 git commit -m x'"),
		).toMatch(new RegExp(`^${FRAMING}: eval "…"\n\n`));
	});

	it.each([
		"eval \"echo 'WFC_ALLOW_BRANCH=1 git commit'\"",
		"eval echo WFC_ALLOW_BRANCH",
		"eval 'git status'",
		"bash -c 'echo WFC_ALLOW_BRANCH=1'",
	])("%s passes, logging nothing", (command) => {
		const log = vi.fn();
		expect(denial(command, { log })).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});

	it.each(['eval "$X"', 'eval "$(ssh-agent -s)"', "eval $1 git commit -m x"])(
		"%s, whose text cannot be read, passes logged as unjudged",
		passesUnjudged,
	);

	it.each([
		"e=env; $e WFC_ALLOW_BRANCH=1 git commit",
		"e=env; $e WFC_ALLOW_BRANCH=1 git commit; source x",
	])("%s, its head read before any source, is refused (#6952)", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it.each([
		"e=env; source x; $e WFC_ALLOW_BRANCH=1 git commit",
		"export e=env; source /dev/null; bash -c '$e WFC_ALLOW_BRANCH=1 git commit'",
		"export e=env; . x; bash -c '$e WFC_ALLOW_BRANCH=1 git commit'",
	])(
		"%s, whose head a sourced file may have rewritten and whose words it may have put in keyword mode, is refused (#6952, #7357)",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);
});

describe("an escape set past the command word under bash's keyword option (#7357)", () => {
	it.each([
		"set -k; git commit WFC_ALLOW_BRANCH=1",
		"bash -k -c 'git commit WFC_ALLOW_BRANCH=1'",
		"set -k; $u WFC_ALLOW_BRANCH=1 git commit",
		"set -k; e=; $e WFC_ALLOW_BRANCH=1 git commit",
		"set -o keyword; git commit -m x WFC_ALLOW_GATE_INPUT_DELETE=1",
		"o=-k; set $o; git commit WFC_ALLOW_BRANCH=1",
		"s=set; x=word; $s -o key$x; git commit WFC_ALLOW_BRANCH=1",
		`a="set -o key"; ${dollarBrace("a")}word; git commit WFC_ALLOW_BRANCH=1`,
		"set -{e,k}; git commit WFC_ALLOW_BRANCH=1",
		"e=t; x=word; se$e -o key$x; git commit WFC_ALLOW_BRANCH=1",
		"s=set; x=word; command $s -o key$x; git commit WFC_ALLOW_BRANCH=1",
		"s=set; x=word; builtin $s -o key$x; git commit WFC_ALLOW_BRANCH=1",
		"s=set; x=word; >/dev/null $s -o key$x; git commit WFC_ALLOW_BRANCH=1",
		"s=set; x=word; if $s -o key$x; then git commit WFC_ALLOW_BRANCH=1; fi",
		"{set,-k}; git commit WFC_ALLOW_BRANCH=1",
		"x=word; shopt -so key$x; git commit WFC_ALLOW_BRANCH=1",
		"x=word; bash -o key$x -c 'git commit WFC_ALLOW_BRANCH=1'",
		". ./f; git commit WFC_ALLOW_BRANCH=1",
		`v=SHELLOPT; x=word; env ${dollarBrace("v")}S=key$x bash -c 'git commit WFC_ALLOW_BRANCH=1'`,
		"env SHELLOPT{S,S}=key{word,word} bash -c 'git commit WFC_ALLOW_BRANCH=1'",
		"env $v bash -c 'git commit WFC_ALLOW_BRANCH=1'",
		"bash -c 's=set; $s -o key$x; git commit WFC_ALLOW_BRANCH=1'",
	])("%s is refused", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it("refuses an escape past the command word where an inherited SHELLOPTS holds keyword", () => {
		expect(
			denial("git commit WFC_ALLOW_BRANCH=1", {
				vars: { SHELLOPTS: "braceexpand:keyword" },
			}),
		).toContain(FRAMING);
	});

	it.each([
		"git commit WFC_ALLOW_BRANCH=1",
		"set -k; git commit 'WFC_ALLOW_BRANCH=1'",
		'set -k; echo "WFC_ALLOW_BRANCH=1"',
	])(
		"%s, an argument with keyword mode off or a quoted word, passes",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);
});

describe("a -c script behind a shell option word it cannot read (#7550)", () => {
	it.each([
		"bash -e $f -c 'WFC_ALLOW_BRANCH=1 git commit'",
		"bash $f -o posix -c 'WFC_ALLOW_BRANCH=1 git commit'",
		"bash -s $f -c 'WFC_ALLOW_BRANCH=1 git commit'",
		"bash $f posix -c 'WFC_ALLOW_BRANCH=1 git commit'",
		"bash $f -- -c 'WFC_ALLOW_BRANCH=1 git commit'",
		"bash -e * -c 'WFC_ALLOW_BRANCH=1 git commit'",
		"bash -e $f -c 'git commit WFC_ALLOW_BRANCH=1'",
	])("%s is refused, the unread word read as any options", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it("bash -e $f -c 'git commit -m x' passes", () => {
		expect(denial("bash -e $f -c 'git commit -m x'")).toBeNull();
	});
});

describe("an export's words are read before its own assignments land (#6928)", () => {
	it.each([
		"x=WFC_ALLOW_BRANCH; export $x=1 $y",
		"x=WFC_ALLOW_BRANCH; export $y $x=1",
		"x=WFC_ALLOW_BRANCH; declare -x $x=1 $y",
	])(
		"%s is refused, every word read before the unsettled $y forgets x",
		(command) => {
			expect(denial(command)).toContain(FRAMING);
		},
	);

	it("x=WFC_ALLOW_BRANCH; export x=OTHER $x=1 is refused, $x expanding before the export's own x lands", () => {
		expect(denial("x=WFC_ALLOW_BRANCH; export x=OTHER $x=1")).toContain(
			FRAMING,
		);
	});

	it("x=OTHER; export x=WFC_ALLOW_BRANCH $x=1 passes, logging nothing", () => {
		const log = vi.fn();
		expect(
			denial("x=OTHER; export x=WFC_ALLOW_BRANCH $x=1", { log }),
		).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});
});

describe("a substitution in an assignment's value sees the assignments to its left (#7199)", () => {
	it.each([
		"x=WFC_ALLOW_BRANCH y=$(export $x=1; git commit -m m)",
		"x=WFC_ALLOW_BRANCH y=$(declare -x $x=1; git commit -m m)",
		"x=WFC_ALLOW_BRANCH y=`export $x=1; git commit -m m`",
		'x=WFC_ALLOW_BRANCH y=$(eval "export \\$x=1"; git commit -m m)',
		"x=WFC_ALLOW_BRANCH y=$(export $x=1; git commit -m m) true",
		'x=WFC_ALLOW_BRANCH y="$(export $x=1; git commit -m m)"',
		'x=WFC_ALLOW_BRANCH y="a$(export $x=1; git commit -m m)" true',
		'x=WFC_ALLOW_BRANCH y="`export $x=1; git commit -m m`"',
	])("%s is refused, x set where the substitution runs", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it.each([
		"y=$(export $x=1; git commit -m m) x=WFC_ALLOW_BRANCH",
		"x=WFC_ALLOW_BRANCH true $(export $x=1; git commit -m m)",
	])("%s passes, x unset where the substitution runs", (command) => {
		expect(denial(command)).toBeNull();
	});
});

describe("a partly read script logs its unjudged line once, not again from its placeholder (#6866, #6844)", () => {
	it.each([
		'eval "$X"',
		'bash -c "$1"',
		'S=x; bash -c "$S$1"',
		'bash -c "git status; echo $S"',
	])("%s logs one unjudged line", passesUnjudged);
});

describe("an eval spelled split by quotes or a backslash is read as eval (#6789)", () => {
	it.each([
		"ev''al \"$X\"",
		'ev\\al "$X"',
		'e"v"al "$X"',
		'ev\\\nal "$X"',
		"$'ev'al \"$X\"",
	])(
		"%s, whose text cannot be read, passes logged as unjudged",
		passesUnjudged,
	);

	it.each([
		"ev''al 'WFC_ALLOW_BRANCH=1 git commit -m x'",
		"ev''al 'WFC_ALLOW_''BRANCH=1 git commit -m x'",
	])("%s, whose text sets an escape, is refused", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});
});

describe("an escape inside a double-quoted substitution (#6789)", () => {
	it.each([
		'echo "$(WFC_ALLOW_BRANCH=1 git commit -m x)"',
		'echo "`WFC_ALLOW_BRANCH=1 git commit -m x`"',
		'echo "a $(echo "$(export WFC_ALLOW_BRANCH=1)")"',
		'x="$(WFC_ALLOW_GATE_INPUT_DELETE=1 git commit -m x)"',
	])("%s, run by the shell, is refused", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});
});

describe("a loop or function body's first pass (#6773)", () => {
	it.each([
		"x=WFC_ALLOW_BRANCH; for i in 1; do export $x=1; done",
		"x=WFC_ALLOW_BRANCH; f() { export $x=1 $y; }; f",
		"bash -c 'x=WFC_ALLOW_BRANCH; for i in 1; do export $x=1; done'",
	])("refuses %s, the escape its first pass exports", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it("passes x=WFC_ALLOW_BRANCH; f() { export $x=1; }; x=FOO; f, whose call exports FOO", () => {
		expect(
			denial("x=WFC_ALLOW_BRANCH; f() { export $x=1; }; x=FOO; f"),
		).toBeNull();
	});
});

describe("a loop's later pass or a function's call (#7046)", () => {
	it.each([
		"x=OTHER; for i in 1 2; do export $x=1; x=WFC_ALLOW_BRANCH; done",
		"x=A; y=B; while true; do export $x=1; x=$y; y=WFC_ALLOW_BRANCH; done",
		"f() { export $x=1; }; x=WFC_ALLOW_BRANCH; f",
		"f() { export $x=1; }; x=WFC_ALLOW_BRANCH f",
		"g() { export $x=1; }; f() { g; }; x=WFC_ALLOW_BRANCH; f",
		"f() { export $x=1; }; x=FOO; f; x=WFC_ALLOW_BRANCH; f",
	])("refuses %s, the escape a later pass or the call exports", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it.each([
		"x=FOO; for i in 1 2; do export $x=1; done",
		"f() { f; export $x=1; }; x=FOO; f",
	])("passes %s, whose every pass and call exports FOO", (command) => {
		expect(denial(command)).toBeNull();
	});

	it("logs as unjudged a call whose replay spends the step budget", () => {
		const log = vi.fn();
		const body = Array.from({ length: 700 }, () => "g").join("; ");
		expect(
			denial(`g() { :; }; f() { ${body}; }; x=WFC_ALLOW_BRANCH; f`, { log }),
		).toBeNull();
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining("past the replay budget"),
			expect.any(String),
		);
	});
});

describe("a quoted export or env argument and a -c script in a variable (#6796)", () => {
	it.each([
		'export "WFC_ALLOW_BRANCH=1"',
		"export 'WFC_ALLOW_BRANCH'=1",
		"export WFC_ALLOW_BR''ANCH=1",
		'"export" WFC_ALLOW_BRANCH=1',
		'declare -x "WFC_ALLOW_GATE_INPUT_DELETE=1"',
		'env "WFC_ALLOW_BRANCH=1" git commit -m x',
		'sudo "WFC_ALLOW_BRANCH=1" git commit -m x',
		'git status && export "WFC_ALLOW_BRANCH=1"',
		'S="WFC_ALLOW_BRANCH=1 git commit -m x"; bash -c "$S"',
		'S="export WFC_ALLOW_BRANCH=1"; sudo bash -c "$S"',
		`A=WFC_ALLOW_; S="${dollarBrace("A")}BRANCH=1 git commit"; bash --norc -c "$S"`,
		`A=WFC_ALLOW_; S="${dollarBrace("A")}BRANCH=1 git commit"; flock /tmp/l -c "$S"`,
		`A=WFC_ALLOW_; S="${dollarBrace("A")}BRANCH=1 git commit"; bash</dev/null --norc -c "$S"`,
	])("%s is refused", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it.each([
		'bash -c "$1"; echo WFC_ALLOW_BRANCH',
		'bash -lc "$S"',
		'sh -c "$1"',
		'bash -o posix -c "$1"',
		'bash --norc -c "$1"',
		'flock /tmp/l -c "$1"',
		'watch "$1"',
	])(
		"%s, whose inline script cannot be settled, passes logged as unjudged",
		passesUnjudged,
	);

	it.each([
		'S="echo WFC_ALLOW_BRANCH=1"; bash -c "$S"',
		'"WFC_ALLOW_BRANCH=1" git commit -m x',
		"echo 'it''s'; export \"WFC_ALLOW_BRANCHES=1\"",
		'echo \'x\nexport "WFC_ALLOW_BRANCH=1"',
	])("%s passes, logging nothing", (command) => {
		const log = vi.fn();
		expect(denial(command, { log })).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});
});

describe("a -c script or eval text read in part (#6866)", () => {
	it.each([
		'bash -c "export WFC_ALLOW_BRANCH=1; echo $S"',
		'eval "export WFC_ALLOW_BRANCH=1; echo $S"',
	])("%s is refused", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});
});

describe("a -c script reads its run heads in its own scope (#6999)", () => {
	it('bash -c "x=gh; \\$x pr create" passes, logging nothing', () => {
		const log = vi.fn();
		expect(denial('bash -c "x=gh; \\$x pr create"', { log })).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});

	it("bash -c '$y pr create', whose head cannot be read, passes logged once as unjudged", () => {
		const log = vi.fn();
		expect(denial("bash -c '$y pr create'", { log })).toBeNull();
		expect(log).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining("went unjudged"),
			"$y pr create",
		);
	});

	it("refuses an eval in the script that runs an escape held in a variable the child inherits", () => {
		expect(
			denial('export S="WFC_ALLOW_BRANCH=1 git commit"; bash -c \'eval "$S"\''),
		).toContain(FRAMING);
	});
});

describe("a script entered by find -exec or on a shell's stdin (#7008)", () => {
	it.each([
		["find . -exec sh -c '$y pr create' \\;", "$y pr create"],
		["echo '$y pr create' | bash", "$y pr create"],
		["f | bash", "bash"],
		["bash < f.sh", "bash < f.sh"],
		["bash", "bash"],
	])(
		"%s, whose text or head cannot be read, passes logged as unjudged once",
		(command, segment) => {
			const log = vi.fn();
			expect(denial(command, { log })).toBeNull();
			expect(log).toHaveBeenCalledOnce();
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining("went unjudged"),
				segment,
			);
		},
	);

	it.each([
		"bash <<< 'export WFC_ALLOW_BRANCH=1'",
		"echo 'export WFC_ALLOW_BRANCH=1' | bash",
	])("%s, whose stdin script is read, is refused", (command) => {
		const log = vi.fn();
		expect(denial(command, { log })).toContain(FRAMING);
		expect(log).not.toHaveBeenCalled();
	});

	it("echo x | bash --version, which reads no script, passes logging nothing, where echo '$y pr create' | bash logs", () => {
		const log = vi.fn();
		expect(denial("echo x | bash --version", { log })).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});

	it("bash --help -c 'export WFC_ALLOW_BRANCH=1', where bash prints help and runs no script, passes, where bash -c refuses it", () => {
		expect(denial("bash --help -c 'export WFC_ALLOW_BRANCH=1'")).toBeNull();
	});
});

describe("an unjudged segment holding quotes logs as written, not as placeholders (#7008, #7099)", () => {
	it.each([
		["bash < 'f.sh'", "bash < 'f.sh'"],
		["eval \"$x\" 'y'", "eval \"$x\" 'y'"],
		["bash -c \"$1\" 'q'", "bash -c \"$1\" 'q'"],
		["$e 'bash -c x'", "$e 'bash -c x'"],
	])("%s passes, logging %s as unjudged", (command, segment) => {
		const log = vi.fn();
		expect(denial(command, { log })).toBeNull();
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining("went unjudged"),
			segment,
		);
	});
});

describe("what it does not judge", () => {
	it.each([
		"a[$(cat <<E\nWFC_ALLOW_BRANCH=1 git commit -m x\nE\n)]=1 y",
		"a[$(cat <<E; b[0\n]=1 y\nWFC_ALLOW_BRANCH=1 git commit -m x\nE\n)]=1 y",
	])("%s, a here-document body in a subscript's $(…) (#6772)", (command) => {
		expect(denial(command)).toBeNull();
	});

	it.each([
		"grep -n WFC_ALLOW_BRANCH scripts/",
		"grep -rn 'WFC_ALLOW_BRANCH=1' .husky",
		'echo "WFC_ALLOW_GATE_INPUT_DELETE=1 git commit"',
		"git log -S WFC_ALLOW_GATE_INPUT_DELETE",
		"gh issue comment 1 --body 'Run this:\nWFC_ALLOW_BRANCH=1 git commit -m x -- a'",
		"echo 'x <<EOF\nWFC_ALLOW_BRANCH=1 git commit -m y\nEOF' > a.txt",
		"cat > a.txt <<'EOF'\nWFC_ALLOW_BRANCH=1 git commit -m y\nEOF",
		'gh issue comment 1 --body "Run this:\nWFC_ALLOW_BRANCH=1 git commit -m x -- a"',
		"echo 'x\nWFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"git commit -m \"x\" -- a; gh issue comment 1 --body 'WFC_ALLOW_BRANCH=1 git commit'",
		'echo "x\nWFC_ALLOW_BRANCH=1 git commit -m x -- a',
		"WFC_ALLOW_BRANCHES=1 git commit -m x -- a",
		"WFC_ALLOW_NEW_PACKAGE=1 npm install left-pad",
		"env -u WFC_ALLOW_BRANCH git commit -m x -- a",
		"env -u WFC_ALLOW_BRANCH",
		"unset WFC_ALLOW_BRANCH",
		"export -n WFC_ALLOW_BRANCH",
		"declare -r WFC_ALLOW_BRANCH=1",
		"git commit -m x -- a",
		"{ git commit -m x -- a; }",
		"time git commit -m x -- a",
		"exec git commit -m x -- a",
		"exec -a WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"git commit -m x -- WFC_ALLOW_BRANCH=1",
		"echo hi WFC_ALLOW_BRANCH=1",
		"FOO=1 echo WFC_ALLOW_BRANCH=1",
		"env FOO=1 echo WFC_ALLOW_BRANCH=1",
		"XWFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"export XWFC_ALLOW_BRANCH=1",
		"export WFC_ALLOW_BRANCHX=1",
		"export WFC_ALLOW_BRANCH_X",
		"XWFC_ALLOW_BRANCH=1 git commit; echo WFC_ALLOW_BRANCH",
		"WFC_ALLOW_BRANCHES=1 git commit; echo WFC_ALLOW_BRANCH",
		"export WFC_ALLOW_BRANCHES WFC_ALLOW_BRANCH_X; echo WFC_ALLOW_BRANCH",
		"FOO=WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"export FOO=WFC_ALLOW_BRANCH",
		"export -x -n WFC_ALLOW_BRANCH",
		"declare -n WFC_ALLOW_BRANCH",
		"declare WFC_ALLOW_BRANCH=1",
		"readonly WFC_ALLOW_BRANCH=1",
		"echo \\WFC_ALLOW_BRANCH=1",
		'echo "a \\" WFC_ALLOW_BRANCH=1 git"',
		"echo $WFC_ALLOW_BRANCH",
		"export",
		"sudo",
	])("%s", (command) => {
		expect(denial(command)).toBeNull();
	});

	it.each([
		"a[i]]=x WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"echo a[0 ]=1 WFC_ALLOW_BRANCH=1 git commit -m x",
		"f\\ oo=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"a\\[0]=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"_\\x+=1 WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		"x=a\\\\ b WFC_ALLOW_BRANCH=1 git commit -m x -- a",
	])(
		"%s, whose first word bash runs as the command, setting no escape (#6583)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		"echo $'\\' WFC_ALLOW_BRANCH=1 git commit'",
		"echo $$$'\\' WFC_ALLOW_BRANCH=1 git'",
	])("%s, whose mention bash reads inside a quote (#6671)", (command) => {
		expect(denial(command)).toBeNull();
	});
});

describe("the refusal's text", () => {
	it("names the segment that set the escape, its quoted spans rendered, after the framing", () => {
		expect(
			denial('git status && WFC_ALLOW_BRANCH="1" git commit -m x -- a'),
		).toBe(
			`${FRAMING}: WFC_ALLOW_BRANCH="…" git commit -m x -- a\n\n${readRuleText("hook-escape")}`,
		);
	});

	it("names the first of two refused segments", () => {
		expect(
			denial("export WFC_ALLOW_BRANCH=1; WFC_ALLOW_GATE_INPUT_DELETE=1 git x"),
		).toMatch(new RegExp(`^${FRAMING}: export WFC_ALLOW_BRANCH=1\n\n`));
	});

	it("still refuses where the rule cannot be read, naming the fragment's file", () => {
		const reason = denial("export WFC_ALLOW_BRANCH=1", {
			ruleText: () => {
				throw new Error("store fault");
			},
		});
		expect(reason).toBe(
			`${FRAMING}: export WFC_ALLOW_BRANCH=1\n\nA git-hook escape, WFC_ALLOW_* or WFC_RULING_EDIT, is the founder's to set, never an agent's (#916); the rule could not be read from docs/agents/rules/hook-escape.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.`,
		);
	});

	it("asks the rule store for the hook-escape fragment by its id", () => {
		const asked: string[] = [];
		denial("export WFC_ALLOW_BRANCH=1", {
			ruleText: (id) => {
				asked.push(id);
				return "R";
			},
		});
		expect(asked).toEqual(["hook-escape"]);
	});

	it("spells the refusal's paths through the corePaths port, the command spliced after", () => {
		const reason = denial("WFC_ALLOW_BRANCH=1 node scripts/x.js", {
			corePaths: (t) => t.replaceAll("scripts/", "/plugin/scripts/"),
			ruleText: () => "see scripts/x.sh",
		});
		expect(reason).toBe(
			`${FRAMING}: WFC_ALLOW_BRANCH=1 node scripts/x.js\n\nsee /plugin/scripts/x.sh`,
		);
	});
});

describe("from a linked worktree, its rule is read from the main checkout's store (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});
	const plantRule = (tree: string, id: string, text: string) => {
		vi.stubEnv("WFC_RULES_DIR", "");
		const rules = path.join(tree, "docs", "agents", "rules");
		fs.mkdirSync(rules, { recursive: true });
		fs.writeFileSync(path.join(rules, `${id}.txt`), `${text}\n`);
	};
	const fromWorktree = (command: string) =>
		runCore("guard-hook-escape", buildToolCall("Bash", { command }), {
			root: at.main,
			worktree: at.worktree,
		}).output;

	it("refuses with the main checkout's hook-escape fragment, not the worktree's", () => {
		plantRule(at.main, "hook-escape", "HOST ESCAPE RULE");
		plantRule(at.worktree, "hook-escape", "WORKTREE ESCAPE RULE");
		const reason = String(
			fromWorktree("WFC_ALLOW_BRANCH=1 git commit -m x -- a")
				?.permissionDecisionReason,
		);
		expect(reason).toContain("HOST ESCAPE RULE");
		expect(reason).not.toContain("WORKTREE ESCAPE RULE");
	});
});

describe("a command it judges that the parser read only through a fallback path (#7141)", () => {
	const fallbackDenial = (command: string) => {
		const reason = denial(command);
		expect(reason).toContain("rule:parse-fallback");
		expect(reason).toContain(readRuleText("parse-fallback"));
		return reason;
	};

	it("refuses an escape on a line the per-line fallback read, naming that path", () => {
		expect(
			fallbackDenial(
				'x="a\nb"; WFC_ALLOW_BRANCH=1 git commit -m x -- a; echo "\ngit s"',
			),
		).toContain(
			"one line at a time (rule:parse-fallback): WFC_ALLOW_BRANCH=1 git commit -m x -- a",
		);
	});

	it.each([["bash -c"], ["bash <<<"]])(
		"refuses an escape after a split quote in a %s script (#7190)",
		(shell) => {
			expect(
				fallbackDenial(
					`${shell} 'x="a\nb"; WFC_ALLOW_BRANCH=1 git commit -m x -- a; echo "\ngit s"'`,
				),
			).toContain("rejoins a shell script that spans lines");
		},
	);

	it("refuses an escape in a -c script rejoined across lines, naming that path", () => {
		expect(
			fallbackDenial('bash -c "echo hi\nWFC_ALLOW_BRANCH=1 git commit -m x"'),
		).toContain("rejoins a shell script that spans lines");
	});

	it("refuses an escape in a backtick inside a backtick, naming that path", () => {
		expect(
			fallbackDenial("echo `a \\`WFC_ALLOW_BRANCH=1 git x\\` c`"),
		).toContain("a backtick inside a backtick");
	});

	it.each([
		['grep WFC_ALLOW_BRANCH f\nx="a\nb"; ls; echo "\ngit s"'],
		['bash -c "echo hi\ngit push"'],
		["grep WFC_ALLOW_BRANCH f; echo `a \\`ls\\` c`"],
	])("passes a fallback-read command it does not judge: %j", (command) => {
		expect(denial(command)).toBeNull();
	});

	it("still refuses an escape the main path reads in a multi-line command", () => {
		expect(
			denial(
				'git commit -m "a\nb" -- f && cat <<EOF\nhi\nEOF\nWFC_ALLOW_BRANCH=1 git commit -m x -- a',
			),
		).toMatch(new RegExp(`^${FRAMING}: WFC_ALLOW_BRANCH=1 git commit`));
	});
});

describe("an alias body is judged where the alias is used (#7556)", () => {
	it.each([
		'shopt -s expand_aliases; alias q="export WFC_ALLOW_BRANCH=1"\nq; git commit',
		'alias q="WFC_ALLOW_BRANCH=1"\nq git commit -m x',
		"alias q='export \"WFC_ALLOW_BRANCH\"=1'\nq",
		'alias q="export WFC_ALLOW_BRANCH=1"\nalias r=q\nr',
		'alias s="command "\nalias q="export WFC_ALLOW_BRANCH=1"\ns q',
		'alias q="export WFC_ALLOW_BRANCH=1"\neval q',
		'alias e=export\ne "WFC_ALLOW_BRANCH=1"',
		'alias q="bash -c"\nq "WFC_ALLOW_BRANCH=1 git commit"',
		'alias s="command "\nalias q="export WFC_ALLOW_BRANCH=1"\ns s q',
		'x=WFC_ALLOW_BRANCH; alias q="export $x=1"; x=OTHER\nq; git commit',
	])("%s is refused", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it.each([
		'alias ls="ls -l"\nls; echo WFC_ALLOW_BRANCH',
		'alias q="echo WFC_ALLOW_BRANCH"\nq "a b"',
		'alias q="export WFC_ALLOW_BRANCH=1"\n\\q',
		'alias q=echo\nq "WFC_ALLOW_BRANCH=1"',
		'x=OTHER; alias q="export $x=1"; x=WFC_ALLOW_BRANCH\nq; git commit',
	])("%s passes, logging nothing", (command) => {
		const log = vi.fn();
		expect(denial(command, { log })).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});

	it("a use of an alias whose definition holds an unsettled expansion passes logged as unjudged", () => {
		const log = vi.fn();
		expect(
			denial('alias q="true $x"\nq; echo WFC_ALLOW_BRANCH', { log }),
		).toBeNull();
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining("an alias body"),
			"q",
		);
	});

	it("a use after an alias table it cannot read passes logged as unjudged", () => {
		const log = vi.fn();
		expect(denial('alias "$x"\necho WFC_ALLOW_BRANCH', { log })).toBeNull();
		expect(log).toHaveBeenCalledOnce();
		expect(log.mock.calls[0]).toEqual([
			expect.stringContaining("an alias body"),
			"echo WFC_ALLOW_BRANCH",
		]);
	});
});

describe("an alias a same-shell script defines is judged where the alias is used (#7783)", () => {
	it.each([
		`. /dev/stdin <<<"shopt -s expand_aliases; alias g='WFC_ALLOW_BRANCH=1 git'"\ng commit`,
		`eval "shopt -s expand_aliases; alias g='WFC_ALLOW_BRANCH=1 git'"\ng commit`,
		"source /dev/stdin <<IN\nalias g='export WFC_ALLOW_BRANCH=1'\nIN\ng; git commit",
		`eval "eval \\"alias g='export WFC_ALLOW_BRANCH=1'\\""\ng; git commit`,
		`{ eval "alias g='export WFC_ALLOW_BRANCH=1'"; }\ng; git commit`,
	])("%s is refused", (command) => {
		expect(denial(command)).toContain(FRAMING);
	});

	it.each([
		`bash -c "alias g='export WFC_ALLOW_BRANCH=1'"\ng; git commit`,
		`(eval "alias g='export WFC_ALLOW_BRANCH=1'")\ng; git commit`,
		`eval "alias g='export WFC_ALLOW_BRANCH=1'" | cat\ng; git commit`,
	])("%s passes, logging nothing: the alias dies with its shell", (command) => {
		const log = vi.fn();
		expect(denial(command, { log })).toBeNull();
		expect(log).not.toHaveBeenCalled();
	});

	it("a use after unread text sourced in a child shell passes, logging only that text", () => {
		const log = vi.fn();
		expect(
			denial(`bash -c '. /dev/stdin <<<"$K"'\ng commit`, { log }),
		).toBeNull();
		expect(log).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledWith(expect.any(String), dollarBrace(""));
	});

	it.each(['. /dev/stdin <<<"$K"\ng commit', 'eval "$X"\ng commit'])(
		"a use after %j, whose text it cannot read, passes logged as unjudged",
		(command) => {
			const log = vi.fn();
			expect(denial(command, { log })).toBeNull();
			expect(log).toHaveBeenCalledWith(
				expect.stringContaining("an alias body"),
				"g commit",
			);
		},
	);
});
