// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	Core,
	CoreDecision as Decision,
	LoadedCore,
	UnloadedCore,
} from "./core-contract.js";
import { loadCores } from "./guard-core-load.js";
import { dispatchAdmitted, isRowForTool } from "./guard-core-testkit.ts";
import {
	corePath,
	isAdmitted,
	parseManifest,
	readDispatchRows,
} from "./guard-cores.js";
import { admittedCores } from "./guard-dispatch.js";
import { readGuardErrorsLog } from "./guard-errors-log-testkit.ts";
import { hostAdapters } from "./guard-host-ports.js";
import { dispatch } from "./guard-judge.js";
import { writeLatches } from "./guard-render.js";
import { readHookPersistChars } from "./rule-emission.js";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";

const require = createRequire(import.meta.url);
// #6718
const shellParse: typeof import("./shell-parse.js") = require("./shell-parse.js");
const {
	memoScriptParse,
}: typeof import("./script-parse-memo.mts") = require("./script-parse-memo.mts");

let dir: string;
let store: string;
let logs: string[];

beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-")));
	store = path.join(dir, "rules");
	fs.mkdirSync(store);
	vi.stubEnv("WFC_RULES_DIR", store);
	logs = [];
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(dir, { recursive: true, force: true });
});

const fragment = (id: string, size = 20) =>
	fs.writeFileSync(path.join(store, `${id}.txt`), `${id} `.padEnd(size, "x"));
const readText = (id: string) =>
	fs.readFileSync(path.join(store, `${id}.txt`), "utf8");

const buildCore = (
	name: string,
	decide: LoadedCore["decide"],
	over: Partial<LoadedCore> = {},
): LoadedCore => ({
	name,
	core: `${name}.js`,
	tools: "Bash",
	failure: "open",
	field: "command",
	noun: "command",
	decide,
	...over,
});

const answers = (d: Decision | null) => () => d;

// guess, #4126
const tightCap = 300;

const buildPayload = (over: Record<string, unknown> = {}) => ({
	session_id: "s1",
	tool_name: "Bash",
	tool_input: { command: "ls" },
	...over,
});

const buildEnv = (
	p: Record<string, unknown>,
	{ disabled = [] as string[], persistChars = 10_000 } = {},
) => ({
	payload: p,
	root: dir,
	adapters: {
		...hostAdapters(dir, (w) => logs.push(`entry\t${w}`)),
		fallbackCwd: dir,
	},
	logFor: (name: string) => (what: string) => logs.push(`${name}\t${what}`),
	disabled: (name: string) => disabled.includes(name),
	persistChars: () => persistChars,
});

function run(
	cores: Core[],
	{
		p = buildPayload(),
		...host
	}: {
		p?: Record<string, unknown>;
		disabled?: string[];
		persistChars?: number;
	} = {},
) {
	const r = dispatchAdmitted(cores, buildEnv(p, host));
	for (const set of r.latches)
		writeLatches({ root: dir, payload: p, log: set.log }, set.latches);
	return r.output;
}

describe("a passing core's steps (#8280)", () => {
	const step = () => {
		throw new Error("ran in the dispatch");
	};
	const passing = buildCore("p", () => ({ passSteps: [step] }));

	it("hands them back unrun, with no output", () => {
		const r = dispatchAdmitted([passing], buildEnv(buildPayload()));
		expect(r.output).toBeNull();
		expect(r.stepSets.map((s) => s.passSteps)).toEqual([[step]]);
		expect(logs).toEqual([]);
	});

	it("hands back none where another core refuses the call", () => {
		const r = dispatchAdmitted(
			[passing, buildCore("a", answers({ deny: "why a" }))],
			buildEnv(buildPayload()),
		);
		expect(r.output?.permissionDecision).toBe("deny");
		expect(r.stepSets).toEqual([]);
	});
});

describe("the merge (vendor §PreToolUse decision control)", () => {
	it("refuses where any core refused, with every refusal's reason, keeping a passing core's context", () => {
		expect(
			run([
				buildCore("r", answers({ context: "r says" })),
				buildCore("a", answers({ deny: "why a" })),
				buildCore("b", answers({ deny: "why b" })),
			]),
		).toEqual({
			permissionDecision: "deny",
			permissionDecisionReason: "why a\n\nwhy b",
			additionalContext: "r says",
		});
	});

	it("carries every context beside the permission, and says nothing of nothing", () => {
		expect(
			run([
				buildCore("a", answers({ context: "one" })),
				buildCore("b", answers({ deny: "no" })),
				buildCore("c", answers({ context: "two" })),
			]),
		).toEqual({
			permissionDecision: "deny",
			permissionDecisionReason: "no",
			additionalContext: "one\n\ntwo",
		});
		expect(run([buildCore("a", answers(null))])).toBeNull();
	});
});

