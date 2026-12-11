// @vitest-environment node

import { describe, expect, it } from "vitest";
import { dollarBrace } from "./sh-quote.mts";
import type { Command } from "./shell-parse.js";
import {
	isBareRedirect,
	isRedirectOpener,
	isStuckRedirectOpener,
	parseCommand,
	walkCommands,
	wordBeforeRedirect,
} from "./shell-parse.js";
import {
	bracket,
	buildPorts,
	DIR,
	ELSEWHERE,
	ENV,
	FIRST_QUOTED,
	SHARED,
	shown,
	WORKTREE,
	walkMap,
} from "./shell-parse-testkit.ts";
import { literal, QUOTED } from "./shell-words.js";

describe("bareAssignments — a statement of assignments alone, walked as a command (#7420)", () => {
	const leading = (command: string, bareAssignments: boolean) =>
		walkMap(command, (c) => `${bracket(c.leading)}${bracket(c.words)}`, {
			bareAssignments,
		});

	it("hands the walk its assignments, with no words, only where asked", () => {
		expect(leading("p=1 q=2; gh x", true)).toEqual([
			"[p=1][q=2][]",
			"[][gh][x]",
		]);
		expect(leading("p=1 q=2; gh x", false)).toEqual(["[][gh][x]"]);
	});
});

