// @vitest-environment node
// #7326

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
} from "vitest";
import { writeFaultyGit } from "./lib/git-fault-fake.ts";
import {
	defineTemplate,
	identityRepoTemplate,
	type TemplateHandle,
} from "./lib/git-fixture.ts";
import { gitIn, writeIn } from "./lib/repo-tree-testkit.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-instruction-surface.js");

let dir: string;

const write = (p: string, body: string) => writeIn(dir, p, body);

const settings = (byEvent: Record<string, number>) => {
	const hooks: Record<string, unknown[]> = {};
	for (const [event, n] of Object.entries(byEvent))
		hooks[event] = [
			{
				matcher: "Bash",
				hooks: Array.from({ length: n }, (_, i) => ({
					type: "command",
					command: `scripts/h${i}.sh`,
				})),
			},
		];
	return JSON.stringify({ hooks }, null, "\t");
};

const skillIn = (at: string, name: string, disabled = false) =>
	writeIn(
		at,
		`.claude/skills/${name}/SKILL.md`,
		`---\nname: ${name}\ndescription: does ${name}\n${disabled ? "disable-model-invocation: true\n" : ""}---\n\nbody\n`,
	);

const skill = (name: string, disabled = false) => skillIn(dir, name, disabled);

const buildTreeIn = (at: string) => {
	writeIn(at, "CLAUDE.md", "x".repeat(1000));
	writeIn(at, "AGENTS.md", "y".repeat(500));
	writeIn(at, "docs/working-contract.md", "z".repeat(100));
	writeIn(at, ".claude/output-styles/core-voice.md", "w".repeat(200));
	writeIn(at, ".claude/settings.json", settings({ PreToolUse: 2, Stop: 1 }));
	skillIn(at, "alpha");
	skillIn(at, "beta", true);
	writeIn(at, "scripts/guard-one.sh", "#!/bin/sh\necho rule one\n");
	writeIn(at, "scripts/guard-two.sh", "#!/bin/sh\necho rule two\n");
};
const buildTree = () => buildTreeIn(dir);

const BASELINE = "scripts/instruction-surface-anchors.json";

const buildBaseline = (over: Record<string, unknown> = {}) => ({
	measuredAt: { date: "2026-08-28", census: "#1716", standing: "#1771" },
	poolFiles: {
		"CLAUDE.md": 1000,
		"AGENTS.md": 500,
		"docs/working-contract.md": 100,
		".claude/output-styles/core-voice.md": 200,
	},
	poolRules: { total: 123, noRetrieval: 74 },
	hooks: { total: 3, byEvent: { PreToolUse: 2, Stop: 1 } },
	hookCommands: {},
	skills: { distinct: 2, own: 2, vendored: 0, disabled: 1 },
	guards: {
		"scripts/guard-one.sh": {
			digest: "",
			verdict: "at need",
			selfSufficient: "yes",
		},
		"scripts/guard-two.sh": {
			digest: "",
			verdict: "too late",
			selfSufficient: "no",
		},
	},
	...over,
});

const runIn = (at: string, ...args: string[]) => {
	const r = runInProcess(SCRIPT, ["--root", at, ...args], {
		env: { ...process.env, GITHUB_ACTIONS: "" },
	});
	return {
		status: r.status,
		stdout: r.stdout,
		out: `${r.stdout}${r.stderr}`,
		json: () => JSON.parse(r.stdout),
	};
};
const run = (...args: string[]) => runIn(dir, ...args);

const writeBaselineIn = (at: string, over: Record<string, unknown> = {}) => {
	writeIn(at, BASELINE, JSON.stringify(buildBaseline(over), null, "\t"));
	runIn(at, "--rebaseline", "--no-claim");
	if (Object.keys(over).length > 0) {
		const live = JSON.parse(fs.readFileSync(path.join(at, BASELINE), "utf8"));
		writeIn(at, BASELINE, JSON.stringify({ ...live, ...over }, null, "\t"));
	}
};
const writeBaseline = (over: Record<string, unknown> = {}) =>
	writeBaselineIn(dir, over);

const LIB_CORE = "scripts/lib/issue-create-label.js";
const TAKES_LABEL = "scripts/lib/takes-label.js";

const anchorLibCoreIn = (at: string) => {
	writeIn(
		at,
		LIB_CORE,
		'const { TRIED_WAY } = require("./takes-label.js");\nconst { parseCommand } = require("./shell-parse.js");\nmodule.exports = { decide: (c) => parseCommand(c) && { deny: TRIED_WAY } };\n',
	);
	writeIn(
		at,
		TAKES_LABEL,
		'module.exports = { TRIED_WAY: "List what you tried." };\n',
	);
	writeIn(
		at,
		"scripts/lib/shell-parse.js",
		"module.exports = { parseCommand: (c) => c };\n",
	);
	writeIn(
		at,
		BASELINE,
		JSON.stringify(
			buildBaseline({
				guards: {
					...buildBaseline().guards,
					[LIB_CORE]: {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			}),
			null,
			"\t",
		),
	);
	runIn(at, "--rebaseline", "--no-claim");
};

const MTS_LIB = "scripts/lib/mts-sibling.mts";

const anchorMtsLibCoreIn = (at: string) => {
	writeIn(
		at,
		MTS_LIB,
		'import { noted } from "./mts-deep.js";\nexport const trim = (s: string): string => noted(s.trim());\n',
	);
	writeIn(
		at,
		"scripts/lib/mts-deep.js",
		'module.exports = { noted: (s) => readRuleText("mts-deep") + s };\n',
	);
	writeIn(at, "docs/agents/rules/mts-deep.txt", "Deep through an import.\n");
	anchorLibCoreIn(at);
	writeIn(
		at,
		LIB_CORE,
		'const { TRIED_WAY } = require("./takes-label.js");\nconst { trim } = require("./mts-sibling.mts");\nmodule.exports = { decide: (c) => trim(c) && { deny: TRIED_WAY } };\n',
	);
	runIn(at, "--rebaseline", "--no-claim");
};

const startFrom = (template: TemplateHandle) => {
	fs.rmSync(dir, { recursive: true, force: true });
	template.instantiate(dir);
};

const treeWith = (build: (at: string) => void) =>
	defineTemplate(
		(at) => {
			buildTreeIn(at);
			build(at);
		},
		{ outsideRepo: true },
	);
const baselinedTree = treeWith((at) => writeBaselineIn(at));
const libCoreTree = treeWith(anchorLibCoreIn);
const mtsLibCoreTree = treeWith(anchorMtsLibCoreIn);

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "instr-surface-"));
	buildTree();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a tree that still matches its baseline", () => {
	it("is OK, and says what it counted", () => {
		startFrom(baselinedTree);
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/OK/);
		expect(r.out).toMatch(/3 hook entries/);
	});
});