describe("a refused Bash call that chains several commands (#7513)", () => {
	const notice =
		"Nothing in this command ran: the refusal dropped all of it, the steps no guard named included. Rerun those too, not just the corrected step.";
	const refusing = [buildCore("a", answers({ deny: "why a" }))];
	const pre = (command: string, over: Record<string, unknown> = {}) =>
		buildPayload({
			hook_event_name: "PreToolUse",
			tool_input: { command },
			...over,
		});

	it.each([
		["an && chain", "python3 edit.py && npx biome check --write a.ts"],
		["a substitution beside a chained step", "cd x && echo $(date)"],
		["a ; list", "cd x; git commit -m m"],
		["a pipeline", "git log | head"],
		["a bash -c string's chain (#7677)", 'bash -c "a && b"'],
		["an sh -c string's list (#7677)", "sh -c 'a; b'"],
		["an eval string's chain (#7677)", 'eval "a && b"'],
		[
			"an assignment before a command (#7677)",
			"x=1; git update-ref refs/heads/main HEAD~1",
		],
		["a command run from a variable (#7677)", 'x="gh pr create --fill"; $x'],
	])("says nothing in %s ran", (_, command) => {
		expect(run(refusing, { p: pre(command) })?.permissionDecisionReason).toBe(
			`why a\n\n${notice}`,
		);
	});

	it("adds it once beneath every core's refusal", () => {
		expect(
			run([...refusing, buildCore("b", answers({ deny: "why b" }))], {
				p: pre("a && b"),
			})?.permissionDecisionReason,
		).toBe(`why a\n\nwhy b\n\n${notice}`);
	});

	it.each([
		["a lone command", pre("npx biome check a.ts"), "Bash"],
		["a lone command with a substitution", pre("echo $(date)"), "Bash"],
		[
			"a lone command with a quoted substitution (#7677)",
			pre('gh issue edit 5 --body "$(cat b.md)"'),
			"Bash",
		],
		[
			"a lone command with a quoted backtick (#7677)",
			pre('echo "`date`" > x'),
			"Bash",
		],
		[
			"a lone command with a backtick (#7677)",
			pre("find / -name `echo x`"),
			"Bash",
		],
		["a one-step bash -c string (#7677)", pre('bash -c "a"'), "Bash"],
		[
			"a bash -c chain inside a quoted substitution (#7677)",
			pre("echo \"$(bash -c 'a; b')\""),
			"Bash",
		],
		["an assignment prefixing a command (#7677)", pre("x=1 cmd"), "Bash"],
		["a lone for loop (#7677)", pre("for i in 1 2; do echo $i; done"), "Bash"],
		["a lone brace group (#7677)", pre("{ a; }"), "Bash"],
		["a lone case (#7677)", pre("case x in y) a;; esac"), "Bash"],
		["a redirected loop (#7677)", pre("for f in *; do a; done > out"), "Bash"],
		["a heredoc body", pre("python3 - <<EOF\na; b\nEOF"), "Bash"],
		[
			"a PostToolUse block",
			pre("a && b", { hook_event_name: "PostToolUse" }),
			"Bash",
		],
		["a tool other than Bash", pre("a && b", { tool_name: "Write" }), "Write"],
	])("leaves %s's refusal as written", (_, p, tools) => {
		const core = buildCore("a", answers({ deny: "why a" }), { tools });
		expect(run([core], { p })?.permissionDecisionReason).toBe("why a");
	});

	it("says it where the command will not parse", () => {
		vi.spyOn(shellParse, "countSteps").mockImplementation(() => {
			throw new Error("unparseable");
		});
		expect(
			run(refusing, { p: pre("npx biome check a.ts") })
				?.permissionDecisionReason,
		).toBe(`why a\n\n${notice}`);
	});

	it("leaves a chained call no core refused alone", () => {
		expect(
			run([buildCore("a", answers({ context: "note" }))], {
				p: pre("a && b"),
			}),
		).toEqual({ additionalContext: "note" });
	});
});

describe("a context's and a deny's own latches", () => {
	const readLatched = () => {
		const markers = path.join(dir, ".claude/tmp/markers");
		return fs.existsSync(markers)
			? fs.readdirSync(markers).filter((f) => f.includes("mine"))
			: [];
	};

	it.each([
		[{ context: "said" }, { additionalContext: "said" }],
		[
			{ deny: "no" },
			{ permissionDecision: "deny", permissionDecisionReason: "no" },
		],
	])("writes %j's latches once it is out", (said, out) => {
		const latchWrites = [{ name: "warn.mine", text: "" }];
		expect(run([buildCore("a", answers({ ...said, latchWrites }))])).toEqual(
			out,
		);
		expect(readLatched()).toEqual([".rule-injected-warn.mine-main-s1"]);
	});

	it("writes no latch for a context the room drops", () => {
		const latchWrites = [{ name: "warn.mine", text: "" }];
		run([buildCore("a", answers({ context: "x".repeat(500), latchWrites }))], {
			persistChars: tightCap,
		});
		expect(readLatched()).toEqual([]);
	});

	it("writes no latch for a prelude the room drops", () => {
		const latchWrites = [{ name: "warn.mine", text: "" }];
		run(
			[
				buildCore(
					"a",
					answers({
						injectRules: [],
						prelude: "p".repeat(500),
						latchAfter: "mine",
						latchWrites,
					}),
				),
			],
			{ persistChars: tightCap },
		);
		expect(readLatched()).toEqual([]);
	});
});

