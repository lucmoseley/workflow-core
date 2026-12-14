// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { noop } from "./noop.js";
import { dollarBrace } from "./sh-quote.mts";
import type { Command } from "./shell-parse.js";
import { asWritten, parseCommand, walkCommands } from "./shell-parse.js";
import type { WalkOver } from "./shell-parse-testkit.ts";
import { buildPorts, replayPorts, walkMap } from "./shell-parse-testkit.ts";
import { literal } from "./shell-words.js";

const head = (c: Command) => literal(c.words[0] ?? "", c.spans).text;
const descend = { descend: {} };
// guess: 2^11 calls pass REPLAY_STEPS' 2000 steps, #7756
const PAST_REPLAY_BUDGET = 11;
const settled = (c: Command, at: number) =>
	c.settleWord(c.words[at] ?? "") ?? null;
const nestedGh = (command: string) =>
	walkMap(command, (c) => c, descend)
		.filter((c) => c.nest !== null && head(c) === "gh")
		.map((c) => [settled(c, 0), settled(c, 1)].join(" "))
		.filter((gh, at, all) => all.indexOf(gh) === at);

describe("the walk descends into the scripts a command runs (#7344)", () => {
	it.each([
		["bash -c 'gh x'"],
		["eval 'gh x'"],
		["S='gh x'; bash -c \"$S\""],
		["flock /l -c 'gh x'"],
		["bash -c \"bash -c 'gh x'\""],
		["bash <<IN\ngh x\nIN"],
		["bash -c 'eval \"gh x\"'"],
		["echo 'gh x' | bash"],
		["echo -n gh x | /bin/sh"],
		["cat <<<'gh x' | bash"],
		["eval gh x"],
		["eval -- gh x"],
		["builtin eval 'gh x'"],
		["git status && eval 'gh x'"],
		["eval \"eval 'gh x'\""],
		["e=eval; $e 'gh x'"],
		["watch 'gh x'"],
	])(
		"hands the visitor %j's inner gh, tagged with its outermost command",
		(command) => {
			const inner = walkMap(command, (c) => c, descend).filter(
				(c) => head(c) === "gh",
			);
			expect(inner.length).toBeGreaterThan(0);
			for (const c of inner) {
				expect(c.nest).not.toBeNull();
				expect(c.nest?.outer.nest).toBeNull();
				expect(command).toContain(
					literal(c.nest?.outer.words[0] ?? "", c.spans).text,
				);
			}
		},
	);

	it.each([
		['echo "$X" | bash'],
		["echo -e 'gh\\x20x' | bash"],
		["echo 'gh x' >f | bash"],
		["echo() { :; }; echo 'gh x' | bash"],
		["cat() { :; }; cat <<<'gh x' | bash"],
	])(
		"reports %j's piped script, whose text echo leaves unknown, as unread, where echo 'gh x' | bash is read (#7756)",
		(command) => {
			const onUnread = vi.fn();
			const heads = walkMap(command, head, { descend: { onUnread } });
			expect(onUnread).toHaveBeenCalledOnce();
			expect(heads).not.toContain("gh");
		},
	);

	it("replays a loop inside a descended script on an everyPass walk (#7756)", () => {
		const settles = (everyPass: boolean) =>
			walkMap(
				"eval 'x=A; for i in 1 2; do export $x=1; x=B; done'",
				(c) => c.words.map((w) => c.settleWord(w)),
				{ ...replayPorts(everyPass), ...descend },
			).flat();
		expect(settles(true)).toContain("B=1");
		expect(settles(false)).not.toContain("B=1");
	});

	it.each([
		[PAST_REPLAY_BUDGET, 1],
		[3, 0],
	])(
		"reports a replay budget spent inside a descended script, %i doublings deep, %i time(s) (#7756)",
		(depth, spent) => {
			const defs = Array.from(
				{ length: depth },
				(_, n) => `f${n + 1}() { f${n}; f${n}; }`,
			);
			const onSpent = vi.fn();
			walkMap(`bash -c 'f0() { :; }; ${defs.join("; ")}; f${depth}'`, head, {
				everyPass: { onSpent },
				...descend,
			});
			expect(onSpent).toHaveBeenCalledTimes(spent);
		},
	);

	it("hands an echo-fed shell echo's text, not the enclosing stdin (#7756)", () => {
		expect(nestedGh("bash -c \"echo | bash\" <<<'gh x'")).toEqual([]);
	});

	it.each([
		['X=gh; eval "$X x"', "#6828"],
		["X=gh eval '$X x'", "#6828"],
		[`x="gh x"; eval '$x'`, "#6828"],
		[`x="gh x"; eval 'eval "$x"'`, "#6828"],
		[`x="gh x" eval '$x'`, "#6828"],
		[`x="gh y"; x=gh z=$x eval '$z x'`, "#6828"],
		[`x="gh y"; eval 'x="gh x"; $x'`, "#6828"],
		[`x=1; eval 'x="gh x"; $x'`, "#6828"],
		[`a=(gh x); eval '"${dollarBrace("a[@]")}"'`, "#6828"],
		[`a=(1); eval 'a=(gh x); "${dollarBrace("a[@]")}"'`, "#6828"],
		[`x=$(date); eval 'x="gh x"; $x'`, "#6828"],
		[`x="gh y"; eval "x=\\"gh x\\"; \\$x"`, "#6828"],
		[`x="gh y"; eval 'eval "x=\\"gh x\\"; \\$x"'`, "#6828"],
		[`x='$y'; y="gh x"; eval $x`, "#6852"],
		[`x='a;gh x'; eval $x`, "#6852"],
		[`x='$(gh x)'; eval echo $x`, "#6852"],
		[`x='y=gh; $y x'; eval "$x"`, "#6852"],
		[`x='y=gh; $y x'; eval $x`, "#6852"],
		[`x='a;gh x'; bash -c "$x"`, "#6852"],
		[`x='a;gh x'; bash -c "echo $x"`, "#6852"],
		[`bash -c "x=gh; \\$x x"`, "#6840"],
		[`bash -c 'bash -c "x=\\"gh x\\"; \\$x"'`, "#6840"],
		["bash <<'OUT'\nx='gh x'; $x\nOUT", "#6840"],
		[`flock /l -c 'x="gh x"; $x'`, "#6840"],
		["S=gh bash -c '$S x'", "#7038"],
		[`export S=gh; bash -c '$S x '"$1"`, "#7038"],
		["export e=gh; bash <<<'$e x'", "#7038"],
		["e=gh bash -c '$e x'", "#7038"],
		["env e=gh bash -c '$e x'", "#7038"],
		["env -i e=gh bash -c '$e x'", "#7038"],
		["export e=gh; echo e; bash -c '$e x'", "#7038"],
		["export e=gh; bash -c '$e x e'", "#7038"],
		["export e=gh; eval true; bash -c '$e x'", "#7038"],
		["export e=gh; bash -c '$e x'; source /dev/null", "#7038"],
		["export e=gh; bash -c '$e x; . /dev/null'", "#7038"],
		["x=gh; e=$x bash -c '$e x'", "#7038"],
		["A=gh B=$A bash -c '$B x'", "#7038"],
		[`export S="gh x"; bash -c 'e=eval; $e "$S"'`, "#7038"],
		[`export S="gh x"; echo S; bash -c 'e=eval; $e "$S"'`, "#7038"],
		["export R=x; bash -c 'bash -c \"gh \\$R\"'", "#7345"],
		["export R=x; bash -c 'eval \"gh \\$R\"'", "#7345"],
	])(
		"hands the visitor %j's inner gh, read from the scope its launch gives (%s)",
		(command) => {
			expect(nestedGh(command)).toEqual(["gh x"]);
		},
	);

	it.each([
		["export e=gh; env -i bash -c '$e x'"],
		["export e=gh; env -u e bash -c '$e x'"],
		["e=gh env -i bash -c '$e x'"],
		["export e=gh; exec -c bash -c '$e x'"],
		["env A=gh B=$A bash -c '$B x'"],
		["A=gh env B=$A bash -c '$B x'"],
		["export _=gh; bash -c '$_ x'"],
	])(
		"leaves %j's script head unsettled, its launch not passing the variable (#7038)",
		(command) => {
			expect(nestedGh(command)).toEqual([]);
		},
	);

	it("leaves a nested script unwalked where the port is off", () => {
		expect(walkMap("eval 'gh x'", head)).toEqual(["eval"]);
	});

	it("tags a top-level command with no nest", () => {
		expect(walkMap("gh x", (c) => c.nest, descend)).toEqual([null]);
	});

	it.each([
		["export R=a; bash -c 'echo \"$R\"'", "a"],
		["R=a; bash -c 'echo \"$R\"'", null],
		["R=a; eval 'echo \"$R\"'", "a"],
		["export R=a; bash -c 'bash -c \"echo \\$R\"'", "a"],
	])("enters %j with the scope its launch gives", (command, value) => {
		const echoes = walkMap(command, (c) => c, descend).filter(
			(c) => head(c) === "echo" && c.nest !== null,
		);
		expect(echoes.map((c) => settled(c, 1))).toEqual([value]);
	});

	it("carries the launch's env clears and a statement's unexport into the inner command's env", () => {
		const [gh] = walkMap(
			"env -u A bash -c 'unset GH_REPO; gh x'",
			(c) => c,
			descend,
		).filter((c) => head(c) === "gh");
		expect(gh?.nest?.env.envClears.map((c) => c.only)).toEqual([
			"A",
			"GH_REPO",
		]);
	});

	it.each([
		["mapfile -C 'gh x;:' a"],
		["readarray -tc1 -C'gh x;:' a"],
		["mapfile -C 'cd /;:' -C 'gh x;:' a"],
	])("walks %j's -C callback as same-shell code (#7555)", (command) => {
		const inner = walkMap(command, (c) => c, descend).filter(
			(c) => c.nest !== null,
		);
		expect(inner.map(head)).toContain("gh");
	});

	it.each([["mapfile -t -- -C 'gh x' a"], ["mapfile -d -C 'gh x' a"]])(
		"leaves %j's -C, an operand or another option's argument, unwalked (#7555)",
		(command) => {
			expect(walkMap(command, (c) => c.nest, descend)).toEqual([null]);
		},
	);

	it("reports a mapfile callback it cannot read as unread (#7555)", () => {
		const onUnread = vi.fn();
		walkMap('mapfile -C "$X" a', head, { descend: { onUnread } });
		expect(onUnread).toHaveBeenCalledOnce();
	});

	it.each([
		["trap 'gh x' EXIT"],
		["trap -- 'gh x' INT TERM"],
		["command trap 'gh x' DEBUG"],
		["trap $n 'gh x' EXIT"],
	])("walks %j's action as same-shell code (#7548)", (command) => {
		const inner = walkMap(command, (c) => c, descend).filter(
			(c) => c.nest !== null,
		);
		expect(inner.map(head)).toContain("gh");
	});

	it.each([
		["trap -p 'gh x' EXIT"],
		["trap -lp"],
		["trap 'gh x'"],
		["trap 15 'gh x'"],
		["trap - EXIT"],
		["trap '' EXIT"],
	])("leaves %j, which sets no action, unwalked (#7548)", (command) => {
		expect(walkMap(command, (c) => c.nest, descend)).toEqual([null]);
	});

	it.each([['trap "$X" EXIT'], ["trap 'gh x' EXIT"]])(
		"reports %j's action as unread, its run-time state unknown (#7548)",
		(command) => {
			const onUnread = vi.fn();
			walkMap(command, head, { descend: { onUnread } });
			expect(onUnread).toHaveBeenCalledOnce();
		},
	);

	it("reports an unread script once, not again from inside it", () => {
		const onUnread = vi.fn();
		walkMap('eval "$X"', head, { descend: { onUnread } });
		expect(onUnread).toHaveBeenCalledOnce();
	});

	it.each([
		["bash -c 'cd b; gh x'", "/a/b", "#7344"],
		["flock /l -c 'cd b; gh x'", "/a/b", "#5067"],
		["flock /l -c 'cd /c; cd /d; gh x'", "/d", "#5067"],
		['eval "cd b; gh x $y"', "/a/b", "#6998"],
		["eval 'cd b; gh x $y'", "/a/b", "#6998"],
		['eval "d=b; cd \\$d; gh x $y"', "/a/b", "#6998"],
		['eval "cd $y; cd /c; gh x"', "/c", "#6998"],
		['eval cd b ";" gh x $y', "/a/b", "#6998"],
		['D="b; gh"; eval "cd $D x $y"', "/a/b", "#6998"],
	])("enters %j's script in the directory it moves to (%s)", (command, cwd) => {
		const cwds = walkMap(`cd /a; ${command}`, (c) => c, {
			...buildPorts({ isDir: () => true }),
			...descend,
		})
			.filter((c) => head(c) === "gh")
			.map((c) => c.cwd);
		expect(cwds).toEqual([cwd]);
	});

	it.each([
		[`echo "a\neval 'ls'`, "eval 'ls'"],
		['echo "a\neval "$X"', "eval"],
		[`echo "a\nbash -c 'ls'`, "bash -c 'ls'"],
	])(
		"refuses %j's guessed command that opens a script, judged or not",
		(command, outer) => {
			const refused = walkCommands(parseCommand(command, {}), noop, {
				...buildPorts({ judged: () => false }),
				...descend,
			});
			expect(refused && asWritten(refused.segment, refused.spans).trim()).toBe(
				outer,
			);
		},
	);
});