describe("the mechanical counts", () => {
	it("warns HOOK-COUNT when a hook entry appears, naming the event, and exits 0", () => {
		startFrom(baselinedTree);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/WARN/);
		expect(r.out).toMatch(/HOOK-COUNT/);
		expect(r.out).toMatch(/PreToolUse/);
	});

	it("names the census edition the baseline was measured for, not a fixed one (#1604)", () => {
		writeBaseline({
			measuredAt: {
				date: "2026-10-15",
				document: "docs/research/edition-2.md",
			},
		});
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		expect(run().out).toMatch(
			/against docs\/research\/edition-2\.md as anchored/,
		);
	});

	it("says so where the baseline names no census edition", () => {
		startFrom(baselinedTree);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		expect(run().out).toMatch(
			/against the instruction-surface census as anchored/,
		);
	});

	describe("hook command text (mantahostels#1923)", () => {
		it("stays quiet when no hook command's text has moved", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 2, Stop: 1 }));
			expect(run().out).not.toMatch(/HOOK-COMMAND\b/);
		});

		it("warns, on tag and subject together, when a hook command's text changes at an unchanged count, quoting the new text and raising no other tag — mantahostels#1899 (a --detach flag added to a live hook command)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				settings({ PreToolUse: 2, Stop: 1 }).replace(
					'"command": "scripts/h0.sh"',
					'"command": "scripts/h0.sh --detach"',
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/HOOK-COMMAND\s+PreToolUse scripts\/h0\.sh's live hook command has changed.*--detach/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-GONE/);
			expect(r.out).not.toMatch(/HOOK-COUNT/);
		});

		it("warns HOOK-COMMAND-GONE when a hook command's script disappears entirely, naming the event and script", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 1, Stop: 1 }));
			const r = run();
			expect(r.out).toMatch(/HOOK-COMMAND-GONE\s+PreToolUse scripts\/h1\.sh/);
			expect(r.out).not.toMatch(/moved from/);
		});

		it("reports a hook that moved event honestly, not as gone", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.out).toMatch(
				/HOOK-COMMAND-GONE\s+scripts\/h0\.sh moved from PreToolUse to Stop/,
			);
		});

		it("warns HOOK-COMMAND-NEW for a live command with no baseline row, naming the event and script, a .mts one included (mantahostels#2648, #6227)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [
										{ type: "command", command: "scripts/h0.sh" },
										{ type: "command", command: "scripts/newcomer.sh" },
										{ type: "command", command: "node scripts/later.mts" },
									],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/newcomer\.sh runs as a hook command with no row/,
			);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/later\.mts runs as a hook command with no row/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-COUNT/);
		});

		it("stays quiet on HOOK-COMMAND-NEW where the key is only a moved event", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							SessionStart: [
								{
									matcher: "startup",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.out).toMatch(
				/HOOK-COMMAND-GONE\s+scripts\/h1\.sh moved from PreToolUse to SessionStart/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-NEW/);
		});

		it("reports a second wiring of an already-anchored script as new", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [
										{ type: "command", command: "scripts/h0.sh" },
										{ type: "command", command: "scripts/h1.sh" },
									],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							SessionStart: [
								{
									matcher: "startup",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/HOOK-COMMAND-NEW\s+SessionStart scripts\/h1\.sh/);
			expect(r.out).not.toMatch(/HOOK-COMMAND-GONE/);
		});

		it("reports the extra wiring where a script both moves and gains one", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
							SessionStart: [
								{
									matcher: "startup",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
							Notification: [
								{
									matcher: "*",
									hooks: [{ type: "command", command: "scripts/h1.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/HOOK-COMMAND-GONE\s+scripts\/h1\.sh moved from/);
			expect(r.out).toMatch(/HOOK-COMMAND-NEW\s+Notification scripts\/h1\.sh/);
		});

		const bashSettings = (pre: Record<string, unknown>[]) =>
			JSON.stringify(
				{
					hooks: {
						PreToolUse: [
							{
								matcher: "Bash",
								hooks: pre.map((h) => ({ type: "command", ...h })),
							},
						],
						Stop: [
							{
								matcher: "Bash",
								hooks: [{ type: "command", command: "scripts/h0stop.sh" }],
							},
						],
					},
				},
				null,
				"\t",
			);

		it("warns HOOK-COMMAND-COUNT when two entries collide on one key, giving the key and entry counts", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh" },
					{ command: "scripts/h0.sh --extra" },
				]),
			);
			const r = run();
			expect(r.out).toMatch(/HOOK-COMMAND-COUNT/);
			expect(r.out).toMatch(
				/2 distinct hook-command keys against 3 hook entries/,
			);
		});

		it("still warns HOOK-COMMAND-COUNT when two entries share a script and an `if` condition", () => {
			startFrom(baselinedTree);
			const h = { command: "scripts/h0.sh", if: "Bash(*cat *)" };
			write(".claude/settings.json", bashSettings([h, h]));
			expect(run().out).toMatch(
				/2 distinct hook-command keys against 3 hook entries/,
			);
		});

		it("keys one script wired under two `if` conditions as two rows, not a collision (#1604)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h2.sh", if: "Bash(*cat *)" },
					{ command: "scripts/h2.sh", if: "Bash(*sed *)" },
				]),
			);
			const r = run();
			expect(r.out).not.toMatch(/HOOK-COMMAND-COUNT/);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h2\.sh if Bash\(\*cat \*\)/,
			);
			expect(r.out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h2\.sh if Bash\(\*sed \*\)/,
			);
			run("--rebaseline", "--no-claim");
			expect(run().out).not.toMatch(/HOOK-COMMAND/);
		});

		it("reports an anchored hook that gained an `if` condition as a condition change, not as gone", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh", if: "Bash(git *)" },
					{ command: "scripts/h1.sh" },
				]),
			);
			const r = run();
			expect(r.out).toMatch(
				/HOOK-COMMAND-GONE\s+PreToolUse scripts\/h0\.sh now runs under another condition, as `PreToolUse scripts\/h0\.sh if Bash\(git \*\)`/,
			);
			expect(r.out).not.toMatch(
				/PreToolUse scripts\/h0\.sh no longer runs as a hook command/,
			);
			expect(r.out).not.toMatch(/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h0/);
		});

		it("--only names a conditioned hook by its whole key", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh", if: "Bash(*cat *)" },
					{ command: "scripts/h1.sh" },
				]),
			);
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"PreToolUse scripts/h0.sh if Bash(*cat *)",
			);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row/);
		});

		it("--only drops a named hook row gone from the live tree, as it reports (#1661)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				bashSettings([
					{ command: "scripts/h0.sh", if: "Bash(*cat *)" },
					{ command: "scripts/h1.sh" },
				]),
			);
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"PreToolUse scripts/h0.sh,PreToolUse scripts/h0.sh if Bash(*cat *)",
			);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 named row\(s\) dropped/);
			expect(run().out).not.toMatch(
				/HOOK-COMMAND-GONE\s+PreToolUse scripts\/h0/,
			);
		});

		it("counts an exec-form entry by its args, not just command (mantahostels#2301)", () => {
			startFrom(baselinedTree);
			write(
				".claude/settings.json",
				JSON.stringify(
					{
						hooks: {
							PreToolUse: [
								{
									matcher: "Bash",
									hooks: [
										{ type: "command", command: "scripts/h0.sh" },
										{
											type: "command",
											command: "node",
											args: ["scripts/h1.sh"],
										},
									],
								},
							],
							Stop: [
								{
									matcher: "Bash",
									hooks: [{ type: "command", command: "scripts/h0.sh" }],
								},
							],
						},
					},
					null,
					"\t",
				),
			);
			const r = run();
			expect(r.out).not.toMatch(/HOOK-COMMAND-COUNT/);
			expect(r.out).toMatch(
				/PreToolUse scripts\/h1\.sh.*was `scripts\/h1\.sh`, now `node scripts\/h1\.sh`/,
			);
		});
	});

	it("warns SKILL-COUNT when a skill directory appears, giving the new count", () => {
		startFrom(baselinedTree);
		skill("gamma");
		const r = run();
		expect(r.out).toMatch(/SKILL-COUNT/);
		expect(r.out).toMatch(/3/);
	});

	it("counts a symlinked skill as vendored", () => {
		fs.mkdirSync(path.join(dir, ".agents/skills"), { recursive: true });
		fs.renameSync(
			path.join(dir, ".claude/skills/alpha"),
			path.join(dir, ".agents/skills/alpha"),
		);
		fs.symlinkSync(
			path.join(dir, ".agents/skills/alpha"),
			path.join(dir, ".claude/skills/alpha"),
		);
		skill("gamma");
		writeBaseline();
		const r = run("--json");
		expect(r.json().skills.live).toMatchObject({
			vendored: 1,
			own: 2,
			distinct: 3,
		});
	});
});

describe("the pool the rule inventory was taken over", () => {
	it("stays quiet on drift under the threshold", () => {
		startFrom(baselinedTree);
		write("CLAUDE.md", "x".repeat(1050));
		expect(run().status).toBe(0);
		expect(run().out).not.toMatch(/POOL-DRIFT/);
	});

	it("warns POOL-DRIFT once a pool file has moved past it, naming the file and the inventory it puts in doubt", () => {
		startFrom(baselinedTree);
		write("CLAUDE.md", "x".repeat(1200));
		const r = run();
		expect(r.out).toMatch(/POOL-DRIFT/);
		expect(r.out).toMatch(/CLAUDE\.md/);
		expect(r.out).toMatch(/123/);
	});

	it("takes the threshold from the command line", () => {
		startFrom(baselinedTree);
		write("CLAUDE.md", "x".repeat(1050));
		expect(run("--threshold", "1").out).toMatch(/POOL-DRIFT/);
	});

	it("warns POOL-GONE when a pool file has gone missing", () => {
		startFrom(baselinedTree);
		fs.rmSync(path.join(dir, "AGENTS.md"));
		expect(run().out).toMatch(/POOL-GONE/);
	});
});