describe("Command.redirects — redirections out of the words and into a lookup (#1488)", () => {
	const redirs = (command: string, bare = false, from = "/start") => {
		const parsed = parseCommand(command, {});
		let out = "";
		walkCommands(
			parsed,
			(c) => {
				out += `${bracket(c.words)}\n`;
				for (const r of c.redirects())
					out += `  ${r.fd} ${r.kind} ${literal(r.target, parsed.spans).text} ${r.path || "<none>"}\n`;
			},
			buildPorts({ cwd: from, bareRedirects: bare }),
		);
		return out;
	};

	it.each([
		[
			"git push origin main 2>&1",
			"[git][push][origin][main]\n  2 copy 1 <none>\n",
		],
		["echo hi >| out.txt", "[echo][hi]\n  1 clobber out.txt /start/out.txt\n"],
		[
			"npm test &> log.txt",
			"[npm][test]\n  & truncate log.txt /start/log.txt\n",
		],
		["echo x 1>&2", "[echo][x]\n  1 copy 2 <none>\n"],
	])(
		"reads %s as one command, where the old split made a fake second one",
		(command, expected) => {
			expect(redirs(command)).toBe(expected);
		},
	);

	it.each([
		["cat > o", "1 truncate o /start/o"],
		["cat >> o", "1 append o /start/o"],
		["cat >| o", "1 clobber o /start/o"],
		["cat < i", "0 read i /start/i"],
		["cat 3<> f", "3 read-write f /start/f"],
		["cat &> o", "& truncate o /start/o"],
		["cat &>> o", "& append o /start/o"],
		["cat >&o", "& truncate o /start/o"],
		["cat 2>&1", "2 copy 1 <none>"],
		["cat 0<&3", "0 copy 3 <none>"],
		["cat 3>&-", "3 close - <none>"],
		["cat 4<&-", "4 close - <none>"],
		["cat 6>&3-", "6 copy 3- <none>"],
		["cat {fd}> o", "{fd} truncate o /start/o"],
		['cat <<< "a b"', "0 here-string a b <none>"],
		["cat <<'EOF'\nbody\nEOF", "0 heredoc EOF <none>"],
		["cat <<-EOF\nbody\nEOF", "0 heredoc EOF <none>"],
	])("takes %s out of the words and reports it", (command, line) => {
		expect(redirs(command)).toBe(`[cat]\n  ${line}\n`);
	});

	it("cuts a word an operator sits inside, as bash does", () => {
		expect(redirs("echo hi>out 2>/dev/null")).toBe(
			"[echo][hi]\n  1 truncate out /start/out\n  2 truncate /dev/null /dev/null\n",
		);
	});

	it("takes a redirection off before the command word", () => {
		expect(redirs("2>/dev/null FOO=1 gh x")).toBe(
			"[gh][x]\n  2 truncate /dev/null /dev/null\n",
		);
	});

	it("resolves a target through the cwd and the command's own assignments, and leaves an unknown one empty", () => {
		expect(redirs("cd sub && echo > x")).toContain("1 truncate x /start/sub/x");
		expect(redirs('D=/d; echo > "$D/x"')).toContain("1 truncate $D/x /d/x");
		expect(redirs("echo > $(mktemp)", true)).toContain(
			"1 truncate $(mktemp) <none>",
		);
		expect(redirs("echo > $UNSET_FOR_TEST/x")).toContain(
			"1 truncate $UNSET_FOR_TEST/x <none>",
		);
	});

	it("reads >&$fd through the value it was given", () => {
		expect(redirs("F=3; echo >&$F")).toContain("1 copy $F <none>");
		expect(redirs("F=f; echo >&$F")).toContain("& truncate $F /start/f");
	});

	it("leaves a > or < inside [[ … ]] and arithmetic as words", () => {
		expect(redirs("[[ a > b ]] > out")).toBe(
			"[[[][a][>][b][]]]\n  1 truncate out /start/out\n",
		);
		expect(redirs("[[ a > b && c < d ]]")).toBe(
			"[[[][a][>][b][&&][c][<][d][]]]\n",
		);
		expect(redirs("echo $((x>5))")).toBe(`[echo][${QUOTED}0\x01]\n`);
	});

	it("redirects an unescaped > in [ and test, as bash does, and keeps an escaped one a word", () => {
		expect(redirs("[ a > b ]")).toBe("[[][a][]]\n  1 truncate b /start/b\n");
		expect(redirs("test a \\> b")).toBe(`[test][a][${FIRST_QUOTED}][b]\n`);
	});

	it("keeps a compound's redirect as a bare one once its closer walks no command (#6350)", () => {
		expect(redirs("{ x; } > out", true)).toBe(
			"[x]\n[]\n  1 truncate out /start/out\n",
		);
		expect(redirs("while a; do b; done >> log", true)).toBe(
			"[a]\n[b]\n[]\n  1 append log /start/log\n",
		);
	});

	it("reads a process substitution as one word, and a redirect onto one as a pipe (#6509)", () => {
		expect(redirs("diff <(a) <(b)")).toBe(
			`[a]\n[b]\n[diff][${QUOTED}0\x01][${QUOTED}1\x01]\n`,
		);
		expect(redirs("cmd 2> >(tee e)")).toBe(
			"[tee][e]\n[cmd]\n  2 pipe >(tee e) <none>\n",
		);
		expect(redirs("done < <(ls)", true)).toBe(
			"[ls]\n[]\n  0 pipe <(ls) <none>\n",
		);
		expect(redirs("echo hi 2><(tee e) rm")).toBe(
			"[tee][e]\n[echo][hi][rm]\n  2 pipe <(tee e) <none>\n",
		);
	});

	it("keeps a here-string onto a process substitution a here-string, as bash feeds it the substitution's path as text (#6509)", () => {
		expect(redirs("cat <<< <(ls)")).toBe(
			"[ls]\n[cat]\n  0 here-string <(ls) <none>\n",
		);
	});

	it("reads a spaced nested subshell as commands, and a command substitution inside arithmetic as one", () => {
		expect(redirs("( (echo hi > out) )")).toBe(
			"[echo][hi]\n  1 truncate out /start/out\n",
		);
		expect(redirs("echo $(( $(wc -l < f) > 5 ))", true)).toBe(
			`[wc][-l]\n  0 read f /start/f\n[echo][${QUOTED}0\x01]\n`,
		);
	});

	it("hands a command of redirections alone only to a walk asking for it", () => {
		expect(redirs("> o; exec 3> log")).toBe("");
		expect(redirs("> o; exec 3> log", true)).toBe(
			"[]\n  1 truncate o /start/o\n[]\n  3 truncate log /start/log\n",
		);
	});

	it("reads #1007's --queue behind a 2>&1 as the same command's word", () => {
		expect(redirs("npm run test 2>&1 -- --queue | tail -5")).toBe(
			"[npm][run][test][--][--queue]\n  2 copy 1 <none>\n[tail][-5]\n",
		);
	});
});