describe("every enabled core runs, none stopping the rest", () => {
	it("hands one core's deny and the next core's rule in one output", () => {
		fragment("alpha");
		expect(
			run([
				buildCore("a", answers({ deny: "refused by a" })),
				buildCore("b", answers({ injectRules: ["alpha"] })),
			]),
		).toEqual({
			permissionDecision: "deny",
			permissionDecisionReason: "refused by a",
			additionalContext: readText("alpha"),
		});
	});

	it("computes a script parse once for all of one dispatch's cores (#6718)", () => {
		let parses = 0;
		const parse = () => {
			memoScriptParse(
				["bash -c script", [], null],
				() => {
					parses += 1;
				},
				() => false,
			);
			return null;
		};
		run([buildCore("a", parse), buildCore("b", parse), buildCore("c", parse)]);
		expect(parses).toBe(1);
		run([buildCore("a", parse)]);
		expect(parses).toBe(2);
	});

	it("joins the cores' contexts in manifest order, each latched as its own", () => {
		fragment("alpha");
		fragment("beta");
		const cores = [
			buildCore("a", answers({ injectRules: ["alpha"], prelude: "a says" })),
			buildCore("b", answers({ injectRules: ["beta"] })),
		];
		expect(run(cores)?.additionalContext).toBe(
			`a says\n\n${readText("alpha")}\n\n${readText("beta")}`,
		);
		expect(run(cores)?.additionalContext).toBe("a says");
	});

	it("runs a core narrowed by `if` only on a call a clause admits (#3224)", () => {
		const narrowed = [
			buildCore("a", answers({ deny: "refused by a" }), {
				if: ["Bash(git *)"],
			}),
		];
		expect(run(narrowed)).toBeNull();
		expect(
			run(narrowed, {
				p: buildPayload({ tool_input: { command: "cd x && git status" } }),
			})?.permissionDecision,
		).toBe("deny");
	});

	const ghNarrowed = readDispatchRows("PreToolUse")
		.filter((r) => r.if?.some((c) => /\bgh /.test(c)))
		.map((r) => r.name);

	it.each([
		'bash -c "gh issue edit 5 --body x"',
		"bash -c '\"gh\" issue edit 5 --body x'",
		"bash -c \"'gh' issue edit 5 --body x\"",
		"bash -c 'g\"\"h issue edit 5 --body x'",
	])(
		"dispatches every gh-narrowed core on a -c script's gh call (#6668): %j",
		(command) => {
			const call = buildPayload({ tool_input: { command } });
			expect(ghNarrowed).toContain("guard-issue-body");
			expect(
				admittedCores("PreToolUse", call)
					.map((c) => c.name)
					.filter((n) => ghNarrowed.includes(n)),
			).toEqual(ghNarrowed);
		},
	);

	it("admits every core of the tool when an if clause throws, where an admitting clause alone admits a narrowed core (#3224), so a fail-closed core still refuses (#6686)", () => {
		const ifClause: typeof import("./if-clause.js") = require("./if-clause.js");
		vi.spyOn(ifClause, "clausesAdmit").mockImplementation(() => {
			throw new RangeError("Maximum call stack size exceeded");
		});
		const call = buildPayload({ tool_input: { command: "ls" } });
		const narrowedClosed = readDispatchRows("PreToolUse").filter(
			(r) => r.if && r.failure === "closed" && isRowForTool(r, "Bash"),
		);
		expect(narrowedClosed.length).toBeGreaterThan(0);
		const said: string[] = [];
		const names = admittedCores("PreToolUse", call, undefined, {
			log: (w) => said.push(w),
		}).map((c) => c.name);
		expect(names).toEqual(
			readDispatchRows("PreToolUse")
				.filter((r) => isRowForTool(r, "Bash"))
				.map((r) => r.name),
		);
		expect(said[0]).toMatch(
			/if clause threw — core admitted unfiltered: Maximum call stack/,
		);
		const fence = buildCore(
			"fence",
			() => {
				throw new Error("boom");
			},
			{ failure: "closed", if: ["Bash(git *)"] },
		);
		expect(run([fence], { p: call })?.permissionDecision).toBe("deny");
	});

	it("tests each core's if clauses once per call: at admission, never again in the judge (#6710)", () => {
		const ifClause: typeof import("./if-clause.js") = require("./if-clause.js");
		const admit = vi.spyOn(ifClause, "clausesAdmit");
		const call = buildPayload({ tool_input: { command: "git status" } });
		admittedCores("PreToolUse", call);
		expect(admit).toHaveBeenCalledTimes(
			readDispatchRows("PreToolUse").filter(
				(r) => r.if && isRowForTool(r, "Bash"),
			).length,
		);
		admit.mockClear();
		const narrowed = buildCore("a", answers({ deny: "refused by a" }), {
			if: ["Bash(git *)"],
		});
		expect(
			dispatch([narrowed], buildEnv(call)).output?.permissionDecision,
		).toBe("deny");
		expect(admit).not.toHaveBeenCalled();
	});

	it("refuses a manifest row whose tools is no pattern, before a call can throw on it (#6686)", () => {
		const row = { name: "x", core: "x.js", failure: "closed" };
		expect(() =>
			parseManifest({ PreToolUse: [{ ...row, tools: "Bash(" }] }),
		).toThrow(/PreToolUse is not a list of core rows/);
		expect(
			parseManifest({ PreToolUse: [{ ...row, tools: "Bash|Write" }] })
				.PreToolUse,
		).toHaveLength(1);
	});

	it("fits a later core's rules into what the entry has left, deferring them unlatched", () => {
		fragment("alpha", 60);
		fragment("beta", 60);
		const cores = [
			buildCore("a", answers({ injectRules: ["alpha"] })),
			buildCore("b", answers({ injectRules: ["beta"] })),
		];
		expect(run(cores, { persistChars: 100 })?.additionalContext).toBe(
			readText("alpha"),
		);
		expect(run(cores, { persistChars: 100 })?.additionalContext).toBe(
			readText("beta"),
		);
	});

	it.each([
		[36, true],
		[37, false],
	])(
		"counts each join's two characters against the room: a third rule of %i fits: %s",
		(size, fits) => {
			fragment("alpha", 30);
			fragment("beta", 30);
			fragment("gamma", size);
			const out = run(
				["alpha", "beta", "gamma"].map((id) =>
					buildCore(id, answers({ injectRules: [id] })),
				),
				{ persistChars: 100 },
			);
			expect(out?.additionalContext).toBe(
				[
					readText("alpha"),
					readText("beta"),
					...(fits ? [readText("gamma")] : []),
				].join("\n\n"),
			);
		},
	);

	it("drops a core's launch answer, logged, as the dispatcher launches nothing", () => {
		expect(
			run([buildCore("a", answers({ launch: { script: "x", log: "x.log" } }))]),
		).toBeNull();
		expect(logs).toEqual(["a\ta dispatcher core answered a launch — dropped"]);
	});
});