describe("the behavioural verdicts", () => {
	it("warns when a guard's content has moved, naming its verdict", () => {
		startFrom(baselinedTree);
		write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/GUARD-CHANGED/);
		expect(r.out).toMatch(/guard-two\.sh/);
		expect(r.out).toMatch(/too late/);
	});

	it("prints the sufficiency half too, not the timing half alone", () => {
		startFrom(baselinedTree);
		write("scripts/guard-one.sh", "#!/bin/sh\necho reworded\n");
		expect(run().out).toMatch(/self-sufficient "yes"/);
	});

	const withGuardOne = (anchor: Record<string, string>) =>
		write(
			BASELINE,
			JSON.stringify(
				buildBaseline({
					guards: { "scripts/guard-one.sh": { digest: "0", ...anchor } },
				}),
				null,
				"\t",
			),
		);

	it("says so where an anchor records no sufficiency verdict", () => {
		withGuardOne({ verdict: "at need" });
		expect(run().out).toMatch(/self-sufficient "unrecorded"/);
	});

	describe("a verdict's size (#6878)", () => {
		const withVerdict = (verdict: string, selfSufficient = "yes") =>
			withGuardOne({ verdict, selfSufficient });

		it("prints a bounded excerpt of a long verdict, not the whole", () => {
			withVerdict(`at need — ${"word ".repeat(1000)}TAIL`);
			const r = run();
			expect(r.status).toBe(0);
			const line = r.out
				.split("\n")
				.find((l) => l.includes("GUARD-CHANGED  scripts/guard-one.sh"));
			expect(line).toMatch(/timing "at need — word/);
			expect(line).toMatch(/more characters in the anchors file/);
			expect(line).not.toMatch(/TAIL/);
			expect(line?.length).toBeLessThan(600);
		});

		it("reports a verdict over the cap as VERDICT-LONG", () => {
			withVerdict("x".repeat(8001));
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/VERDICT-LONG\s+scripts\/guard-one\.sh's verdict is 8001 characters, over the 8000 cap\. Rewrite it as the anchors file's \$comment "7" says\./,
			);
		});

		it("reports a sufficiency half over the cap too", () => {
			withVerdict("at need", "y".repeat(8001));
			expect(run().out).toMatch(
				/VERDICT-LONG\s+scripts\/guard-one\.sh's selfSufficient is 8001 characters/,
			);
		});

		it("lets a verdict at the cap pass", () => {
			withVerdict("x".repeat(8000));
			expect(run().out).not.toMatch(/VERDICT-LONG/);
		});
	});

	it("stays quiet when no guard has moved", () => {
		startFrom(baselinedTree);
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	});

	describe("a guard's digest hashes its code, not its comments (#1876)", () => {
		const jsGuard = "scripts/guard-three.js";
		const anchorJs = (body: string) => {
			write(jsGuard, body);
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							[jsGuard]: {
								digest: "",
								verdict: "at need",
								selfSufficient: "yes",
							},
						},
					}),
					null,
					"\t",
				),
			);
			run("--rebaseline", "--no-claim");
		};

		it("stays quiet on a comments-and-blank-lines edit to a shell guard", () => {
			startFrom(baselinedTree);
			write(
				"scripts/guard-two.sh",
				"#!/bin/sh\n# why it says so\n\necho rule two   # trailing note\n",
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("still expires a shell guard whose heredoc text changed, though its lines start with #", () => {
			write("scripts/guard-two.sh", "#!/bin/sh\ncat <<EOF\n# rule two\nEOF\n");
			writeBaseline();
			write("scripts/guard-two.sh", "#!/bin/sh\ncat <<EOF\n# rule 2\nEOF\n");
			expect(run().out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
		});

		it("stays quiet on a comments-only edit to a JavaScript guard", () => {
			anchorJs('/* header */\nconsole.log("rule three");\n');
			write(
				jsGuard,
				'/* header, cut */\n\n// a new note\nconsole.log("rule three"); // why\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("still expires a JavaScript guard whose printed string changed, even inside a comment-like literal", () => {
			anchorJs('console.log("see // rule three");\n');
			write(jsGuard, 'console.log("see // rule 3");\n');
			expect(run().out).toMatch(/GUARD-CHANGED\s+scripts\/guard-three\.js/);
		});
	});

	describe("a shell guard's digest hashes the rule files it prints from (#1914)", () => {
		const anchorGuardPrintingRuleTwo = () => {
			write("scripts/guard-two.sh", '#!/bin/sh\necho "$(rule_text two)"\n');
			write("docs/agents/rules/two.txt", "Rule two.\n");
			write("docs/agents/rules/other.txt", "Another rule.\n");
			writeBaseline();
		};

		it("expires the guard whose rule file was reworded, its code untouched", () => {
			anchorGuardPrintingRuleTwo();
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain("--rebaseline --only <key>");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("expires nothing on an edit to a rule file no measured guard prints", () => {
			anchorGuardPrintingRuleTwo();
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("expires nothing on a rule id named only in a comment", () => {
			write(
				"scripts/guard-two.sh",
				"#!/bin/sh\n# see rule_text other\necho rule two\n",
			);
			writeBaseline();
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});
	});

	describe("a Node core's digest hashes the rule files it injects (#3011)", () => {
		const core = "scripts/lib/core-two.js";
		const withCore = (digest: string) =>
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							...buildBaseline().guards,
							[core]: { digest, verdict: "at need", selfSufficient: "yes" },
						},
					}),
					null,
					"\t",
				),
			);
		const anchorCore = (body: string) => {
			write(core, body);
			write("docs/agents/rules/two.txt", "Rule two.\n");
			write("docs/agents/rules/other.txt", "Another rule.\n");
			withCore("");
			run("--rebaseline", "--no-claim");
		};

		it("expires the core whose injected rule file was reworded, its code untouched", () => {
			anchorCore(
				'module.exports = { decide: () => ({\n\tinjectRules: [\n\t\t"one",\n\t\t"two",\n\t],\n}) };\n',
			);
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/core-two\.js/);
			expect(r.out).toContain("--rebaseline --only <key>");
		});

		it("reads a direct readRuleText call's id too", () => {
			anchorCore('console.log(readRuleText("two"));\n');
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			expect(run().out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/core-two\.js/);
		});

		it("expires both real readRuleParagraph guards on a reworded founder-handover.txt (#4033)", () => {
			const guards = [
				"scripts/guard-automode-refusal.js",
				"scripts/guard-paste-self-match.js",
			];
			for (const rel of guards)
				write(rel, fs.readFileSync(path.join(__dirname, "..", rel), "utf8"));
			write("docs/agents/rules/founder-handover.txt", "Hand over.\n");
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: Object.fromEntries(
							guards.map((rel) => [
								rel,
								{ digest: "", verdict: "at need", selfSufficient: "yes" },
							]),
						),
					}),
					null,
					"\t",
				),
			);
			run("--rebaseline", "--no-claim");
			write("docs/agents/rules/founder-handover.txt", "Hand over, reworded.\n");
			const out = run().out;
			for (const rel of guards)
				expect(out).toMatch(new RegExp(`GUARD-CHANGED\\s+${rel}`));
		});

		it("expires nothing on an edit to a rule file the core does not inject", () => {
			anchorCore(
				'// injectRules: ["other"]\nmodule.exports = () => ({ injectRules: ["two"] });\n',
			);
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("passes an empty literal and a `.injectRules` read", () => {
			anchorCore(
				"const d = { injectRules: [], prelude: 'x' };\nconsole.log(d.injectRules.length);\n",
			);
			expect(run().out).not.toMatch(/BROKEN|GUARD-CHANGED/);
		});

		it.each([
			[
				"a variable",
				"const ids = ['two'];\nmodule.exports = () => ({ injectRules: ids });\n",
			],
			["a spread", "module.exports = (x) => ({ injectRules: [...x] });\n"],
			[
				"a shorthand key",
				"module.exports = (injectRules) => ({ injectRules });\n",
			],
		])(
			"is BROKEN on injectRules handed %s, naming the core, never hashing without its ids",
			(_, body) => {
				write(core, body);
				withCore("x");
				const r = run();
				expect(r.status).toBe(2);
				expect(r.out).toMatch(/BROKEN/);
				expect(r.out).toContain(`${core}: \``);
				expect(r.out).toContain("list the ids as quoted literals");
			},
		);
	});

	describe("a guard wrapper's digest folds the core and host ports it composes (#3129)", () => {
		const wrapper = "scripts/guard-three.js";
		const anchorWrapper = () => {
			write(
				wrapper,
				'const { run } = require("./lib/guard-entry.js");\nconst { decide } = require("./lib/three.js");\nconst { buildHostPorts } = require("./lib/three-host.js");\nconst { aside } = require("./lib/aside.js");\nrun({ decide });\n',
			);
			write("scripts/lib/guard-entry.js", "module.exports = { run() {} };\n");
			write(
				"scripts/lib/three.js",
				'module.exports = { decide: () => ({ injectRules: ["two"] }) };\n',
			);
			write(
				"scripts/lib/three-host.js",
				'module.exports = { buildHostPorts: () => readRuleText("other") };\n',
			);
			write("scripts/lib/aside.js", "module.exports = { aside: 1 };\n");
			write("docs/agents/rules/two.txt", "Rule two.\n");
			write("docs/agents/rules/other.txt", "Another rule.\n");
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							...buildBaseline().guards,
							[wrapper]: {
								digest: "",
								verdict: "at need",
								selfSufficient: "yes",
							},
						},
					}),
					null,
					"\t",
				),
			);
			run("--rebaseline", "--no-claim");
		};
		const expectExpired = () => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-three\.js/);
			expect(r.out).toContain("--rebaseline --only <key>");
		};

		it.each([
			["a reworded fragment its core injects", "docs/agents/rules/two.txt"],
			[
				"a reworded fragment its host ports read",
				"docs/agents/rules/other.txt",
			],
		])("expires the wrapper on %s", (_, file) => {
			anchorWrapper();
			write(file, "Reworded.\n");
			expectExpired();
		});

		it.each([
			[
				"its core",
				"scripts/lib/three.js",
				'module.exports = { decide: () => ({ injectRules: ["two"], deny: "x" }) };\n',
			],
			[
				"its host ports",
				"scripts/lib/three-host.js",
				"module.exports = { buildHostPorts: () => 1 };\n",
			],
		])("expires the wrapper on a code edit to %s", (_, file, body) => {
			anchorWrapper();
			write(file, body);
			expectExpired();
		});

		it("expires nothing on a comment-only edit to its core", () => {
			anchorWrapper();
			write(
				"scripts/lib/three.js",
				'// why\nmodule.exports = { decide: () => ({ injectRules: ["two"] }) };\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it.each([
			[
				"guard-entry.js, the kit every wrapper runs",
				"scripts/lib/guard-entry.js",
			],
			["a lib it requires for anything else", "scripts/lib/aside.js"],
		])("expires nothing on an edit to %s", (_, file) => {
			anchorWrapper();
			write(file, "module.exports = { changed: true };\n");
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("is BROKEN where its core hands injectRules no literal id array, naming the core", () => {
			anchorWrapper();
			write(
				"scripts/lib/three.js",
				"const ids = ['two'];\nmodule.exports = { decide: () => ({ injectRules: ids }) };\n",
			);
			const r = run();
			expect(r.status).toBe(2);
			expect(r.out).toContain("scripts/lib/three.js: `");
			expect(r.out).toContain("list the ids as quoted literals");
		});

		it("expires the wrapper when its core is deleted", () => {
			anchorWrapper();
			fs.rmSync(path.join(dir, "scripts/lib/three.js"));
			expectExpired();
		});
	});

	describe("a dispatched core's digest folds its manifest host, and the rule files deeper libs name (#3167)", () => {
		const core = "scripts/lib/four.js";
		let template: string;
		beforeAll(() => {
			dir = fs.mkdtempSync(path.join(os.tmpdir(), "instr-surface-"));
			buildTree();
			write(core, "module.exports = { decide: () => null };\n");
			write(
				"scripts/lib/four-host.js",
				'const { refusal } = require("./deeper");\nconst ARBITER = path.join(__dirname, "..", "arbiter.js");\nconst DATA = path.join(__dirname, "four-data.json");\nmodule.exports = { buildHostPorts: () => ({ refusal, arbiter: () => spawnSync(process.execPath, [ARBITER]), data: () => readFileSync(DATA) }) };\n',
			);
			write("scripts/arbiter.js", 'console.log("held by another session");\n');
			write("scripts/lib/four-data.json", '{ "n": 1 }\n');
			write(
				"scripts/lib/deeper.js",
				'const { parse } = require("./shared.js");\nrequire("./noted-inject.js");\nrequire("./noted-fallback.js");\nrequire("./noted-text.js");\nmodule.exports = { refusal: () => readRuleTextOr("deep", parse("x")) };\n',
			);
			write(
				"scripts/lib/noted-inject.js",
				'module.exports = {\n\tdecide: () => ({ injectRules: ["noted-a", // why\n\t\t"noted-b"] }),\n};\n',
			);
			write(
				"scripts/lib/noted-fallback.js",
				'module.exports = {\n\tfallback: (ctx) => ruleOrFallback(ctx, /* why */ "noted-c"),\n};\n',
			);
			write(
				"scripts/lib/noted-text.js",
				'module.exports = { text: () => readRuleText(/* why */ "noted-d") };\n',
			);
			write(
				"scripts/lib/shared.js",
				"const ids = ['other'];\nmodule.exports = { parse: (s) => s, injectRules: ids };\n",
			);
			write(
				"scripts/lib/guard-cores.json",
				JSON.stringify({
					PreToolUse: [
						{
							name: "four",
							core: "four.js",
							tools: "Bash",
							failure: "open",
							host: "four-host.js",
						},
					],
				}),
			);
			write("docs/agents/rules/deep.txt", "Deep.\n");
			for (const id of ["noted-a", "noted-b", "noted-c", "noted-d"])
				write(`docs/agents/rules/${id}.txt`, `Rule ${id}.\n`);
			write("docs/agents/rules/other.txt", "Another rule.\n");
			write(
				BASELINE,
				JSON.stringify(
					buildBaseline({
						guards: {
							...buildBaseline().guards,
							[core]: {
								digest: "",
								verdict: "at need",
								selfSufficient: "yes",
							},
						},
					}),
					null,
					"\t",
				),
			);
			run("--rebaseline", "--no-claim");
			template = dir;
		});
		afterAll(() => fs.rmSync(template, { recursive: true, force: true }));
		const anchorCore = () => fs.cpSync(template, dir, { recursive: true });
		const expectExpired = () => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/lib\/four\.js/);
		};
		const expectNone = () => {
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).not.toMatch(/GUARD-CHANGED|BROKEN/);
		};

		it("expires the core on a code edit to its host", () => {
			anchorCore();
			write(
				"scripts/lib/four-host.js",
				"module.exports = { buildHostPorts: () => ({}) };\n",
			);
			expectExpired();
		});

		it("expires the core on a code edit to a script its host spawns (#6488)", () => {
			anchorCore();
			write(
				"scripts/arbiter.js",
				'console.log("held by another session, now");\n',
			);
			expectExpired();
		});

		it("expires nothing on a comment-only edit to that script (#6488)", () => {
			anchorCore();
			write(
				"scripts/arbiter.js",
				'// why\nconsole.log("held by another session");\n',
			);
			expectNone();
		});

		it("expires nothing on an edit to a data file its host reads (#6488)", () => {
			anchorCore();
			write("scripts/lib/four-data.json", '{ "n": 2 }\n');
			expectNone();
		});

		it("expires the core on a reworded fragment a lib its host requires names", () => {
			anchorCore();
			write("docs/agents/rules/deep.txt", "Deep, reworded.\n");
			expectExpired();
		});

		it.each(["noted-a", "noted-b", "noted-c", "noted-d"])(
			"expires the core on a reworded %s, which a deeper lib names past a comment inside its emission (#3481)",
			(id) => {
				anchorCore();
				write(`docs/agents/rules/${id}.txt`, `Rule ${id}, reworded.\n`);
				expectExpired();
			},
		);

		it("expires nothing on a code edit to a deeper lib", () => {
			anchorCore();
			write(
				"scripts/lib/shared.js",
				"const ids = ['other'];\nmodule.exports = { parse: (s) => s.trim(), injectRules: ids };\n",
			);
			expectNone();
		});

		it("expires nothing on a rule a deeper lib hands injectRules by no literal", () => {
			anchorCore();
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			expectNone();
		});
	});

	describe("a core in lib/ folds the libs beside it it requires, kit libs aside (#4667)", () => {
		it("expires the core on a code edit to scripts/lib/takes-label.js", () => {
			startFrom(libCoreTree);
			write(
				TAKES_LABEL,
				'module.exports = { TRIED_WAY: "List the ways you tried." };\n',
			);
			const r = run();
			expect(r.status).toBe(0);
			expect(r.out).toMatch(
				/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/,
			);
		});

		it("expires nothing on a comment-only edit to it", () => {
			startFrom(libCoreTree);
			write(
				TAKES_LABEL,
				'// why\nmodule.exports = { TRIED_WAY: "List what you tried." };\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});

		it("expires nothing on a code edit to a kit lib it requires", () => {
			startFrom(libCoreTree);
			write(
				"scripts/lib/shell-parse.js",
				"module.exports = { parseCommand: (c) => c.trim() };\n",
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED/);
		});
	});

	describe("a core folds a .mts lib beside it, and the rule files its imports reach (#6264)", () => {
		it("expires the core on a code edit to the .mts lib", () => {
			startFrom(mtsLibCoreTree);
			write(
				MTS_LIB,
				'import { noted } from "./mts-deep.js";\nexport const trim = (s: string): string => noted(s.trimEnd());\n',
			);
			expect(run().out).toMatch(
				/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/,
			);
		});

		it("expires nothing on a comment or type-only edit to it", () => {
			startFrom(mtsLibCoreTree);
			write(
				MTS_LIB,
				'// why\nimport { noted } from "./mts-deep.js";\nexport const trim = (s: String): unknown => noted(s.trim());\n',
			);
			expect(run().out).not.toMatch(/GUARD-CHANGED|BROKEN/);
		});

		it("expires the core on a reworded rule a lib the .mts lib imports names", () => {
			startFrom(mtsLibCoreTree);
			write("docs/agents/rules/mts-deep.txt", "Deep, reworded.\n");
			expect(run().out).toMatch(
				/GUARD-CHANGED\s+scripts\/lib\/issue-create-label\.js/,
			);
		});
	});

	it("warns GUARD-GONE when a guard the census measured has gone, naming it", () => {
		startFrom(baselinedTree);
		fs.rmSync(path.join(dir, "scripts/guard-one.sh"));
		const r = run();
		expect(r.out).toMatch(/GUARD-GONE/);
		expect(r.out).toMatch(/guard-one\.sh/);
	});

	it("warns GUARD-GONE for a gone JavaScript guard without reading a malformed guard-cores manifest", () => {
		writeBaseline({
			guards: {
				...buildBaseline().guards,
				"scripts/guard-gone.js": {
					digest: "",
					verdict: "at need",
					selfSufficient: "yes",
				},
			},
		});
		write("scripts/lib/guard-cores.json", "{ not json");
		const r = run();
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/GUARD-GONE\s+scripts\/guard-gone\.js/);
	});
});