describe("Command.writeTargets — every write spelling the guard tier reads (#1827)", () => {
	const answer = (
		print: (
			rows: ReturnType<Command["writeTargets"]>,
			spans: string[],
		) => string,
		command: string,
	) => {
		const parsed = parseCommand(command, {});
		return walkMap(command, (c) => print(c.writeTargets(), parsed.spans), {
			bareRedirects: true,
		}).join("");
	};

	const targets = (command: string) =>
		answer(
			(rows, spans) =>
				rows
					.map(
						(r) =>
							`${r.mode} ${literal(r.target, spans).text} ${r.path || "<none>"}\n`,
					)
					.join(""),
			command,
		);

	it.each([
		["echo x > o", "write o /start/o\n"],
		["tee -a o p", "write o /start/o\nwrite p /start/p\n"],
		["cp a b", "write b /start/b\n"],
		["mv a b", "move-source a /start/a\nwrite b /start/b\n"],
		["mv -S .bak a b", "move-source a /start/a\nwrite b /start/b\n"],
		["cp a b /d", "write /d/a /d/a\nwrite /d/b /d/b\n"],
		["cp a ./", "write ./a /start/a\n"],
		["cp $UNSET_FOR_TEST/a.md /d/", "write /d/a.md /d/a.md\n"],
		["cp a b /d/", "write /d/a /d/a\nwrite /d/b /d/b\n"],
		["cp -t /d a", "write /d/a /d/a\n"],
		["sed -i -e s/a/b/ f", "write f /start/f\n"],
		["sed -e s/a/b/ f", ""],
		["perl -Ilib -pe 1 f", ""],
		["truncate -s 0 f", "write f /start/f\n"],
		["git restore f", "write f /start/f\n"],
		["git restore --staged f", ""],
		["git checkout -- f", "write f /start/f\n"],
		["git checkout f", ""],
		["rm -f -- -x", "delete -x /start/-x\n"],
		["git mv a b", "delete a /start/a\ndelete b /start/b\n"],
	])("reads %s as its write and delete targets", (command, expected) => {
		expect(targets(command)).toBe(expected);
	});

	it.each([
		["cp -rt /d a", "write /d/a /d/a\n"],
		["cp -rt/d a", "write /d/a /d/a\n"],
		["mv -ft /d a", "write /d/a /d/a\nmove-source a /start/a\n"],
		["cp -rS .bak a b", "write b /start/b\n"],
		["cp -S.bak a b", "write b /start/b\n"],
		["cp '-rt/d' a", "write /d/a /d/a\n"],
		["cp --target /d a", "write /d/a /d/a\n"],
		["cp --targ=/d a", "write /d/a /d/a\n"],
		["mv --su .bak a b", "move-source a /start/a\nwrite b /start/b\n"],
		["cp -St a b", "write b /start/b\n"],
		["cp -rtS a", "write S/a /start/S/a\n"],
		["cp -- -rt x /d", "write /d/-rt /d/-rt\nwrite /d/x /d/x\n"],
		["cp -t /d -- -x", "write /d/-x /d/-x\n"],
	])(
		"reads the value of %s's clustered or abbreviated option, as GNU coreutils does (#7407)",
		(command, expected) => {
			expect(targets(command)).toBe(expected);
		},
	);

	it.each([
		["tee $'a\\nb'", "/start/a\nb"],
		["tee 'a\nb'", "/start/a\nb"],
		["cd 'd\ne' && tee f", "/start/d\ne/f"],
	])(
		"keeps %s's target whole across its newline, as tee -a o p keeps each of its own (#5964)",
		(command, path) => {
			const rows = walkMap(command, (c) => c.writeTargets()).flat();
			expect(rows.map((r) => r.path)).toEqual([path]);
		},
	);

	it.each([
		["perl $'-pi' -e 1 f", "write f /start/f\n"],
		["sed $'-i' s/a/b/ f", "write f /start/f\n"],
		["sed '-i' s/a/b/ f", "write f /start/f\n"],
		["tee $'x'", "write x /start/x\n"],
		['tee $"x"', "write x /start/x\n"],
		["tee $'\\x41\\047b'", "write A'b /start/A'b\n"],
		["tee $$'x'", "write $$x <none>\n"],
		["rm '--' '-x'", "delete -x /start/-x\n"],
		["git 'restore' f", "write f /start/f\n"],
		["tee -- '-x'", "write -x /start/-x\n"],
		["tee -- -x", "write -x /start/-x\n"],
		["cp '--target-directory=d' f", "write d/f /start/d/f\n"],
		["cp $'--target-directory=d' f", "write d/f /start/d/f\n"],
		["d=/etc; cp '--target-directory=$d' f", "write $d/f <none>\n"],
		["d=/etc; cp $'--target-directory=\\x24d' f", "write $d/f <none>\n"],
		["HOME=/h; cp '--target-directory=~' f", "write ~/f <none>\n"],
	])(
		"reads the quoted words of %s as the shell hands them over (#5951)",
		(command, expected) => {
			expect(targets(command)).toBe(expected);
		},
	);

	it.each([
		["sed -i 's|a|c|' sub/f.js", "write sub/f.js /start/sub/f.js\n"],
		["sed -i.bak s/a/b/ f", "write f /start/f\n"],
		["sed -ie s/a/b/ f", "write f /start/f\n"],
		["sed --in-place s/a/b/ f g", "write f /start/f\nwrite g /start/g\n"],
		["sed --in-pl s/a/b/ f", "write f /start/f\n"],
		["sed s/a/b/ -i f", "write f /start/f\n"],
		["sed -i -e s/a/b/ -e s/c/d/ f", "write f /start/f\n"],
		["sed -n -i -es/a/b/ f", "write f /start/f\n"],
		["sed -i -f prog.sed f", "write f /start/f\n"],
		["sed -i --expression=s/a/b/ f", "write f /start/f\n"],
		["sed -i --expression s/a/b/ f", "write f /start/f\n"],
		["sed -i --expr=s/a/b/ f", "write f /start/f\n"],
		["sed -i --fil=p.sed f", "write f /start/f\n"],
		["sed -i --posix -s s/a/b/ f", "write f /start/f\n"],
		[
			"sed -i --unknown-opt s/a/b/ f",
			"write s/a/b/ /start/s/a/b\nwrite f /start/f\n",
		],
		["sed -i -l 80 s/a/b/ f", "write f /start/f\n"],
		["sed -i -- s/a/b/ -f", "write -f /start/-f\n"],
		["perl -i -pe 's|a|c|' f", "write f /start/f\n"],
		["perl -pi -e s/a/b/ f", "write f /start/f\n"],
		["perl -pie s.pl f", "write f /start/f\n"],
		["perl -i.bak -n s.pl f", "write f /start/f\n"],
		["perl -i -Ilib -pe 1 f", "write f /start/f\n"],
		["perl -i -I lib -pe 1 f", "write f /start/f\n"],
		["perl -pi -F, -e1 f", "write f /start/f\n"],
		["perl -pi -Mstrict -e1 f", "write f /start/f\n"],
		["perl -i -0pe s/a/b/ -e s/c/d/ f", "write f /start/f\n"],
		["perl -0777pi -e1 f", "write f /start/f\n"],
		["perl -0x1Fpi -e1 f", "write f /start/f\n"],
		["perl -lpi -e1 f", "write f /start/f\n"],
		["perl -d:Trace -pi -e 1 f", "write f /start/f\n"],
		["perl -dt=Trace -i -pe 1 f", "write f /start/f\n"],
		["perl -dpi -e 1 f", "write f /start/f\n"],
		["perl -i -pe 1 f -n", "write f /start/f\nwrite -n /start/-n\n"],
	])(
		"reads %s as writing only its file operands, never its program (#5942)",
		(command, expected) => {
			expect(targets(command)).toBe(expected);
		},
	);

	it.each([
		"perl -CSDpi -e1 f",
		"perl -C7pi -e1 f",
		"perl -Ci -pe 1 f",
		"perl -Dpi -e1 f",
	])(
		"reads %s as no write: -C or -D takes the rest of its bundle, -i included (#5944)",
		(command) => {
			expect(targets(command)).toBe("");
		},
	);

	it.each(["perl -CSD -i -pe 1 f", "perl -C7 -pi -e1 f", "perl -D -i -pe 1 f"])(
		"reads %s as writing f once -i stands outside the -C or -D bundle (#5944)",
		(command) => {
			expect(targets(command)).toBe("write f /start/f\n");
		},
	);

	it.each([
		"perl -pi -e 1 f",
		"perl '-pi' -e 1 f",
		'perl "-pi" -e 1 f',
		"sed -i s/a/b/ f",
		"sed '-i' s/a/b/ f",
	])(
		"reads %s as writing f: a switch word is judged on its text, quoted or not (#5948)",
		(command) => {
			expect(targets(command)).toBe("write f /start/f\n");
		},
	);

	it.each([
		"perl '-CSD -i' -pe 1 f",
		"perl '-D -i' -pe 1 f",
		"perl '-F, -pi' -e1 f",
		"perl '-CSD   -pi' -e1 f",
	])(
		"reads %s as writing f: perl's -C, -D or -F ends at a space (#5948)",
		(command) => {
			expect(targets(command)).toBe("write f /start/f\n");
		},
	);

	it.each(["perl '-D x -i' -pe 1 f", "perl '-D\t-i' -pe 1 f"])(
		"reads %s as no write: -D reads no later -i unless spaces then a dash precede it (#5948)",
		(command) => {
			expect(targets(command)).toBe("");
		},
	);

	it("resolves a target through the cwd and the command's own assignments, and leaves an unknown one empty", () => {
		expect(targets("cd sub && tee x")).toBe("write x /start/sub/x\n");
		expect(targets('D=/d; cp a "$D/"')).toBe("write /d/a /d/a\n");
		expect(targets('cp "$UNSET_FOR_TEST" /d/')).toBe(
			"write /d/$UNSET_FOR_TEST /d/$UNSET_FOR_TEST\n",
		);
		expect(targets("tee $UNSET_FOR_TEST/x")).toBe(
			"write $UNSET_FOR_TEST/x <none>\n",
		);
	});

	it("reads a heredoc's redirect and not its body", () => {
		expect(targets("cat > o <<'EOF'\ntee p\nEOF")).toBe("write o /start/o\n");
	});

	it.each([
		["echo x > o", "redirect"],
		["cp a b > log", "redirect\ncp"],
		["git restore -- f", "git restore"],
		["/usr/bin/git checkout -- f", "git checkout"],
	])(
		"names the route that read each row of %s (#2142)",
		(command, expected) => {
			const routes = answer(
				(rows) =>
					rows.length > 0 ? rows.map((r) => `${r.route}\n`).join("") : "\n",
				command,
			);
			expect(routes).toBe(`${expected}\n`);
		},
	);
});