describe("the persist cap (#2733)", () => {
	const scratch = () => path.join(dir, ".claude", "tmp");
	const overflowFile = () => {
		const files = fs
			.readdirSync(scratch())
			.filter((f) => f.startsWith("hook-overflow-"));
		expect(files).toHaveLength(1);
		return path.join(scratch(), String(files[0]));
	};
	const bare = (...names: string[]) =>
		`Over the hook context cap, these guards' advice was dropped unread: ${names.join(", ")}.`;
	const notice = (...names: string[]) =>
		`${bare(...names)}${readIn(overflowFile())}`;
	const readIn = (file: string) => ` Read it in full in ${file}.`;
	// #7368
	const room = () =>
		tightCap +
		readIn(path.join(scratch(), "hook-overflow-s1-000000.md")).length;
	const said = (cores: Core[], persistChars = room()) =>
		String(run(cores, { persistChars })?.additionalContext ?? "");
	const context = (name: string, size: number) =>
		buildCore(name, answers({ context: name.repeat(size) }));
	const prelude = (name: string, size: number) =>
		buildCore(name, answers({ injectRules: [], prelude: name.repeat(size) }));

	it("names each core whose context did not fit, within the cap, carrying the ones that did", () => {
		const out = said([
			context("big", 400),
			context("kept", 10),
			context("huge", 1000),
		]);
		expect(out).toBe(`${"kept".repeat(10)}\n\n${notice("big", "huge")}`);
		expect(out.length).toBeLessThanOrEqual(room());
	});

	it("drops a context whole, never cutting it to the room", () => {
		expect(said([context("big", 400)])).toBe(notice("big"));
	});

	it("holds the total to the cap with a fitting prelude and an oversized context", () => {
		const out = said([prelude("p", 150), context("big", 280)]);
		expect(out).toBe(`${"p".repeat(150)}\n\n${notice("big")}`);
		expect(out.length).toBeLessThanOrEqual(room());
	});

	it("names a prelude that did not fit, and its fragments still get their say", () => {
		fragment("alpha");
		const out = said([
			buildCore(
				"a",
				answers({ injectRules: ["alpha"], prelude: "p".repeat(600) }),
			),
		]);
		expect(out).toBe(`${readText("alpha")}\n\n${notice("a")}`);
		expect(out.length).toBeLessThanOrEqual(room());
	});

	it("names a prelude that did not fit when the payload carries no session", () => {
		const out = run([prelude("a", 400)], {
			p: buildPayload({ session_id: undefined }),
			persistChars: tightCap,
		});
		expect(out?.additionalContext).toBe(bare("a"));
		expect(fs.existsSync(scratch())).toBe(false);
		expect(logs).toContain(
			"guard-dispatch\tno session_id in payload — dropped advice unsaved",
		);
	});

	it("saves each dropped core's advice under its name, and none that fitted (#7368)", () => {
		said([context("big", 400), context("kept", 10), prelude("p", 300)]);
		expect(path.basename(overflowFile())).toMatch(
			/^hook-overflow-s1-[0-9a-f]{6}\.md$/,
		);
		expect(fs.readFileSync(overflowFile(), "utf8")).toBe(
			`## big\n\n${"big".repeat(400)}\n\n## p\n\n${"p".repeat(300)}\n`,
		);
	});

	it("keeps the pathless cap line, logged, where the scratch write fails (#7368)", () => {
		fs.writeFileSync(path.join(dir, ".claude"), "");
		expect(said([context("big", 400)])).toBe(bare("big"));
		expect(logs).toContainEqual(
			expect.stringMatching(
				/^guard-dispatch\tdropped advice unsaved, the cap line names no file: /,
			),
		);
	});

	it("holds a later core's rules to the room the notice leaves", () => {
		fragment("alpha", 200);
		const out = said([
			context("big", 400),
			buildCore("b", answers({ injectRules: ["alpha"] })),
		]);
		expect(out).toBe(`${readText("alpha")}\n\n${notice("big")}`);
		expect(out.length).toBeLessThanOrEqual(room());
	});

	it("names a dropped core beside a deny, which it does not soften", () => {
		expect(
			run([context("big", 400), buildCore("b", answers({ deny: "no" }))], {
				persistChars: room(),
			}),
		).toEqual({
			permissionDecision: "deny",
			permissionDecisionReason: "no",
			additionalContext: notice("big"),
		});
	});

	it("defers a later core's rules that would fit but for the notice", () => {
		fragment("alpha", room() - 20);
		expect(
			said([
				context("big", 400),
				buildCore("b", answers({ injectRules: ["alpha"] })),
			]),
		).toBe(notice("big"));
	});

	it("names a core the notice's own room pushes out", () => {
		const out = said([context("big", 400), context("snug", 70)]);
		expect(out).toBe(notice("big", "snug"));
		expect(out.length).toBeLessThanOrEqual(room());
	});

	it("carries text that fits, setting no room aside where nothing drops", () => {
		const text = "x".repeat(tightCap);
		expect(said([buildCore("a", answers({ context: text }))])).toBe(text);
		expect(
			said([buildCore("a", answers({ injectRules: [], prelude: text }))]),
		).toBe(text);
		expect(logs).toEqual([]);
	});

	it("holds the notice naming every core to the real cap", () => {
		const cap = readHookPersistChars();
		const names = readDispatchRows("PreToolUse").map((row) => row.name);
		const out = said(
			names.map((name) =>
				buildCore(name, answers({ context: "x".repeat(cap + 1) })),
			),
			cap,
		);
		expect(out).toBe(notice(...names));
		expect(out.length).toBeLessThanOrEqual(cap);
	});

	it("carries a dropped prelude in a refusal, whose reason the room does not bind", () => {
		const long = "p".repeat(400);
		const out = run(
			[buildCore("a", answers({ injectRules: ["absent"], prelude: long }))],
			{ persistChars: tightCap },
		);
		expect(out?.permissionDecision).toBe("deny");
		expect(out?.permissionDecisionReason).toContain(long);
		expect(out?.additionalContext).toBeUndefined();
	});

	it("sets no room aside on a call whose cores carry only rules", () => {
		fragment("alpha", room() - 1);
		expect(said([buildCore("a", answers({ injectRules: ["alpha"] }))])).toBe(
			readText("alpha"),
		);
	});

	it("logs each drop under its core's name", () => {
		said([context("big", 400), prelude("p", 400)]);
		expect(logs).toEqual([
			"big\ta core's context overran the persist room — dropped",
			"p\ta core's prelude overran the persist room",
		]);
	});
});

