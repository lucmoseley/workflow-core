// @vitest-environment node

import { describe, expect, it } from "vitest";
import { coreDenyTexts, decideModule } from "./core-deny-text.js";
import { dollarBrace } from "./sh-quote.mts";
import { scanJs } from "./strip-comments.js";

const core = (...lines: string[]) => {
	const source = lines.join("\n");
	return coreDenyTexts(source, scanJs(source));
};
const decidedBy = (source: string) => decideModule(source, scanJs(source));

describe("coreDenyTexts", () => {
	it("reads a REASON or *_REASON constant", () => {
		expect(
			core(
				'const REASON = "plain refusal";',
				"const NOOP_REASON = `noop refusal`;",
				'const HINT = "not a reason";',
			),
		).toEqual(["plain refusal", "noop refusal"]);
	});

	it("reads a literal inside a deny: value, and the strings bound to a name it mentions", () => {
		expect(
			core(
				'const FORK = "no forks";',
				"const decide = (ctx) =>",
				'\tctx.fork ? { deny: ctx.corePaths(FORK) } : { deny: "inline refusal" };',
			),
		).toEqual(["no forks", "inline refusal"]);
	});

	it("reads the arguments of a deny(…) call, guard-verdict's refusal", () => {
		expect(
			core(
				"function judge(run, seg) {",
				'\tdeny(run.ctx, seg, "called refusal");',
				"}",
			),
		).toEqual(["called refusal"]);
	});

	it("follows a function the site calls into its body", () => {
		expect(
			core(
				"function refusal(name) {",
				`\treturn \`Refused: ${dollarBrace("name")} is scratch.\`;`,
				"}",
				"const decide = (n) => ({ deny: refusal(n) });",
			),
		).toEqual(["Refused:   is scratch."]);
	});

	it("follows an arrow whose body is a bare template", () => {
		expect(
			core(
				`const why = (\n\tcard,\n) => \`card ${dollarBrace("card")} is not called\`;`,
				"function judge(ctx, seg, card) { deny(ctx, seg, why(card)); }",
			),
		).toEqual(["card   is not called"]);
	});

	it("reads each call of a function whose body denies as a site of its own", () => {
		expect(
			core(
				"const refuse = (text, seg) => ({ deny: splice(seg, text) });",
				'const decide = (c) => (c.npm ? refuse("use the wrapper", c.seg) : null);',
			),
		).toEqual(["use the wrapper"]);
	});

	it("fills a template placeholder from the name's first bound string", () => {
		expect(
			core(
				'const SLOT = "end the turn";',
				`const REASON = \`Stop: ${dollarBrace("SLOT")}.\`;`,
			),
		).toEqual(["Stop: end the turn."]);
	});

	it("reads no text from a warning, a comment or a string no site reaches", () => {
		expect(
			core(
				"/* deny: `commented refusal` */",
				'const decide = () => ({ warn: "only a warning" });',
				'const label = "unrelated";',
			),
		).toEqual([]);
	});

	it("keeps its place past a comment inside a template and an astral character", () => {
		expect(
			core(
				`const label = \`\u{1F600} ${dollarBrace("/* deny( */ n")}\`;`,
				"// \u{1F600}",
				'const REASON = "kept";',
				'const decide = () => ({ deny: "refused" });',
			),
		).toEqual(["kept", "refused"]);
	});

	it("is not derailed by a regex literal holding a backtick (#3001)", () => {
		expect(
			core(
				"const shelly = (s) => /[$`]/.test(s);",
				"/* a comment with a ` in it */",
				'const decide = () => ({ deny: "after the regex" });',
			),
		).toEqual(["after the regex"]);
	});
});

describe("decideModule", () => {
	it("names the module an entry takes decide from", () => {
		expect(
			decidedBy(
				[
					'const { run } = require("./lib/guard-entry.js");',
					'const { decide, field } = require("./lib/agent-poll.js");',
					"run({ field, decide });",
				].join("\n"),
			),
		).toBe("./lib/agent-poll.js");
	});

	it("names the module an .mts entry imports decide from (#6266)", () => {
		expect(
			decidedBy(
				[
					'import { run } from "./lib/guard-entry.js";',
					'import { decide } from "./lib/agent-poll.mts";',
					"run({ decide });",
				].join("\n"),
			),
		).toBe("./lib/agent-poll.mts");
	});

	it("reads past a comment inside the import", () => {
		expect(
			decidedBy(
				'import { /* } */ de/**/cide } from // here\n"./lib/agent-poll.mts";',
			),
		).toBe("./lib/agent-poll.mts");
	});

	it("is null for a guard that runs no core", () => {
		expect(decidedBy('const fs = require("node:fs");')).toBeNull();
	});
});