describe("path resolution", () => {
	const treeOf = (c: Command): string | null | false => {
		const [head, flag, value, sub] = c.words;
		if (head !== "git") return false;
		if (flag === "-C") return sub === "checkout" && c.resolveWord(value ?? "");
		return flag === "checkout" && (c.cwd || null);
	};

	const trees = (command: string, vars: Record<string, string> = ENV) =>
		walkMap(command, treeOf, { cwd: ELSEWHERE, vars }).filter(
			(t) => t !== false,
		);

	const tree = (command: string, vars?: Record<string, string>) => {
		const all = trees(command, vars);
		expect(all).toHaveLength(1);
		return all[0];
	};

	it("resolves a cd target that was quoted but fully literal (mantahostels#183)", () => {
		expect(tree(`cd "${SHARED}" && git checkout x`)).toBe(SHARED);
	});

	it("resolves a single-quoted literal cd target", () => {
		expect(tree(`cd '${SHARED}' && git checkout x`)).toBe(SHARED);
	});

	it("expands an environment variable in a cd target", () => {
		expect(tree('cd "$CLAUDE_PROJECT_DIR" && git checkout x')).toBe(SHARED);
	});

	it("expands the braced spelling as well as the bare name", () => {
		expect(
			tree(`cd "${dollarBrace("CLAUDE_PROJECT_DIR")}" && git checkout x`),
		).toBe(SHARED);
	});

	it("expands a variable in git -C", () => {
		expect(tree('git -C "$CLAUDE_PROJECT_DIR" checkout x')).toBe(SHARED);
	});

	it("expands a variable that is only part of the path", () => {
		expect(
			tree('cd "$WFC_ROOT/shared" && git checkout x', {
				...ENV,
				WFC_ROOT: DIR,
			}),
		).toBe(SHARED);
	});

	it("resolves a linked worktree reached through a variable", () => {
		expect(
			tree('cd "$WFC_WT" && git checkout x', { ...ENV, WFC_WT: WORKTREE }),
		).toBe(WORKTREE);
	});

	it("resolves a variable the command assigned on the same line (mantahostels#208)", () => {
		expect(tree(`WT=${WORKTREE} && git -C "$WT" checkout x`)).toBe(WORKTREE);
	});

	it("resolves through an assignment that names the shared tree", () => {
		expect(tree(`WT=${SHARED} && git -C "$WT" checkout x`)).toBe(SHARED);
	});

	it("resolves the sanctioned recipe end to end (mantahostels#301)", () => {
		expect(
			tree(
				'WT=$WFC_ROOT/fresh && git worktree add --detach "$WT" main && git -C "$WT" checkout -b side2',
				{ ...ENV, WFC_ROOT: DIR },
			),
		).toBe(`${DIR}/fresh`);
	});

	it("resolves an assignment reached through a cd rather than git -C", () => {
		expect(tree(`WT=${SHARED} && cd "$WT" && git checkout x`)).toBe(SHARED);
	});

	it("lets an assignment shadow the environment, as shell does", () => {
		expect(
			tree(`WFC_WT=${SHARED} && git -C "$WFC_WT" checkout x`, {
				...ENV,
				WFC_WT: WORKTREE,
			}),
		).toBe(SHARED);
	});

	it("reads a command's own words before its prefix assignment, as bash expands them (#5087)", () => {
		expect(tree(`WT=${SHARED} git -C "$WT" checkout x`)).toBeNull();
		expect(
			tree(`WT=${SHARED} git -C "$WT" checkout x`, { ...ENV, WT: WORKTREE }),
		).toBe(WORKTREE);
		expect(
			walkMap('D=/d git -C "$D" status', (c) => c.resolveWord("$D")),
		).toEqual([null]);
	});

	it("carries a prefix assignment to no later command (#5087)", () => {
		expect(
			trees(`WT=${SHARED} true; git -C "$WT" checkout x`, {
				...ENV,
				WT: WORKTREE,
			}),
		).toEqual([WORKTREE]);
	});

	it("sees an assignment only from the commands after it", () => {
		expect(tree(`git -C "$WT" checkout x && WT=${SHARED}`)).toBeNull();
	});

	it("refuses an assignment from command substitution (mantahostels#183)", () => {
		expect(tree('WT=$(mktemp -d) && git -C "$WT" checkout x')).toBeNull();
	});

	it("reads the last of two straight-line assignments (#6847)", () => {
		expect(tree(`WT=${WORKTREE}; WT=${SHARED}; git -C "$WT" checkout x`)).toBe(
			SHARED,
		);
	});

	it("harvests nothing at or after a string's first ||", () => {
		expect(
			tree(`[ -d ${WORKTREE} ] || WT=${SHARED}; git -C "$WT" checkout x`),
		).toBeNull();
	});

	it("kills a name reassigned after a ||, rather than keeping the first value", () => {
		expect(
			tree(`WT=${WORKTREE}; false || WT=${SHARED}; git -C "$WT" checkout x`),
		).toBeNull();
	});

	it("harvests an assignment before the first ||, which a || cannot skip (#328)", () => {
		expect(
			tree(`WT=${SHARED} && [ -d "$WT" ] || exit 1; git -C "$WT" checkout x`),
		).toBe(SHARED);
	});

	it("counts the segments a subshell and a case arm add ahead of the || (#319's shape)", () => {
		expect(
			tree(
				`WT=${SHARED} && S=m && (true) && case "$S" in *) [ -n "$S" ] || exit 1;; esac && git -C $WT checkout x`,
			),
		).toBe(SHARED);
	});

	it("ignores a || inside a quoted span when counting", () => {
		expect(
			tree(`WT=${SHARED}; echo "a || b"; X=1 || true; git -C "$WT" checkout x`),
		).toBe(SHARED);
	});

	it("does not fall back to the environment for a name it refused", () => {
		expect(
			tree('WFC_WT=$(mktemp -d) && git -C "$WFC_WT" checkout x', {
				...ENV,
				WFC_WT: WORKTREE,
			}),
		).toBeNull();
	});

	it("does not expand a variable inside single quotes", () => {
		expect(tree(`cd '$CLAUDE_PROJECT_DIR' && git checkout x`)).toBeNull();
	});

	it("refuses command substitution rather than resolving it", () => {
		expect(tree('cd "$(mktemp -d)" && git checkout x')).toBeNull();
	});

	it("resolves a brace-operator form through the set environment variable (#7042)", () => {
		const command = `cd "${dollarBrace("CLAUDE_PROJECT_DIR:-/tmp")}" && git checkout x`;
		expect(tree(command)).toBe(SHARED);
	});

	it("resolves a quoted variable whose value carries whitespace to the one word bash hands over (#6827)", () => {
		expect(
			tree('cd "$WFC_ODD" && git checkout x', {
				...ENV,
				WFC_ODD: `${DIR} spaced`,
			}),
		).toBe(`${DIR} spaced`);
	});

	it("refuses a variable whose value carries a shell metacharacter", () => {
		expect(
			tree('cd "$WFC_ODD" && git checkout x', {
				...ENV,
				WFC_ODD: `${DIR}/$(id)`,
			}),
		).toBeNull();
	});

	it("refuses a variable that is set but empty", () => {
		expect(
			tree('cd "$WFC_EMPTY" && git checkout x', { ...ENV, WFC_EMPTY: "" }),
		).toBeNull();
	});

	it("reads an empty cd path as the cwd, which is where the shell leaves it (#301)", () => {
		expect(tree('cd "" && git checkout x')).toBe(ELSEWHERE);
		expect(tree(`cd "${SHARED}" && cd "" && git checkout x`)).toBe(SHARED);
	});

	it("reads a quote nested in the other kind as literal, as shell does (#490)", () => {
		expect(tree(`cd "'${SHARED}'" && git checkout x`)).toBe(
			`${ELSEWHERE}/'${SHARED}'`,
		);
	});

	it("leaves an unterminated quote alone", () => {
		expect(shown(`git commit -m "unterminated`)).toContain('["unterminated]');
	});
});