describe("the rule store under the entry's root (#3142)", () => {
	it.each<[string, LoadedCore["decide"]]>([
		["an injecting decision", () => ({ injectRules: ["alpha"] })],
		["the ruleText port", (_, ctx) => ({ deny: ctx.ruleText("alpha") })],
	])("reads it through %s", (_, decide) => {
		vi.stubEnv("WFC_RULES_DIR", "");
		vi.stubEnv(
			"CLAUDE_PROJECT_DIR",
			fs.mkdtempSync(path.join(dir, "elsewhere-")),
		);
		const own = path.join(dir, "docs", "agents", "rules");
		fs.mkdirSync(own, { recursive: true });
		fs.writeFileSync(path.join(own, "alpha.txt"), "alpha rule");
		expect(JSON.stringify(run([buildCore("a", decide)]))).toMatch(/alpha rule/);
	});
});

describe("gating", () => {
	it("runs a core only on the tools its row names, matched whole", () => {
		const seen: string[] = [];
		const cores = [
			buildCore("bash", () => {
				seen.push("bash");
				return null;
			}),
			buildCore(
				"write",
				() => {
					seen.push("write");
					return null;
				},
				{
					tools: "Write|Edit",
					field: "file_path",
				},
			),
		];
		run(cores, { p: buildPayload({ tool_name: "Bash" }) });
		run(cores, {
			p: buildPayload({ tool_name: "Write", tool_input: { file_path: "/x" } }),
		});
		run(cores, {
			p: buildPayload({ tool_name: "WriteX", tool_input: { file_path: "/x" } }),
		});
		expect(seen).toEqual(["bash", "write"]);
	});

	it("stands a core the host lists under disabled down, and only that one (#2786)", () => {
		fragment("alpha");
		fragment("beta");
		expect(
			run(
				[
					buildCore("a", answers({ injectRules: ["alpha"] })),
					buildCore("b", answers({ injectRules: ["beta"] })),
				],
				{ disabled: ["a"] },
			)?.additionalContext,
		).toBe(readText("beta"));
	});

	it("runs a module-gated core only where .claude/workflow-core.json lists the module", () => {
		fragment("alpha");
		const cores = [
			buildCore("a", answers({ injectRules: ["alpha"] }), { module: "site" }),
		];
		vi.stubEnv("WFC_MODULES", undefined);
		fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
		const config = path.join(dir, ".claude", "workflow-core.json");
		fs.writeFileSync(config, JSON.stringify({ modules: [] }));
		expect(run(cores)).toBeNull();
		fs.writeFileSync(config, JSON.stringify({ modules: ["site"] }));
		expect(run(cores)?.additionalContext).toBe(readText("alpha"));
	});

	it("records a payload missing a core's field and runs the rest", () => {
		fragment("alpha");
		expect(
			run(
				[
					buildCore("a", answers({ deny: "no" }), {
						field: ["file_path", "path"],
					}),
					buildCore("b", answers({ injectRules: ["alpha"] })),
				],
				{ p: buildPayload({ tool_input: { command: "ls" } }) },
			),
		).toEqual({ additionalContext: readText("alpha") });
		expect(logs).toContain(
			"a\tno file_path or path in payload — command allowed unchecked",
		);
	});

	it("hands a core the payload's agent label and permission mode", () => {
		const seen: unknown[] = [];
		const said = (_s: string, ctx: Record<string, unknown>) => {
			seen.push([ctx.agentLabel, ctx.permissionMode]);
			return null;
		};
		run([buildCore("a", said)]);
		run([buildCore("a", said)], {
			p: buildPayload({ agent_id: "x/1", permission_mode: "auto" }),
		});
		expect(seen).toEqual([
			["main", undefined],
			["ax_1", "auto"],
		]);
	});

	it("hands a `top` core the payload's own field, never tool_input's", () => {
		const seen: string[] = [];
		const said = (subject: string) => {
			seen.push(subject);
			return null;
		};
		run([
			buildCore("a", said, { field: "session_id", top: true }),
			buildCore("b", said, { field: "session_id" }),
		]);
		expect(seen).toEqual(["s1"]);
	});
});

