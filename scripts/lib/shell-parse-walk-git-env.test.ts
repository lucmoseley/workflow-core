// @vitest-environment node

import { describe, expect, it } from "vitest";
import { noop } from "./noop.js";
import { dollarBrace } from "./sh-quote.mts";
import type { GitWalkOpts, GitWalkPorts } from "./shell-parse.js";
import { asWritten, parseCommand, walkGit } from "./shell-parse.js";
import type { GitWalkRun } from "./shell-parse-testkit.ts";
import {
	BROKEN,
	buildBase,
	ELSEWHERE,
	ENV,
	FAIL_OPEN,
	replayPorts,
	SHARED,
	treeClass,
	WORKTREE,
	walkGitRun,
	walkGitWith,
	walkMap,
} from "./shell-parse-testkit.ts";
import { literal, QUOTED } from "./shell-words.js";

describe("walkGit — a shell an unsplit bash -c script launches reads the variables it exports (#7214)", () => {
	const pushed = (outer: string) => {
		const inner = `cd ${SHARED}; cd "$D"; git push`;
		const run = walkGitWith(
			`bash -c $'${outer} bash -c \\'${inner}\\''`,
			{ subs: ["push"], noun: "push", scope: "repo" },
			{},
		);
		return { tree: run.calls[0]?.tree, logged: run.logged };
	};

	it.each([
		`export D=${WORKTREE};`,
		`set -a; D=${WORKTREE};`,
		`set -o allexport; D=${WORKTREE};`,
		`D=${WORKTREE}; export D;`,
		`export D=${WORKTREE}; env`,
		`env D=${WORKTREE}`,
	])("walks the inner cd to the exported value: %s", (outer) => {
		expect(pushed(outer)).toEqual({ tree: WORKTREE, logged: [] });
	});

	it.each([
		`D=${WORKTREE};`,
		`(set -a); D=${WORKTREE};`,
		`set -a; set +a; D=${WORKTREE};`,
		`true || set -a; D=${WORKTREE};`,
		`true && set -a; D=${WORKTREE};`,
		`set -a | true; D=${WORKTREE};`,
		`false && export D=${WORKTREE};`,
		`export D=${WORKTREE}; read D;`,
		`export D=${WORKTREE}; env -u D`,
		`export D=${WORKTREE}; env -i`,
		`export D=${WORKTREE}; exec -c`,
		`export D=${WORKTREE}; exec -cl`,
		`export D=${WORKTREE}; . f;`,
		`export D=${WORKTREE}; eval "$X";`,
		`export D=${WORKTREE}; for D in /z; do :; done;`,
		`export D=${WORKTREE}; printf -v D /z;`,
		`export D=${WORKTREE}; D=/z export D;`,
		`export D=${WORKTREE}; D[1]=/z;`,
	])(
		"leaves the inner cd where it stood, its target unresolved: %s",
		(outer) => {
			const { tree, logged } = pushed(outer);
			expect(tree).toBe(SHARED);
			expect(logged).toHaveLength(1);
		},
	);

	it.each([
		[
			`env D=${WORKTREE} bash -c 'D=/z; bash -c "cd ${SHARED}; cd \\"\\$D\\"; git push"'`,
			0,
		],
		[
			`bash -c $'export D=${WORKTREE}; bash -c \\'D=/z; bash -c "cd ${SHARED}; cd \\\\$D; git push"\\''`,
			0,
		],
		[
			`bash -c $'export D=${WORKTREE}; set -k; bash -c \\'cd ${SHARED}; cd "$D"; git push\\' D=/z'`,
			1,
		],
		[
			`bash -c $'export D=${WORKTREE}; D=/z export D; cd ${SHARED}; cd "$D"; git push'`,
			0,
		],
		[
			`bash -c $'export D=${WORKTREE}; D[0]=/z; cd ${SHARED}; cd "$D"; git push'`,
			1,
		],
	])(
		"leaves the inner cd where it stood once a launcher between resets the name: %s",
		(command, logged) => {
			const run = walkGitWith(
				command,
				{ subs: ["push"], noun: "push", scope: "repo" },
				{},
			);
			expect(run.calls[0]?.tree).toBe(SHARED);
			expect(run.logged).toHaveLength(logged);
		},
	);
});

describe("walkGit — a top-level exec -c launches its shell with no exported names (#7246)", () => {
	const pushed = (exec: string) => {
		const run = walkGitWith(
			`export D=${WORKTREE}; ${exec} bash -c 'cd ${SHARED}; cd "$D"; git push'`,
			{ subs: ["push"], noun: "push", scope: "repo" },
			{},
		);
		return { tree: run.calls[0]?.tree, logged: run.logged };
	};

	it.each(["exec -c", "exec -cl", "exec -l -c", "exec -a x -c"])(
		"leaves the inner cd where it stood, its target unresolved: %s",
		(exec) => {
			const { tree, logged } = pushed(exec);
			expect(tree).toBe(SHARED);
			expect(logged).toHaveLength(1);
		},
	);

	it.each(["exec", "exec -l", "exec -a x"])(
		"walks the inner cd to the exported value: %s",
		(exec) => {
			expect(pushed(exec)).toEqual({ tree: WORKTREE, logged: [] });
		},
	);
});