describe("redirections cut out of the words (#1488)", () => {
	const redirects = (command: string) =>
		walkMap(command, (c) =>
			c.redirects().map((r) => `${r.fd}${r.kind}:${r.target}`),
		);

	it("cuts two operators glued in one word (#1488)", () => {
		expect(redirects("cat <in>out")).toEqual([["0read:in", "1truncate:out"]]);
		expect(redirects("echo x >a&>b")).toEqual([["1truncate:a", "&truncate:b"]]);
	});

	it("keeps a word glued ahead of a `&>` whole (#1488)", () => {
		expect(walkMap("echo ab&>f", (c) => c.words)).toEqual([["echo", "ab"]]);
	});

	it("cuts a redirection written ahead of a `[[` (#1488)", () => {
		expect(redirects("echo x >f [[ y ]]")).toEqual([["1truncate:f"]]);
	});

	it("reads a `>` in a bracket inside arithmetic as a comparison (#1488)", () => {
		expect(redirects("(( (a > b) ))")).toEqual([[]]);
	});
});

describe("Command.writeTargets reads redirects, copies and deletes", () => {
	const targets = (command: string) =>
		walkMap(command, (c) =>
			c.writeTargets().map((t) => `${t.mode}:${t.target}`),
		);

	it("leaves the statement's redirects out under `redirects: false` (#7678)", () => {
		expect(
			walkMap("cp a b > log", (c) =>
				c
					.writeTargets(undefined, undefined, { redirects: false })
					.map((t) => `${t.mode}:${t.target}`),
			),
		).toEqual([["write:b"]]);
		expect(targets("cp a b > log")).toEqual([["write:log", "write:b"]]);
	});

	it("reads `<&` onto a name as no write (#1827)", () => {
		expect(targets("cat <&f")).toEqual([[]]);
	});

	it("reads `git rm`'s paths as deletes (#1827)", () => {
		expect(targets("git rm x")).toEqual([["delete:x"]]);
	});

	it("reads no in-place switch after `--` (#1827)", () => {
		expect(targets("sed s/a/b/ -- -i")).toEqual([[]]);
	});

	it("reads no destination from a cp with none, or an empty one (#1827)", () => {
		expect(targets("cp")).toEqual([[]]);
		expect(targets('cp a ""')).toEqual([[]]);
	});

	it("names a copy into a directory by its source's basename, masked where unread (#1827)", () => {
		expect(targets(`cp "$F" ${WORKTREE}/`)).toEqual([
			[`write:${WORKTREE}/${QUOTED}0\x01`],
		]);
		expect(targets(`cp -t ${WORKTREE} 'a b'`)).toEqual([
			[`write:${WORKTREE}/a b`],
		]);
	});
});

describe("redirect-opener predicates (#7292)", () => {
	it.each([
		[">x", true, true, false],
		["2>&1", true, false, false],
		["{fd}>", true, false, true],
		["&>>", true, true, true],
		[">|", true, true, true],
		["<<<", true, true, true],
		["&<x", false, false, false],
		["{1a}>", false, false, false],
		[">>&", true, true, false],
		["a>x", false, false, false],
	])("%s opens %s, stuck %s, bare %s", (word, opens, stuck, bare) => {
		expect([
			isRedirectOpener(word),
			isStuckRedirectOpener(word),
			isBareRedirect(word),
		]).toEqual([opens, stuck, bare]);
	});

	it.each([
		["a&>f", "a"],
		["a\\&>f", "a\\&"],
		["a\\\\&>f", "a\\\\"],
		["2&>f", "2"],
		["a\\>f", "a\\>f"],
	])(
		"%s keeps %s before its redirect, as bash reads its escapes (#7547)",
		(word, before) => {
			expect(wordBeforeRedirect(word)).toBe(before);
		},
	);
});