describe("failure policy", () => {
	const broken = () => {
		throw new Error("core broke");
	};

	it("allows past an open core's throw, logged under its name, and runs the rest", () => {
		fragment("alpha");
		expect(
			run([
				buildCore("a", broken),
				buildCore("b", answers({ injectRules: ["alpha"] })),
			]),
		).toEqual({ additionalContext: readText("alpha") });
		expect(logs).toEqual(["a\tcore threw — allowed unchecked: core broke"]);
	});

	it("refuses on a closed core's throw, naming it", () => {
		expect(run([buildCore("a", broken, { failure: "closed" })])).toEqual({
			permissionDecision: "deny",
			permissionDecisionReason:
				"a could not judge this call, and it fails closed: core broke",
		});
		expect(logs).toEqual(["a\tcore threw — refused: core broke"]);
	});

	it("allows past a closed core's throw where the repo does not resolve, logged (mantahostels#147)", () => {
		const repoless = (_s: string, ctx: Record<string, unknown>) => {
			(ctx.treeClass as (dir: string) => string)(path.join(dir, "nowhere"));
			return null;
		};
		expect(
			run([buildCore("a", repoless, { failure: "closed" })], {
				p: buildPayload({ cwd: path.join(dir, "nowhere") }),
			}),
		).toBeNull();
		expect(logs).toEqual([
			expect.stringMatching(/^a\tgit could not resolve a git dir/),
		]);
	});

	describe("a core whose module will not load (#4125)", () => {
		const fault = (name: string) => `${name}.js failed to load`;
		const buildUnloadable = (
			name: string,
			failure: Core["failure"],
		): UnloadedCore => ({
			name,
			core: `${name}.js`,
			tools: "Bash",
			failure,
			loadFault: fault(name),
		});

		it("allows past an open core's fault, logged under its name, and the rest still decide", () => {
			fragment("alpha");
			expect(
				run([
					buildUnloadable("a", "open"),
					buildCore("b", answers({ injectRules: ["alpha"] })),
				]),
			).toEqual({ additionalContext: readText("alpha") });
			expect(logs).toEqual([
				`a\tcore threw — allowed unchecked: ${fault("a")}`,
			]);
		});

		it("refuses on a closed core's fault, naming it, and the rest still decide", () => {
			fragment("alpha");
			expect(
				run([
					buildUnloadable("a", "closed"),
					buildCore("b", answers({ injectRules: ["alpha"] })),
				]),
			).toEqual({
				permissionDecision: "deny",
				permissionDecisionReason: `a could not judge this call, and it fails closed: ${fault("a")}`,
				additionalContext: readText("alpha"),
			});
			expect(logs).toEqual([`a\tcore threw — refused: ${fault("a")}`]);
		});

		it("says nothing for a disabled core's fault", () => {
			expect(
				run([buildUnloadable("a", "closed")], { disabled: ["a"] }),
			).toBeNull();
			expect(logs).toEqual([]);
		});
	});

	it.each(["open", "closed"] as const)(
		"refuses on a %s core's store fault, naming only the missing id and its fix (mantahostels#1762)",
		(failure) => {
			fragment("alpha");
			const out = run([
				buildCore("a", answers({ injectRules: ["ghost"] }), { failure }),
			]);
			expect(out?.permissionDecision).toBe("deny");
			expect(out?.permissionDecisionReason).toMatch(
				/^a: rule-text: no fragment for rule id "ghost" \(looked in [^)]+\)\. This refusal holds whatever the guard's failure policy/,
			);
			expect(out?.permissionDecisionReason).not.toContain("Known ids");
			expect(logs).toEqual([
				expect.stringMatching(
					/^a\trule fragment unreadable — refusing: .*Known ids: alpha\./,
				),
			]);
		},
	);
});

describe("one adapter set a call", () => {
	it("starts one git per distinct argument list, however many cores ask", () => {
		const calls = path.join(dir, "git-calls");
		const stub = path.join(dir, "git");
		fs.writeFileSync(
			stub,
			`#!/usr/bin/env bash\necho "$*" >>${shellQuote(calls)}\necho out\n`,
			{ mode: 0o755 },
		);
		vi.stubEnv("WFC_GIT", stub);
		const ask =
			(args: string[]) => (_: string, ctx: Record<string, unknown>) => {
				(ctx.git as (a: string[], n: number[]) => unknown)(args, []);
				return null;
			};
		run([
			buildCore("a", ask(["rev-parse", "HEAD"])),
			buildCore("b", ask(["rev-parse", "HEAD"])),
			buildCore("c", ask(["status"])),
		]);
		expect(fs.readFileSync(calls, "utf8")).toBe("rev-parse HEAD\nstatus\n");
	});
});

describe("the entry's fail-open record", () => {
	it("is written off that one root read (#3038)", () => {
		const calls = path.join(dir, "git-calls");
		const git = path.join(dir, "slow-git");
		fs.writeFileSync(
			git,
			`#!/bin/sh\necho x >> ${shellQuote(calls)}\nexec sleep 30\n`,
			{
				mode: 0o755,
			},
		);
		const config = path.join(dir, "config");
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CLAUDE_CONFIG_DIR: config,
			WFC_GIT: git,
		};
		delete env.CLAUDE_PROJECT_DIR;
		const r = runInProcess(
			path.resolve(__dirname, "..", "guard-dispatch.js"),
			[],
			{ cwd: dir, stdin: "not json", env },
		);
		expect(r.status).toBe(0);
		expect(
			fs.readFileSync(calls, "utf8").split("\n").filter(Boolean),
		).toHaveLength(1);
		expect(readGuardErrorsLog(config)).toMatch(/payload did not parse/);
	}, 40_000);
});

describe("the entry's --only argument", () => {
	const Entry = path.resolve(__dirname, "..", "guard-dispatch.js");
	const entry = (args: string[]) =>
		runInProcess(Entry, args, {
			cwd: dir,
			env: {
				PATH: process.env.PATH,
				CLAUDE_PROJECT_DIR: dir,
				CLAUDE_CONFIG_DIR: dir,
				WFC_RULES_DIR: store,
			},
			stdin: JSON.stringify({
				...buildPayload({
					tool_input: { command: "sleep 1", run_in_background: true },
				}),
				hook_event_name: "PreToolUse",
			}),
		}).stdout;

	it("runs the named core alone, and every core without it", () => {
		fragment("killed-background-job");
		const said = readText("killed-background-job");
		expect(entry(["--only", "guard-scratch-git"])).toBe("");
		expect(JSON.parse(entry(["--only", "guard-bg-job"]))).toEqual({
			hookSpecificOutput: {
				hookEventName: "PreToolUse",
				additionalContext: said,
			},
		});
		fs.rmSync(path.join(dir, ".claude"), { recursive: true, force: true });
		expect(
			JSON.parse(entry([])).hookSpecificOutput.additionalContext,
		).toContain(said);
	});

	it("refuses an argument it does not know, and runs nothing for a core name no row carries, logged", () => {
		const r = runInProcess(Entry, ["--other", "guard-scratch-git"], {
			cwd: dir,
			env: { PATH: process.env.PATH },
			stdin: "",
		});
		expect(r.status).toBe(2);
		fragment("killed-background-job");
		expect(entry(["--only", "guard-no-such"])).toBe("");
		expect(readGuardErrorsLog(dir)).toContain(
			"--only names no PreToolUse core: guard-no-such — nothing run",
		);
	});
});

