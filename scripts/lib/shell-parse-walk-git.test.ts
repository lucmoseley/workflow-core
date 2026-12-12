// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseFileAliases } from "./git-alias.js";
import { noop } from "./noop.js";
import { dollarBrace } from "./sh-quote.mts";
import type { GitWalkOpts, GitWalkPorts } from "./shell-parse.js";
import { parseCommand, walkCommands, walkGit } from "./shell-parse.js";
import type { GitWalkRun } from "./shell-parse-testkit.ts";
import {
	BROKEN,
	bracket,
	buildBase,
	buildPorts,
	DIR,
	ELSEWHERE,
	ENV,
	FAIL_OPEN,
	repoWalk,
	SHARED,
	treeClass,
	WORKTREE,
	walkGitRun,
	walkGitWith,
} from "./shell-parse-testkit.ts";
import { QUOTED } from "./shell-words.js";

describe('walkGit, scope "repo" — the same walk, widened past the shared tree (mantahostels#1213)', () => {
	it("calls back in a linked worktree, which the shared walk filters out", () => {
		expect(walkGitRun("git checkout x", {}, WORKTREE).out).toBe("");
		expect(repoWalk("git checkout x", WORKTREE).out).toBe(
			`[git checkout x][checkout][${WORKTREE}][x]\n`,
		);
	});

	it("still calls back in the shared tree", () => {
		expect(repoWalk("git checkout x").out).toContain(`[checkout][${SHARED}]`);
	});

	it("still filters out an unrelated repository", () => {
		expect(repoWalk("git checkout x", ELSEWHERE).out).toBe("");
	});

	it("judges a git run where it stood before a cd a function shadows (#6434)", () => {
		const { calls } = repoWalk(`cd() { :; }; cd ${WORKTREE}; git checkout x`);
		expect(calls.map((call) => call.tree)).toEqual([SHARED]);
		expect(repoWalk(`cd ${WORKTREE}; git checkout x`).out).toContain(
			`[checkout][${WORKTREE}]`,
		);
	});

	it("judges a git run where it stood before a cd an eval may define, and where the cd took it after none (#6451)", () => {
		const { calls } = repoWalk(
			`eval 'cd() { :; }'; cd ${WORKTREE}; git checkout x`,
		);
		expect(calls.map((call) => call.tree)).toEqual([SHARED]);
		expect(
			repoWalk(`cd ${WORKTREE}; eval 'echo hi'; git checkout x`).out,
		).toContain(`[checkout][${WORKTREE}]`);
	});

	const treesAndLog = (
		command: string,
		how: Parameters<typeof walkGitWith>[1],
		opts: Parameters<typeof walkGitWith>[2],
	) => {
		const run = walkGitWith(command, how, opts);
		return [run.calls.map((call) => call.tree), run.logged];
	};

	it("judges a git run after an eval that may cd as after a pushd, and where the cd took it after one that reads as none (#6714)", () => {
		const judged = (command: string) =>
			treesAndLog(
				command,
				{ scope: "repo" },
				{ fallbackCwd: SHARED, isDir: () => true },
			);
		const asPushd = judged(`cd ${WORKTREE}; pushd /tmp; git checkout x`);
		expect(judged(`cd ${WORKTREE}; eval cd /tmp; git checkout x`)).toEqual(
			asPushd,
		);
		expect(judged(`cd ${WORKTREE}; eval 'cd /tmp'; git checkout x`)).toEqual(
			asPushd,
		);
		expect(judged(`cd ${WORKTREE}; eval '(cd /tmp)'; git checkout x`)).toEqual(
			judged(`cd ${WORKTREE}; git checkout x`),
		);
	});

	it("checks the tree a sure cd leaves in PWD, where eval, source and trap leave it unknown (#6952)", () => {
		expect(
			treesAndLog(
				`cd ${SHARED}; git -C "$PWD" checkout x`,
				{ scope: "shared" },
				{
					vars: { ...ENV, PWD: WORKTREE, OLDPWD: WORKTREE },
					isDir: () => true,
				},
			),
		).toEqual([[SHARED], []]);
	});

	it.each([`eval 'cd ${SHARED}'`, "source ./s", `trap 'cd ${SHARED}' DEBUG`])(
		"reads no stale PWD or OLDPWD after %s (#6714, #6816)",
		(runs) => {
			for (const name of ["PWD", "OLDPWD"])
				expect(
					treesAndLog(
						`${runs}; git -C "$${name}" checkout x`,
						{ scope: "shared" },
						{ vars: { ...ENV, PWD: WORKTREE, OLDPWD: WORKTREE } },
					),
					name,
				).toEqual([
					[],
					[
						"could not resolve the working tree for a git checkout — branch move allowed unchecked",
					],
				]);
		},
	);

	it("records the same fail-open when the tree cannot be resolved", () => {
		const r = repoWalk('cd "$SOMEWHERE" && git checkout x');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});
});

