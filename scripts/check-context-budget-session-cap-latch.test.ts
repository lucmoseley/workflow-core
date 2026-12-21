// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	dir,
	fragment,
	readFindings,
	run,
	settings,
	write,
} from "./lib/context-budget-session-cap-testkit.ts";

describe("a ctx.told that bounds nothing (mantahostels#2283)", () => {
	const readLatchFindings = () => readFindings("DEAD-LATCH");

	const buildSplicerBody = (id: string, latch: string, mark = true) =>
		`\tconst text = ctx.ruleText("${id}");\n\tif (!ctx.told("${latch}")) return { context: text${mark ? `, latchAfter: "${latch}"` : ""} };\n`;
	const core = (body: string) => `module.exports = (ctx) => {\n${body}};\n`;
	const splicer = (name: string, id: string, latch: string, mark = true) =>
		write(`scripts/${name}`, core(buildSplicerBody(id, latch, mark)));

	it("warns on a latch naming an id no fragment answers to", () => {
		fragment("rule-real", 40);
		splicer("guard-typo.js", "rule-real", "rule-reel");
		settings({ Bash: ["guard-typo.js"] });
		const r = run("--json");
		expect(r.json().outcome).toBe("WARN");
		const [finding] = readLatchFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("latch:scripts/guard-typo.js:rule-reel");
		expect(finding.message).toContain("no fragment answers to that id");
		expect(finding.message).toContain(
			"no direct accessor call on it is visible",
		);
	});

	it("hedges the marked limb the same way as the bound limb (mantahostels#2378)", () => {
		fragment("rule-real", 40);
		splicer("guard-unmarked.js", "rule-real", "rule-real", false);
		settings({ Bash: ["guard-unmarked.js"] });
		const r = run("--json");
		expect(r.json().outcome).toBe("WARN");
		const [finding] = readLatchFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("latch:scripts/guard-unmarked.js:rule-real");
		expect(finding.message).not.toContain(
			"no direct accessor call on it is visible",
		);
		expect(finding.message).toContain(
			"no latchAfter decision on it is visible in that guard or the libs it sources",
		);
	});

	it("speaks under --notify, where the table does not", () => {
		fragment("rule-real", 40);
		splicer("guard-typo.js", "rule-real", "rule-reel");
		settings({ Bash: ["guard-typo.js"] });
		expect(run("--notify").stdout).toContain("DEAD RULE LATCH");
	});

	it("says nothing where the bound covers the guard's own call", () => {
		fragment("rule-real", 40);
		splicer("guard-clean.js", "rule-real", "rule-real");
		settings({ Bash: ["guard-clean.js"] });
		expect(readLatchFindings()).toEqual([]);
		expect(run("--json").json().session.direct.fragments[0].latched).toBe(
			"bounded",
		);
	});

	it("prices a guard's second, unlatched emission path per firing", () => {
		fragment("rule-split", 900);
		write(
			"scripts/guard-two-paths.js",
			core(
				'\tif (!ctx.told("rule-split"))\n\t\treturn { context: ctx.ruleText("rule-split"), latchAfter: "rule-split" };\n\treturn { deny: ctx.ruleText("rule-split") };\n',
			),
		);
		settings({ Bash: ["guard-two-paths.js"] });
		expect(readLatchFindings()).toEqual([]);
		expect(run("--json").json().session.direct.fragments[0].latched).toBe(
			"ambiguous",
		);
		expect(run().stderr).toContain("uncorrelatable");
	});

	const buildSelfComposerBody = (latch: string, mark: string) =>
		`\tif (!ctx.told("${latch}"))\n\t\treturn { context: "text this guard wrote itself", latchAfter: "${mark}" };\n`;
	const selfComposer = (name: string, latch: string, mark: string) =>
		write(`scripts/${name}`, core(buildSelfComposerBody(latch, mark)));

	it("says nothing where the guard composes the text it latches (mantahostels#2446)", () => {
		selfComposer("guard-self.js", "self-rule", "self-rule");
		settings({ Bash: ["guard-self.js"] });
		expect(readLatchFindings()).toEqual([]);
	});

	it("still catches a typo between the latch and its mark when self-composing (mantahostels#2446)", () => {
		selfComposer("guard-self-typo.js", "self-rule", "self-rlue");
		settings({ Bash: ["guard-self-typo.js"] });
		expect(run("--json").json().outcome).toBe("WARN");
		const [finding] = readLatchFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("latch:scripts/guard-self-typo.js:self-rule");
		expect(finding.message).not.toContain("no fragment answers to that id");
		expect(finding.message).not.toContain(
			"no direct accessor call on it is visible",
		);
		expect(finding.message).toContain(
			"no latchAfter decision on it is visible",
		);
		expect(run("--notify").stdout).toContain(
			"the ctx.told id and the latchAfter one",
		);
	});

	it("still catches the mantahostels#2283 typo in a guard that also composes text of its own (mantahostels#2446)", () => {
		fragment("rule-real", 40);
		write(
			"scripts/guard-mixed.js",
			core(
				'\tconst text = ctx.ruleText("rule-real");\n\tif (!ctx.told("rule-reel"))\n\t\treturn { context: text + " and text of its own", latchAfter: "rule-reel" };\n',
			),
		);
		settings({ Bash: ["guard-mixed.js"] });
		expect(run("--json").json().outcome).toBe("WARN");
		const [finding] = readLatchFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("latch:scripts/guard-mixed.js:rule-reel");
		expect(finding.message).toContain("no fragment answers to that id");
	});

	it("still catches that typo where the guard reaches the store through injectRules (mantahostels#2446)", () => {
		fragment("rule-real", 40);
		write(
			"scripts/guard-preemptive.js",
			core(
				'\tif (!ctx.told("rule-reel"))\n\t\treturn { context: "own", latchAfter: "rule-reel" };\n\treturn { injectRules: ["rule-real"] };\n',
			),
		);
		settings({ Bash: ["guard-preemptive.js"] });
		expect(run("--json").json().outcome).toBe("WARN");
		const [finding] = readLatchFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("latch:scripts/guard-preemptive.js:rule-reel");
		expect(finding.message).toContain("no fragment answers to that id");
	});

	it("still catches a latch on a LIVE fragment the guard never fetches (mantahostels#2446)", () => {
		fragment("self-rule", 40);
		selfComposer("guard-forgot.js", "self-rule", "self-rule");
		settings({ Bash: ["guard-forgot.js"] });
		expect(run("--json").json().outcome).toBe("WARN");
		const [finding] = readLatchFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("latch:scripts/guard-forgot.js:self-rule");
		expect(finding.message).toContain(
			"no direct accessor call on it is visible",
		);
	});

	it("passes a splicing guard's own self-composed latch (mantahostels#2470)", () => {
		fragment("rule-real", 40);
		write(
			"scripts/guard-both.js",
			core(
				`${buildSplicerBody("rule-real", "rule-real")}${buildSelfComposerBody("own-warning", "own-warning")}`,
			),
		);
		settings({ Bash: ["guard-both.js"] });
		expect(readLatchFindings()).toEqual([]);
	});

	it("misses a typo'd latch where the guard latches everything it splices (mantahostels#2470)", () => {
		fragment("rule-real", 40);
		fragment("rule-second", 40);
		write(
			"scripts/guard-gap.js",
			core(
				`${buildSplicerBody("rule-real", "rule-real")}${buildSelfComposerBody("rule-secnd", "rule-secnd")}`,
			),
		);
		settings({ Bash: ["guard-gap.js"] });
		expect(readLatchFindings()).toEqual([]);
	});

	const libSplicer = (id: string) =>
		write(
			"scripts/lib/splice.js",
			`exports.splice = (ctx) => ctx.ruleText("${id}");\n`,
		);
	const libCaller = (latch: string, lib = "./lib/splice.js") =>
		write(
			"scripts/guard-sourced.js",
			`const { splice } = require("${lib}");\n${core(`\tif (!ctx.told("${latch}"))\n\t\treturn { context: splice(ctx), latchAfter: "${latch}" };\n`)}`,
		);

	it("reports the mantahostels#2283 typo where the accessor sits in a sourced lib (mantahostels#2488)", () => {
		fragment("rule-real", 40);
		libSplicer("rule-real");
		libCaller("rule-reel");
		settings({ Bash: ["guard-sourced.js"] });
		const [finding] = readLatchFindings();
		expect(finding.severity).toBe("WARN");
		expect(finding.surface).toBe("latch:scripts/guard-sourced.js:rule-reel");
	});

	it("stops calling a lib-side accessor absent where the latch is right (mantahostels#2488)", () => {
		fragment("rule-real", 40);
		libSplicer("rule-real");
		libCaller("rule-real");
		settings({ Bash: ["guard-sourced.js"] });
		expect(readLatchFindings()).toEqual([]);
	});

	it("still misses the typo where the lib takes its id as an argument (mantahostels#2488)", () => {
		fragment("rule-real", 40);
		write(
			"scripts/lib/splice.js",
			"exports.splice = (ctx, id) => ctx.ruleText(id);\n",
		);
		libCaller("rule-reel");
		settings({ Bash: ["guard-sourced.js"] });
		expect(readLatchFindings()).toEqual([]);
	});

	it("never opens a lib path that escapes the repo root (mantahostels#2488)", () => {
		fragment("rule-real", 40);
		const outside = path.join(dir, "..", `outside-${path.basename(dir)}.js`);
		fs.writeFileSync(
			outside,
			'exports.splice = (ctx) => ctx.ruleText("rule-real");\n',
		);
		try {
			libCaller("rule-reel", `../../outside-${path.basename(dir)}.js`);
			settings({ Bash: ["guard-sourced.js"] });
			expect(readLatchFindings()).toEqual([]);
		} finally {
			fs.rmSync(outside, { force: true });
		}
	});

	it("reads a lib the lib it sources sources in turn (mantahostels#2488)", () => {
		fragment("rule-real", 40);
		write(
			"scripts/lib/inner.js",
			'exports.splice = (ctx) => ctx.ruleText("rule-real");\n',
		);
		write(
			"scripts/lib/splice.js",
			'exports.splice = require("./inner.js").splice;\n',
		);
		libCaller("rule-reel");
		settings({ Bash: ["guard-sourced.js"] });
		expect(readLatchFindings()[0].surface).toBe(
			"latch:scripts/guard-sourced.js:rule-reel",
		);
	});
});