describe("walkGit — an env clear before a launch reaches git's own reads (#7255)", () => {
	const pushTreeOrLogged = (command: string) => {
		const run = walkGitWith(
			`cd ${SHARED}; ${command}`,
			{ subs: ["push"], noun: "push", scope: "repo", unwrap: true },
			{},
		);
		return run.logged.length > 0 ? "logged" : run.calls[0]?.tree;
	};
	const exportD = `export D=${WORKTREE};`;
	const exportGitDir = `export GIT_DIR=${WORKTREE}/.git;`;
	const dashC = `git -C "$D" push`;
	const gitDirOfD = `GIT_DIR="$D/.git" git push`;
	const path = "PATH=/usr/bin";

	const cases: [string, string, string, string][] = [
		[exportD, `exec -c bash -c '${dashC}'`, `bash -c '${dashC}'`, "logged"],
		[
			exportD,
			`exec -c bash -c '${gitDirOfD}'`,
			`bash -c '${gitDirOfD}'`,
			"logged",
		],
		[exportGitDir, `exec -c bash -c 'git push'`, `bash -c 'git push'`, SHARED],
		[exportGitDir, "exec -c git push", "git push", SHARED],
		[
			exportD,
			`env -i ${path} bash -c '${dashC}'`,
			`env ${path} bash -c '${dashC}'`,
			"logged",
		],
		[
			exportD,
			`env -i ${path} bash -c '${gitDirOfD}'`,
			`env ${path} bash -c '${gitDirOfD}'`,
			"logged",
		],
		[
			exportGitDir,
			`env -i ${path} bash -c 'git push'`,
			`env ${path} bash -c 'git push'`,
			SHARED,
		],
		[exportGitDir, `env -i ${path} git push`, `env ${path} git push`, SHARED],
		[
			exportD,
			`env -u D bash -c '${dashC}'`,
			`env -u X bash -c '${dashC}'`,
			"logged",
		],
		[
			exportD,
			`env -u D bash -c '${gitDirOfD}'`,
			`env -u X bash -c '${gitDirOfD}'`,
			"logged",
		],
		[
			exportGitDir,
			`env -u GIT_DIR bash -c 'git push'`,
			`env -u X bash -c 'git push'`,
			SHARED,
		],
		[exportGitDir, "env -u GIT_DIR git push", "env -u X git push", SHARED],
		[
			// #7849
			exportD,
			`sudo -E bash -c '${dashC}'`,
			`nohup bash -c '${dashC}'`,
			"logged",
		],
		[
			`bash -c $'${exportGitDir}`,
			`exec -c bash -c \\'git push\\''`,
			`bash -c \\'git push\\''`,
			SHARED,
		],
		[`bash -c $'${exportGitDir}`, "exec -c git push'", "git push'", SHARED],
		[
			`bash -c $'${exportGitDir}`,
			"env -u GIT_DIR git push'",
			"git push'",
			SHARED,
		],
	];

	it.each(cases)(
		"walks the tree bash runs git in, or logs it: %s %s",
		(outer, cleared, _kept, expected) => {
			expect(pushTreeOrLogged(`${outer} ${cleared}`)).toBe(expected);
		},
	);

	it.each(cases.map(([outer, , kept]) => `${outer} ${kept}`))(
		"walks the exported tree without the clear: %s",
		(command) => {
			expect(pushTreeOrLogged(command)).toBe(WORKTREE);
		},
	);

	it.each([
		[`D=${WORKTREE}; bash -c '${dashC}'`, "logged"],
		[`${exportD} bash -c 'D=${SHARED}; ${dashC}'`, SHARED],
		[`${exportD} bash -c 'unset D; ${dashC}'`, "logged"],
		[`${exportD} bash -c '${dashC}; D=${SHARED}'`, WORKTREE],
		[`${exportD} bash -c 'cd "$D"; git push; D=${SHARED}'`, WORKTREE],
		[`${exportD} bash -c 'D=${SHARED} ${dashC}'`, WORKTREE],
		[`${exportGitDir} bash -c 'GIT_DIR=/z; git push'`, "logged"],
		[`${exportGitDir} bash -c 'unset GIT_DIR; git push'`, SHARED],
		[`${exportGitDir} bash -c 'f() { unset GIT_DIR; }; git push'`, WORKTREE],
		[`${exportGitDir} bash -c '(unset GIT_DIR); git push'`, WORKTREE],
		[`${exportGitDir} bash -c 'unset GIT_DIR | cat; git push'`, WORKTREE],
		[
			`${exportGitDir} bash -c '(export -n GIT_DIR); bash -c "git push"'`,
			WORKTREE,
		],
		[
			`export D=/q; bash -c 'D=${WORKTREE}; env GIT_DIR=$D/.git bash -c "git push"'`,
			WORKTREE,
		],
	])(
		"reads a launched script's names as that script holds them: %s",
		(command, tree) => {
			expect(pushTreeOrLogged(command)).toBe(tree);
		},
	);

	it.each([
		[
			`${exportD} bash -c 'while true; do ${dashC}; D=${SHARED}; done'`,
			"logged",
		],
		[`${exportD} bash -c 'while ${dashC}; do D=${SHARED}; done'`, "logged"],
		[`${exportD} bash -c 'f() { ${dashC}; }; D=${SHARED}; f'`, "logged"],
		[`${exportD} bash -c 'D=${SHARED} GIT_DIR=$D/.git git push'`, SHARED],
		[
			`${exportD} bash -c 'D=${SHARED} bash -c "git -C \\"\\$D\\" push"'`,
			SHARED,
		],
		[`${exportD} bash -c 'read D; bash -c "git -C \\"\\$D\\" push"'`, "logged"],
		[
			`${exportD} bash -c 'f() { D=${SHARED}; }; f; bash -c "git -C \\"\\$D\\" push"'`,
			"logged",
		],
		[`${exportD} bash -c "git -C \\"\\$D\\" push; echo $((D=7))"`, "logged"],
		[
			`${exportD} bash -c 'for D in ${SHARED}; do bash -c "git -C \\"\\$D\\" push"; done'`,
			"logged",
		],
	])(
		"never reads the outer value where a script write may reach the read (#7494): %s",
		(command, tree) => {
			expect(pushTreeOrLogged(command)).toBe(tree);
		},
	);

	it.each([
		`${exportGitDir} GIT_DIR=/x export -n GIT_DIR; cd ${ELSEWHERE}; git push`,
		`${exportGitDir} GIT_DIR=/x unset GIT_DIR; git push`,
		`${exportGitDir} GIT_DIR=/x declare +x GIT_DIR; git push`,
	])(
		"keeps a name exported where its drop carries its prefix assignment, unlike a bare export -n GIT_DIR (#7491): %s",
		(command) => {
			expect(pushTreeOrLogged(command)).toBe(WORKTREE);
		},
	);

	it.each([
		`export GIT_DIR=/x; GIT_DIR=/y export -n GIT_DIR=${WORKTREE}/.git; git push`,
		`${exportGitDir} GIT_DIR=/y declare +x GIT_DIR=/x; git push`,
	])(
		"keeps an export -n NAME=v's value under a prefix of NAME, and the earlier value under declare +x NAME=v (#7491): %s",
		(command) => {
			expect(pushTreeOrLogged(command)).toBe(WORKTREE);
		},
	);

	it("drops a name a bare export -n takes back, the pair of the prefixed drop (#7491)", () => {
		expect(
			pushTreeOrLogged(`${exportGitDir} export -n GIT_DIR; git push`),
		).toBe(SHARED);
	});

	it("leaves a doubted export doubted where a prefixed export -n gives a value (#7491)", () => {
		expect(
			pushTreeOrLogged(
				`c || export GIT_DIR=/x; GIT_DIR=/y export -n GIT_DIR=${WORKTREE}/.git; git push`,
			),
		).toBe("logged");
	});
});

