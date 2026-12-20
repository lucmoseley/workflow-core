// @vitest-environment node

import { describe, expect, it } from "vitest";
import { box, GUARD, round, stop } from "./lib/founder-act-testkit.ts";
import { readStopGuardBlockWithin } from "./lib/stop-guard-testkit.ts";

describe("a write-secret line after `!` (#2554)", () => {
	const bangRefused =
		"a secret's line goes in a normal terminal, never after `!`";
	const bangRoute =
		"`! cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN`";

	it.each([
		[
			"an option",
			round(`Run ${bangRoute}, then paste the token at its prompt.`),
		],
		["prose", `Run ${bangRoute}, then paste the token at its prompt.`],
		[
			"a fenced block",
			"Paste the token at the prompt this opens:\n\n```\n! node scripts/write-secret.js HF_TOKEN\n```",
		],
		[
			"a fenced block whose `!` opens an earlier line",
			"Paste the token at the prompt this opens:\n\n```bash\n! cd /srv/host &&\n  node scripts/write-secret.js HF_TOKEN\n```",
		],
		[
			"a fenced block whose `!` opens a later line",
			"Paste the token at the prompt this opens:\n\n```\n# in the prompt box\n! node scripts/write-secret.js HF_TOKEN\n```",
		],
		[
			"a ~~~ fenced block",
			"Paste the token at the prompt this opens:\n\n~~~\n! node scripts/write-secret.js HF_TOKEN\n~~~",
		],
	])("is no route in %s, and the refusal says why", (_l, message) => {
		const text = stop(message);
		expect(text).toContain(bangRefused);
		expect(text).toMatch(/node \S+write-secret\.js AI_GATEWAY_API_KEY$/m);
	});

	it("says nothing of `!` where the route is also given without it", () => {
		expect(
			stop(
				`Not ${bangRoute}: run \`cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN\` in a normal terminal, then paste the token at its prompt.`,
			),
		).toBe("");
	});

	it("blames no `!` on an option whose own ask names no route", () => {
		const text = stop(
			round("Paste your API key here.").replace(
				"(B) Leave it for now.",
				`(B) Run ${bangRoute} later.`,
			),
		);
		expect(text).toContain("supply a credential in a question option");
		expect(text).not.toContain(bangRefused);
	});

	it("blames `!` on an option that points at a sibling's `!` line", () => {
		const text = stop(
			round("Paste your API key at the prompt the (B) line opens.").replace(
				"(B) Leave it for now.",
				`(B) Run ${bangRoute}.`,
			),
		);
		expect(text).toContain(bangRefused);
		expect(text).toMatch(
			/^Q1 \(A\): “[^\n]*” — its `write-secret\.js` line follows `!`$/m,
		);
	});

	it("credits a ~~~ fenced route given without `!`", () => {
		expect(
			stop(
				"Paste the token at the prompt this opens, in a normal terminal:\n\n~~~\ncd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN\n~~~",
			),
		).toBe("");
	});

	// #3383
	it("reads long runs around a route after `!`, promptly", () => {
		const message =
			`Run${" ".repeat(100_000)}! \`cd /srv/host && node /srv/host/scripts/write-secret.js HF_TOKEN\`, then paste the token at its prompt.\n` +
			`cat ${"-cat ".repeat(20_000)}\n${"<".repeat(100_000)} x`;
		const block = readStopGuardBlockWithin(GUARD, { ...box, message });
		expect(block?.reason).toContain(bangRefused);
	});
});

describe("a credential leaking beside a runnable route (#2645)", () => {
	const route = "`cd /srv/host && node scripts/write-secret.js HF_TOKEN`";

	it.each([
		["an exported credential", "or `export HF_TOKEN=<paste token>` instead."],
		[
			"a credential set on Windows",
			"or `setx HF_TOKEN <paste token>` instead.",
		],
		[
			"a credential ahead of a command",
			"or `HF_TOKEN=<paste token> huggingface-cli login` instead.",
		],
		[
			"a piped route in an indented block",
			"If it hangs:\n\n    echo sk | node scripts/write-secret.js HF_TOKEN\n",
		],
		[
			"a piped route in prose",
			"If it hangs, run echo sk | node scripts/write-secret.js HF_TOKEN instead.",
		],
		[
			"a redirected route in prose",
			"If it hangs, run node scripts/write-secret.js HF_TOKEN < k.txt instead.",
		],
		[
			"`.env` copied into a tracked file",
			"Then `cat .env >> config/settings.json` to share it.",
		],
		["`.env` copied by cp", "Then `cp .env config/.env.json` to share it."],
		[
			"a ```` fence holding a piped line between ``` lines",
			"If it hangs:\n\n````\n```\necho sk | node scripts/write-secret.js HF_TOKEN\n```\n````",
		],
	])("is refused with %s", (_l, tail) => {
		const text = stop(
			`Paste the token at the prompt ${route} opens in a normal terminal. ${tail}`,
		);
		expect(text).toContain("This turn's prose has the founder supply");
	});

	it.each([
		[
			"a route in a ```` fence showing ``` lines",
			"Paste the token at the prompt this opens, in a normal terminal:\n\n````\n```\n````\n\n```\nnode scripts/write-secret.js HF_TOKEN\n```",
		],
		[
			"a PATH exported beside it",
			`Run \`export PATH=$PATH:/opt/bin\`, then paste the token at the prompt ${route} opens.`,
		],
		[
			"`.env` named in prose",
			`Paste the token at the prompt ${route} opens; it lands in .env, which git ignores.`,
		],
		[
			"`.env.example` copied into `.env`",
			`Run \`cp .env.example .env\`, then paste the token at the prompt ${route} opens.`,
		],
		[
			"a `.env` body shown with a placeholder",
			`Paste the token at the prompt ${route} opens; it writes:\n\n\`\`\`\nHF_TOKEN=<paste token>\n\`\`\``,
		],
		[
			"variables whose names only contain a credential word",
			`Run \`export AUTHOR_NAME=luc SKIP_PATCH=1\`, then paste the token at the prompt ${route} opens.`,
		],
		[
			"a credential word inside other names",
			`Run \`export SSH_AUTH_SOCK=/tmp/a PATTERN=x\`, then paste the token at the prompt ${route} opens.`,
		],
		[
			"the route in a fence nested under a list item",
			"Paste the token at the prompt this opens:\n\n10. In a normal terminal:\n\n        ```\n        node scripts/write-secret.js HF_TOKEN\n        ```\n",
		],
		[
			"the route in a table cell",
			`Paste the token at the prompt the line below opens.\n\n| step | line |\n|---|---|\n| 1 | ${route} |`,
		],
	])("credits the route with %s", (_l, message) => {
		expect(stop(message)).toBe("");
	});
});

it.each([
	"Here is the log:\n\n```\nerror\n\nNow paste your API key here in the chat.",
	"```x``` is the old way.\nPaste the token here in chat.",
])(
	"reads a prose ask below a ``` that opens no closed fence (#2645): %s",
	(message) => {
		expect(stop(message)).toContain("This turn's prose has the founder supply");
	},
);

it("reads a prose ask below a fence left unclosed (#2645)", () => {
	expect(
		stop(
			"Here is the log:\n\n```\nerror\n\nNow paste your API key here in the chat.",
		),
	).toContain("This turn's prose has the founder supply");
});