describe("walkGit reads the repository and the subcommand git will use (#3997)", () => {
	const trees = (run: GitWalkRun) => run.calls.map((call) => call.tree);

	it("adds the tree a named git directory belongs to", () => {
		expect(
			trees(
				walkGitRun(`git --git-dir=${SHARED}/.git checkout x`, {}, WORKTREE),
			),
		).toEqual([SHARED]);
		expect(
			trees(walkGitRun(`GIT_DIR=${SHARED}/.git git checkout x`, {}, WORKTREE)),
		).toEqual([SHARED]);
		expect(
			trees(repoWalk(`git --git-dir=${WORKTREE}/.git checkout x`)),
		).toEqual([WORKTREE, SHARED]);
	});

	it("still judges the tree it stands in, whose files the command writes", () => {
		expect(
			trees(walkGitRun("git --git-dir=/elsewhere/.git checkout x")),
		).toEqual([SHARED]);
	});

	it("reads a named directory once where it is the tree the command stands in", () => {
		expect(
			trees(walkGitRun(`git --git-dir=${SHARED}/.git checkout x`)),
		).toEqual([SHARED]);
	});

	it("records an unreadable git directory, or hands it over as unresolved, beside the tree it stands in", () => {
		const recorded = walkGitRun('GIT_DIR="$X" git checkout x');
		expect(recorded.logged[0]).toContain("could not resolve the working tree");
		expect(trees(recorded)).toEqual([SHARED]);
		expect(
			trees(walkGitRun('GIT_DIR="$X" git checkout x', { strict: true })),
		).toEqual(["", SHARED]);
	});

	it("hands over an alias as the subcommand it names, its own words first", () => {
		const [call] = walkGitRun("git -c 'alias.co=checkout -q' co x").calls;
		expect([call?.sub, ...(call?.args ?? [])]).toEqual(["checkout", "-q", "x"]);
	});

	it("reads a prefix git variable's value under the prefixes before it, its words under none (#5087)", () => {
		expect(
			trees(
				walkGitRun(`R=${SHARED} GIT_DIR=$R/.git git checkout x`, {}, WORKTREE),
			),
		).toEqual([SHARED]);
		expect(
			trees(
				walkGitRun(
					`GIT_DIR=$R/.git R=${SHARED} git checkout x`,
					{ strict: true },
					WORKTREE,
				),
			),
		).toEqual([""]);
	});

	it("reads a wrapper's directory before the command's prefix assignment (#5087)", () => {
		const run = (vars: Record<string, string>) =>
			walkGitRun(
				`D=${WORKTREE} env -C "$D" git checkout x`,
				{ unwrap: true },
				ELSEWHERE,
				vars,
			);
		expect(trees(run({ ...ENV, D: SHARED }))).toEqual([SHARED]);
		const unset = run(ENV);
		expect(trees(unset)).toEqual([]);
		expect(unset.logged).toEqual([FAIL_OPEN]);
	});

	it("reads git's own options through a wrapper the walk unwraps", () => {
		expect(
			walkGitRun(
				`env GIT_DIR=${SHARED}/.git git checkout x`,
				{ unwrap: true },
				WORKTREE,
			).calls[0]?.tree,
		).toBe(SHARED);
	});
});