describe("the unresolved-tree record's fourth field (#320)", () => {
	const details = (command: string) =>
		walkGitRun(command, {}, ELSEWHERE).details;

	it("carries an unresolved -C value as typed, $W unexpanded, and both cwds", () => {
		expect(details('git -C "$UNSET_320" checkout x')).toEqual([
			`target=-C "$UNSET_320" pwd=${ELSEWHERE} cwd=${ELSEWHERE}`,
		]);
	});

	it("carries an unquoted $W as typed too", () => {
		expect(details("git -C $UNSET_320 checkout x")).toEqual([
			`target=-C $UNSET_320 pwd=${ELSEWHERE} cwd=${ELSEWHERE}`,
		]);
	});

	it("names the cd that lost the cwd, and the cwd as unknown", () => {
		expect(details('cd "$UNSET_320" && git checkout x')).toEqual([
			`target=cd "$UNSET_320" pwd=${ELSEWHERE} cwd=<unknown>`,
		]);
	});

	it("puts back a single-quoted span nested in a double-quoted one", () => {
		expect(details(`git -C "a'b'$UNSET_320" checkout x`)[0]).toMatch(
			/^target=-C "a'b'\$UNSET_320" /,
		);
	});

	it("hands a tab or newline in the typed path over whole, for the log port to collapse", () => {
		expect(details('git -C "a\tb$UNSET_320" checkout x')[0]).toMatch(
			/^target=-C "a\tb\$UNSET_320" /,
		);
		expect(details('git -C "a\nb$UNSET_320" checkout x')).toHaveLength(1);
	});

	it("writes a fixed <quoted> for a span index never recorded, and no \\x01", () => {
		expect(asWritten(`a${QUOTED}7\x01b`, [])).toBe("a<quoted>b");
	});

	it.each([
		["inside a quoted span", 'echo "\x01QSTR\x010\x01" x'],
		["outside every quote", "echo \x01QSTR\x010\x01 'x'"],
		["escaped outside every quote", "echo \\\x01QSTR\x010\x01 'x'"],
		["in a quote that never closes", "echo 'x' \"\x01QSTR\x010\x01"],
	])("gives back a sentinel typed %s as typed (#4278)", (_where, command) => {
		const parsed = parseCommand(command, {});
		expect(asWritten(parsed.masked, parsed.spans)).toBe(command);
	});

	it("resolves a redirect and a cd through a typed sentinel byte (#4278)", () => {
		expect(
			walkMap("cd /t/a\x01b && echo hi > c", (c) =>
				c.redirects().map((r) => r.path),
			),
		).toEqual([[], ["/t/a\x01b/c"]]);
	});

	it("reads a word holding a typed sentinel byte as that byte (#4278)", () => {
		const command = "echo a\x01QSTR\x010\x01b 'x'";
		const { spans } = parseCommand(command, {});
		expect(
			walkMap(command, (c) => literal(c.words[1] ?? "", spans).text),
		).toEqual(["a\x01QSTR\x010\x01b"]);
	});

	it("leaves the walker's other record at three fields", () => {
		const r = walkGitRun(`cd ${BROKEN} && git checkout x`);
		expect(r.logged).toHaveLength(1);
		expect(r.details).toEqual([""]);
	});
});