describe("the entry's core load", () => {
	const skillCall = (args: string[]) =>
		runInProcess(path.resolve(__dirname, "..", "guard-dispatch.js"), args, {
			cwd: dir,
			env: { PATH: process.env.PATH, WFC_RULES_DIR: store },
			stdin: JSON.stringify(
				buildPayload({
					tool_name: "Skill",
					tool_input: { skill: "tdd" },
					hook_event_name: "PreToolUse",
				}),
			),
		});

	it("requires only the cores whose rows match the call's tool (#3141)", () => {
		const rows = readDispatchRows("PreToolUse");
		const loaded = (skill: boolean) =>
			rows
				.filter((r) => isRowForTool(r, "Skill") === skill)
				.map((r) => corePath(r.core))
				.filter((file) => file in require.cache);
		expect(skillCall([]).status).toBe(0);
		expect(loaded(true)).not.toEqual([]);
		expect(loaded(false)).toEqual([]);
	});

	it("requires no core whose `if` clauses refuse the call's command (#3224)", () => {
		const call = buildPayload({ tool_input: { command: "ls" } });
		const refused = readDispatchRows("PreToolUse")
			.filter((r) => r.if && !isAdmitted(r, call))
			.map((r) => corePath(r.core));
		for (const file of refused) delete require.cache[file];
		const ran = runInProcess(
			path.resolve(__dirname, "..", "guard-dispatch.js"),
			[],
			{
				cwd: dir,
				env: { PATH: process.env.PATH, WFC_RULES_DIR: store },
				stdin: JSON.stringify({ ...call, hook_event_name: "PreToolUse" }),
			},
		);
		expect(ran.status).toBe(0);
		expect(refused).not.toEqual([]);
		expect(refused.filter((file) => file in require.cache)).toEqual([
			corePath("agent-poll.js"),
		]);
	});

	it("reports no fault for --only naming a real core the call's tool cannot fire", () => {
		expect(skillCall(["--only", "guard-bg-job"]).stdout).toBe("");
		expect(readGuardErrorsLog(dir)).not.toContain("--only names no");
	});
});

