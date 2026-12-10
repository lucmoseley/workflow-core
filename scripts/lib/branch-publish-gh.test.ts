// @vitest-environment node

import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { renderSessionRules } from "./adopter-skeleton.js";
import {
	branchPublishFixture,
	callsPath,
	denial,
	dir,
	elsewhere,
	ghAnswering,
	logs,
	readCalls,
	shared,
} from "./branch-publish-testkit.ts";
import { stubGhScript } from "./gh-stub.ts";
import { loadCores } from "./guard-core-load.js";
import { readRuleText } from "./rule-text.js";
import { shellQuote } from "./sh-quote.mts";
import { braced } from "./shell-expansion-testkit.ts";

branchPublishFixture("read-only");

describe("a pull request is denied", () => {
	it.each([
		"gh pr create",
		"gh pr create --fill --base main",
		"gh pr new -t x -b y",
		"gh -R owner/repo pr create --fill",
		"gh pr -R owner/repo create --fill",
		'gh pr "create" --fill',
		"gh 'pr' create --fill",
		"timeout 30 gh pr create --fill",
		"/usr/bin/gh pr create",
		"git status && gh pr create --fill",
		"gh api repos/o/r/pulls -f title=x -f head=feature-x -f base=main",
		"gh api /repos/o/r/pulls --method POST --input body.json",
		"gh api -X POST repos/o/r/pulls",
		"gh api 'repos/o/r/pulls?x=y' -f title=x",
		"gh api graphql -f query='mutation { createPullRequest(input: {}) { clientMutationId } }'",
	])("%s", (command) => {
		const why = denial(command);
		expect(why).toContain("opens a pull request");
		expect(why).toContain(readRuleText("branch-publish"));
	});

	it.each([
		`a=(gh pr); "${braced("a[@]")}" create --fill`,
		`a=(gh pr); ${braced("a[@]")} create --fill`,
		`a=(gh pr); a+=(create); "${braced("a[@]")}"`,
		`a=(gh pr); eval "${braced("a[@]")}" create --fill`,
		'x="gh pr create --fill"; $x',
		'x="gh pr create --fill"; eval "$x"',
		'eval "gh pr create --fill"',
		'x="gh pr create --fill"; bash -c "$x"',
		`a=(gh pr); command "${braced("a[@]")}" create --fill`,
		`a=(gh pr); env "${braced("a[@]")}" create --fill`,
		`a=(gh pr); sudo "${braced("a[@]")}" create --fill`,
		`a=(gh pr); nohup "${braced("a[@]")}" create --fill`,
		"x=gh; command $x pr create --fill",
		"x=pr; gh $x create --fill",
		`a=(pr create); gh "${braced("a[@]")}" --fill`,
		`a=(gh pr create); command "${braced("a[@]")}"`,
		`a=(gh pr create); nohup "${braced("a[@]")}"`,
		`a=(gh pr create); "\${a[0]}" "\${a[1]}" "\${a[2]}"`,
		`a=(gh pr); a+=(create); command "${braced("a[@]")}"`,
		`a=(gh pr); a+=(create); nohup "${braced("a[@]")}"`,
		`a=(gh pr); a+=(create); "\${a[0]}" "\${a[1]}" "\${a[2]}"`,
		'x="gh pr create"; command $x',
		'x="1 gh pr create --fill"; env A=$x',
		'x="1 gh pr create --fill"; sudo B=$x',
		'x="gh pr create --fill"; xargs $x',
		`x=pr; gh ${braced("x:-zz")} create --fill`,
		`x=gh; ${braced("x:-zz")} pr create --fill`,
	])(
		"%s, a command held in an array or a variable (#6818, #6827, #7042)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		"f() { gh $x create --fill; }; x=pr; f",
		"f() { $x pr create --fill; }; x=gh; f",
	])(
		"%s is denied, its function body read with the caller's values (#7041)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it("passes a function body its caller settles to a read (#7041)", () => {
		expect(denial("f() { gh $x create --fill; }; x=view; f")).toBeNull();
	});

	it("denies a loop's later pass that settles the call (#7041)", () => {
		expect(
			denial("x=view; for i in 1 2; do gh pr $x --fill; x=create; done"),
		).toContain("opens a pull request");
	});

	it.each([
		"b=spike/x; for i in 1 2; do git push origin $b; b=$(cat y); done",
		"f() { gh $x create --fill; }; x=pr; f",
		"f() { git $x origin main; }; x=push; f",
	])("%s is denied once its replay spends the step budget (#7041)", (tail) => {
		const pad = `for a in 1; do ${Array.from({ length: 2100 }, () => "true").join("; ")}; done`;
		expect(denial(`${pad}; ${tail}`)).toContain("past what this guard reads");
	});

	it("denies a -c script whose replay spends the step budget (#7041)", () => {
		const pad = `for a in 1; do ${Array.from({ length: 2100 }, () => "true").join("; ")}; done`;
		expect(
			denial(`bash -c '${pad}; f() { gh $x create --fill; }; x=pr; f'`),
		).toContain("past what this guard reads");
	});

	it.each([
		'x=-c; bash $x "gh pr create"',
		'x=-c; sh $x "gh pr create"',
		'x="-n 1"; xargs $x gh pr create',
	])(
		"%s, a wrapper's option held in a variable, still runs the pull request (#6827)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		"x=pr; gh $x create --fill",
		"true && x=pr && gh $x create --fill",
		"true && x=gh && $x pr create --fill",
		"true && x=gh && ($x pr create --fill)",
		"true && x=gh && { :; $x pr create --fill; }",
		'x="gh pr create --fill"; c && x=1 | cat; $x',
		"if :; then true && x=gh && $x pr create --fill; fi",
		"case a in a) true && x=gh && $x pr create --fill ;; esac",
	])(
		"%s, a word assigned earlier on the line or in its own && chain (#7040)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		"true && x=gh && $x pr create --fill &",
		"true && x=pr && gh $x create --fill &",
		"true && x=gh && $x pr create --fill & wait",
	])(
		"%s, a word assigned in its own backgrounded && chain (#7138)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		"true && eval 'true && x=gh' && $x pr create --fill",
		"eval 'c && x=gh' && $x pr create --fill",
		"{ c && x=gh; } && $x pr create --fill",
		"{ c && x=gh; } && $x pr create --fill &",
		"eval 'c && x=gh' && $x pr create --fill &",
	])(
		"%s, a word assigned in an eval or group whose status an outer && chain reads (#7228)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		`x="gh pr create --fill"; eval '$x'`,
		`a=(gh pr); eval '"${braced("a[@]")}" create --fill'`,
		`x="gh pr create --fill"; eval 'eval "$x"'`,
		`x="gh pr create --fill" eval '$x'`,
		`x="gh pr view 1"; x=gh y=$x eval '$y pr create --fill'`,
		`x="gh pr view 1"; eval 'x="gh pr create --fill"; $x'`,
		`x=1; eval 'x="gh pr create --fill"; $x'`,
		`a=(1); eval 'a=(gh pr); "${braced("a[@]")}" create --fill'`,
		`x=$(date); eval 'x="gh pr create --fill"; $x'`,
		`x="gh pr view 1"; eval "x=\\"gh pr create --fill\\"; \\$x"`,
		`x="gh pr view 1"; eval 'eval "x=\\"gh pr create --fill\\"; \\$x"'`,
	])("%s, eval text reading the outer shell's variables (#6828)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`eval 'x="gh pr create --fill"'; $x`,
		`eval 'a=(gh pr)'; "${braced("a[@]")}" create --fill`,
		`eval 'eval "x=\\"gh pr create --fill\\""'; $x`,
		`x="gh pr create --fill"; y=1 eval 'y=2'; $x`,
		`x="gh pr create --fill"; eval '$x; x=1'`,
		`x="gh pr create --fill"; eval '$x; unset x'`,
		`x="gh pr create --fill"; eval "$x; x=1"`,
		`x=1 builtin eval 'x="gh pr create --fill"'; $x`,
		`x=1 builtin -- eval 'x="gh pr create --fill"'; $x`,
		`eval 'x=1'; x="gh pr create --fill"; $x`,
		`x="gh pr create --fill"; eval "$(cat f)"; $x`,
		`true && eval 'x=gh' && $x pr create --fill`,
	])("%s, eval text writing the outer shell's variables (#6839)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`x="gh pr create --fill"; local x="gh pr view 1"; $x`,
		`f() { x="gh pr view 1"; eval 'local x="gh pr create --fill"; $x'; }; f`,
		`f() { x="gh pr view 1"; eval 'local x="gh pr create --fill"'; $x; }; f`,
		`x="gh pr view 1"; function f { local x="gh pr create --fill"; $x; }; f`,
	])("%s, local assigning only inside a function (#7244)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`bash -c 'x="gh pr create --fill"; $x'`,
		`bash -c "x=gh; \\$x pr create --fill"`,
		`bash -c 'bash -c "x=\\"gh pr create --fill\\"; \\$x"'`,
		"bash <<'OUT'\nx='gh pr create --fill'; $x\nOUT",
		`flock /tmp/l -c 'x="gh pr create --fill"; $x'`,
	])("%s, a shell script reading its own assignments (#6840)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		"export S=gh; bash -c '$S pr create'",
		"S=gh bash -c '$S pr create'",
		`export S=gh; bash -c '$S pr create '"$1"`,
	])(
		"%s, a shell script's head read from an inherited variable (#7038)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it("S=gh; bash -c '$S pr create' passes, S not exported (#7038)", () => {
		expect(denial("S=gh; bash -c '$S pr create'")).toBeNull();
	});

	it.each([
		'x="gh pr view 1"; x="gh pr create --fill"; $x',
		`bash -c 'x="gh pr view 1"; x="gh pr create --fill"; $x'`,
	])("%s, a name reassigned in straight-line code (#6847)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`x='$y'; y="gh pr create"; eval $x`,
		`x='a;gh pr create'; eval $x`,
		`x='$(gh pr create)'; eval echo $x`,
		`x='y=gh; $y pr create --fill'; eval "$x"`,
		`x='y=gh; $y pr create --fill'; eval $x`,
		`x='a;gh pr create'; bash -c "$x"`,
		`x='a;gh pr create'; bash -c "echo $x"`,
	])(
		"%s, eval text held in a value that holds shell syntax (#6852)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		`bash -c "x=gh; \\$x pr create $y"`,
		`bash -c "y=view; x=gh; \\$x pr create \\$y $y"`,
		`bash -c "x=gh; \\$x pr create $1"`,
		`bash -c "x=gh; \\$x pr create \\"$@\\""`,
		`eval "x=gh; \\$x pr create $y"`,
	])(
		"%s, a shell script or eval text carrying an outer name the walk cannot settle (#6866)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		"$u gh pr create",
		"eval $1 gh pr create",
		`$u ${braced("v")} gh pr create --fill`,
		"timeout 30 $u gh pr create",
		"$(true) gh pr create",
		"x=; $x gh pr create",
		`${braced(`u:-${braced("v")}`)} gh pr create`,
		`${braced("u:-")} gh pr create`,
		`bash -c '$u gh pr create'`,
		`bash -c 'x=; $x gh pr create'`,
		`bash -c 'x=$(true); $x gh pr create'`,
	])("%s, a head bash expands to nothing (#7209)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		`a=(gh pr create); x="${braced("a[*]")}"; $x`,
		`a=(gh pr create); x=${braced("a[*]")}; eval "$x"`,
	])("%s, a command copied from an array into a scalar (#6832)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it.each([
		'read IFS <<< ""; x="gh pr create --fill"; $x',
		`read IFS; a=(gh pr create); ${braced("a[@]")}`,
	])(
		"%s, a split head under an IFS the walk lost track of (#6832)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		"IFS=:; x=gh:pr:create; $x",
		`IFS=:; y="pr:create"; a=($y); eval gh "\${a[@]}"`,
		`unset IFS; a=(pr create); x="\${a[*]}"; eval "gh $x"`,
	])(
		"%s, a head split or joined on the IFS the walk tracks (#6845)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);

	it.each([
		"y=create; gh pr $y",
		"x=gh; y=pr; $x $y create",
		"y=api; gh $y -X POST repos/o/r/pulls",
		"f=--repo; gh pr $f o/r create",
		"r=--repo=o/r; gh pr $r create",
		"m=POST; gh api -X $m repos/o/r/pulls",
		"e=repos/o/r/pulls; gh api -X POST $e",
	])("%s, a gh word held in a variable (#6976)", (command) => {
		expect(denial(command)).toContain("opens a pull request");
	});

	it("a pr held in a variable, on a part the line-split fallback read, is refused (#6976)", () => {
		expect(
			denial('x="a\nb"; y=pr; gh $y create --fill; echo "\ngit s"'),
		).toContain("rule:parse-fallback");
	});

	it("bash fed gh pr create by a heredoc (#6689)", () => {
		const why = denial("bash <<OUT\ngh pr create --fill\nOUT");
		expect(why).toContain("opens a pull request");
		expect(why).toContain(readRuleText("branch-publish"));
	});
});