describe("--empty-unset reads a provably empty target as the cwd (#310, #325)", () => {
	const walkEmpty = (
		command: string,
		cwd: string,
		opts: Partial<GitWalkOpts> = {},
		vars: Record<string, string> = ENV,
	) =>
		walkGitRun(
			command,
			{ subs: ["checkout"], emptyUnset: true, ...opts },
			cwd,
			vars,
		);

	it.each([
		'cd "$UNSET_325" && git checkout x',
		'git -C "$UNSET_325" checkout x',
		`git -C "${dollarBrace("UNSET_325")}" checkout x`,
		'git -C "$UNSET_325$UNSET_325B" checkout x',
	])("judges %s in the cwd, unlogged", (command) => {
		const r = walkEmpty(command, SHARED);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
		expect(r.logged).toEqual([]);
	});

	it.each([
		`env -i bash -c 'cd /b\ngh y'; cd "$UNSET_325" && git checkout x`,
		`sudo bash -c 'cd /b\ngh y'; cd "$UNSET_325" && git checkout x`,
	])(
		'keeps judging %s in the cwd past an env-reset child shell, as the bare cd "$UNSET_325" row does (#6814)',
		(command) => {
			const r = walkEmpty(command, SHARED);
			expect(r.out).toContain(`[checkout][${SHARED}]`);
			expect(r.logged).toEqual([]);
		},
	);

	it.each([
		[
			`git -C "${dollarBrace(`UNSET_325:-${SHARED}`)}" checkout x`,
			ELSEWHERE,
			true,
		],
		[
			`git -C "${dollarBrace(`UNSET_325-${SHARED}`)}" checkout x`,
			ELSEWHERE,
			true,
		],
		[`v=; git -C "${dollarBrace(`v:-${SHARED}`)}" checkout x`, ELSEWHERE, true],
		[`v=; git -C "${dollarBrace(`v-${SHARED}`)}" checkout x`, ELSEWHERE, false],
		[
			`git -C "${dollarBrace(`UNSET_325:+${ELSEWHERE}`)}" checkout x`,
			SHARED,
			true,
		],
		[
			`git -C "${dollarBrace(`UNSET_325+${ELSEWHERE}`)}" checkout x`,
			SHARED,
			true,
		],
		[`v=; git -C "${dollarBrace(`v:+${ELSEWHERE}`)}" checkout x`, SHARED, true],
		[`v=; git -C "${dollarBrace(`v+${ELSEWHERE}`)}" checkout x`, SHARED, false],
	])(
		"settles %s past an operator on an empty or unset name (#7042)",
		(command, cwd, shared) => {
			const r = walkEmpty(command, cwd);
			expect(r.out.includes(`[checkout][${SHARED}]`)).toBe(shared);
			expect(r.out === "").toBe(!shared);
			expect(r.logged).toEqual([]);
		},
	);

	it("moves on a cd after arithmetic on a provably empty name, which reads as 0 (#6608)", () => {
		const r = walkEmpty(
			`echo $(( $UNSET_325 )); cd ${SHARED} && git checkout x`,
			ELSEWHERE,
		);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("judges it where the cwd is, not the shared tree", () => {
		const r = walkEmpty('cd "$UNSET_325" && git checkout x', ELSEWHERE);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([]);
	});

	it("reaches a linked worktree through the repo-wide walker", () => {
		const r = walkEmpty('git -C "$UNSET_325" checkout x', WORKTREE, {
			scope: "repo",
		});
		expect(r.out).toContain(`[checkout][${WORKTREE}]`);
	});

	it.each(['U=""; git -C "$U" checkout x', 'U=; git -C "$U" checkout x'])(
		"reads a name this command set empty the same way: %s",
		(command) => {
			const r = walkEmpty(command, SHARED);
			expect(r.out).toContain(`[checkout][${SHARED}]`);
			expect(r.logged).toEqual([]);
		},
	);

	it.each([
		["an unquoted reference", "cd $UNSET_325 && git checkout x"],
		["a command substitution", 'cd "$(pwd)" && git checkout x'],
		[
			"an assignment it cannot harvest",
			'declare -l UNSET_325=/x; git -C "$UNSET_325" checkout x',
		],
		[
			"a name `read` assigns",
			'read UNSET_325 < f; git -C "$UNSET_325" checkout x',
		],
		[
			"a `||`, which may skip an assignment it cannot see",
			'true || true; git -C "$UNSET_325" checkout x',
		],
		[
			"an operator form past a `||`",
			`true || true; git -C "${dollarBrace("UNSET_325:-/x")}" checkout x`,
		],
		["a name assigned from $(…)", 'U=$(pwd); git -C "$U" checkout x'],
		["a name set empty twice over", 'U=; U=; git -C "$U" checkout x'],
		["a `source` before it", 'source ./env.sh; git -C "$UNSET_325" checkout x'],
		["a `.` before it", '. ./env.sh && git -C "$UNSET_325" checkout x'],
		["an `eval` before it", 'eval "$X"; git -C "$UNSET_325" checkout x'],
	])("keeps the logged fail-open for %s", (_, command) => {
		const r = walkEmpty(command, SHARED);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("keeps it for a name the hook's environment sets empty", () => {
		const r = walkEmpty(
			'git -C "$WFC_EMPTY" checkout x',
			SHARED,
			{},
			{
				...ENV,
				WFC_EMPTY: "",
			},
		);
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("leaves a walk without the opt-in failing open", () => {
		const r = walkGitRun('git -C "$UNSET_325" checkout x');
		expect(r.out).toBe("");
		expect(r.logged).toEqual([FAIL_OPEN]);
	});

	it("still reads `git add .` as no `.` builtin", () => {
		const r = walkEmpty('git add . && git -C "$UNSET_325" checkout x', SHARED);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	it("takes the opt-in on a strict walker too", () => {
		const r = walkEmpty('git -C "$UNSET_325" checkout x', SHARED, {
			strict: true,
		});
		expect(r.out).toContain(`[checkout][${SHARED}]`);
	});

	const names = (command: string, subs: string[]) =>
		walkEmpty(command, SHARED, { subs }).calls.map(
			(c) => c.emptyVars.map((n) => `<${n}>`).join("") || "<>",
		);

	it("names only what led to the judged tree", () => {
		expect(
			names(
				'git -C "$UNSET_325" status; (cd "$UNSET_325B"); git checkout x; cd "$UNSET_325C" && git checkout y',
				["checkout", "status"],
			),
		).toEqual(["<UNSET_325>", "<>", "<UNSET_325C>"]);
	});

	it("names only the unset ones", () => {
		expect(
			names('U=""; cd "$UNSET_325" && git -C "$U" checkout x', ["checkout"]),
		).toEqual(["<UNSET_325>"]);
	});

	it("names each once, in order", () => {
		expect(
			names('cd "$UNSET_A" && git -C "$UNSET_B$UNSET_A" checkout x', [
				"checkout",
			]),
		).toEqual(["<UNSET_A><UNSET_B>"]);
	});

	it("drops the names an absolute cd leaves behind", () => {
		expect(
			names(`cd "$UNSET_A" && cd ${SHARED} && git checkout x`, ["checkout"]),
		).toEqual(["<>"]);
	});

	it("counts no mention inside a longer name", () => {
		const r = walkEmpty(
			'true UNSET_325X; cd "$UNSET_325" && git checkout x',
			SHARED,
		);
		expect(r.out).toContain(`[checkout][${SHARED}]`);
		expect(r.logged).toEqual([]);
	});

	it.each(["shared", "repo"] as const)(
		"a %s walk nested in an opted-in callback does not inherit it",
		(scope) => {
			const command = 'git -C "$UNSET_325" checkout x';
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
					scope: "shared",
					emptyUnset: true,
				},
			);
			expect(inner?.out).toBe("");
			expect(inner?.logged).toEqual([FAIL_OPEN]);
		},
	);
});

describe("walkGit follows where a cd leaves the command (#4009)", () => {
	const trees = (command: string) =>
		walkGitRun(command, { scope: "repo" }, SHARED, ENV).calls.map(
			(c) => c.tree,
		);
	const sure = (command: string, dirs: string[]) =>
		walkGitWith(
			command,
			{ subs: ["checkout"], noun: "x", scope: "repo" },
			{ isDir: (d) => dirs.includes(d) },
		).calls.map((c) => c.tree);

	it("is sure of a cd to a directory that is there, and of no other (#4009, #6827)", () => {
		expect(sure(`cd ${WORKTREE}; git checkout x`, [WORKTREE])).toEqual([
			WORKTREE,
		]);
		expect(trees(`cd ${WORKTREE}; git checkout x`)).toEqual([WORKTREE, SHARED]);
		expect(sure(`cd ${WORKTREE} x; git checkout x`, [WORKTREE])).toEqual([
			WORKTREE,
			SHARED,
		]);
		expect(
			sure(`d="${WORKTREE} x"; cd $d; git checkout x`, [WORKTREE]),
		).toEqual([WORKTREE, SHARED]);
	});

	it("moves nothing for a cd behind `&` (#4009)", () => {
		expect(trees(`cd ${WORKTREE} & git checkout x`)).toEqual([SHARED]);
	});

	it("holds a doubt across a lifted substitution (#4009)", () => {
		expect(trees(`cd ${WORKTREE}; echo "$(git checkout x)"`)).toEqual([
			WORKTREE,
			SHARED,
		]);
	});

	it("records nothing for a cd to an empty name that stays put (#325)", () => {
		expect(
			walkGitRun('cd "$GIT_DIR"; git checkout x', { emptyUnset: true }).logged,
		).toEqual([]);
	});
});

describe("walkGit reads a split script's child shell with only that script's exported names (#6814)", () => {
	const walk = (command: string) =>
		walkGitWith(
			command,
			{ subs: ["push"], noun: "push", scope: "shared" },
			{ isDir: () => true, treeClass: () => "shared" },
		);
	const pushOpen =
		"could not resolve the working tree for a git push — push allowed unchecked";

	it.each([
		[
			`bash -c $'D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'export D=/c; env -i bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'export D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'export D; D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'declare -x D; D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'true || export D; D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'D=/c; true || export D; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/b",
			[pushOpen],
		],
		[
			`bash -c $'export D=/c; true || export D; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
		[
			`bash -c $'export D; D=/c; true || export D; bash -c \\'cd /b; cd "$D"\\ngit push\\''`,
			"/c",
			[],
		],
	])("walks %s's push in %s, logging %j", (command, tree, logged) => {
		const run = walk(command);
		expect(run.calls.map((c) => c.tree)).toEqual([tree]);
		expect(run.logged).toEqual(logged);
	});
});

describe("walkGit hands a child shell the names allexport exported (#6978)", () => {
	const walk = (command: string) =>
		walkGitWith(
			command,
			{ subs: ["push"], noun: "push", scope: "shared" },
			{ isDir: () => true, treeClass: () => "shared" },
		);
	const pushOpen =
		"could not resolve the working tree for a git push — push allowed unchecked";
	const child = `bash -c 'cd /b; cd "$D"\ngit push'`;
	const grandchild = `bash -c 'D=/c\nbash -c "cd /b; cd \\$D; git push"'`;
	const inScript = (prefix: string, launch = "bash -c") =>
		`${launch} $'${prefix}D=/c; bash -c \\'cd /b; cd "$D"\\ngit push\\''`;
	const launchedWith = (assignment: string) =>
		`bash -c $'${assignment} bash -c \\'D=/c\\nbash -c "cd /b; cd \\\\$D; git push"\\''`;

	it.each([
		[`set -a; D=/c; ${child}`, "/c", []],
		[`set -o allexport; D=/c; ${child}`, "/c", []],
		[`set -ea; D=/c; ${child}`, "/c", []],
		[`set -a; D=/c; set +a; ${child}`, "/c", []],
		[`set -a; set +a; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; set +o allexport; D=/c; ${child}`, "/b", [pushOpen]],
		[`D=/c; set -a; ${child}`, "/b", [pushOpen]],
		[`D=/c; ${child}`, "/b", [pushOpen]],
		[`true || set -a; D=/c; ${child}`, "/b", [pushOpen]],
		[`true && set -a; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; true || set +a; D=/c; ${child}`, "/b", [pushOpen]],
		[`set "$O"; D=/c; ${child}`, "/b", [pushOpen]],
		[`(set -a); D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; D=(/c); ${child}`, "/b", [pushOpen]],
		[`f() { set -a; }; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; f() { set +a; }; f; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a; shopt -uo allexport; D=/c; ${child}`, "/b", [pushOpen]],
		[`shopt -so allexport; D=/c; ${child}`, "/c", []],
		[`shopt -su -o allexport; D=/c; ${child}`, "/b", [pushOpen]],
		[`set -a | cat; D=/c; ${child}`, "/b", [pushOpen]],
		[inScript("set -a; "), "/c", []],
		[inScript("set -o allexport; "), "/c", []],
		[inScript("set -a; set +a; "), "/b", [pushOpen]],
		[inScript(""), "/b", [pushOpen]],
		[inScript("true || set -a; "), "/b", [pushOpen]],
		[inScript("set -a | cat; "), "/b", [pushOpen]],
		[inScript("echo | set -a; "), "/b", [pushOpen]],
		[inScript("shopt -su -o allexport; "), "/b", [pushOpen]],
		[inScript("", "bash -a -c"), "/c", []],
		[inScript("", "bash -ac"), "/c", []],
		[inScript("", "bash -o allexport -c"), "/c", []],
		[inScript("", "bash -a +a -c"), "/b", [pushOpen]],
		[inScript("f() { set +a; }; f; ", "bash -a -c"), "/b", [pushOpen]],
		[launchedWith("aa=1"), "/b", [pushOpen]],
		[launchedWith("zz=1"), "/b", [pushOpen]],
		[`set -a; export SHELLOPTS; ${grandchild}`, "/c", []],
		[`set -a; ${grandchild}`, "/b", [pushOpen]],
		[`export SHELLOPTS; ${grandchild}`, "/b", [pushOpen]],
	])("walks %s's push in %s, logging %j", (command, tree, logged) => {
		const run = walk(command);
		expect(run.calls.map((c) => c.tree)).toEqual([tree]);
		expect(run.logged).toEqual(logged);
	});
});

describe("walkGit reads the repository variables an export moves (#3997)", () => {
	const trees = (command: string) =>
		walkGitRun(command, { scope: "repo" }).calls.map((c) => c.tree);

	it("reads an exported or declared variable into a later git (#3997)", () => {
		expect(trees(`export GIT_DIR=${WORKTREE}/.git; git checkout x`)).toEqual([
			WORKTREE,
			SHARED,
		]);
		expect(
			trees(`declare -x GIT_WORK_TREE=${WORKTREE}; git checkout x`),
		).toEqual([WORKTREE, SHARED]);
	});

	it("drops one that `unset` or `export -n` takes back (#3997)", () => {
		for (const drop of ["unset GIT_DIR", "export -n GIT_DIR"])
			expect(
				walkGitRun(`export GIT_DIR=${WORKTREE}/.git; ${drop}; git checkout x`, {
					scope: "repo",
				}),
			).toMatchObject({ calls: [{ tree: SHARED }], logged: [] });
	});

	it("judges a function body's git once, at its definition, with no replay port, settling a body export as the scope settles a like body assignment (#3997, #7259)", () => {
		expect(
			trees(`f() { export GIT_DIR=${WORKTREE}/.git; git checkout x; }; f; f`),
		).toEqual([WORKTREE, SHARED]);
		expect(
			trees(`f() { d=${WORKTREE}/.git; GIT_DIR=$d git checkout x; }; f; f`),
		).toEqual([WORKTREE, SHARED]);
	});

	it.each([
		`f() { if c; then export GIT_DIR=${WORKTREE}/.git; fi; git checkout x; }; f`,
		`f() { case $1 in a) export GIT_DIR=${WORKTREE}/.git;; esac; git checkout x; }; f`,
	])(
		"doubts a body export behind the body's leading if or case: %s (#7259)",
		(command) => {
			expect(trees(command)).toEqual([SHARED]);
		},
	);

	it.each([
		`g() { git checkout x; }; export GIT_DIR=${WORKTREE}/.git; g`,
		`f() { export GIT_DIR=${WORKTREE}/.git; }; g() { git checkout x; }; f; g`,
		"g() { git checkout x; }; read GIT_DIR; g",
		"g() { git checkout x; }; . f; g",
		`g() { git checkout x; }; eval "$X"; g`,
		`g() { git checkout x; }; export "$N=${WORKTREE}/.git"; g`,
		"g() { git checkout x; }; read $V; g",
		`g() { git checkout x; }; GIT_DIR=${WORKTREE}/.git g`,
		`for i in 1 2; do git checkout x; export GIT_DIR=${WORKTREE}/.git; done`,
	])(
		"doubts a body's git env, with no replay port, where it may change before a call: %s (#7496)",
		(command) => {
			const run = walkGitRun(command, { scope: "repo" });
			expect(run.calls.map((c) => c.tree)).toEqual([SHARED]);
			expect(run.logged).toHaveLength(1);
		},
	);

	it("settles a body's own git env export over the definition's doubt (#7496)", () => {
		expect(
			trees(
				`g() { export GIT_DIR=${WORKTREE}/.git; git checkout x; }; export GIT_DIR=/z/.git; g`,
			),
		).toEqual([WORKTREE, SHARED]);
	});

	it("keeps the definition's git env doubt out of the body's moves, so a call re-doubts nothing the body leaves alone (#7496)", () => {
		const judged = (ports: Partial<GitWalkPorts>) =>
			walkGitWith(
				`g() { git checkout x; }; eval "export GIT_DIR=${WORKTREE}/.git"; g; git checkout y`,
				{ scope: "repo", strict: true },
				ports,
			).calls.map((c) => c.tree);
		expect(judged({})).toEqual(["", SHARED, WORKTREE, SHARED]);
		expect(judged(replayPorts(true))).toEqual([
			"",
			SHARED,
			WORKTREE,
			SHARED,
			WORKTREE,
			SHARED,
		]);
	});

	const replayed = (command: string) =>
		walkGitWith(command, { scope: "repo" }, replayPorts(true)).calls.map(
			(c) => c.tree,
		);

	it("settles a function body's or loop's export on each replay as it settles a like assignment there (#7247)", () => {
		expect(
			replayed(
				`f() { export GIT_DIR=${WORKTREE}/.git; git checkout x; }; f; f`,
			),
		).toEqual([WORKTREE, SHARED, WORKTREE, SHARED, WORKTREE, SHARED]);
		expect(
			replayed(`f() { d=${WORKTREE}/.git; GIT_DIR=$d git checkout x; }; f; f`),
		).toEqual([WORKTREE, SHARED, WORKTREE, SHARED, WORKTREE, SHARED]);
		for (const move of [
			`export GIT_DIR=${WORKTREE}/.git`,
			`GIT_DIR=${WORKTREE}/.git; export GIT_DIR`,
		])
			expect(
				replayed(`for i in 1 2; do git checkout x; ${move}; done`),
			).toEqual([SHARED, SHARED, WORKTREE, SHARED]);
	});

	it.each([
		`export GIT_DIR=${WORKTREE}/.git & git checkout x`,
		`c || export GIT_DIR=${WORKTREE}/.git; git checkout x`,
		`if c; then export GIT_DIR=${WORKTREE}/.git; fi; git checkout x`,
		`d=${WORKTREE}/.git & GIT_DIR=$d git checkout x`,
		`c || d=${WORKTREE}/.git; GIT_DIR=$d git checkout x`,
		`if c; then d=${WORKTREE}/.git; fi; GIT_DIR=$d git checkout x`,
		`{ export GIT_DIR=${WORKTREE}/.git; } & git checkout x`,
		`{ export GIT_DIR=${WORKTREE}/.git; } | c; git checkout x`,
		`{ d=${WORKTREE}/.git; } & GIT_DIR=$d git checkout x`,
		`{ d=${WORKTREE}/.git; } | c; GIT_DIR=$d git checkout x`,
	])(
		"keeps the &, ||, if and pipe doubt on a replay of a function body or loop, where a sure write settles (#7247): %s (#7490)",
		(body) => {
			expect(replayed(`f() { ${body}; }; f`)).toEqual([SHARED, SHARED]);
			expect(replayed(`for i in 1 2; do ${body}; done`)).toEqual([
				SHARED,
				SHARED,
				SHARED,
			]);
		},
	);

	it("settles a brace group's write that opens a function body on each replay (#7490)", () => {
		expect(
			replayed(
				`f() { { export GIT_DIR=${WORKTREE}/.git; }; git checkout x; }; f`,
			),
		).toEqual([WORKTREE, SHARED, WORKTREE, SHARED]);
	});

	const judgedBareAndInC = (command: string) =>
		[command, `bash -c '${command}'`].map((run) =>
			walkGitRun(run, { scope: "repo", strict: true, unwrap: true }).calls.map(
				(c) => c.tree,
			),
		);

	const strictTrees = (command: string) =>
		walkGitRun(command, { scope: "repo", strict: true }).calls.map(
			(c) => c.tree,
		);
	const held = [WORKTREE, SHARED];
	const doubted = ["", SHARED];
	const exportGitDir = `export GIT_DIR=${WORKTREE}/.git`;

	it.each([
		[`c && ${exportGitDir} && git checkout x`, held],
		[`c && d && ${exportGitDir} && git checkout x`, held],
		[`c && ${exportGitDir} && d | git checkout x`, held],
		[`c && ${exportGitDir}; git checkout x`, doubted],
		[`c && ${exportGitDir} && d; git checkout x`, doubted],
		[`c && ${exportGitDir} && d || git checkout x`, doubted],
		[`c || ${exportGitDir} && git checkout x`, doubted],
		[`${exportGitDir}; c && unset GIT_DIR && git checkout x`, [SHARED]],
		[`${exportGitDir}; c && export -n GIT_DIR && git checkout x`, [SHARED]],
		[`${exportGitDir}; c && unset GIT_DIR; git checkout x`, doubted],
		[`{ c && ${exportGitDir}; } && git checkout x`, held],
		[`{ c && ${exportGitDir}; }; git checkout x`, doubted],
		[`export() { :; }; c && ${exportGitDir} && git checkout x`, doubted],
		[`export() { :; }; ${exportGitDir}; git checkout x`, doubted],
		[`f() { ${exportGitDir}; git checkout x; }; export() { :; }; f`, doubted],
		[
			`f() { c && ${exportGitDir} && git checkout x; }; export() { :; }; f`,
			doubted,
		],
	])(
		"holds an && export or unset of a git variable for its own chain alone: %s (#7218)",
		(command, expected) => {
			expect(strictTrees(command)).toEqual(expected);
		},
	);

	it.each([
		[`eval '${exportGitDir}'; git checkout x`, held],
		[`eval 'c && ${exportGitDir}' && git checkout x`, held],
		[`eval 'c && ${exportGitDir}'; git checkout x`, doubted],
		[`eval "eval '${exportGitDir}'"; git checkout x`, held],
		[`eval "c && eval '${exportGitDir}'" && git checkout x`, held],
		[`eval 'c && ${exportGitDir}' || git checkout x`, doubted],
		[`! eval 'c && ${exportGitDir}' && git checkout x`, doubted],
		[`eval 'c && ${exportGitDir}; :' && git checkout x`, doubted],
		[`eval 'c && ${exportGitDir}' && d; git checkout x`, doubted],
		[`${exportGitDir}; eval 'unset GIT_DIR'; git checkout x`, [SHARED]],
		[`GIT_DIR=/y eval '${exportGitDir}'; git checkout x`, doubted],
		[`export() { :; }; eval '${exportGitDir}'; git checkout x`, doubted],
	])(
		"follows an eval's export or unset of a git variable as the scope follows its names, holding an && one for the outer chain alone: %s (#7249)",
		(command, expected) => {
			expect(strictTrees(command)).toEqual(expected);
		},
	);

	it.each([
		`{ export GIT_DIR=${WORKTREE}/.git; } | cat; git checkout x`,
		`{ GIT_DIR=${WORKTREE}/.git; export GIT_DIR; } | cat; git checkout x`,
		`{ export GIT_DIR=${WORKTREE}/.git; } & git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git && true & git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git | cat; git checkout x`,
		`{ export GIT_DIR=${WORKTREE}/.git | cat; }; git checkout x`,
		`if export GIT_DIR=${WORKTREE}/.git | cat; then git checkout x; fi`,
	])(
		"keeps a variable a command that runs apart sets out of a later git, %s (#6461)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`coproc NAME { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`coproc export GIT_DIR=${WORKTREE}/.git; git checkout x`,
		`coproc cd ${WORKTREE}; git checkout x`,
		`coproc { cd ${WORKTREE}; }; git checkout x`,
	])(
		"keeps a coprocess's cd or export out of a later git, %s (#6535)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it("doubts a coprocess's export for a later git once coproc may be redefined (#6634)", () => {
		const command = `coproc export GIT_DIR=${WORKTREE}/.git; git checkout x`;
		const judged = judgedBareAndInC(`alias coproc=\n${command}`);
		expect(judged).toEqual([
			["", SHARED],
			["", SHARED],
		]);
		expect(judged).not.toEqual(judgedBareAndInC(command));
	});

	it("keeps a coprocess's export out of a later git after a function named coproc, unlike after the alias line of the #6634 case (#6648)", () => {
		expect(
			judgedBareAndInC(
				`function coproc { :; }; coproc export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("reads an export after a coprocess's command into a later git (#6535)", () => {
		expect(
			judgedBareAndInC(
				`coproc true; export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it("reads a coprocess's status as 0 for the export chained after it (#6569)", () => {
		expect(
			judgedBareAndInC(
				`coproc true && export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual(
			judgedBareAndInC(`export GIT_DIR=${WORKTREE}/.git; git checkout x`),
		);
		expect(
			judgedBareAndInC(
				`coproc true || export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
		expect(
			judgedBareAndInC(
				`alias coproc=false\ncoproc true || export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual(
			judgedBareAndInC(
				`alias coproc=false\nfalse || export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		);
		expect(
			judgedBareAndInC(
				`alias coproc=false\ncoproc true && export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		).toEqual(
			judgedBareAndInC(
				`alias coproc=false\nfalse && export GIT_DIR=${WORKTREE}/.git; git checkout x`,
			),
		);
	});

	it("reads a variable a compound in this shell sets into a later git (#6461)", () => {
		expect(
			judgedBareAndInC(`{ export GIT_DIR=${WORKTREE}/.git; }; git checkout x`),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it("adds no doubt after a pipeline's last member that sets nothing (#6461)", () => {
		expect(judgedBareAndInC("echo | { true; }; git checkout x")).toEqual([
			[SHARED],
			[SHARED],
		]);
	});

	it.each([
		`{ cd ${WORKTREE} | cat; }; git checkout x`,
		`if cd ${WORKTREE} | cat; then git checkout x; fi`,
		`while cd ${WORKTREE} | cat; do git checkout x; done`,
		`until cd ${WORKTREE} | cat; do git checkout x; done`,
		`case a in a) cd ${WORKTREE} | cat; git checkout x ;; esac`,
	])(
		"keeps a cd piped out of a compound's first command out of a later git, %s (#6461)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`X=${WORKTREE}; echo | export X; bash -c 'cd $X; git checkout x'`,
		`export X=${WORKTREE}; echo | export -n X; bash -c 'cd $X; git checkout x'`,
	])(
		"doubts a variable whose export a pipeline's last member changes, for a nested shell, %s (#6461)",
		(command) => {
			const { calls } = walkGitRun(command, {
				scope: "repo",
				strict: true,
				unwrap: true,
			});
			expect(calls.map((c) => c.tree)).toContain("");
		},
	);

	it("keeps a variable a compound that runs apart unsets for a later git (#6461)", () => {
		expect(
			judgedBareAndInC(
				`export GIT_DIR=${WORKTREE}/.git; { unset GIT_DIR; } | cat; git checkout x`,
			),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it.each([
		`echo | export GIT_DIR=${WORKTREE}/.git; git checkout x`,
		`echo | { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`echo | GIT_DIR=${WORKTREE}/.git; export GIT_DIR; git checkout x`,
	])(
		"doubts a variable a pipeline's last member sets, which lastpipe runs in this shell, %s (#6461)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it.each([
		`f() { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`f() { GIT_DIR=${WORKTREE}/.git; export GIT_DIR; }; git checkout x`,
		`function f { export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
		`f() ( export GIT_DIR=${WORKTREE}/.git ); git checkout x`,
	])(
		"keeps a variable a function body sets out of a later git while the function goes uncalled, %s (#6473)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`f() { export GIT_DIR=${WORKTREE}/.git; }; f; git checkout x`,
		`f() { GIT_DIR=${WORKTREE}/.git; export GIT_DIR; }; f; git checkout x`,
		`f() { export GIT_DIR=${WORKTREE}/.git; }; g() { f; }; g; git checkout x`,
	])(
		"doubts a variable a function body sets once the function may have run, %s (#6473)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it("judges a git where it stood before an uncalled function body's cd, and doubts it once called (#6473)", () => {
		expect(judgedBareAndInC(`f() { cd ${WORKTREE}; }; git checkout x`)).toEqual(
			[[SHARED], [SHARED]],
		);
		expect(
			judgedBareAndInC(`f() { cd ${WORKTREE}; }; f; git checkout x`),
		).toEqual([
			["", SHARED],
			["", SHARED],
		]);
	});

	it.each([
		`function f { cd ${WORKTREE}; }`,
		`function f { cd ${WORKTREE}; true; }`,
		`function f { builtin cd ${WORKTREE}; }`,
		`function f { pushd ${WORKTREE}; }`,
	])(
		"walks the cd that opens %s as its body's, doubted only once called (#6497)",
		(definition) => {
			expect(judgedBareAndInC(`${definition}; git checkout x`)).toEqual([
				[SHARED],
				[SHARED],
			]);
			expect(judgedBareAndInC(`${definition}; f; git checkout x`)).toEqual([
				["", SHARED],
				["", SHARED],
			]);
		},
	);

	it.each([
		[`function f { cd ${WORKTREE}; git checkout x; }; f`, [WORKTREE, SHARED]],
		[`function f { cd ${WORKTREE} && git checkout x; }; f`, [WORKTREE]],
	])(
		"judges a git in a function NAME { body after its opening cd, %s (#6497)",
		(command, judged) => {
			expect(judgedBareAndInC(command)).toEqual([judged, judged]);
		},
	);

	it.each([
		`cd() { :; }; cd ${WORKTREE}; git checkout x`,
		`function cd { :; }; cd ${WORKTREE}; git checkout x`,
		`function cd { builtin cd ${WORKTREE}; }; cd /tmp; git checkout x`,
	])(
		"doubts the tree after a cd that may be shadowed, %s (#6497)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([
				["", SHARED],
				["", SHARED],
			]);
		},
	);

	it("keeps the body move of an uncalled function cd out, function cd { builtin cd …; } (#6497)", () => {
		expect(
			judgedBareAndInC(
				`function cd { builtin cd ${WORKTREE}; }; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("reads a variable the command after a call surely sets, over the body's doubt, unlike f() { export GIT_DIR=…; }; f; git checkout x (#6473)", () => {
		expect(
			judgedBareAndInC(
				`f() { export GIT_DIR=${WORKTREE}/.git; }; f; export GIT_DIR=${SHARED}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("keeps the export of an uncalled keyword-form body whose { opens the next line out (#6534)", () => {
		expect(
			judgedBareAndInC(
				`function f\n{ export GIT_DIR=${WORKTREE}/.git; }; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("doubts the export of a called keyword-form body whose { opens the next line (#6534)", () => {
		for (const judged of judgedBareAndInC(
			`function f\n{ export GIT_DIR=${WORKTREE}/.git; }; f; git checkout x`,
		))
			expect(judged).toContain("");
	});

	it.each([
		`function f { export GIT_DIR=${WORKTREE}/.git; }; f; export GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${SHARED}/.git; if c; then :; fi; git checkout x`,
		`while c; do :; done; export GIT_DIR=${SHARED}/.git; git checkout x`,
	])(
		"reads a variable an export no compound encloses sets, whatever compounds stand beside it, %s (#6501)",
		(command) => {
			expect(judgedBareAndInC(command)).toEqual([[SHARED], [SHARED]]);
		},
	);

	it.each([
		`f() { export GIT_DIR=${WORKTREE}/.git; }; f || export GIT_DIR=${SHARED}/.git; git checkout x`,
		`f() { export GIT_DIR=${WORKTREE}/.git; }; f; false && export GIT_DIR=${SHARED}/.git; git checkout x`,
	])(
		"keeps a called body's doubt over a set the command may skip, %s (#6473)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it("reads a sure set a substitution splits after a call, over the body's doubt (#6381, #6473)", () => {
		expect(
			judgedBareAndInC(
				`f() { export GIT_DIR=${WORKTREE}/.git; }; f; export GIT_DIR=${SHARED}/.git $(true); git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it.each([
		"f $(true) y",
		"f $(true)",
		"f $(f) y",
		"f $(f)",
		"X=$(true) f",
		"X=$(f) f",
		"X=$(true) Y=$(true) f",
	])(
		"keeps a called body's doubt where a substitution splits, ends or heads the call, %s (#6381, #6473)",
		(call) => {
			for (const judged of judgedBareAndInC(
				`f() { export GIT_DIR=${WORKTREE}/.git; }; ${call}; git checkout x`,
			))
				expect(judged).toContain("");
		},
	);

	it("keeps a called body's cd doubt where a substitution heads the call (#6381, #6473)", () => {
		for (const judged of judgedBareAndInC(
			`f() { cd ${WORKTREE}; }; X=$(true) f; git checkout x`,
		))
			expect(judged).toContain("");
	});

	it.each(["echo $(f) b", 'echo "$(f)" b', "(f)", "echo b"])(
		"keeps a body's cd out where the call runs apart or no command may call it, unlike f; git checkout x: %s (#6499)",
		(between) => {
			expect(
				judgedBareAndInC(`f() { cd ${WORKTREE}; }; ${between}; git checkout x`),
			).toEqual([[SHARED], [SHARED]]);
		},
	);

	it("adds no doubt for a called body that sets no repository variable (#6473)", () => {
		expect(judgedBareAndInC("f() { X=1; }; f; git checkout x")).toEqual([
			[SHARED],
			[SHARED],
		]);
	});

	it("keeps a variable set before an uncalled function's body unsets it (#6473)", () => {
		expect(
			judgedBareAndInC(
				`export GIT_DIR=${WORKTREE}/.git; f() { unset GIT_DIR; }; git checkout x`,
			),
		).toEqual([
			[WORKTREE, SHARED],
			[WORKTREE, SHARED],
		]);
	});

	it.each([
		`export GIT_DIR=${WORKTREE}/.git; true || export GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; true && export GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; if c; then export GIT_DIR=${SHARED}/.git; fi; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; while c; do export GIT_DIR=${SHARED}/.git; done; git checkout x`,
		`GIT_DIR=${SHARED}/.git; true || export GIT_DIR; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; true || declare -x GIT_DIR=${SHARED}/.git; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; true || unset GIT_DIR; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; if c; then export -n GIT_DIR; fi; git checkout x`,
	])(
		"doubts a variable an export or unset that may not run moves, unlike export GIT_DIR=…; git checkout x, %s (#6498)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it.each([
		`export GIT_DIR=${WORKTREE}/.git; export GIT_DIR+=x; git checkout x`,
		`export GIT_DIR=${WORKTREE}/.git; export GIT_DIR+=x; export GIT_DIR; git checkout x`,
	])(
		"doubts a variable an export appends to, unlike export GIT_DIR=…; git checkout x, %s (#6498)",
		(command) => {
			for (const judged of judgedBareAndInC(command))
				expect(judged).toContain("");
		},
	);

	it("reads a variable an export that surely runs sets, unlike true || export GIT_DIR=…; git checkout x (#6498)", () => {
		expect(
			judgedBareAndInC(
				`export GIT_DIR=${WORKTREE}/.git; export GIT_DIR=${SHARED}/.git; git checkout x`,
			),
		).toEqual([[SHARED], [SHARED]]);
	});

	it("reads a named work tree, and no tree where git and common dirs are both named (#3997)", () => {
		expect(trees(`git --work-tree ${WORKTREE} checkout x`)).toEqual([
			WORKTREE,
			SHARED,
		]);
		expect(
			trees(
				`GIT_DIR=${WORKTREE}/.git GIT_COMMON_DIR=${WORKTREE}/.git git checkout x`,
			),
		).toEqual([SHARED]);
	});

	it("records an unread work tree beside the tree it stands in (#3997)", () => {
		expect(
			walkGitRun("GIT_WORK_TREE=$(pwd); git checkout x", { scope: "repo" })
				.logged,
		).toEqual([FAIL_OPEN]);
	});

	it("names the part it could not resolve in the record (#320)", () => {
		const detail = (command: string) =>
			walkGitRun(command, { scope: "repo" }).details[0] ?? "";
		expect(detail(`cd ~; git --git-dir ${WORKTREE}/.git checkout x`)).toMatch(
			/^target=cd ~ /,
		);
		expect(detail("cd $X; git --work-tree=wt checkout x")).toMatch(
			/^target=--work-tree wt /,
		);
	});
});
