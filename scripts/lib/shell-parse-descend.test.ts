// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import { noop } from "./noop.js";
import type { Command } from "./shell-parse.js";
import { asWritten, parseCommand, walkCommands } from "./shell-parse.js";
import { buildPorts, walkMap } from "./shell-parse-testkit.ts";
import { literal } from "./shell-words.js";

const head = (c: Command) => literal(c.words[0] ?? "", c.spans).text;
const descend = { descend: {} };
const settled = (c: Command, at: number) =>
	c.settleWord(c.words[at] ?? "") ?? null;

describe("the walk descends into the scripts a command runs (#7344)", () => {
	it.each([
		["bash -c 'gh x'"],
		["eval 'gh x'"],
		["S='gh x'; bash -c \"$S\""],
		["flock /l -c 'gh x'"],
		["bash -c \"bash -c 'gh x'\""],
		["bash <<IN\ngh x\nIN"],
		["bash -c 'eval \"gh x\"'"],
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

	it("enters a -c script in the directory its launch runs from", () => {
		const cwds = walkMap("cd /a && bash -c 'cd b; gh x'", (c) => c, {
			...buildPorts({ isDir: () => true }),
			...descend,
		})
			.filter((c) => head(c) === "gh")
			.map((c) => c.cwd);
		expect(cwds).toEqual(["/a/b"]);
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