describe("re-baselining", () => {
	it("re-anchors the digests and keeps the authored verdicts", () => {
		startFrom(baselinedTree);
		write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
		expect(run().out).toMatch(/GUARD-CHANGED/);

		const r = run("--rebaseline", "--no-claim");
		expect(r.status).toBe(0);
		const next = JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8"));
		expect(next.guards["scripts/guard-two.sh"].verdict).toBe("too late");
		expect(run().out).toMatch(/OK/);
	});

	it("re-anchors the counts too", () => {
		startFrom(baselinedTree);
		skill("gamma");
		run("--rebaseline", "--no-claim");
		expect(run().out).not.toMatch(/SKILL-COUNT/);
	});

	describe("--only (mantahostels#2105)", () => {
		it("re-anchors a named guard and leaves an unnamed one still expired", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			write("scripts/guard-two.sh", "#!/bin/sh\necho rule two, reworded\n");
			const before = run().out;
			expect(before).toMatch(/guard-one\.sh/);
			expect(before).toMatch(/guard-two\.sh/);

			run("--rebaseline", "--no-claim", "--only", "scripts/guard-one.sh");

			const after = run().out;
			expect(after).not.toMatch(/guard-one\.sh/);
			expect(after).toMatch(/GUARD-CHANGED/);
			expect(after).toMatch(/guard-two\.sh/);
		});

		it("leaves the counts untouched even where they have also drifted", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			skill("gamma");
			run("--rebaseline", "--no-claim", "--only", "scripts/guard-one.sh");

			const after = run().out;
			expect(after).not.toMatch(/guard-one\.sh/);
			expect(after).toMatch(/SKILL-COUNT/);
		});

		it("re-counts the hook entries alone when named as `hooks` (#1879)", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			skill("gamma");
			const before = run().out;
			expect(before).toMatch(/HOOK-COUNT/);
			expect(before).toContain("re-anchors with --only hooks");
			expect(before).toContain("re-anchor with --only skills");

			const r = run("--rebaseline", "--no-claim", "--only", "hooks");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row\(s\) \(hooks\)/);

			const after = run().out;
			expect(after).not.toMatch(/HOOK-COUNT/);
			expect(after).toMatch(/guard-one\.sh/);
			expect(after).toMatch(/SKILL-COUNT/);
		});

		it("re-counts the skill directories alone when named as `skills` (#1879)", () => {
			startFrom(baselinedTree);
			write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
			skill("gamma");

			const r = run("--rebaseline", "--no-claim", "--only", "skills");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/1 of 1 named row\(s\) \(skills\)/);

			const after = run().out;
			expect(after).not.toMatch(/SKILL-COUNT/);
			expect(after).toMatch(/HOOK-COUNT/);
		});

		it("re-anchors a named hookCommands key and leaves an unnamed one still expired", () => {
			writeBaseline({
				hookCommands: {
					"PreToolUse scripts/h0.sh": "stale",
					"Stop scripts/h0.sh": "also stale",
				},
			});
			const before = run().out;
			expect(before).toMatch(/PreToolUse scripts\/h0\.sh/);
			expect(before).toMatch(/Stop scripts\/h0\.sh/);

			run("--rebaseline", "--no-claim", "--only", "PreToolUse scripts/h0.sh");

			const after = run().out;
			expect(after).not.toMatch(/PreToolUse scripts\/h0\.sh/);
			expect(after).toMatch(/HOOK-COMMAND/);
			expect(after).toMatch(/Stop scripts\/h0\.sh/);
		});

		it("anchors a HOOK-COMMAND-NEW key, which has no baseline row to name (mantahostels#2648)", () => {
			writeBaseline({
				hookCommands: {
					"PreToolUse scripts/h0.sh": "stale",
					"Stop scripts/h0.sh": "scripts/h0.sh",
				},
			});
			expect(run().out).toMatch(
				/HOOK-COMMAND-NEW\s+PreToolUse scripts\/h1\.sh/,
			);

			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"PreToolUse scripts/h1.sh",
			);
			expect(r.status).toBe(0);

			const after = run().out;
			expect(after).not.toMatch(/HOOK-COMMAND-NEW/);
			expect(after).toMatch(/HOOK-COMMAND\s+PreToolUse scripts\/h0\.sh/);
		});

		it("re-anchors a named poolFiles row and leaves an unnamed one still drifted", () => {
			startFrom(baselinedTree);
			write("CLAUDE.md", "x".repeat(1200));
			write("AGENTS.md", "y".repeat(700));
			const before = run().out;
			expect(before).toMatch(/CLAUDE\.md is/);
			expect(before).toMatch(/AGENTS\.md is/);

			run("--rebaseline", "--no-claim", "--only", "CLAUDE.md");

			const after = run().out;
			expect(after).not.toMatch(/CLAUDE\.md is/);
			expect(after).toMatch(/POOL-DRIFT/);
			expect(after).toMatch(/AGENTS\.md is/);
		});

		it("takes a comma-separated list of keys", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho one, reworded\n");
			write("scripts/guard-two.sh", "#!/bin/sh\necho two, reworded\n");
			run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"scripts/guard-one.sh,scripts/guard-two.sh",
			);
			expect(run().out).toMatch(/OK/);
		});

		it("is BROKEN on an empty --only", () => {
			startFrom(baselinedTree);
			const r = run("--rebaseline", "--no-claim", "--only", "");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/--only named no key/);
		});

		it("is BROKEN on a key naming no row, rather than silently re-anchoring nothing", () => {
			startFrom(baselinedTree);
			write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				"scripts/guard-onee.sh",
			);
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/no row in the baseline/);
			expect(r.out).toMatch(/scripts\/guard-onee\.sh/);
			expect(run().out).toMatch(/guard-one\.sh/);
		});
	});
});