describe("walkGit reads an alias wherever git defines one (#4009)", () => {
	const fileAliases =
		"alias.st\nstatus -s\0alias.x.y\nlog\0alias.bare\0alias.u\n!x\0";
	const unread = "unread alias";

	const subs = (
		command: string,
		file: string | null | ((dir: string) => string) = fileAliases,
		opts: Partial<GitWalkOpts> = {},
	) =>
		walkGitWith(
			command,
			{ subs: ["checkout", "status", unread], noun: "x", ...opts },
			{
				readFileAliases: (dir) =>
					file === null
						? null
						: parseFileAliases(typeof file === "string" ? file : file(dir)),
			},
		).calls.map((c) => [c.sub, ...c.args].join(" "));

	it("reads an alias the config files define (#4009)", () => {
		expect(subs("git st")).toEqual(["status -s"]);
		expect(subs("git st", "")).toEqual([]);
	});

	it("reads the files' subsection form, a name with no value and a shell alias as unread (#4009)", () => {
		expect(subs("git x")).toEqual([unread]);
		expect(subs("git bare")).toEqual([unread]);
		expect(subs("git u")).toEqual([unread]);
		expect(subs("git -c 'alias.k=!x' k", "")).toEqual([unread]);
	});

	it("leaves the files' aliases read under a key that is neither an alias nor an include (#4009)", () => {
		expect(subs("git -c core.pager=less st")).toEqual(["status -s"]);
		expect(subs("git -c color.st=checkout st")).toEqual(["status -s"]);
		expect(subs('git -c "core.$X" st')).toEqual(["status -s"]);
	});

	it("reads every name as unread under an include or a key it cannot read (#4009)", () => {
		expect(subs("git -c include.path=/x st")).toEqual([unread]);
		expect(subs('git -c "alias.$N=checkout" st')).toEqual([unread]);
	});

	it("reads a dotted alias name as one that could define any word (#4009)", () => {
		expect(subs("git -c alias.k.y=checkout k", "")).toEqual([unread]);
	});

	it("reads a dotted name in the files as unread whole, an empty head included (#4277)", () => {
		expect(subs("git x.y")).toEqual([unread]);
		expect(subs("git .x", "alias..x\nstatus\0")).toEqual([unread]);
		expect(subs("git st", "alias..x\nstatus\0alias.st\nstatus -s\0")).toEqual([
			"status -s",
		]);
		expect(subs("git -c alias..x=status .x", "")).toEqual([unread]);
		expect(
			subs(
				"GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias..x GIT_CONFIG_VALUE_0=status git .x",
				"",
			),
		).toEqual([unread]);
	});

	it("reads a GIT_CONFIG_KEY_<n> pair below the count, and nothing from another variable (#4009)", () => {
		expect(
			subs(
				"GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.st GIT_CONFIG_VALUE_0=checkout git st",
			),
		).toEqual(["checkout"]);
		expect(subs("GIT_CONFIG_COUNT=alias.st git st")).toEqual(["status -s"]);
	});

	it("reads the config files of the tree a -C names (#4009)", () => {
		const own = (dir: string) => (dir === WORKTREE ? fileAliases : "");
		expect(subs(`git -C ${WORKTREE} st`, own, { scope: "repo" })).toEqual([
			"status -s",
		]);
	});

	it("reads every name as unread once a variable naming a config file may have moved (#4009)", () => {
		expect(subs("HOME=/tmp/h; git st")).toEqual([unread]);
		expect(subs('git config --global "$K" v; git st')).toEqual([unread]);
		expect(subs("echo $HOME; git st")).toEqual(["status -s"]);
	});

	it("reads the value a git option takes as no config key (#4009)", () => {
		expect(subs('git --namespace "$NS" st')).toEqual(["status -s"]);
	});

	it("reads the files' aliases where a cd stays put or an absolute -C overrides it (#4009)", () => {
		expect(subs('cd ""; git st')).toEqual(["status -s"]);
		expect(subs(`cd ${WORKTREE}; git -C ${SHARED} st`)).toEqual(["status -s"]);
	});
});