describe("rule text a hook hands over after its call (#2144)", () => {
	const latched = (id: string) =>
		`module.exports = (ctx) => {\n\tif (ctx.told("${id}")) return {};\n\treturn { context: ctx.ruleText("${id}"), latchAfter: "${id}" };\n};\n`;
	const unlatched = (id: string) =>
		`module.exports = (ctx) => ({ context: ctx.ruleText("${id}") });\n`;

	beforeEach(() => {
		fragment("rule-written", 600);
		fragment("rule-failed", 400);
		write("scripts/post-latched.js", latched("rule-written"));
		write("scripts/post-unlatched.js", unlatched("rule-failed"));
		const buildHook = (matcher: string, script: string) => ({
			matcher,
			hooks: [{ command: `"$CLAUDE_PROJECT_DIR"/scripts/${script}` }],
		});
		settings(
			{},
			JSON.stringify({
				hooks: {
					PostToolUse: [buildHook("Write|Edit", "post-latched.js")],
					PostToolUseFailure: [buildHook("Bash", "post-unlatched.js")],
				},
			}),
		);
	});

	it("prices a latched id once a session and an unlatched one per firing", () => {
		const r = run("--json").json();
		expect(r.outcome).toBe("OK");
		expect(r.afterCall.once).toEqual({ bytes: 600, ids: ["rule-written"] });
		expect(r.afterCall.hooks).toEqual([
			{
				event: "PostToolUse",
				matcher: "Write|Edit",
				file: "scripts/post-latched.js",
				once: { bytes: 600, ids: ["rule-written"] },
				perFire: [],
			},
			{
				event: "PostToolUseFailure",
				matcher: "Bash",
				file: "scripts/post-unlatched.js",
				once: { bytes: 0, ids: [] },
				perFire: [{ id: "rule-failed", bytes: 400 }],
			},
		]);
	});

	it("puts none of it on route (f)'s figures", () => {
		const { session } = run("--json").json();
		expect(session.tools).toEqual({});
		expect(session.ratchet.total).toBe(0);
	});

	it("warns on an after-call latch no latchAfter decision sets", () => {
		write(
			"scripts/post-latched.js",
			latched("rule-written").replace(/, latchAfter: "[^"]+"/, ""),
		);
		const dead = run("--json")
			.json()
			.findings.filter((f: { tag: string }) => f.tag === "DEAD-LATCH");
		expect(
			dead.map((f: { message: string }) => f.message).join("\n"),
		).toContain("scripts/post-latched.js");
	});

	it("says in the table that it is uncapped and why", () => {
		const out = run().stderr;
		expect(out).toContain(
			"RULE TEXT AFTER A CALL — 600 B once a session across 1, and 400 B paid on every firing across 1. Uncapped.",
		);
		expect(out).toContain("no cap of its own");
	});
});