describe("reading git rather than the working tree", () => {
	const git = (...args: string[]) => gitIn(dir, ...args);

	const committedTree = defineTemplate((at) => {
		const gitAt = (...args: string[]) => gitIn(at, ...args);
		buildTreeIn(at);
		identityRepoTemplate(at);
		gitAt("add", "-A");
		gitAt("commit", "-q", "-m", "fixture");
	});
	const commitIn = (at: string, msg: string) => {
		gitIn(at, "add", "-A");
		gitIn(at, "commit", "-q", "-m", msg);
	};
	const repoWith = (build: (at: string) => void) =>
		defineTemplate((at) => {
			committedTree.instantiate(at);
			build(at);
		});
	const anchoredWith = (build: (at: string) => void) =>
		repoWith((at) => {
			build(at);
			commitIn(at, "anchor");
		});
	const baselinedRepo = repoWith((at) => writeBaselineIn(at));
	const anchoredRepo = anchoredWith((at) => writeBaselineIn(at));
	const libCoreRepo = repoWith(anchorLibCoreIn);
	const anchoredLibCoreRepo = anchoredWith(anchorLibCoreIn);
	const anchoredMtsLibCoreRepo = anchoredWith(anchorMtsLibCoreIn);

	beforeEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
		committedTree.instantiate(dir);
	});

	it("counts the core's self-plugin and settings hooks at HEAD, not its working tree (#2442, #2572)", () => {
		const asCore = (...args: string[]) => {
			const r = runInProcess(SCRIPT, ["--root", dir, ...args], {
				env: { ...process.env, GITHUB_ACTIONS: "", WFC_SCRIPT_ROOT: dir },
			});
			return `${r.stdout}${r.stderr}`;
		};
		write("self-plugin/hooks/hooks.json", settings({ PreToolUse: 2, Stop: 1 }));
		write(".claude/settings.json", settings({ PreToolUse: 5 }));
		git("add", "-A");
		git("commit", "-q", "-m", "self-plugin");
		write(BASELINE, JSON.stringify(buildBaseline(), null, "\t"));
		asCore("--rebaseline", "--no-claim");
		write("self-plugin/hooks/hooks.json", settings({ PreToolUse: 3, Stop: 1 }));
		expect(asCore()).not.toMatch(/HOOK-COUNT/);
		git("commit", "-q", "-am", "a fourth hook");
		expect(asCore()).toMatch(
			/HOOK-COUNT\s+9 hook entries in self-plugin\/hooks\/hooks\.json and \.claude\/settings\.json against the census's 8/,
		);
	});

	it("ignores an uncommitted edit to a guard", () => {
		startFrom(baselinedRepo);
		write("scripts/guard-two.sh", "#!/bin/sh\necho reworded but unsaved\n");
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	});

	it("sees the same edit once it is committed", () => {
		startFrom(baselinedRepo);
		write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
		git("add", "-A");
		git("commit", "-q", "-m", "reword");
		expect(run().out).toMatch(/GUARD-CHANGED/);
	});

	it("--at anchors against the tree the measurement was taken on", () => {
		const measuredAt = git("rev-parse", "HEAD").trim();
		write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
		git("add", "-A");
		git("commit", "-q", "-m", "reword");
		write(BASELINE, JSON.stringify(buildBaseline(), null, "\t"));
		run("--rebaseline", "--no-claim", "--at", measuredAt);
		expect(run().out).toMatch(/GUARD-CHANGED/);
	});

	const rewordIn = (at: string, wording: string) =>
		writeIn(at, "scripts/guard-two.sh", `#!/bin/sh\necho ${wording}\n`);
	const commitGuardIn = (at: string, msg: string) =>
		gitIn(at, "commit", "-q", "-m", msg, "--", "scripts/guard-two.sh");
	const reword = (wording: string) => rewordIn(dir, wording);
	const commitGuard = (msg: string) => commitGuardIn(dir, msg);

	const DivergedBase = "base";
	const divergedRepo = defineTemplate((at) => {
		const gitAt = (...args: string[]) => gitIn(at, ...args);
		baselinedRepo.instantiate(at);
		gitAt("branch", "-m", DivergedBase);
		gitAt("checkout", "-q", "-b", "side");
		rewordIn(at, "side wording");
		commitGuardIn(at, "side");
		gitAt("checkout", "-q", DivergedBase);
		rewordIn(at, "base wording");
		commitGuardIn(at, "base");
		gitAt("checkout", "-q", "side");
	});
	const divergeOnGuard = () => {
		startFrom(divergedRepo);
		return DivergedBase;
	};

	const expectRefused = (inProgress: string, finish: string) => {
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		for (const args of [[], ["--only", "scripts/guard-two.sh"]]) {
			const r = run("--rebaseline", "--no-claim", ...args);
			expect(r.status).toBe(2);
			expect(r.out).toContain(`${inProgress}, and the commit it makes`);
			expect(r.out).toContain(
				`Make that commit first (${finish}), then re-anchor`,
			);
			expect(r.out).not.toMatch(/re-anchored/);
		}
		expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
	};

	const TwoOnly = ["--only", "scripts/guard-two.sh"];
	const expectUncommittedRefused = (args: string[], files: string) => {
		const before = fs.readFileSync(path.join(dir, BASELINE), "utf8");
		const r = run("--rebaseline", "--no-claim", ...args);
		expect(r.status).toBe(2);
		expect(r.out).not.toMatch(/in progress/);
		expect(r.out).toContain(
			`differ from HEAD, uncommitted, staged or untracked: ${files}.`,
		);
		expect(r.out).toContain(
			`Commit it first, leaving ${BASELINE} out, then re-anchor and commit ${BASELINE}`,
		);
		expect(r.out).toContain("pass --at HEAD");
		expect(fs.readFileSync(path.join(dir, BASELINE), "utf8")).toBe(before);
	};

	const expectReanchors = () => {
		const r = run("--rebaseline", "--no-claim");
		expect(r.status).toBe(0);
		expect(r.out).toMatch(/re-anchored/);
		expect(run().out).not.toMatch(/GUARD-CHANGED/);
	};

	const resolveGuard = () => {
		reword("merged wording");
		git("add", "scripts/guard-two.sh");
	};

	it("refuses to re-anchor mid-merge, writing nothing, and re-anchors once the merge commits (#6079)", () => {
		const base = divergeOnGuard();
		git("checkout", "-q", base);
		expect(() => git("merge", "-q", "side")).toThrow();
		resolveGuard();
		expectRefused("a merge is in progress (MERGE_HEAD)", "git commit");

		git("commit", "-q", "--no-edit");
		expectReanchors();
	});

	it.each([
		["CHERRY_PICK_HEAD", "cherry-pick", "git cherry-pick --continue"],
		["REVERT_HEAD", "revert", "git revert --continue"],
	])(
		"refuses to re-anchor while %s stands, naming how to finish (#6079)",
		(marker, what, finish) => {
			startFrom(baselinedRepo);
			const head = git("rev-parse", "HEAD").trim();
			fs.writeFileSync(
				git("rev-parse", "--path-format=absolute", "--git-path", marker).trim(),
				`${head}\n`,
			);
			const r = run("--rebaseline", "--no-claim");
			expect(r.status).toBe(2);
			expect(r.out).toContain(`a ${what} is in progress (${marker})`);
			expect(r.out).toContain(`(${finish})`);
		},
	);

	describe("a re-anchor before the change it measures commits (#7348)", () => {
		it.each([
			["unstaged", false],
			["staged", true],
		])(
			"refuses with a named guard's edit %s, then anchors the committed tree once it commits",
			(_how, stage) => {
				startFrom(anchoredRepo);
				reword("reworded");
				if (stage) git("add", "scripts/guard-two.sh");
				expectUncommittedRefused(TwoOnly, "scripts/guard-two.sh");
				expectUncommittedRefused([], "scripts/guard-two.sh");

				commitGuard("reword");
				expect(run("--rebaseline", "--no-claim", ...TwoOnly).status).toBe(0);
				git("commit", "-q", "-m", "re-anchor", "--", BASELINE);
				expect(run().out).not.toMatch(/GUARD-CHANGED/);
			},
		);

		it("refuses on an uncommitted lib a named core reaches", () => {
			startFrom(anchoredLibCoreRepo);
			write(
				TAKES_LABEL,
				'module.exports = { TRIED_WAY: "Say what you tried." };\n',
			);
			expectUncommittedRefused(["--only", LIB_CORE], TAKES_LABEL);
		});

		it("refuses on an uncommitted pool file the re-anchor sizes", () => {
			startFrom(anchoredRepo);
			write("CLAUDE.md", "# reworded\n");
			expectUncommittedRefused(["--only", "CLAUDE.md"], "CLAUDE.md");
		});

		it("refuses on a staged rename of a named guard, naming its old path", () => {
			startFrom(anchoredRepo);
			git("mv", "scripts/guard-two.sh", "scripts/guard-moved.sh");
			expectUncommittedRefused(TwoOnly, "scripts/guard-two.sh");
		});

		it("refuses on an untracked skill the skills count would miss at HEAD", () => {
			startFrom(anchoredRepo);
			skillIn(dir, "gamma");
			expectUncommittedRefused(
				["--only", "skills"],
				".claude/skills/gamma/SKILL.md",
			);
		});

		it("re-anchors a named row whose inputs are committed, whatever else is dirty", () => {
			startFrom(anchoredRepo);
			writeIn(dir, "scripts/guard-one.sh", "#!/bin/sh\necho one, reworded\n");
			const r = run("--rebaseline", "--no-claim", ...TwoOnly);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/re-anchored/);
		});

		it("--at HEAD anchors HEAD as it stands, dirt and all", () => {
			startFrom(anchoredRepo);
			reword("reworded");
			const r = run("--rebaseline", "--no-claim", "--at", "HEAD", ...TwoOnly);
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/re-anchored/);
		});
	});

	describe("a rebase or am stopped on a pick (#6099)", () => {
		const StagedPick =
			"a rebase is in progress (REBASE_HEAD, with the index differing from HEAD)";
		const rebaseWith = (todoEdit: string, onto: string) =>
			git(
				"-c",
				`sequence.editor=sed -i '${todoEdit}'`,
				"rebase",
				"-q",
				"-i",
				onto,
			);

		it.each([
			["the merge backend", []],
			["the apply backend", ["--apply"]],
		])(
			"refuses during a conflicted rebase on %s, unresolved and resolved, and re-anchors once it continues",
			(_backend, flags) => {
				const base = divergeOnGuard();
				expect(() => git("rebase", "-q", ...flags, base)).toThrow();
				expectRefused(StagedPick, "git rebase --continue");
				resolveGuard();
				expectRefused(StagedPick, "git rebase --continue");

				git("-c", "core.editor=true", "rebase", "--continue");
				expectReanchors();
			},
		);

		it.each([
			["a plain git am, its index still at HEAD", []],
			["a three-way git am", ["-3"]],
		])(
			"refuses during %s, and re-anchors once it continues",
			(_route, flags) => {
				const base = divergeOnGuard();
				const patch = git("format-patch", "-1", "--stdout", "side");
				git("checkout", "-q", base);
				fs.writeFileSync(path.join(dir, "side.patch"), patch);
				expect(() => git("am", "-q", ...flags, "side.patch")).toThrow();
				expectRefused(
					"an am is in progress (rebase-apply)",
					"git am --continue",
				);

				resolveGuard();
				git("am", "--continue");
				expectReanchors();
			},
		);

		it("refuses during a conflicted fixup, naming git rebase --continue", () => {
			startFrom(baselinedRepo);
			for (const wording of ["first", "second", "third"]) {
				reword(wording);
				commitGuard(wording);
			}
			expect(() => rebaseWith("2d;3s/^pick/fixup/", "HEAD~3")).toThrow();
			expectRefused(StagedPick, "git rebase --continue");
		});

		it("re-anchors at a clean edit stop, and names git commit --amend once it stages a change", () => {
			startFrom(baselinedRepo);
			reword("edited wording");
			commitGuard("edit me");
			rebaseWith("1s/^pick/edit/", "HEAD~1");
			expect(git("rev-parse", "-q", "--verify", "REBASE_HEAD").trim()).not.toBe(
				"",
			);
			expectReanchors();

			reword("amended wording");
			git("add", "scripts/guard-two.sh");
			expectRefused(StagedPick, "git commit --amend");
		});

		it("leaves a break stop's staged change to the uncommitted-input refusal (#7348)", () => {
			startFrom(baselinedRepo);
			reword("before the break");
			commitGuard("before the break");
			rebaseWith("1a break", "HEAD~1");
			reword("staged at the break");
			git("add", "scripts/guard-two.sh");
			expectUncommittedRefused([], "scripts/guard-two.sh");
			expect(run("--rebaseline", "--no-claim", "--at", "HEAD").status).toBe(0);
		});
	});

	it("ignores an uncommitted hook entry, in the counts and the command texts (#1879)", () => {
		startFrom(baselinedRepo);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		const out = run().out;
		expect(out).not.toMatch(/HOOK-COUNT/);
		expect(out).not.toMatch(/HOOK-COMMAND/);
	});

	it("--at counts the hook entries at the tree named, not the working tree (#1879)", () => {
		startFrom(baselinedRepo);
		const measuredAt = git("rev-parse", "HEAD").trim();
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		git("add", "-A");
		git("commit", "-q", "-m", "hook");
		const r = run(
			"--rebaseline",
			"--no-claim",
			"--only",
			"hooks",
			"--at",
			measuredAt,
		);
		expect(r.status).toBe(0);
		expect(run().out).toMatch(/HOOK-COUNT/);
	});

	it.each(["hooks", "skills"])(
		"refuses a --only %s --at git cannot resolve, before reading anything (#1977, #2052)",
		(key) => {
			startFrom(baselinedRepo);
			const r = run(
				"--rebaseline",
				"--no-claim",
				"--only",
				key,
				"--at",
				"nosuchrev",
			);
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/--at nosuchrev names no commit/);
			expect(r.out).not.toMatch(/unhandled error/);
		},
	);

	it("refuses a settings file git has not been told about, rather than reading it from disk (#2052)", () => {
		startFrom(baselinedRepo);
		git("rm", "-q", "--cached", ".claude/settings.json");
		git("commit", "-q", "-m", "untrack settings");
		const r = run();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/no \.claude\/settings\.json at HEAD/);
	});

	it("ignores an uncommitted skill directory, in the check and a re-anchor (#1977)", () => {
		startFrom(baselinedRepo);
		skill("gamma");
		expect(run().out).not.toMatch(/SKILL-COUNT/);
		run("--rebaseline", "--no-claim", "--only", "skills");
		git("add", "-A");
		git("commit", "-q", "-m", "skill");
		expect(run().out).toMatch(/SKILL-COUNT/);
	});

	it("--at counts the skill directories at the tree named, not the working tree (#1977)", () => {
		startFrom(baselinedRepo);
		const measuredAt = git("rev-parse", "HEAD").trim();
		skill("gamma");
		git("add", "-A");
		git("commit", "-q", "-m", "skill");
		const r = run(
			"--rebaseline",
			"--no-claim",
			"--only",
			"skills",
			"--at",
			measuredAt,
		);
		expect(r.status).toBe(0);
		expect(run().out).toMatch(/SKILL-COUNT/);
	});

	it("counts no committed directory that holds no SKILL.md (#1977)", () => {
		startFrom(baselinedRepo);
		write(".claude/skills/gamma/notes.md", "not a skill\n");
		git("add", "-A");
		git("commit", "-q", "-m", "stray dir");
		expect(run().out).not.toMatch(/SKILL-COUNT/);
	});

	it("counts at a root below the repository's top (#1977)", () => {
		startFrom(baselinedRepo);
		const sub = path.join(dir, "sub");
		fs.mkdirSync(sub);
		for (const name of fs.readdirSync(dir))
			if (name !== "sub" && name !== ".git")
				fs.renameSync(path.join(dir, name), path.join(sub, name));
		git("add", "-A");
		git("commit", "-q", "-m", "move under sub");
		const r = runInProcess(SCRIPT, ["--root", sub, "--json"], {
			env: { ...process.env, GITHUB_ACTIONS: "" },
		});
		expect(JSON.parse(r.stdout).skills.live).toMatchObject({
			own: 2,
			disabled: 1,
		});
	});

	const betaVendored = { distinct: 2, own: 1, vendored: 1, disabled: 1 };

	it("follows a committed vendored link to its committed SKILL.md (#1977)", () => {
		fs.mkdirSync(path.join(dir, ".agents/skills"), { recursive: true });
		fs.renameSync(
			path.join(dir, ".claude/skills/beta"),
			path.join(dir, ".agents/skills/beta"),
		);
		fs.symlinkSync(
			"../../.agents/skills/beta",
			path.join(dir, ".claude/skills/beta"),
		);
		git("add", "-A");
		git("commit", "-q", "-m", "vendor beta");
		writeBaseline();
		write(".agents/skills/beta/SKILL.md", "---\nname: beta\n---\n");
		expect(run("--json").json().skills.live).toEqual(betaVendored);
	});

	it("reads a committed SKILL.md link from its committed target, as the disk route does (#2369)", () => {
		fs.mkdirSync(path.join(dir, "shared"));
		fs.renameSync(
			path.join(dir, ".claude/skills/beta/SKILL.md"),
			path.join(dir, "shared/beta.md"),
		);
		fs.symlinkSync(
			"../../../shared/beta.md",
			path.join(dir, ".claude/skills/beta/SKILL.md"),
		);
		git("add", "-A");
		git("commit", "-q", "-m", "link beta's SKILL.md");
		writeBaseline();
		const counts = { distinct: 2, own: 2, vendored: 0, disabled: 1 };
		expect(run("--json").json().skills.live).toEqual(counts);
		fs.rmSync(path.join(dir, ".git"), { recursive: true });
		expect(run("--json").json().skills.live).toEqual(counts);
	});

	it.each([
		[
			"a relative",
			(outside: string) =>
				path.relative(
					path.join(dir, ".claude/skills"),
					path.join(outside, "beta"),
				),
		],
		["an absolute", (outside: string) => path.join(outside, "beta")],
	])(
		"reads %s vendored link leaving the repo from disk, as the disk route does (#2369)",
		(_, target) => {
			const outside = fs.mkdtempSync(path.join(os.tmpdir(), "instr-outside-"));
			try {
				fs.renameSync(
					path.join(dir, ".claude/skills/beta"),
					path.join(outside, "beta"),
				);
				fs.symlinkSync(target(outside), path.join(dir, ".claude/skills/beta"));
				git("add", "-A");
				git("commit", "-q", "-m", "vendor beta from outside");
				writeBaseline();
				expect(run("--json").json().skills.live).toEqual(betaVendored);
				fs.rmSync(path.join(dir, ".git"), { recursive: true });
				expect(run("--json").json().skills.live).toEqual(betaVendored);
			} finally {
				fs.rmSync(outside, { recursive: true, force: true });
			}
		},
	);

	it("follows a vendored link whose target is itself a link (#2369)", () => {
		fs.mkdirSync(path.join(dir, ".agents/skills"), { recursive: true });
		fs.renameSync(
			path.join(dir, ".claude/skills/beta"),
			path.join(dir, ".agents/skills/beta-v1"),
		);
		fs.symlinkSync("beta-v1", path.join(dir, ".agents/skills/beta"));
		fs.symlinkSync(
			"../../.agents/skills/beta",
			path.join(dir, ".claude/skills/beta"),
		);
		git("add", "-A");
		git("commit", "-q", "-m", "vendor beta through a second link");
		writeBaseline();
		expect(run("--json").json().skills.live).toEqual(betaVendored);
	});

	describe("--touched-by, the post-commit notice (#1810)", () => {
		const commit = (msg: string) => commitIn(dir, msg);

		it("names a measured guard the commit changed, and the row to re-anchor", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toMatch(/too late/);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
			expect(r.out).toContain("one aimed at what you changed");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("names a measured guard a merge brought in from its second parent (#6345)", () => {
			startFrom(anchoredRepo);
			git("checkout", "-qb", "side");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			git("checkout", "-q", "-");
			write("docs/note.md", "unrelated\n");
			commit("unrelated");
			git("merge", "--no-ff", "-q", "-m", "merge side", "side");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
		});

		it("owes every change since the anchor where the row was stale before the commit", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho a neighbour's reword\n");
			commit("neighbour");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded again\n");
			commit("reword");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				"every change since its row was anchored, which was already stale before this commit",
			);
		});

		it("says nothing of a guard another commit left stale", () => {
			startFrom(anchoredRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			write("CLAUDE.md", "x".repeat(5000));
			commit("unrelated");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/^OK: /m);
			expect(r.out).not.toMatch(/GUARD-CHANGED/);
		});

		it("says nothing where the commit left a guard's bytes as anchored", () => {
			startFrom(baselinedRepo);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("reword");
			run("--rebaseline", "--no-claim", "--only", "scripts/guard-two.sh");
			commit("re-anchor");
			expect(run("--touched-by", "HEAD~1").out).toMatch(/^OK: /m);
		});

		it("names a measured guard whose rule file the commit reworded, and through which file (#1914)", () => {
			write("scripts/guard-two.sh", '#!/bin/sh\necho "$(rule_text two)"\n');
			write("docs/agents/rules/two.txt", "Rule two.\n");
			writeBaseline();
			commit("anchor");
			write("docs/agents/rules/two.txt", "Rule two, reworded.\n");
			commit("reword the rule");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
			expect(r.out).toContain(
				"scripts/guard-two.sh (through docs/agents/rules/two.txt)",
			);
			expect(r.out).toContain("--rebaseline --only scripts/guard-two.sh");
			expect(r.out).not.toMatch(/guard-one\.sh/);
		});

		it("names a measured wrapper whose core the commit changed, and through which file (#3129)", () => {
			write(
				"scripts/guard-three.js",
				'const { decide } = require("./lib/three.js");\nrun({ decide });\n',
			);
			write(
				"scripts/lib/three.js",
				"module.exports = { decide: () => null };\n",
			);
			writeBaseline({
				guards: {
					...buildBaseline().guards,
					"scripts/guard-three.js": {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			});
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write(
				"scripts/lib/three.js",
				'module.exports = { decide: () => ({ deny: "no" }) };\n',
			);
			commit("change the core");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-three\.js/);
			expect(r.out).toContain(
				"scripts/guard-three.js (through scripts/lib/three.js)",
			);
			expect(r.out).toContain("--rebaseline --only scripts/guard-three.js");
		});

		it("says nothing where the commit reached a guard's closure but moved no digest (#5955)", () => {
			write(
				"scripts/guard-three.js",
				'const { decide } = require("./lib/three.js");\nrun({ decide });\n',
			);
			write(
				"scripts/lib/three.js",
				"module.exports = { decide: () => null };\n",
			);
			writeBaseline({
				guards: {
					...buildBaseline().guards,
					"scripts/guard-three.js": {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			});
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write("scripts/guard-two.sh", "#!/bin/sh\necho a neighbour reword\n");
			commit("neighbour");
			write(
				"scripts/lib/three.js",
				"// Decides nothing yet.\nmodule.exports = { decide: () => null };\n",
			);
			commit("comment the core");
			const commented = run("--touched-by", "HEAD").out;
			expect(commented).toMatch(/^OK: /m);
			expect(commented).not.toContain("went unchecked");
			write(
				"scripts/guard-two.sh",
				"#!/bin/sh\n# A comment.\necho a neighbour reword\n",
			);
			commit("comment the stale guard");
			expect(run("--touched-by", "HEAD").out).toMatch(/^OK: /m);
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			write(
				"scripts/lib/three.js",
				"// Still decides nothing.\nmodule.exports = { decide: () => null };\n",
			);
			commit("reword one, comment the other");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toContain("WARN: 1 census row this commit expired");
			expect(r.out).not.toContain("guard-three.js");
		});

		it("names a guard a root commit changed, reading no parent from disk (#5955)", () => {
			startFrom(anchoredRepo);
			git("checkout", "-q", "--orphan", "fresh");
			write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
			commit("a root commit");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-two\.sh/);
		});

		it("names a measured wrapper whose closure the commit changed only deep inside (#5943)", () => {
			write(
				"scripts/guard-three.js",
				'const { decide } = require("./lib/three.js");\nrun({ decide });\n',
			);
			write(
				"scripts/lib/three.js",
				'const { refusal } = require("./deep.js");\nmodule.exports = { decide: () => refusal() };\n',
			);
			write(
				"scripts/lib/deep.js",
				'module.exports = { refusal: () => readRuleTextOr("deep", "x") };\n',
			);
			write("docs/agents/rules/deep.txt", "Deep.\n");
			write("docs/agents/rules/deeper.txt", "Deeper.\n");
			writeBaseline({
				guards: {
					...buildBaseline().guards,
					"scripts/guard-three.js": {
						digest: "",
						verdict: "at need",
						selfSufficient: "yes",
					},
				},
			});
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write(
				"scripts/lib/deep.js",
				'module.exports = { refusal: () => readRuleTextOr("deeper", "x") };\n',
			);
			commit("print the deeper rule");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toContain(
				"scripts/guard-three.js (through scripts/lib/deep.js)",
			);
			expect(r.out).toContain("--rebaseline --only scripts/guard-three.js");
		});

		it("names a measured lib/ core whose sibling lib the commit changed (#4667)", () => {
			startFrom(anchoredLibCoreRepo);
			write(
				TAKES_LABEL,
				'module.exports = { TRIED_WAY: "List the ways you tried." };\n',
			);
			commit("change the sibling");
			const r = run("--touched-by", "HEAD");
			expect(r.out).toContain(
				`${LIB_CORE} (through scripts/lib/takes-label.js)`,
			);
			expect(r.out).toContain(`--rebaseline --only ${LIB_CORE}`);
		});

		it("names a measured lib/ core through a script its sibling spawns (#6488)", () => {
			startFrom(libCoreRepo);
			write(
				TAKES_LABEL,
				'const JUDGE = path.join(__dirname, "..", "judge.js");\nmodule.exports = { TRIED_WAY: "List what you tried.", judge: () => spawnSync(process.execPath, [JUDGE]) };\n',
			);
			write("scripts/judge.js", 'console.log("judged");\n');
			run("--rebaseline", "--no-claim");
			commit("anchor");
			write("scripts/judge.js", 'console.log("judged again");\n');
			commit("change the spawned script");
			expect(run("--touched-by", "HEAD").out).toContain(
				`${LIB_CORE} (through scripts/judge.js)`,
			);
		});

		describe("a row's payloads replay where an unhashed input changed (#7020)", () => {
			const Words = "scripts/lib/words.json";
			const buildPrinting = (expr: string) => ({
				argv: ["node", "-e", `process.stdout.write(String(${expr}))`],
				stdin: "",
			});
			const anchorPayloads = (payloads: unknown) => {
				write(
					TAKES_LABEL,
					'const { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: "List what you tried, " + word };\n',
				);
				write(Words, '{ "word": "one" }\n');
				commit("feed the row");
				expect(run("--rebaseline", "--no-claim").status).toBe(0);
				const live = JSON.parse(
					fs.readFileSync(path.join(dir, BASELINE), "utf8"),
				);
				live.guards[LIB_CORE].payloads = payloads;
				write(BASELINE, JSON.stringify(live, null, "\t"));
				commit("anchor");
			};
			const payloadSet = [
				{
					name: "word",
					...buildPrinting('require("./scripts/lib/words.json").word'),
				},
				{
					name: "parsed",
					...buildPrinting(
						'require("./scripts/lib/shell-parse.js").parseCommand("x")',
					),
				},
			];

			it("names a row whose payload prints differently through a data file it requires", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(Words, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(
					/GUARD-OUTPUT-MOVED\s+scripts\/lib\/issue-create-label\.js/,
				);
				expect(r.out).toContain(
					`payload word prints differently at HEAD than at its parent, through ${Words}`,
				);
				expect(r.out).not.toMatch(/GUARD-CHANGED/);
				expect(r.out).toContain("no re-anchor is owed");
			});

			it("names a row whose payload prints differently through a root file a lib reads root-relative (#7479)", () => {
				startFrom(libCoreRepo);
				write(
					"scripts/lib/shell-parse.js",
					'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.cwd();\nmodule.exports = { parseCommand: (c) => c, name: () => JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).name };\n',
				);
				write("package.json", '{ "name": "one" }\n');
				anchorPayloads([
					{
						name: "named",
						...buildPrinting('require("./scripts/lib/shell-parse.js").name()'),
					},
				]);
				write("package.json", '{ "name": "two" }\n');
				commit("rename the package");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					"payload named prints differently at HEAD than at its parent, through package.json",
				);
			});

			it("names a row whose payload prints differently through a nested file a lib reads root-relative (#7592)", () => {
				startFrom(libCoreRepo);
				write(
					"scripts/lib/shell-parse.js",
					'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.cwd();\nmodule.exports = { parseCommand: (c) => c, name: () => JSON.parse(fs.readFileSync(path.join(root, ".claude-plugin", "plugin.json"), "utf8")).name };\n',
				);
				write(".claude-plugin/plugin.json", '{ "name": "one" }\n');
				anchorPayloads([
					{
						name: "named",
						...buildPrinting('require("./scripts/lib/shell-parse.js").name()'),
					},
				]);
				expect(
					JSON.parse(fs.readFileSync(path.join(dir, BASELINE), "utf8"))
						.reachReads,
				).toContain(".claude-plugin/plugin.json");
				write(".claude-plugin/plugin.json", '{ "name": "two" }\n');
				commit("rename the plugin");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					"payload named prints differently at HEAD than at its parent, through .claude-plugin/plugin.json",
				);
			});

			it("names a row whose payload prints differently through a root-relative file the commit creates (#7592)", () => {
				startFrom(libCoreRepo);
				write(
					"scripts/lib/shell-parse.js",
					'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.cwd();\nconst at = path.join(root, ".claude-plugin", "plugin.json");\nmodule.exports = { parseCommand: (c) => c, name: () => (fs.existsSync(at) ? "named" : "none") };\n',
				);
				write(
					"scripts/lib/shell-parse.js",
					'const fs = require("node:fs");\nconst path = require("node:path");\nconst root = process.cwd();\nmodule.exports = { parseCommand: (c) => c, name: () => (fs.existsSync(path.join(root, ".claude-plugin", "plugin.json")) ? "named" : "none") };\n',
				);
				anchorPayloads([
					{
						name: "named",
						...buildPrinting('require("./scripts/lib/shell-parse.js").name()'),
					},
				]);
				write(".claude-plugin/plugin.json", "{}\n");
				commit("create the plugin manifest");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					"payload named prints differently at HEAD than at its parent, through .claude-plugin/plugin.json",
				);
			});

			it("flags a root-relative read the anchors have not recorded, until --only reachReads records it (#7592)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write("docs/data.json", "{}\n");
				write(
					"scripts/lib/shell-parse.js",
					'const path = require("node:path");\nmodule.exports = { parseCommand: (c) => c, at: (root) => path.join(root, "docs", "data.json") };\n',
				);
				commit("read a nested file root-relative");
				const touchedBy = run("--touched-by", "HEAD");
				expect(touchedBy.out).toMatch(/REACH-READS-MOVED/);
				expect(touchedBy.out).toContain("+docs/data.json");
				expect(touchedBy.out).toContain("--rebaseline --only reachReads");
				expect(run().out).toMatch(/REACH-READS-MOVED/);
				expect(
					run("--rebaseline", "--only", "reachReads", "--no-claim").status,
				).toBe(0);
				expect(run().out).not.toMatch(/REACH-READS-MOVED/);
			});

			it("names a row whose payload prints differently through the program its argv runs (#7479)", () => {
				startFrom(libCoreRepo);
				write(
					"scripts/run-payload.js",
					'const { say } = require("./lib/run-kit.js");\nprocess.stdout.write(say());\n',
				);
				write(
					"scripts/lib/run-kit.js",
					'module.exports = { say: () => "one" };\n',
				);
				anchorPayloads([
					{ name: "ran", argv: ["node", "scripts/run-payload.js"], stdin: "" },
				]);
				write(
					"scripts/lib/run-kit.js",
					'module.exports = { say: () => "two" };\n',
				);
				commit("change the payload's program kit");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					"payload ran prints differently at HEAD than at its parent, through scripts/lib/run-kit.js",
				);
			});

			it("names a reached row with no payloads beside an expired one (#7476)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write("scripts/guard-one.sh", "#!/bin/sh\necho rule one, reworded\n");
				write(Words, '{ "word": "two" }\n');
				commit("reword a guard and change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.out).toMatch(/GUARD-CHANGED\s+scripts\/guard-one\.sh/);
				expect(r.out).toContain(
					`carries no payloads, so went unchecked: ${LIB_CORE}.`,
				);
			});

			it("replays nothing where the commit reached the row only through a lib its digest hashes", () => {
				startFrom(libCoreRepo);
				anchorPayloads([
					{
						name: "bytes",
						...buildPrinting(
							`require("node:fs").readFileSync("${TAKES_LABEL}", "utf8").length`,
						),
					},
				]);
				write(
					TAKES_LABEL,
					'// The label text.\nconst { word } = require("./words.json");\nmodule.exports = { TRIED_WAY: "List what you tried, " + word };\n',
				);
				commit("comment the hashed lib");
				const r = run("--touched-by", "HEAD");
				expect(r.out).toMatch(/^OK: /m);
				expect(r.out).not.toMatch(/GUARD-OUTPUT-MOVED/);
			});

			it("names a row whose payload prints differently through a kit lib", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(
					"scripts/lib/shell-parse.js",
					'module.exports = { parseCommand: (c) => c + "!" };\n',
				);
				commit("change the kit lib");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					"payload parsed prints differently at HEAD than at its parent, through scripts/lib/shell-parse.js",
				);
			});

			it("says nothing where every payload prints as before", () => {
				startFrom(libCoreRepo);
				anchorPayloads(payloadSet);
				write(Words, '{ "word": "one", "unread": true }\n');
				commit("change the data unread");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toMatch(/^OK: /m);
				expect(r.out).not.toContain("went unchecked");
			});

			it("reports BROKEN on a payload with no argv", () => {
				startFrom(libCoreRepo);
				anchorPayloads([{ name: "word", stdin: "" }]);
				write(Words, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(2);
				expect(r.out).toMatch(/BROKEN/);
				expect(r.out).toContain(
					`${LIB_CORE}'s payload 1 (word) has no argv of strings (a row's payloads are a list of { name, argv, stdin, env?, files?, mask? }:`,
				);
				expect(r.out).toContain(`Fix the payload in ${BASELINE}.`);
			});

			it("names a reached row with no payloads as unchecked in its OK line (#7476)", () => {
				startFrom(libCoreRepo);
				anchorPayloads(undefined);
				write(Words, '{ "word": "two" }\n');
				commit("change the data");
				const r = run("--touched-by", "HEAD");
				expect(r.status).toBe(0);
				expect(r.out).toContain(
					`1 row it reached only through a lib or data file the digest leaves out carries no payloads, so went unchecked: ${LIB_CORE}.`,
				);
			});
		});

		it("names a measured lib/ core through a .mts lib its sibling imports from (#6264)", () => {
			startFrom(anchoredMtsLibCoreRepo);
			write(
				"scripts/lib/mts-deep.js",
				"module.exports = { noted: (s) => s };\n",
			);
			commit("change the lib the .mts lib imports");
			expect(run("--touched-by", "HEAD").out).toContain(
				`${LIB_CORE} (through scripts/lib/mts-deep.js)`,
			);
		});

		it("names a measured lib/ core whose .mts sibling the commit changed (#6264)", () => {
			startFrom(anchoredMtsLibCoreRepo);
			write(
				MTS_LIB,
				'import { noted } from "./mts-deep.js";\nexport const trim = (s: string): string => noted(s.trimEnd());\n',
			);
			commit("change the .mts sibling");
			expect(run("--touched-by", "HEAD").out).toContain(
				`${LIB_CORE} (through ${MTS_LIB})`,
			);
		});

		it("says nothing where the commit reworded a rule file no measured guard prints (#1914)", () => {
			write("docs/agents/rules/other.txt", "Another rule.\n");
			writeBaseline();
			commit("anchor");
			write("docs/agents/rules/other.txt", "Another rule, reworded.\n");
			commit("reword the rule");
			expect(run("--touched-by", "HEAD").out).toMatch(/^OK: /m);
		});

		it("names a measured guard the commit deleted", () => {
			startFrom(anchoredRepo);
			git("rm", "-q", "scripts/guard-one.sh");
			git("commit", "-q", "-m", "retire");
			const r = run("--touched-by", "HEAD");
			expect(r.status).toBe(0);
			expect(r.out).toMatch(/GUARD-GONE\s+scripts\/guard-one\.sh/);
			expect(r.out).toContain(
				"scripts/guard-one.sh is gone: drop its row with  node scripts/check-instruction-surface.js --rebaseline --only scripts/guard-one.sh",
			);
			expect(r.out).not.toContain("feed it its payload");
		});

		it("is BROKEN beside --rebaseline", () => {
			startFrom(anchoredRepo);
			const r = run("--rebaseline", "--no-claim", "--touched-by", "HEAD");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/does not combine with --rebaseline/);
		});

		it.each([
			["cat-file", "git cat-file --batch of scripts/guard-two.sh"],
			["ls-tree", "git ls-tree HEAD"],
		])(
			"is BROKEN past its ceiling on a hung `%s`, naming the git read it killed (#2210, #3167)",
			(word, read) => {
				startFrom(anchoredRepo);
				write("scripts/guard-two.sh", "#!/bin/sh\necho reworded\n");
				commit("reword");
				const hung = writeFaultyGit({ words: [word] }, { sleep: 30 });
				try {
					const r = runInProcess(
						SCRIPT,
						["--root", dir, "--touched-by", "HEAD"],
						{
							env: {
								...process.env,
								GITHUB_ACTIONS: "",
								WFC_GIT: hung.git,
								WFC_TOUCHED_BY_CEILING_MS: "1500",
								WFC_STEP_MS: "1",
							},
						},
					);
					expect(r.status).toBe(2);
					expect(`${r.stdout}${r.stderr}`).toContain(
						`--touched-by passed its 1.5s ceiling waiting on ${read}, and killed it`,
					);
				} finally {
					fs.rmSync(hung.dir, { recursive: true, force: true });
				}
			},
		);

		it("is BROKEN on a revision git cannot resolve", () => {
			startFrom(baselinedRepo);
			const r = run("--touched-by", "no-such-rev");
			expect(r.status).toBe(2);
			expect(r.out).toMatch(/git cannot list what no-such-rev changed/);
		});
	});
});