describe('walkGit, scope "shared"', () => {
	it("hands the callback the segment, subcommand, tree and arguments", () => {
		expect(walkGitRun("git checkout -b feature").out).toBe(
			`[git checkout -b feature][checkout][${SHARED}][-b][feature]\n`,
		);
	});

	it("reads git through a path to its binary, as basename does", () => {
		expect(walkGitRun("/usr/bin/git checkout x").out).toBe(
			`[/usr/bin/git checkout x][checkout][${SHARED}][x]\n`,
		);
	});

	it("calls back only for the subcommands the guard asked for", () => {
		const r = walkGitRun("git status && git checkout x && git commit -m y");
		expect(r.calls).toHaveLength(1);
		expect(r.out).toContain("[checkout]");
	});

	it("resolves the tree through a cd, and never calls back for the cd", () => {
		const r = walkGitRun(`cd ${WORKTREE} && git checkout x`, {}, ELSEWHERE);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("judges against the outer tree once a subshell's cd has ended (mantahostels#3453)", () => {
		expect(
			walkGitRun(`(cd ${WORKTREE} && true); git checkout x`).out,
		).toContain(`[checkout][${SHARED}]`);
		expect(
			walkGitRun("case x in x) true;; esac; git checkout x").out,
		).toContain(`[checkout][${SHARED}]`);
	});

	it("expands a leading ~ in git -C (mantahostels#3453)", () => {
		const r = walkGitRun("git -C ~/shared checkout x", {}, ELSEWHERE, {
			HOME: DIR,
		});
		expect(r.out).toContain(`[checkout][${DIR}/shared]`);
	});

	it("judges against the tree git -C names", () => {
		const r = walkGitRun(`git -C ${SHARED} checkout x`, {}, ELSEWHERE);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("filters out a linked worktree of the same repo", () => {
		expect(walkGitRun("git checkout x", {}, WORKTREE).out).toBe("");
	});

	it("filters out an unrelated repository", () => {
		expect(walkGitRun("git checkout x", {}, ELSEWHERE).out).toBe("");
	});

	it("records a fail-open when the tree cannot be resolved", () => {
		const r = walkGitRun('cd "$SOMEWHERE" && git checkout x');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("records nothing for a tree judged as no repo of this one (mantahostels#253, mantahostels#208)", () => {
		const r = walkGitRun(`cd ${DIR}/not-a-repo && git checkout x`);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("still records a tree git could not answer for (mantahostels#253)", () => {
		const r = walkGitRun(`cd ${BROKEN} && git checkout x`);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([
			`git could not answer for ${BROKEN} — a git checkout there was allowed unchecked`,
		]);
	});

	it("records nothing for a subcommand the guard never asked about", () => {
		const r = walkGitRun('cd "$SOMEWHERE" && git status');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("agrees with walkCommands over one parse", () => {
		const parsed = parseCommand("git checkout x && gh issue list && ls", {});
		const calls: string[] = [];
		walkGit(
			parsed,
			(c) => calls.push(bracket([c.sub, c.tree])),
			{ ...buildBase(), judged: null, treeClass, log: noop },
			{ subs: ["checkout"], noun: "branch move", scope: "shared" },
		);
		walkCommands(parsed, (c) => calls.push(bracket(c.words)), buildPorts());
		expect(calls).toEqual([
			`[checkout][${SHARED}]`,
			"[git][checkout][x]",
			"[gh][issue][list]",
			"[ls]",
		]);
	});

	it("seeds from the hook's own directory, not the payload's cwd", () => {
		const r = walkGitRun("git checkout x");
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("reads the subcommand as git does, however it is quoted (#4009)", () => {
		expect(walkGitRun('git "checkout" x').out).toContain("[checkout]");
		expect(walkGitRun('git ch"eck"out x').out).toContain("[checkout]");
		expect(walkGitRun('git "$S" x').calls).toEqual([]);
	});

	it("records what joins each segment, a blank line handing its operator on (#4009)", () => {
		expect(parseCommand("a && b || c; d | e & f\ng", {}).joins).toEqual([
			"",
			"a",
			"o",
			"s",
			"p",
			"b",
			"",
		]);
		expect(parseCommand("a &&\n b", {}).joins).toEqual(["", "a", "a"]);
		const { segments, joins } = parseCommand("(a) && (b)", {});
		expect(joins).toHaveLength(segments.length);
	});

	it("hands a carried operator across a blank line, and none where nothing is carried (#5099)", () => {
		expect(parseCommand("a &&\n\n b", {}).joins).toEqual(["", "a", "a", "a"]);
		expect(parseCommand("a\n\n b", {}).joins).toEqual(["", "", ""]);
	});

	it('codes the rest of a line a `)` closed as ")" (#5093)', () => {
		expect(parseCommand("(a) >o && b", {}).joins.slice(-2)).toEqual([")", "a"]);
		expect(parseCommand("(a)\nb", {}).joins.slice(-2)).toEqual([")", ""]);
	});

	it("hands the arguments over raw, still masked", () => {
		const [call] = walkGitRun('git checkout -m "a b"').calls;
		expect(call?.args[1]).toContain(QUOTED);
	});

	it("hands the git walk its arguments without redirections (#764)", () => {
		expect(
			walkGitRun("git push origin main 2>&1 >| log", {
				subs: ["push"],
				noun: "push",
			}).out,
		).toBe(
			`[git push origin main 2>&1 >| log][push][${SHARED}][origin][main]\n`,
		);
	});

	it("judges a git command behind a wrapper only under unwrap (#1731)", () => {
		expect(walkGitRun("env X=1 git checkout x").calls).toEqual([]);
		expect(
			walkGitRun("timeout 60 git checkout x", { unwrap: true }).out,
		).toContain(`[checkout][${SHARED}]`);
		expect(
			walkGitRun(`env -C ${ELSEWHERE} git checkout x`, { unwrap: true }).out,
		).toBe("");
		expect(
			walkGitRun(`env -C ${SHARED} git checkout x`, { unwrap: true }, DIR).out,
		).toContain(`[checkout][${SHARED}]`);
	});

	it("judges a git command a -c string runs after its first (#4699)", () => {
		expect(
			walkGitRun(`env -S 'flock /l -c "true\\ngit checkout x"'`, {
				unwrap: true,
			}).out,
		).toContain(`[checkout][${SHARED}]`);
		expect(
			walkGitRun(`env -S 'flock /l -c "true\\ngit status"'`, {
				unwrap: true,
			}).out,
		).toBe("");
	});

	it.each([
		'flock /l -c "true\ngit checkout x"',
		'flock /l -c "true; git checkout x"',
		'watch -n 5 "true\ngit checkout x"',
	])(
		"judges a git command a script runs without unwrap, %s, but no wrapper outside one (#4978)",
		(command) => {
			expect(walkGitRun(command).out).toContain(`[checkout][${SHARED}]`);
			expect(walkGitRun(`timeout 5 ${command}`).out).toContain("[checkout]");
		},
	);

	it("still strips no wrapper outside a script without unwrap (#4978)", () => {
		expect(walkGitRun("timeout 5 git checkout x").calls).toEqual([]);
	});

	describe("judges a -c string's git command as the same command bare (#4863)", () => {
		const Nope = `${DIR}/nope`;
		const judged = (command: string, cwd: string, isDir: boolean) => {
			const run = walkGitWith(
				command,
				{ unwrap: true },
				{ fallbackCwd: cwd, isDir: (p) => isDir && p !== Nope },
			);
			return { trees: run.calls.map((c) => c.tree), logged: run.logged };
		};
		it.each([
			[`cd ${SHARED}; git checkout x`, WORKTREE],
			[`cd ${WORKTREE}; git checkout x`, SHARED],
			[`(cd ${WORKTREE}); git checkout x`, SHARED],
			[`cd ${Nope}; git checkout x`, SHARED],
			[`cd ${WORKTREE} || true; git checkout x`, SHARED],
			[`false && cd ${WORKTREE}; git checkout x`, SHARED],
			[
				`if test -d ${WORKTREE}; then cd ${WORKTREE}; fi; git checkout x`,
				SHARED,
			],
			[`cd ${WORKTREE} && true & git checkout x`, SHARED],
			[`cd ${WORKTREE} && git checkout x`, SHARED],
			[`export GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
			[`GIT_DIR=${SHARED}/.git git checkout x`, WORKTREE],
			[`GIT_DIR=${SHARED}/.git; export GIT_DIR; git checkout x`, WORKTREE],
			[`GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
			[`set -a; GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
			[`eval export GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
			[`eval 'export GIT_DIR=${SHARED}/.git'; git checkout x`, WORKTREE],
			[`c && eval 'export GIT_DIR=${SHARED}/.git'; git checkout x`, WORKTREE],
			[`eval 'c && export GIT_DIR=${SHARED}/.git' && git checkout x`, WORKTREE],
			[`c && export GIT_DIR=${SHARED}/.git; git checkout x`, WORKTREE],
			[`eval 'cd ${SHARED}'; git checkout x`, WORKTREE],
			[`eval 'cd ${WORKTREE}'; git checkout x`, SHARED],
		])("%s, from %s", (bare, cwd) => {
			for (const isDir of [true, false]) {
				const wrapped = judged(`flock /l -c "${bare}"`, cwd, isDir);
				expect(wrapped).toEqual(judged(bare, cwd, isDir));
			}
		});

		it("judges the shared tree a cd inside the string reaches from a worktree", () => {
			expect(
				judged(`flock /l -c "cd ${SHARED}; git checkout x"`, WORKTREE, true)
					.trees,
			).toEqual([SHARED]);
		});

		it.each([
			[`cd ${WORKTREE} && (true; git checkout x)`, []],
			[`cd ${WORKTREE} && (true) && git checkout x`, []],
			[`cd ${WORKTREE} && (true); git checkout x`, [SHARED]],
			[`cd ${WORKTREE} && { true; } && git checkout x`, []],
			[`cd ${WORKTREE} && { true; }; git checkout x`, [SHARED]],
			[`cd ${WORKTREE} && { { true; } }; git checkout x`, [SHARED]],
			[`cd ${WORKTREE} && if true; then true; fi && git checkout x`, []],
			[`cd ${WORKTREE} && for i in 1; do true; done; git checkout x`, [SHARED]],
			[
				`cd ${WORKTREE} && echo $(a) for x; git checkout x; echo $(b) done`,
				[SHARED],
			],
		])(
			"doubts the tree a chain left only once it ends outside a subshell, group or compound command, %s (#5093, #5095, #5109)",
			(bare, trees) => {
				for (const command of [bare, `flock /l -c "${bare}"`])
					expect(judged(command, SHARED, false).trees).toEqual(trees);
			},
		);

		it("judges the tree two failed cds in the string leave it in (#5013)", () => {
			const command = `flock /l -c "cd ${WORKTREE} || true; cd ${ELSEWHERE} || true; git checkout x"`;
			expect(judged(command, SHARED, false).trees).toEqual([SHARED]);
			expect(judged(command, SHARED, true).trees).toEqual([]);
		});

		it("moves a doubted cwd by a wrapper's word reading a variable the command set (#5013)", () => {
			const command = `D=shared; cd ${ELSEWHERE} || true; env -C "$D" git checkout x`;
			expect(judged(command, DIR, false).trees).toEqual([SHARED]);
		});

		it("moves a doubted cwd by a relative -C after a cd that will not resolve (#5013)", () => {
			const command = `flock /l -c 'cd $NOPE || true; git -C shared checkout x'`;
			expect(judged(command, DIR, true).trees).toContain(SHARED);
		});

		it("leaves a doubted cwd unknown past a -C that will not resolve (#5013)", () => {
			const command = `flock /l -c 'cd ${WORKTREE} || true; git -C $Q checkout x'`;
			expect(judged(command, SHARED, false).trees).not.toContain(SHARED);
		});
	});

	describe("reads a run's chdirs as the shell that makes them does (#4981)", () => {
		const trees = (
			command: string,
			cwd: string,
			vars: Record<string, string>,
			over: Partial<GitWalkPorts> = {},
		) => {
			const run = walkGitWith(
				command,
				{ unwrap: true },
				{ fallbackCwd: cwd, vars, isDir: () => true, ...over },
			);
			return { trees: run.calls.map((c) => c.tree), logged: run.logged };
		};
		const lost = { trees: [], logged: [FAIL_OPEN] };

		it("takes a wrapper's quoted directory as written, expanding nothing", () => {
			const X = { ...ENV, X: SHARED, HOME: SHARED };
			const asked = (command: string) =>
				trees(command, DIR, X, { treeClass: () => "shared" });
			expect(asked(`env -C '$X' git checkout x`)).toEqual(lost);
			expect(asked(`env -C '~' git checkout x`).trees).toEqual([`${DIR}/~`]);
			expect(asked("env -C $X git checkout x").trees).toEqual([SHARED]);
		});

		it("reads a -c string's cd at what the script set", () => {
			const X = { ...ENV, X: ELSEWHERE };
			expect(
				trees(`flock /l -c 'X=${SHARED}; cd $X; git checkout x'`, DIR, X).trees,
			).toEqual([SHARED]);
			expect(
				trees(
					`flock /l -c 'X=${SHARED}; export X; echo $X ${dollarBrace("X")}; cd "$X"; git checkout x'`,
					DIR,
					X,
				).trees,
			).toEqual([SHARED]);
			expect(
				trees(
					`flock /l -c 'X=${DIR}; Y=$X/shared; cd $Y; git checkout x'`,
					WORKTREE,
					X,
				).trees,
			).toEqual([SHARED]);
		});

		it("reads a name the script did not set at the exported environment", () => {
			expect(
				trees(`flock /l -c 'cd $X; git checkout x'`, DIR, {
					...ENV,
					X: SHARED,
				}).trees,
			).toEqual([SHARED]);
		});

		it("reads a name the outer command exported at its value (#5120)", () => {
			const X = { ...ENV, X: ELSEWHERE };
			expect(
				trees(`export X=${SHARED}; flock /l -c 'cd $X; git checkout x'`, DIR, X)
					.trees,
			).toEqual([SHARED]);
		});

		it("keeps a name a subshell sets only inside itself (#7755)", () => {
			expect(
				trees(
					`flock /l -c 'X=${SHARED}; (X=/a); cd $X; git checkout x'`,
					WORKTREE,
					{ ...ENV, X: ELSEWHERE },
				).trees,
			).toEqual([SHARED]);
		});

		it("loses the tree at a name its shell may hold otherwise", () => {
			const X = { ...ENV, X: ELSEWHERE, _: ELSEWHERE };
			for (const command of [
				`X=${SHARED}; flock /l -c 'cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; read X; cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; unset X; cd $X; git checkout x'`,
				`flock /l -c 'true || X=${ELSEWHERE}; cd $X; git checkout x'`,
				`flock /l -c 'cd $PWD; git checkout x'`,
				`flock /l -c 'cd $OLDPWD; git checkout x'`,
				`flock /l -c 'mkdir -p /a; cd $_; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; X+=/a; cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; export X+=/a; cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; ((X=1)); cd $X; git checkout x'`,
				`flock /l -c 'X=${ELSEWHERE}; : $((X=1)); cd $X; git checkout x'`,
				`env -i flock /l -c 'cd $X; git checkout x'`,
				`env -u X flock /l -c 'cd $X; git checkout x'`,
				`sudo flock /l -c 'cd $X; git checkout x'`,
				`sudo flock /l -c 'true; cd $X; git checkout x'`,
			])
				expect(trees(command, WORKTREE, X), command).toEqual(lost);
		});

		it("keeps the names an env -u leaves, dropping only the one it names (#6995)", () => {
			const X = { ...ENV, X: ELSEWHERE };
			const unset = trees(
				`env -u Y flock /l -c 'cd $X; git checkout x'`,
				WORKTREE,
				X,
			);
			expect(unset).not.toEqual(lost);
			expect(unset).toEqual(
				trees(`flock /l -c 'cd $X; git checkout x'`, WORKTREE, X),
			);
		});
	});

	it('reads a git -C relative to the tree before it, and a -C "" as no move', () => {
		expect(walkGitRun("git -C wt checkout x", {}, DIR).out).toBe("");
		expect(walkGitRun("git -C shared checkout x", {}, DIR).out).toContain(
			`[checkout][${SHARED}]`,
		);
		expect(walkGitRun(`git -C "" checkout x`).out).toContain(
			`[checkout][${SHARED}]`,
		);
	});
});

describe("path resolution through the git walk", () => {
	const judged = (command: string, vars: Record<string, string> = ENV) =>
		walkGitRun(command, { subs: ["checkout"] }, ELSEWHERE, vars);

	const unresolved = (command: string, vars?: Record<string, string>) => {
		const r = judged(command, vars);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	};

	it.each([
		[
			"a cd target that was quoted but fully literal",
			`cd "${SHARED}" && git checkout x`,
		],
		["a single-quoted literal cd target", `cd '${SHARED}' && git checkout x`],
		[
			"an environment variable in a cd target",
			'cd "$CLAUDE_PROJECT_DIR" && git checkout x',
		],
		[
			"the braced spelling",
			`cd "${dollarBrace("CLAUDE_PROJECT_DIR")}" && git checkout x`,
		],
		[
			"a brace-operator form on the set variable (#7042)",
			`cd "${dollarBrace("CLAUDE_PROJECT_DIR:-/tmp")}" && git checkout x`,
		],
		["a variable in git -C", 'git -C "$CLAUDE_PROJECT_DIR" checkout x'],
		[
			"an assignment naming the shared tree (mantahostels#208)",
			`WT=${SHARED} && git -C "$WT" checkout x`,
		],
		[
			"an assignment reached through a cd",
			`WT=${SHARED} && cd "$WT" && git checkout x`,
		],
		[
			"an assignment before the first || (#328)",
			`WT=${SHARED} && [ -d "$WT" ] || exit 1; git -C "$WT" checkout x`,
		],
		[
			"a subshell and a case arm ahead of the || (#319's shape)",
			`WT=${SHARED} && S=m && (true) && case "$S" in *) [ -n "$S" ] || exit 1;; esac && git -C $WT checkout x`,
		],
		[
			"a || inside a quoted span",
			`WT=${SHARED}; echo "a || b"; X=1 || true; git -C "$WT" checkout x`,
		],
	])("resolves %s, recording nothing", (_, command) => {
		const r = judged(command);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
		expect(r.logged).toEqual([]);
	});

	it("expands a variable that is only part of the path", () => {
		const r = judged('cd "$WFC_ROOT/shared" && git checkout x', {
			WFC_ROOT: DIR,
		});
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("reads the last of two straight-line assignments (#6847)", () => {
		const r = judged(`WT=${WORKTREE}; WT=${SHARED}; git -C "$WT" checkout x`);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("lets an assignment shadow the environment, as shell does", () => {
		const r = judged(`WFC_WT=${SHARED} && git -C "$WFC_WT" checkout x`, {
			WFC_WT: WORKTREE,
		});
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it.each([
		[
			"a linked worktree reached through a variable",
			'cd "$WFC_WT" && git checkout x',
			{ WFC_WT: WORKTREE },
		],
		[
			"a variable the command assigned on the same line",
			`WT=${WORKTREE} && git -C "$WT" checkout x`,
			ENV,
		],
		[
			"the sanctioned recipe end to end (mantahostels#301)",
			'WT=$WFC_ROOT/fresh && git worktree add --detach "$WT" main && git -C "$WT" checkout -b side2',
			{ WFC_ROOT: DIR },
		],
	])("exempts %s, recording nothing", (_, command, vars) => {
		const r = judged(command, vars);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it.each([
		[
			"sees an assignment only from the commands after it",
			`git -C "$WT" checkout x && WT=${SHARED}`,
		],
		[
			"refuses an assignment from command substitution (mantahostels#183)",
			'WT=$(mktemp -d) && git -C "$WT" checkout x',
		],
		[
			"harvests nothing at or after a string's first ||",
			`[ -d ${WORKTREE} ] || WT=${SHARED}; git -C "$WT" checkout x`,
		],
		[
			"kills a name reassigned after a ||",
			`WT=${WORKTREE}; false || WT=${SHARED}; git -C "$WT" checkout x`,
		],
		[
			"does not expand a variable inside single quotes",
			`cd '$CLAUDE_PROJECT_DIR' && git checkout x`,
		],
		[
			"refuses command substitution rather than resolving it",
			'cd "$(mktemp -d)" && git checkout x',
		],
		[
			"reads a -C word before the command's own prefix assignment (#5087)",
			`WT=${SHARED} git -C "$WT" checkout x`,
		],
	])("%s, so the checkout is logged as allowed unchecked", (_, command) => {
		unresolved(command);
	});

	it.each([
		[
			"does not fall back to the environment for a name it refused",
			'WFC_WT=$(mktemp -d) && git -C "$WFC_WT" checkout x',
			{ WFC_WT: WORKTREE },
		],
		[
			"refuses a variable whose value carries a shell metacharacter",
			'cd "$WFC_ODD" && git checkout x',
			{ WFC_ODD: `${DIR}/$(id)` },
		],
		[
			"refuses a variable that is set but empty",
			'cd "$WFC_EMPTY" && git checkout x',
			{ WFC_EMPTY: "" },
		],
	])("%s, logging it", (_, command, vars) => {
		unresolved(command, { ...ENV, ...vars });
	});

	it("reads a quoted variable whose value carries whitespace as the one path bash hands over (#6827)", () => {
		const r = judged('cd "$WFC_ODD" && git checkout x', {
			...ENV,
			WFC_ODD: `${DIR} spaced`,
		});
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("reads an empty path as the cwd, which is where the shell leaves it (#301)", () => {
		for (const command of ['cd "" && git checkout x', 'git -C "" checkout x']) {
			const r = judged(command);
			expect(r.out).toBe("");
			expect(r.logged).toEqual([]);
		}
		expect(judged(`cd "${SHARED}" && cd "" && git checkout x`).out).toContain(
			`[checkout][${SHARED}]`,
		);
	});

	it("reads a quote nested in the other kind as literal, as shell does (#490)", () => {
		expect(judged(`cd "'${SHARED}'" && git checkout x`).out).toBe("");
	});

	describe("the strict walkers hand the unresolved tree over (#301, #311)", () => {
		it("calls back with an empty tree instead of logging and skipping", () => {
			const r = walkGitRun('git -C "$UNSET_301" checkout x', { strict: true });
			expect(r.out).toContain("[checkout][]");
			expect(r.logged).toEqual([]);
		});

		it("leaves the ordinary walker failing open and recording", () => {
			const r = walkGitRun('git -C "$UNSET_301" checkout x');
			expect(r.out).toBe("");
			expect(r.logged).toEqual([FAIL_OPEN]);
		});

		it("a tree it CAN resolve reaches the callback unchanged", () => {
			const r = walkGitRun("git checkout x", { strict: true });
			expect(r.out).toContain(`[checkout][${SHARED}]`);
		});

		it("the repo-wide strict walker hands it over too (#311)", () => {
			const r = walkGitRun('git -C "$UNSET_311" checkout x', {
				strict: true,
				scope: "repo",
			});
			expect(r.out).toContain("[checkout][]");
			expect(r.logged).toEqual([]);
		});

		it("the repo-wide strict walker still reaches a linked worktree", () => {
			const r = walkGitRun(
				"git checkout x",
				{ strict: true, scope: "repo" },
				WORKTREE,
			);
			expect(r.out).toContain(`[checkout][${WORKTREE}]`);
		});

		it.each(["shared", "repo"] as const)(
			"a %s walk inside a strict walk's callback does not inherit strict mode",
			(scope) => {
				const command = 'git -C "$UNSET_311" checkout x';
				let inner: GitWalkRun | undefined;
				walkGit(
					parseCommand(command, {}),
					() => {
						inner = walkGitRun(command, { scope });
					},
					{ ...buildBase(), judged: null, treeClass, log: noop },
					{
						subs: ["checkout"],
						noun: "branch move",
						scope: "repo",
						strict: true,
					},
				);
				expect(inner?.out).toBe("");
				expect(inner?.logged).toEqual([FAIL_OPEN]);
			},
		);
	});
});