describe("the walk hands each nested command the script it runs in (#7754)", () => {
	const ghs = (command: string, over = descend) =>
		walkMap(command, (c) => c, over).filter((c) => head(c) === "gh");

	it("names the command that opened the script, not only the outermost", () => {
		const by = ghs(`bash -c 'eval "gh x"'`)
			.map((gh) => gh.nest?.script.by)
			.find((c) => c !== undefined && head(c) === "eval");
		expect(by).toBeDefined();
		const opener = by?.nest?.script.by;
		expect(opener && head(opener)).toBe("bash");
		expect(by?.nest?.script.by.nest).toBeNull();
	});

	it("shares one parse among one script's commands, and gives each script its own", () => {
		const [a, b, c] = ghs("bash -c 'gh a; gh b'; bash -c 'gh c'");
		expect(a?.nest?.script.parsed).toBe(b?.nest?.script.parsed);
		expect(c?.nest?.script.parsed).not.toBe(a?.nest?.script.parsed);
	});

	it.each([
		["flock /l -c 'gh x'", [3]],
		["bash -c 'gh x'", [2]],
		["eval 'gh x'", null],
		["S='gh x'; bash -c \"$S\"", [2]],
		['bash -c "$U"; U=\'gh x\'; eval "$U"', null],
		["bash <<<'gh x'", null],
	])(
		"gives %j's script the opener's words it is, or none",
		(command, words) => {
			expect(ghs(command)[0]?.nest?.script.words).toEqual(words);
		},
	);
});