describe("the manifest", () => {
	it("loads every PostToolUse row with its core's decide", () => {
		const rows = loadCores("PostToolUse");
		expect(rows).not.toEqual([]);
		expect(rows.filter((c) => !("decide" in c)).map((c) => c.name)).toEqual([]);
	});

	it("loads each PreToolUse row with its core's field, noun and decide", () => {
		expect(
			loadCores("PreToolUse").map((c) => [
				c.name,
				c.tools,
				c.failure,
				"decide" in c ? typeof c.decide : c.loadFault,
			]),
		).toEqual([
			["guard-bg-job", "Bash", "open", "function"],
			["inject-test-rules", "Write|Edit|NotebookEdit", "open", "function"],
			["inject-hot-path-cost", "Write|Edit|NotebookEdit", "open", "function"],
			["guard-citation-tracker", "Write|Edit", "open", "function"],
			["guard-scratch-git", "Bash", "open", "function"],
			[
				"guard-job-dir-scratch",
				"Bash|Write|Edit|NotebookEdit",
				"closed",
				"function",
			],
			[
				"guard-root-scratch",
				"Bash|Write|Edit|NotebookEdit",
				"closed",
				"function",
			],
			["guard-node-modules-stray", "Bash", "open", "function"],
			["guard-scratch-overwrite", "Write", "closed", "function"],
			["guard-self-match", "Bash", "closed", "function"],
			["guard-wait-loop", "Bash", "closed", "function"],
			["guard-suite-background", "Bash", "closed", "function"],
			["guard-test-timeout", "Bash", "open", "function"],
			["guard-sweep-fire", "Bash", "closed", "function"],
			["guard-claimed-bash-write", "Bash", "open", "function"],
			["guard-file-claim", "Write|Edit|NotebookEdit", "closed", "function"],
			["inject-review-tier", "Skill", "open", "function"],
			["guard-review-rules", "Skill", "closed", "function"],
			["inject-recurrence-checks", "Skill", "open", "function"],
			["guard-tracker-rules", "Bash", "open", "function"],
			["guard-branch-publish", "Bash", "closed", "function"],
			[
				"guard-main-checkout-write",
				"Bash|Write|Edit|NotebookEdit",
				"closed",
				"function",
			],
			["guard-branch", "Bash", "closed", "function"],
			["guard-commit-form", "Bash", "closed", "function"],
			["guard-registry-atomicity", "Bash", "closed", "function"],
			["guard-pull-form", "Bash", "closed", "function"],
			["guard-push-rules", "Bash", "open", "function"],
			["guard-node-heap", "Bash", "open", "function"],
			["guard-round-holds", "Bash", "open", "function"],
			["guard-review-comment", "Bash", "open", "function"],
			["guard-rm-unchecked", "Bash", "open", "function"],
			["guard-npm-install", "Bash", "closed", "function"],
			["guard-pip-install", "Bash", "closed", "function"],
			["guard-anthropic-report", "Bash", "closed", "function"],
			["guard-cpu-load", "Bash", "closed", "function"],
			["guard-check-sh", "Bash", "open", "function"],
			["guard-issue-body", "Bash", "closed", "function"],
			["guard-issue-link", "Bash", "closed", "function"],
			["guard-issue-close", "Bash", "closed", "function"],
			["guard-issue-create-label", "Bash", "closed", "function"],
			["guard-issue-phase-scope", "Bash", "closed", "function"],
			["guard-headroom-read", "Bash", "open", "function"],
			["guard-hook-escape", "Bash", "closed", "function"],
			["guard-chrome-merge", "Bash", "open", "function"],
			["guard-suite-concurrency", "Bash", "closed", "function"],
			["guard-unasked-rerun", "Bash", "closed", "function"],
			["guard-vitest-wrapper", "Bash", "open", "function"],
			["guard-biome-route", "Bash", "open", "function"],
			["guard-root-find", "Bash", "closed", "function"],
			["guard-ugrep-pattern", "Bash", "open", "function"],
			["guard-recursive-dot-read", "Bash", "open", "function"],
			["guard-wide-read", "Bash|Read", "open", "function"],
			["guard-agent-poll", "Bash|Read|ListAgents", "closed", "function"],
			["guard-echo-call", "Bash|Read", "closed", "function"],
			["guard-dispatch-gate", "Agent|Task", "closed", "function"],
			["guard-blind-dispatch", "Agent|Task", "closed", "function"],
			["guard-browser-profile", "Bash", "closed", "function"],
			[
				"guard-practice-note",
				"Read|Glob|Write|Edit|Bash",
				"closed",
				"function",
			],
			["record-chrome-launch", "Bash", "open", "function"],
		]);
		expect(loadCores("Stop")).toEqual([]);
	});

	it("narrows each row by the `if` clauses its old registrations carried (#3224, #3226)", () => {
		expect(
			Object.fromEntries(
				readDispatchRows("PreToolUse")
					.filter((r) => r.if)
					.map((r) => [r.name, r.if]),
			),
		).toEqual({
			"guard-branch": ["Bash(*git *)"],
			"guard-commit-form": ["Bash(*git *)", "Bash(*commit-paths.js*)"],
			"guard-registry-atomicity": ["Bash(*git *)", "Bash(*commit-paths.js*)"],
			"guard-pull-form": ["Bash(*git *)"],
			"guard-push-rules": ["Bash(git *)"],
			"guard-node-heap": [
				"Bash(*max-old-space-size*)",
				"Bash(*max_old_space_size*)",
			],
			"guard-round-holds": ["Bash(gh *)"],
			"guard-review-comment": ["Bash(gh *)"],
			"guard-rm-unchecked": ["Bash(*rm *)"],
			"guard-node-modules-stray": [
				"Bash(*node_modules*)",
				"Bash(*--prefix*)",
				"Bash(*npm *-C *)",
			],
			"guard-npm-install": ["Bash(*npm *)", "Bash(*npx *)"],
			"guard-pip-install": ["Bash(*pip*)", "Bash(*uv *)", "Bash(*uvx*)"],
			"guard-anthropic-report": [
				"Bash(*gh *)",
				"Bash(*$*)",
				"Bash(*`*)",
				"Bash(*{*)",
			],
			"guard-cpu-load": [
				"Bash(*yes*)",
				"Bash(*stress*)",
				"Bash(*done*)",
				"Bash(*.sh*)",
				"Bash(*sh -*)",
			],
			"guard-check-sh": ["Bash(*shellcheck *)", "Bash(*npm *)"],
			"guard-issue-body": ["Bash(*gh *)"],
			"guard-issue-link": ["Bash(*gh *)"],
			"guard-issue-close": ["Bash(*gh *)"],
			"guard-issue-create-label": ["Bash(*gh *)"],
			"guard-issue-phase-scope": ["Bash(*gh *)"],
			"guard-headroom-read": ["Bash(*free *)", "Bash(*/proc/meminfo*)"],
			"guard-test-timeout": [
				"Bash(*npm *)",
				"Bash(*node*--run*)",
				"Bash(*run-vitest.js*)",
				"Bash(*queue-run.js*)",
			],
			"guard-chrome-merge": ["Bash(*claude-child*)"],
			"guard-suite-concurrency": [
				"Bash(*npm *)",
				"Bash(*node *)",
				"Bash(*nodejs *)",
				"Bash(*next *)",
				"Bash(*python*)",
				"Bash(*pytest*)",
				"Bash(*py.test*)",
				"Bash(*coverage *)",
				"Bash(*npx *)",
				"Bash(*yarn *)",
				"Bash(*pnpm *)",
				"Bash(*bun *)",
				"Bash(*make *)",
				"Bash(*cargo *)",
				"Bash(*go test*)",
				"Bash(*tsc*)",
			],
			"guard-unasked-rerun": ["Bash(*npm *)", "Bash(*node*--run*)"],
			"guard-vitest-wrapper": ["Bash(*vitest *)", "Bash(*npx *)"],
			"guard-biome-route": ["Bash(*biome *)"],
			"guard-root-find": ["Bash(*find *)"],
			"guard-ugrep-pattern": ["Bash(grep *)"],
			"guard-wide-read": ["Bash(*cat *)", "Bash(*sed *)", "Bash(*awk *)"],
			"guard-agent-poll": [
				"Bash(*sleep *)",
				"Bash(true*)",
				"Bash(:*)",
				"Bash(exit*)",
			],
			"record-chrome-launch": ["Bash(*claude-child.js*)"],
		});
	});

	it("hands the test-write core a NotebookEdit's notebook_path", () => {
		const ids = ["test-run-cost", "test-time-seam", "test-reads-visible"];
		for (const id of ids) fragment(id);
		const out = run(loadCores("PreToolUse"), {
			p: buildPayload({
				tool_name: "NotebookEdit",
				tool_input: { notebook_path: `${dir}/tests/a.ipynb` },
			}),
		});
		expect(out?.additionalContext).toBe(ids.map(readText).join("\n\n"));
	});
});
