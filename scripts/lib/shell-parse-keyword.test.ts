// @vitest-environment node

import { describe, expect, it } from "vitest";
import { braced } from "./shell-expansion-testkit.ts";
import { walkMap } from "./shell-parse-testkit.ts";

const runWords = (command: string) =>
	walkMap(command, (c) => c.runs().map((r) => r.words)).at(-1);

const keywords = (command: string, vars: Record<string, string> = {}) =>
	walkMap(command, (c) => c.keyword, { vars });

describe("bash's keyword option, which makes every NAME=value word an assignment (#7357)", () => {
	it.each([
		"set -k; git commit",
		"set -ek; git commit",
		"set -o keyword; git commit",
		"shopt -so keyword; git commit",
		"s''et '-k'; git commit",
		"o=-k; set $o; git commit",
		"set -$o; git commit",
		"set -e $o; git commit",
		"eval 'set -k'; git commit",
		"env SHELLOPTS=$v bash -c 'git commit'",
		"set -{e,k}; git commit",
		"set -o key{word,}; git commit",
		"set $'-\\x6b'; git commit",
		"set -o key*; git commit",
		"s=set; $s -o key$x; git commit",
		`a="set -o key"; ${braced("a")}word; git commit`,
		"if x; then $s -k; fi; git commit",
	])("reads keyword mode as maybe on by the last command of %s", (command) => {
		expect(keywords(command).at(-1)).toBe(true);
	});

	it("reads keyword mode as off before the command that may turn it on", () => {
		expect(keywords("git status; $s -o key$x; git commit")).toEqual([
			false,
			false,
			true,
		]);
	});

	it.each([
		"curl -k https://example.com; git commit",
		"git commit -m 'fix keyword'",
		"trap 'rm -f x' EXIT; git commit",
		"$EDITOR f; git commit",
		"set -- $args; git commit",
	])(
		"over-reads keyword mode as maybe on, failing closed, for %s",
		(command) => {
			expect(keywords(command).at(-1)).toBe(true);
		},
	);

	it.each([
		["bash -k -c 'git commit'", true],
		["bash -o keyword -c 'git commit'", true],
		["x=word; bash -o key$x -c 'git commit'", true],
		["env $v bash -c 'git commit'", true],
		["env -u X $v bash -c 'git commit'", true],
		["env A=$x bash -c 'git commit'", false],
		["bash -e -c 'git commit'", false],
		["bash -o pipefail -c 'git commit'", false],
	])("reads keyword mode for the -c script of %s as %s", (command, on) => {
		expect(
			walkMap(command, (c) => c.runs().at(-1)?.launched?.innermost.keyword).at(
				-1,
			),
		).toBe(on);
	});

	it("leaves the outer shell's keyword mode off after a child shell launched with keyword mode", () => {
		expect(keywords("x=word; bash -o key$x -c 'true'; git commit")).toEqual([
			false,
			false,
		]);
	});

	it("reads keyword mode on from an inherited SHELLOPTS holding it", () => {
		expect(
			keywords("git commit", { SHELLOPTS: "braceexpand:keyword:hashall" }),
		).toEqual([true]);
	});

	it.each([
		"git commit -m x",
		"set -e; git commit",
		"set -o pipefail; git commit",
		"git commit --keep",
		"$u FOO=1 git commit",
		"bash <<'END'\n$u FOO=1 git commit\nEND",
		"bash -c '$e FOO=1 git commit'",
	])("reads keyword mode as off for %s", (command) => {
		expect(keywords(command).some(Boolean)).toBe(false);
	});

	it("queues the run past a vanished head before an assignment word", () => {
		expect(runWords("set -k; e=; $e FOO=1 git commit")).toEqual([
			["$e", "FOO=1", "git", "commit"],
			["FOO=1", "git", "commit"],
		]);
	});

	it("queues no run past a vanished head before an assignment word with keyword mode off (#7349)", () => {
		expect(runWords("e=; $e FOO=1 git commit")).toEqual([
			["$e", "FOO=1", "git", "commit"],
		]);
	});
});