describe("the full descent opens a script behind an unknown command word (#7833)", () => {
	it.each([[`"$X" bash -c 'gh x'`], [`"$(pick)" "$(pick)" eval 'gh x'`]])(
		"hands the visitor %j's inner gh",
		(command) => {
			expect(nestedGh(command)).toEqual(["gh x"]);
		},
	);

	it.each([
		[`"$X" bash -c 'gh x'`, [3]],
		[`"$X" "$Y" bash -c 'gh x'`, [4]],
	])("gives %j's script the opener's words it is", (command, words) => {
		const [gh] = walkMap(command, (c) => c, descend).filter(
			(c) => head(c) === "gh",
		);
		expect(gh?.nest?.script.words).toEqual(words);
	});

	it.each([
		[`"$W" bash -c 'gh z'`, ""],
		[`cd /q && "$W" bash -c 'gh z'`, ""],
		[`"$W" bash -c 'cd /c; gh z'`, "/c"],
	])(
		"opens %j's script from an unknown directory (R7738-1903)",
		(command, cwd) => {
			const [gh] = walkMap(command, (c) => c, {
				...descend,
				cwd: "/start",
			}).filter((c) => head(c) === "gh");
			expect(gh?.cwd ?? "").toBe(cwd);
		},
	);
});

describe("a literalOnly descent (#7754)", () => {
	const literalOnly = { descend: { literalOnly: true } };
	const nested = (command: string, over: WalkOver) =>
		walkMap(command, (c) => c, over)
			.filter((c) => c.nest !== null)
			.map((c) => asWritten(c.segment, c.spans).trim());

	it("walks only a script that is its opener's own words", () => {
		expect(
			nested("eval 'gh a'; bash -c 'gh b'; bash <<<'gh c'", literalOnly),
		).toEqual(["gh b"]);
	});

	it("reads a script word as written, its expansions in place", () => {
		expect(nested('bash -c "gh $(date)"', literalOnly)).toEqual([
			"date",
			"gh $(date)",
		]);
	});

	it("walks a script behind an unknown command word, which may be a wrapper (#7833)", () => {
		expect(nested(`"$X" bash -c 'gh x'`, literalOnly)).toEqual(["gh x"]);
		expect(nested(`"$X" bash -c 'gh x'`, descend)).toEqual(["gh x"]);
	});
});

