// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	BANG_REFUSED,
	FED_REFUSED,
	GUARD,
	round,
	stop,
	stopRun,
} from "./lib/founder-act-testkit.ts";
import { readStopGuardBlockWithin } from "./lib/stop-guard-testkit.ts";

const HAND_OVER_LINE = /node \S+write-secret\.js AI_GATEWAY_API_KEY$/m;

describe("a write-secret line after `!` (#2554)", () => {
	const bangRoute =
		"`! cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN`";

	it.each([
		["an option", round(`Run ${bangRoute}, then type the token.`)],
		["prose", `Run ${bangRoute}, then type the token.`],
		[
			"a fenced block",
			"Type the token at its prompt:\n\n```\n! node scripts/write-secret.js HF_TOKEN\n```",
		],
		[
			"a fenced block whose `!` opens an earlier line",
			"Type the token at its prompt:\n\n```bash\n! cd /srv/host &&\n  node scripts/write-secret.js HF_TOKEN\n```",
		],
		[
			"a fenced block whose `!` opens a later line",
			"Type the token at its prompt:\n\n```\n# in the prompt box\n! node scripts/write-secret.js HF_TOKEN\n```",
		],
		[
			"a ~~~ fenced block",
			"Type the token at its prompt:\n\n~~~\n! node scripts/write-secret.js HF_TOKEN\n~~~",
		],
		[
			"a list item's fence",
			"- ```\n  ! node scripts/write-secret.js HF_TOKEN\n  ```",
		],
	])("is refused in %s, printing the line that works", (_l, message) => {
		const text = stop(message);
		expect(text).toContain(BANG_REFUSED);
		expect(text).toMatch(HAND_OVER_LINE);
	});

	it.each([
		[
			"the same line is also given for a terminal",
			`Not ${bangRoute}: run \`cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN\` in a normal terminal.`,
		],
		[
			"the line has no `!`",
			"In a normal terminal:\n\n~~~\ncd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN\n~~~",
		],
		["the `!` span only names the script", "`! git add write-secret.js`"],
	])("passes where %s", (_l, message) => {
		expect(stop(message)).toBe("");
	});

	// #3383
	it("reads long runs around a route after `!`, promptly", () => {
		const message =
			`Run ${bangRoute}${" ".repeat(100_000)}.\n` +
			`cat ${"-cat ".repeat(20_000)}\n${"<".repeat(100_000)} x`;
		const block = readStopGuardBlockWithin(GUARD, { ...stopRun, message });
		expect(block?.reason).toContain(BANG_REFUSED);
	});
});

describe("a write-secret line fed its value (#2645)", () => {
	it.each([
		"Run `echo $KEY | node scripts/write-secret.js X`.",
		"Run `node scripts/write-secret.js X < k.txt`.",
		"Run `node scripts/write-secret.js X <<< $KEY`.",
		"Run `< k.txt node scripts/write-secret.js X`.",
		"Run `node scripts/write-secret.js X 2>&1 < k.txt`.",
		"If it hangs, run `echo hf | scripts/write-secret.js X`.",
		"If it hangs:\n\n    echo sk | node scripts/write-secret.js HF_TOKEN\n",
	])("is refused: %s", (message) => {
		const text = stop(message);
		expect(text).toContain(FED_REFUSED);
		expect(text).toMatch(HAND_OVER_LINE);
		expect(text).not.toContain(BANG_REFUSED);
	});

	it.each([
		"| step | line |\n|---|---|\n| 1 | `cd /srv && node scripts/write-secret.js HF_TOKEN` |",
		"| script | does |\n|---|---|\n| `scripts/write-secret.js` | stores a secret |",
		"`cd <host> && node scripts/write-secret.js <NAME>`",
		"| scripts/write-secret.js | reads the value with typing hidden |",
		"In a normal terminal, paste `node scripts/write-secret.js HF_TOKEN` (<10 s).",
	])("passes the line or the script's name alone: %s", (message) => {
		expect(stop(message)).toBe("");
	});
});
