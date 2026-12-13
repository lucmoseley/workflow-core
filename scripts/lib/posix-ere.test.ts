// @vitest-environment node

import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { compileEre } from "./posix-ere.js";

const CASES: [string, string][] = [
	["a{", "a{"],
	["a{1", "a{1"],
	["a{,2}", "a"],
	["{1}a", "a"],
	["*a", "*a"],
	["a**", "aa"],
	["a+?", "a"],
	["()", "x"],
	["a||b", "b"],
	["[]a]", "]"],
	["[^]a]", "b"],
	["[a\\]", "\\"],
	["[[:alpha:]]", "x"],
	["[[:foo:]]", "x"],
	["[[:upper:]]+", "ab"],
	["\\<ab", "x ab"],
	["ab\\>", "ab x"],
	["\\bab", "ab"],
	["\\d", "d"],
	["\\d", "1"],
	["\\w", "_"],
	["\\.", "a"],
	["a{2}", "aa"],
	["a{}", "a"],
	["a{2,1}", "aa"],
	["(", "("],
	[")", ")"],
	["a)", "a)"],
	["[", "["],
	["^*", "*"],
	["x|*", "*"],
	["$a", "a"],
	["a^", "a"],
	["[a-]", "-"],
	["[z-a]", "z"],
	["\\(", "("],
	["a\\", "a"],
	["[[.-.]]", "-"],
	["[[=a=]]", "a"],
	["?a", "a"],
	["a{1}{2}", "aa"],
	["\\n", "n"],
	["\\D", "d"],
	["\\q", "Q"],
	["(a)\\1", "aa"],
	["\\1", "1"],
	[".", "\n"],
	["[n]ode", "/bin/bash -c pkill -f '[n]ode'"],
	["node -c", "/bin/bash -c pkill -f 'node -c'"],
	["^bash$", "bash"],
	["BA", "bash"],
	["^[[:alpha:]]$", "é"],
	["^[[:alpha:]]$", "٣"],
	["^[[:digit:]]$", "٣"],
	["^[[:alnum:]]$", "ß"],
	["^[^[:alnum:]]$", "é"],
	["^[[:upper:]]$", "É"],
	["^[[:upper:]]$", "é"],
	["^[[:lower:]]$", "ª"],
	["^[[:space:]]$", "\u00a0"],
	["^[[:space:]]$", "\u2003"],
	["^[[:blank:]]$", "\u2003"],
	["^[[:punct:]]$", "—"],
	["^[[:punct:]]$", "é"],
	["^[[:print:]]$", "中"],
	["^[[:graph:]]$", "\u00a0"],
	["^[[:cntrl:]]$", "\u0085"],
	["^[[:xdigit:]]$", "é"],
	["^\\w$", "é"],
	["^\\W$", "é"],
	["a\\bé", "aé"],
	["a\\Bé", "aé"],
	["\\<é", "é"],
	["é\\>", "éa"],
	["^\\s$", "\u2003"],
	["^\\S$", "\u00a0"],
];

function readBashAnswers(icase: boolean): string[] {
	const input = CASES.map(([p, s]) => `${JSON.stringify([p, s])}`).join("\n");
	const r = spawnSync(
		"bash",
		[
			"-c",
			`${icase ? "shopt -s nocasematch;" : ""}
while IFS= read -r line; do
  # jq ends each value with a newline; the x keeps $(…) from eating its own.
  p="$(jq -r '.[0]' <<<"$line"; echo x)"; p="\${p%$'\\nx'}"
  s="$(jq -r '.[1]' <<<"$line"; echo x)"; s="\${s%$'\\nx'}"
  [[ "$s" =~ $p ]]; echo $?
done`,
		],
		{
			input: `${input}\n`,
			encoding: "utf8",
			env: { ...process.env, LC_ALL: "C.UTF-8" },
		},
	);
	return r.stdout.trim().split("\n");
}

const answer = (p: string, s: string, icase: boolean) => {
	const re = compileEre(p, { icase });
	if (re === null) return "2";
	return re.test(s) ? "0" : "1";
};

describe("compileEre agrees with bash's =~", () => {
	it.each([false, true])("on every case, nocasematch %s", (icase) => {
		const bash = readBashAnswers(icase);
		expect(bash).toHaveLength(CASES.length);
		const ours = CASES.map(([p, s]) => answer(p, s, icase));
		expect(
			CASES.map(([p, s], i) => `${p} on ${JSON.stringify(s)}: ${ours[i]}`),
		).toEqual(
			CASES.map(([p, s], i) => `${p} on ${JSON.stringify(s)}: ${bash[i]}`),
		);
	});
});