describe("walkInPlace walks text where its command stands (#7754)", () => {
	it("in that command's scope and cwd", () => {
		const [at] = walkMap("Y=v; true", (c) => c).filter(
			(c) => head(c) === "true",
		);
		const inner: Command[] = [];
		at?.walkInPlace(
			parseCommand("gh $Y", {}),
			(c) => inner.push(c),
			buildPorts(),
		);
		const [gh] = inner;
		expect(gh && settled(gh, 1)).toBe("v");
		expect(gh?.cwd).toBe(at?.cwd);
	});
});

describe("the wrappers and shells the walk reads past (#7754)", () => {
	it.each([
		"ksh -c 'gh x'",
		"systemd-run --user --scope bash -c 'gh x'",
		"systemd-run -p CPUQuota=100% -- bash -c 'gh x'",
	])("descends into %j", (command) => {
		expect(nestedGh(command)).toEqual(["gh x"]);
	});

	it.each([
		["systemd-run gh x", "/", true],
		["systemd-run --user gh x", "/home/u", true],
		["systemd-run -d gh x", "/start", true],
		["systemd-run --working-directory=/w gh x", "/w", true],
		["systemd-run --user --scope gh x", "/start", false],
	])("starts %j at %s, its env maybe cleared: %s", (command, cwd, clears) => {
		const [run] = walkMap(command, (c) => c.runs()[0], {
			vars: { HOME: "/home/u" },
		});
		expect(run?.dirs()).toEqual([cwd]);
		expect(run?.envClears.length).toBe(clears ? 1 : 0);
	});
});