describe("a merge of a Dependabot pull request is denied with the Dependabot rule (#2020)", () => {
	it.each([
		"gh pr merge dependabot/npm_and_yarn/next-16.3.8 --squash",
		"gh pr merge 'dependabot/github_actions/x' --auto",
	])("%s, from the branch named alone", (command) => {
		const why = denial(command, shared, ghAnswering("exit 1"));
		expect(why).toContain("merges a Dependabot pull request");
		expect(why).toContain(readRuleText("dependabot-merge"));
		expect(readCalls()).toBe("");
	});

	it.each([
		["gh pr merge 12 --squash", "pr view 12 --json"],
		["gh -R o/r pr merge 12", "pr view 12 -R o/r --json"],
		["gh --repo=o/r pr merge 12", "pr view 12 -R o/r --json"],
		["gh -Ro/r pr merge 12", "pr view 12 -R o/r --json"],
		["gh pr -R o/r merge 12", "pr view 12 -R o/r --json"],
		["gh pr --repo=o/r merge 12", "pr view 12 -R o/r --json"],
		[`gh "-Ro/r" pr merge 12`, "pr view 12 -R o/r --json"],
		["gh \\-Ro/r pr merge 12", "pr view 12 -R o/r --json"],
		[`gh pr "--repo=o/r" merge 12`, "pr view 12 -R o/r --json"],
		["gh pr merge -b 'a body' 12 --repo o/r", "pr view 12 -R o/r --json"],
		["gh pr merge --squash", "pr view --json"],
		[
			"timeout 30 gh pr merge https://github.com/o/r/pull/3",
			"pr view https://github.com/o/r/pull/3 --json",
		],
	])("%s, from the PR gh pr view reads as Dependabot's", (command, view) => {
		const why = denial(command, shared, ghAnswering("echo true"));
		expect(why).toContain(readRuleText("dependabot-merge"));
		expect(readCalls()).toContain(view);
	});

	it.each([
		"GH_REPO=o/r env -i gh pr merge 12",
		"GH_REPO=o/r env -u GH_REPO gh pr merge 12",
		"GH_REPO=o/r env --unset=GH_REPO gh pr merge 12",
		'GH_REPO=o/r env -u "$N" gh pr merge 12',
		"env GH_REPO=o/r env - gh pr merge 12",
		"GH_REPO=o/r sudo gh pr merge 12",
		"GH_REPO=o/r env -i find . -exec gh pr merge 12 \\;",
		"GH_REPO=o/r bash -c 'unset GH_REPO; gh pr merge 12'",
		"GH_REPO=o/r bash -c 'command unset GH_REPO; gh pr merge 12'",
		"GH_REPO=o/r bash -c 'builtin unset GH_REPO; gh pr merge 12'",
		"GH_REPO=o/r bash -c 'export -n GH_REPO; gh pr merge 12'",
		"GH_REPO=o/r bash -c 'declare +x GH_REPO; gh pr merge 12'",
		"GH_REPO=o/r bash -c 'unset G$X; gh pr merge 12'",
		"GH_REPO=o/r env -i bash -c 'gh pr merge 12'",
		"GH_REPO=o/r sudo --preserve-env=PATH gh pr merge 12",
		"GH_REPO=o/r bash -c 'command -p unset GH_REPO; gh pr merge 12'",
		"GH_REPO=o/r GH_REPO= gh pr merge 12",
		"GH_REPO=o/r env GH_REPO= gh pr merge 12",
		"GH_REPO=o/r bash -c 'export GH_REPO=; gh pr merge 12'",
		`x="gh pr merge 12"; GH_REPO=o/r env -i bash -c "$x"`,
		`GH_REPO=o/r env -i bash -c 'x="gh pr merge 12"; $x'`,
		`GH_REPO=o/r env -i bash -c 'eval "gh pr merge 12"'`,
		`GH_REPO=o/r bash -c 'unset GH_REPO; x="gh pr merge 12"; $x'`,
	])(
		"%s, its GH_REPO removed before gh runs, is looked up (#6854)",
		(command) => {
			const why = denial(command, shared, ghAnswering("echo true"));
			expect(why).toContain(readRuleText("dependabot-merge"));
			expect(readCalls()).toContain("pr view 12 --json");
		},
	);

	it.each([
		"env GH_REPO=o/r gh pr merge 12",
		"env -i GH_REPO=o/r gh pr merge 12",
		"sudo GH_REPO=o/r gh pr merge 12",
		"GH_REPO=o/r find . -exec gh pr merge 12 \\;",
		"GH_REPO=o/r sudo -E gh pr merge 12",
		"GH_REPO=o/r env -u GH_TOKEN gh pr merge 12",
		"GH_REPO=o/r sudo --preserve-env=PATH,GH_REPO gh pr merge 12",
		"bash -c 'unset GH_REPO; GH_REPO=o/r gh pr merge 12'",
		`GH_REPO=o/r bash -c 'x="gh pr merge 12"; $x'`,
		`GH_REPO=o/r env -i GH_REPO=o/r bash -c 'eval "gh pr merge 12"'`,
	])("allows %s unlooked-up, the GH_REPO reaching gh (#6854)", (command) => {
		expect(denial(command, shared, ghAnswering("echo true"))).toBeNull();
		expect(logs.join("\n")).toContain("GH_REPO override");
	});

	it.each(["s=dependabot/x; gh pr merge $s"])(
		"%s is denied from the branch the variable holds (#6976)",
		(command) => {
			const why = denial(command, shared, ghAnswering("exit 1"));
			expect(why).toContain("merges a Dependabot pull request");
			expect(why).toContain(readRuleText("dependabot-merge"));
			expect(readCalls()).toBe("");
		},
	);

	it.each(["r=o/r; gh pr merge 12 -R $r"])(
		"%s is denied after a lookup in the repo the variable holds (#6976)",
		(command) => {
			const why = denial(command, shared, ghAnswering("echo true"));
			expect(why).toContain(readRuleText("dependabot-merge"));
			expect(readCalls()).toContain("pr view 12 -R o/r --json");
		},
	);

	it("looks the PR up from the directory the command runs in", () => {
		denial(
			`cd ${elsewhere} && gh pr merge 12`,
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
	});

	it("looks the PR up from the directory a heredoc-fed shell runs it in (#6689)", () => {
		denial(
			`bash <<OUT\ncd ${elsewhere} && gh pr merge 12\nOUT`,
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
	});

	it("looks the PR up from the directory a wrapper runs a -c script in (#6840)", () => {
		denial(
			`env -C ${elsewhere} bash -c 'x=gh; $x pr merge 12'`,
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
		expect(readCalls()).not.toContain(`${shared}: pr view 12`);
	});

	it("reads a -c script's first command's own prefix as that command's alone (#6840)", () => {
		const why = denial(
			`bash -c 'GH_REPO=o/r true; gh pr merge 12'`,
			shared,
			ghAnswering("echo true"),
		);
		expect(why).toContain(readRuleText("dependabot-merge"));
	});

	it.each([
		"gh pr merge 12 --squash",
		"gh pr merge --disable-auto 12",
		"gh pr merge --help",
		"echo gh pr merge 12",
		"s=feature-x; gh pr merge $s",
	])("%s passes silently where it is not Dependabot's merge", (command) => {
		expect(denial(command, shared, ghAnswering("echo false"))).toBeNull();
		expect(logs).toEqual([]);
	});

	it.each([
		["gh pr merge 12", "could not be looked up", "exit 1"],
		["GH_REPO=o/r gh pr merge 12", "GH_REPO override", "echo true"],
		[
			"GH_REPO=o/r gh -R a/b pr merge 12 --repo=",
			"GH_REPO override",
			"echo true",
		],
		['gh pr merge "$N"', "unreadable pr merge selector", "echo true"],
		[`GH_REPO=o/r bash -c 'gh pr merge 12'`, "GH_REPO override", "echo true"],
		[
			`env GH_REPO=o/r bash -c 'x=gh; $x pr merge 12'`,
			"GH_REPO override",
			"echo true",
		],
		[`GH_REPO=o/r eval 'gh pr merge 12'`, "GH_REPO override", "echo true"],
		[
			`s="gh pr merge 12"; GH_REPO=o/r bash -c "$s"`,
			"GH_REPO override",
			"echo true",
		],
		[
			`cd "$d" && bash -c 'x=gh; $x pr merge 12'`,
			"unknown directory",
			"echo true",
		],
		[
			`env -C "$d" bash -c 'x=gh; $x pr merge 12'`,
			"unknown directory",
			"echo true",
		],
	])("allows %s unlooked-up, and records it", (command, record, verdict) => {
		expect(denial(command, shared, ghAnswering(verdict))).toBeNull();
		expect(logs.join("\n")).toContain(record);
	});

	const aliasedCd = () =>
		`'echo | alias cd=false\ncd ${elsewhere}; x=gh; $x pr merge 12'`;
	const lastpipeLaunches = [
		"bash -O lastpipe -c",
		"BASHOPTS=lastpipe bash -c",
		"export BASH_ENV=/rc; bash -c",
	];

	it.each(lastpipeLaunches)(
		"re-walks a %s script with lastpipe on, its aliased cd unknown (#6840)",
		(launch) => {
			expect(
				denial(`${launch} ${aliasedCd()}`, shared, ghAnswering("echo true")),
			).toBeNull();
			expect(logs.join("\n")).toContain("unknown directory");
			expect(readCalls()).not.toContain("pr view 12");
		},
	);

	it.each(lastpipeLaunches)(
		"re-walks a %s script's plain cd as known (#6840)",
		(launch) => {
			denial(
				`${launch} 'cd ${elsewhere}; x=gh; $x pr merge 12'`,
				shared,
				ghAnswering("echo true"),
			);
			expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
		},
	);

	const aliasedEval = () =>
		`echo | alias cd=false\ncd ${elsewhere}; x=gh; \\$x pr merge 12`;

	it.each([
		[
			"shopt -s lastpipe; eval '…'",
			() => `shopt -s lastpipe; eval ${aliasedCd()}`,
		],
		[
			`bash -O lastpipe -c 'eval "…"'`,
			() => `bash -O lastpipe -c 'eval "${aliasedEval()}"'`,
		],
		[
			`bash -c 'shopt -s lastpipe; eval "…"'`,
			() => `bash -c 'shopt -s lastpipe; eval "${aliasedEval()}"'`,
		],
	])(
		"re-walks %s in its shell's lastpipe state, its aliased cd unknown (#6904)",
		(_, command) => {
			expect(denial(command(), shared, ghAnswering("echo true"))).toBeNull();
			expect(logs.join("\n")).toContain("unknown directory");
			expect(readCalls()).not.toContain("pr view 12");
		},
	);

	it("re-walks an eval's plain cd as known with lastpipe off (#6904)", () => {
		denial(
			`eval 'cd ${elsewhere}; x=gh; $x pr merge 12'`,
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain(`${elsewhere}: pr view 12`);
	});
});

describe("what it leaves alone on gh", () => {
	it.each([
		`eval 'x="gh pr view 1"'; $x`,
		`x="gh pr create --fill"; eval 'x="gh pr view 1"'; $x`,
	])("%s, eval text writing a read-only head (#6839)", (command) => {
		expect(denial(command)).toBeNull();
	});

	it('leaves x="gh pr view 1"; local x="gh pr create --fill"; $x alone, local outside a function assigning nothing (#7244)', () => {
		expect(
			denial(`x="gh pr view 1"; local x="gh pr create --fill"; $x`),
		).toBeNull();
	});

	it.each([
		`x="gh pr view 1"; x=1 eval 'x="gh pr create --fill"'; $x`,
		`x="gh pr view 1"; x=1 command eval 'x="gh pr create --fill"'; $x`,
		`x=1 builtin command eval 'x="gh pr create --fill"'; $x`,
	])(
		"%s, a name eval writes restored by its own leading assignment — its denied pair: x=1 builtin eval 'x=\"gh pr create --fill\"'; $x (#6839)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		'command "$u" pr create --fill',
		`nohup "\${u[@]}" pr create --fill`,
		"x='gh pr create'; bash -c $x",
	])(
		"%s runs no pull request, its head unknown or bash -c running a bare gh — its settled pairs: command or nohup over a set array, and x=-c; bash $x (#6827)",
		(command) => {
			expect(denial(command)).toBeNull();
		},
	);

	it.each([
		"x=echo; $x gh pr create",
		'"$u" gh pr create',
		"a$u gh pr create",
		`${braced("u:-x")} gh pr create`,
		`${braced("u-echo")} gh pr create`,
		"$((0)) gh pr create",
		`bash -c 'x=echo; $x gh pr create'`,
	])("%s, a head that cannot expand to nothing (#7209, #7277)", (command) => {
		expect(denial(command)).toBeNull();
	});

	it.each([
		"gh pr list --state all",
		`a=(gh pr); "\${a[@]}" list`,
		'eval "gh pr view 12"',
		`x="gh pr view 12"; eval '$x'`,
		`x="gh pr create --fill"; eval "echo \\$x"`,
		`x='echo $y'; y="gh pr create"; eval "$x"`,
		`x='a;gh pr view 1'; eval $x`,
		`x="gh pr create --fill"; bash -c '$x'`,
		`bash -c 'x="gh pr view 1"; $x'`,
		`x="gh pr create --fill"; x+=" --help" eval '$x'`,
		`x=gh; ${braced("x:+echo")} pr create --fill`,
		`x=pr; gh $x ${braced("x:+view")} 12`,
		'IFS=:; x="gh pr create --fill"; $x',
		'IFS=; x="gh pr create --fill"; $x',
		"y=view; gh pr $y 12",
		"y=issue; gh $y create -t x -b y",
		"m=GET; gh api -X $m repos/o/r/pulls -f state=open",
		"f=--repo; gh pr $f o/r view 12",
		"r=--repo=o/r; gh pr $r view 12",
		"e=repos/o/r/issues; gh api $e",
		'x="a\nb"; y=issue; gh $y create -t x -b y; echo "\ngit s"',
		"gh pr view 12",
		"gh pr create --help",
		"gh api repos/o/r/pulls",
		"gh api repos/o/r/pulls --jq '.[].title'",
		"gh api repos/o/r/pulls/3/comments -f body=x",
		"gh api graphql -f query='{ viewer { login } }'",
		"gh issue create -t x -b y",
		"echo gh pr create",
		"grep -n 'gh pr create' CLAUDE.md",
		"find . -name x -print",
		"find . -exec grep -l x {} \\;",
		"find . -exec gh pr view 12 \\;",
	])("%s", (command) => {
		expect(denial(command)).toBeNull();
	});
});

describe("a command find's exec action runs is judged (#6855)", () => {
	it.each([
		"find . -exec gh pr create --fill \\;",
		"find . -ok gh pr create --fill ';'",
		"find . -name x -exec true \\; -execdir gh pr create --fill \\;",
		"find . -name -exec -exec gh pr create --fill {} \\;",
		'T=";"; find . -exec gh pr create --fill $T',
		"find . -exec gh pr create --fill \\; -exec true $T",
		"find . -xattrname -exec -o -exec gh pr create --fill \\;",
		"x=gh; find . -exec $x pr create --fill \\;",
		"x=pr; find . -execdir gh $x create {} +",
		"x=-exec; find . $x gh pr create --fill \\;",
		`a=(-exec gh pr create); find . "\${a[@]}" \\;`,
		'x="create ;"; find . -exec gh pr $x',
		'x="gh pr create ;"; find . -exec $x',
		'x="gh pr create ;"; find . -ok $x',
		'x="gh pr create ;"; find . -exec $x -print',
		'x="-exec gh pr create ;"; find . $x',
		`a=(-exec gh pr create \\;); find . "\${a[@]}"`,
	])(
		"denies %s, the pull request find's action opens (#6855, #6827)",
		(command) => {
			expect(denial(command)).toContain("opens a pull request");
		},
	);
});

describe("an adopter", () => {
	it("is handed the rule by the guard, not its rendered session rules", () => {
		const text = renderSessionRules({
			modules: [],
			founder: "A Founder",
			pluginRoot: path.resolve(__dirname, "..", ".."),
		});
		expect(text).not.toContain("`rule:branch-publish`");
		expect(denial("gh pr create --fill")).toContain("NEVER A PULL REQUEST");
	});

	it("runs the core from the dispatcher's manifest, on Bash, failing closed", () => {
		const row = loadCores("PreToolUse").find(
			(c) => c.name === "guard-branch-publish",
		);
		expect(row).toMatchObject({ tools: "Bash", failure: "closed" });
	});
});

describe("the cases a mutant must not survive (#2792)", () => {
	const noRules = () => {
		vi.stubEnv("WFC_RULES_DIR", path.join(dir, "no-rules"));
		vi.stubEnv("WFC_RULES_FALLBACK_DIR", path.join(dir, "no-rules"));
	};

	it("reads a -R stuck on between pr and its verb", () => {
		denial("gh pr -Ro/r merge 12", shared, ghAnswering("echo true"));
		expect(readCalls()).toContain("pr view 12 -R o/r --json");
	});

	it("takes merge's own --repo over the one before pr", () => {
		denial(
			"gh -R a/b pr merge 12 --repo o/r",
			shared,
			ghAnswering("echo true"),
		);
		expect(readCalls()).toContain("pr view 12 -R o/r --json");
	});

	it("runs the lookup with exactly the argv the verdict needs", () => {
		const { env } = stubGhScript(
			dir,
			`#!/bin/sh\nprintf '%s\\n' "$*" > ${shellQuote(callsPath())}\necho true\n`,
		);
		denial("gh pr merge 12", shared, env);
		expect(readCalls()).toBe(
			`pr view 12 --json headRefName,author --jq (.headRefName | startswith("dependabot/")) or (.author.login | test("^(app/)?dependabot(\\\\[bot\\\\])?$"))\n`,
		);
	});

	it("passes --disable-auto even where the PR is Dependabot's, looking nothing up", () => {
		expect(
			denial("gh pr merge --disable-auto 12", shared, ghAnswering("echo true")),
		).toBeNull();
		expect(readCalls()).toBe("");
	});

	it.each([
		['gh pr merge 12 -R "$R"', "unreadable pr merge repo"],
		['cd "$D" && gh pr merge 12', "pr merge in an unknown directory"],
	])("allows %s unlooked-up, and records it as %s", (command, record) => {
		expect(denial(command, shared, ghAnswering("echo true"))).toBeNull();
		expect(logs).toEqual([`${record} — merge allowed unchecked`]);
		expect(readCalls()).toBe("");
	});

	it("denies a POST to pulls carried by --input alone", () => {
		expect(denial("gh api repos/o/r/pulls --input body.json")).toContain(
			"through the REST API",
		);
	});

	it.each([
		"gh api -X post repos/o/r/pulls",
		"gh api repos/o/r/pulls -f title=x stray",
	])(
		"%s is denied: the method in any case, the endpoint the first bare word",
		(command) => {
			expect(denial(command)).toContain("through the REST API");
		},
	);

	it("passes a merge whose lookup answers nothing, recording nothing", () => {
		expect(denial("gh pr merge 12", shared, ghAnswering("true"))).toBeNull();
		expect(logs).toEqual([]);
	});

	it("reads the PR from merge's first bare word", () => {
		expect(
			denial("gh pr merge 12 dependabot/x", shared, ghAnswering("echo false")),
		).toBeNull();
		expect(readCalls()).toContain("pr view 12 --json");
	});

	it.each([
		[
			"git push origin feature-x && git push origin feature-y",
			"This publishes a branch other than main, feature-x: git push origin feature-x",
		],
		[
			"gh pr create && gh api -X POST repos/o/r/pulls",
			"This opens a pull request: gh pr create",
		],
	])("names the first of two refusals in %s", (command, first) => {
		expect(denial(command)?.split("\n")[0]).toBe(first);
	});

	it("passes a GET to pulls that carries a field", () => {
		expect(denial("gh api -X GET repos/o/r/pulls -f state=open")).toBeNull();
	});

	it("shows a quoted word masked and the segment unpadded in the refusal", () => {
		expect(
			denial('git status && gh pr create --title "x y"')?.split("\n")[0],
		).toBe('This opens a pull request: gh pr create --title "…"');
	});

	it("judges every push before any gh call, as the bash guard's walks ran", () => {
		expect(
			denial("gh pr create --fill && git push origin feature-x"),
		).toContain("a branch other than main, feature-x");
	});

	it("records nothing a walk meets after the refusal", () => {
		expect(
			denial('git push origin feature-x && git -C "$W" push'),
		).not.toBeNull();
		expect(logs).toEqual([]);
	});

	it.each([
		[
			"gh pr create",
			"This opens a pull request: gh pr create\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nWork lands through your session's queue ref — never a push to `main`, no other branch on the remote, and never a pull request; the rule could not be read from docs/agents/rules/branch-publish.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"git push origin main",
			"This pushes to main, which only the lander moves: git push origin main\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nWork lands through your session's queue ref — never a push to `main`, no other branch on the remote, and never a pull request; the rule could not be read from docs/agents/rules/branch-publish.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"git push origin HEAD:lander/batch-0",
			"This pushes to `lander/batch-0`, which only the lander writes: git push origin HEAD:lander/batch-0\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nPush your work to your session's own queue ref, a creation or a fast-forward, never forced; the rule could not be read from docs/agents/rules/queue-ref.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"git push --force origin main",
			"This force-pushes `main`: git push --force origin main\n\nThis session runs outside a worktree under SHARED/.claude/worktrees/, so it has no queue ref. Launch it in its own worktree with `scripts/start-session.sh <session-name>`, which cuts `.claude/worktrees/<session-name>/` and starts the session there; its queue ref is then `queue/<session-name>`.\n\nOnly the queue lander moves `main`, and never backwards; the rule could not be read from docs/agents/rules/main-remote-rewind.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
		[
			"gh pr merge dependabot/x",
			"This merges a Dependabot pull request: gh pr merge dependabot/x\n\nNever merge a Dependabot pull request; the rule could not be read from docs/agents/rules/dependabot-merge.txt. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.",
		],
	])(
		"still refuses %s where the store cannot give its rule, naming the file",
		(command, reason) => {
			noRules();
			expect(denial(command)).toBe(reason.replace("SHARED", shared));
		},
	);
});