describe("when it cannot run at all", () => {
	const AtPair = "--at anchors against the tree the measurement was taken on";
	const OnlyPair = "--only names a conditioned hook by its whole key";
	it.each([
		{ flag: "--at", args: ["--at", "HEAD"], advice: true, pair: AtPair },
		{
			flag: "--only",
			args: ["--only", "hooks"],
			advice: false,
			pair: OnlyPair,
		},
		{ flag: "--no-claim", args: ["--no-claim"], advice: false, pair: OnlyPair },
	])(
		"refuses $args outside --rebaseline as a usage error naming --rebaseline; its pair is $pair (#6329)",
		({ flag, args, advice }) => {
			const r = run(...args);
			expect(r.status).toBe(2);
			expect(r.out).toContain(
				`${flag} shapes a re-anchor, so it takes --rebaseline.`,
			);
			expect(r.out.includes("git worktree add")).toBe(advice);
		},
	);

	it("refuses --at beside --touched-by as a re-anchor --touched-by never runs, never sending it to --rebaseline (#6666)", () => {
		const r = run("--touched-by", "HEAD", "--at", "HEAD");
		expect(r.status).toBe(2);
		expect(r.out).toContain(
			"--at shapes a re-anchor, which --touched-by never runs",
		);
		expect(r.out).not.toContain("takes --rebaseline");
	});

	it("is BROKEN with no baseline", () => {
		const r = run();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(/BROKEN/);
	});

	it("is BROKEN on an unreadable baseline", () => {
		startFrom(baselinedTree);
		write(BASELINE, "{ not json");
		expect(run().status).toBe(2);
	});

	it("is BROKEN on a baseline missing a section, and names it", () => {
		write(BASELINE, JSON.stringify({ measuredAt: {} }));
		const r = run();
		expect(r.status).toBe(2);
		expect(r.out).toMatch(
			/missing poolFiles, poolRules, hooks, hookCommands, skills, guards/,
		);
	});
});

describe("the json envelope", () => {
	it("carries the live and baselined figures side by side", () => {
		startFrom(baselinedTree);
		write(".claude/settings.json", settings({ PreToolUse: 3, Stop: 1 }));
		const j = run("--json").json();
		expect(j.outcome).toBe("WARN");
		expect(j.hooks).toMatchObject({
			live: { total: 4 },
			baseline: { total: 3 },
		});
	});
});

describe("a git that will not answer (#3068)", () => {
	it("is BROKEN, never read as a tree that is no git repo", () => {
		startFrom(baselinedTree);
		const exitsOne = path.join(dir, "git");
		fs.writeFileSync(exitsOne, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
		const r = runInProcess(SCRIPT, ["--root", dir, "--rebaseline"], {
			env: { ...process.env, GITHUB_ACTIONS: "", WFC_GIT: exitsOne },
		});
		expect(r.status).toBe(2);
		expect(`${r.stdout}${r.stderr}`).toMatch(/BROKEN[\s\S]*--git-dir failed/);
	});
});
