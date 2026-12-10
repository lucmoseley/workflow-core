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
		"bash $flags -c 'git commit'",
		"env SHELLOPTS=$v bash -c 'git commit'",
		"bash -k -c 'git commit'",
		"set -{e,k}; git commit",
		"set -o key{word,}; git commit",
		"set $'-\\x6b'; git commit",
		"set -o key*; git commit",
		"bash -e $f -c 'git commit'",
		"env $v bash -c 'git commit'",
		"s=set; $s -o key$x; git commit",
		`a="set -o key"; ${braced("a")}word; git commit`,
		"if x; then $s -k; fi; git commit",
	])("reads keyword mode as maybe on for every command of %s", (command) => {
		expect(keywords(command).every(Boolean)).toBe(true);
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
