// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import {
	lastRun,
	lastWalkedScript,
	SHARED,
	WORKTREE,
	walkGitWith,
	walkMap,
} from "./shell-parse-testkit.ts";

describe("a scalar copied from a whole array expansion settles to the elements bash joins (#6832)", () => {
	it.each([
		`a=(gh pr create); x="${dollarBrace("a[*]")}"; $x`,
		`a=(gh pr create); x="${dollarBrace("a[@]")}"; $x`,
		`a=(gh pr create); x=${dollarBrace("a[*]")}; $x`,
		`a=(gh pr create); x=${dollarBrace("a[@]")}; $x`,
	])("%s walks gh pr create", (command) => {
		expect(lastRun(command)).toEqual(["gh", "pr", "create"]);
	});

	it.each([
		`x="\${b[*]}"; $x pr`,
		`a=(gh "$u"); x="${dollarBrace("a[*]")}"; $x`,
		`a=(gh pr); x="${dollarBrace("a[*]")}"; "$x" create`,
		`a=(gh pr create); x="${dollarBrace("a[*]")}"; IFS=:; $x`,
	])("leaves the head of %s as written, the value unknown", (command) => {
		expect((lastRun(command) ?? [])[0]).not.toBe("gh");
	});

	it.each([
		[`a=(gh pr create); x="${dollarBrace("a[*]")}"; eval "$x"`, "gh pr create"],
		[`a=(gh pr create); x=${dollarBrace("a[*]")}; eval "$x"`, "gh pr create"],
		[
			`a=(gh pr create); IFS=:; x="${dollarBrace("a[@]")}"; eval "$x"`,
			"gh pr create",
		],
		[
			`a=(gh pr create); IFS=:; x="${dollarBrace("a[*]")}"; eval "$x"`,
			"gh:pr:create",
		],
		[
			`[ -n "$u" ] && IFS=:; a=(gh pr); x="${dollarBrace("a[*]")}"; eval "$x"`,
			"gh pr",
		],
		[
			`read IFS; a=(gh pr create); x="${dollarBrace("a[*]")}"; eval "$x"`,
			"gh pr create",
		],
		[`x="\${b[*]}"; eval "$x"`, null],
	])("walks %s's eval text as the commands %j", (command, text) => {
		expect(lastWalkedScript(command)).toEqual(text);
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
			`IFS=:; y="gh:pr:create"; a=($y); "${dollarBrace("a[@]")}"`,
			["gh", "pr", "create"],
		],
		[
			`y="gh pr"; a=($y); "${dollarBrace("a[@]")}" create`,
			["gh", "pr", "create"],
		],
		[`IFS=:; a=(gh pr create); ${dollarBrace("a[*]")}`, ["gh", "pr", "create"]],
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
			`a=(-exec gh \\;); find . "${dollarBrace("a[@]")}"`,
			["find", ".", "-exec", "gh", ";"],
		],
		[`a=("a;b" '$y'); echo ${dollarBrace("a[*]")}`, ["echo", "a;b", "$y"]],
		[
			`y="pr create"; a=(gh $y); "${dollarBrace("a[@]")}"`,
			["gh", "pr", "create"],
		],
		[
			`y="-exec gh pr create ;"; a=($y); find . "${dollarBrace("a[@]")}"`,
			["find", ".", "-exec", "gh", "pr", "create", ";"],
		],
		[
			`b=(gh pr create); a=("\${b[@]}"); "${dollarBrace("a[@]")}"`,
			["gh", "pr", "create"],
		],
		[
			`b=(p q r); a=("x\${b[@]}y"); "${dollarBrace("a[@]")}"`,
			["xp", "q", "ry"],
		],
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
		expect(
			lastRun(`set -- gh pr; a=("$@"); "${dollarBrace("a[@]")}"`)?.at(-1),
		).toBe(`${dollarBrace("a[@]")}`);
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
		[`x='a;gh pr create'; export y="$x"; eval "$y"`, "a; gh pr create"],
		[`x='a;gh pr create'; declare y=$x; eval "$y"`, "a; gh pr create"],
		[`x='a;gh pr create'; export y=$x; eval "$y"`, "a; gh pr create"],
		[`f() { x='a;gh pr create'; local y="$x"; eval "$y"; }`, "a; gh pr create"],
		[`x='$z'; export y=$x; z='gh pr create'; eval $y`, "$z"],
	])("walks %s's eval text as the commands %j", (command, text) => {
		expect(lastWalkedScript(command)).toEqual(text);
	});

	it.each([
		`v="gh pr create"; x=q; export "$o" y="$v"; eval "$x"`,
		`v="gh pr create"; x=q; declare $o y="$v"; eval "$x"`,
	])(
		"leaves %s's eval text unread past an unsettled option word",
		(command) => {
			expect(lastWalkedScript(command)).toBeNull();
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
