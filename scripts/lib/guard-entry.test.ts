// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AS_ROOT } from "./as-root-testkit.ts";
import { readGuardErrorsLog } from "./guard-errors-log-testkit.ts";
import { keptSpawn } from "./kept-spawn.js";
import { readRuleCap } from "./rule-emission.js";
import { runInProcess } from "./run-in-process.js";
import { shellQuote } from "./sh-quote.mts";
import { waitUntil } from "./wait-for.ts";

const RULE_CAP = readRuleCap();

const KIT = path.resolve(__dirname, "guard-entry.js");
const EMISSION = path.resolve(__dirname, "rule-emission.js");

let dir: string;
let config: string;
let store: string;
let entry: string;

beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "guard-entry-")));
	config = path.join(dir, "config");
	store = path.join(dir, "rules");
	fs.mkdirSync(config);
	fs.mkdirSync(store);
	entry = path.join(dir, "guard-fixture.js");
	fs.writeFileSync(
		entry,
		`if (process.env.WFC_TEST_CAP_BROKEN) require(${JSON.stringify(EMISSION)}).readRuleCap = () => { throw new Error("cap unreadable"); };
require(${JSON.stringify(KIT)}).run({ field: "command", noun: "command",
	event: process.env.WFC_TEST_EVENT || undefined,
	name: process.env.WFC_TEST_NAME || undefined,
	onThrow: process.env.WFC_TEST_ON_THROW || undefined,
	byHand: process.env.WFC_TEST_BY_HAND || undefined,
	decide: (subject, ctx) => {
		const d = JSON.parse(process.env.WFC_TEST_DECISION || "null");
		if (d === "throw") throw new Error("core broke");
		if (d && d.module) return [ctx.moduleOn(d.module), ctx.moduleOn(d.module)].every(Boolean) ? d.decision : null;
		if (d && d.log) return ctx.log(d.log[0], d.log[1]);
		if (d && d.ruleText) return { deny: ctx.ruleText(d.ruleText) };
		if (d && d.probe) return { injectRules: [], prelude: JSON.stringify({ told: ctx.told(d.probe), latch: ctx.readLatch(d.probe), keyed: ctx.key !== null }) };
		return d;
	} });\n`,
	);
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const fragment = (id: string, bytes = 20) =>
	fs.writeFileSync(path.join(store, `${id}.txt`), `${id} `.padEnd(bytes, "x"));

const writeConfig = (text: string) => {
	fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
	fs.writeFileSync(path.join(dir, ".claude", "workflow-core.json"), text);
};

function call(
	decision: unknown,
	{
		session = "s1" as string | null,
		agent,
		stdin,
		event,
		name,
		capBroken,
		onThrow,
		args = [],
		env = {},
	}: {
		session?: string | null;
		agent?: string;
		stdin?: string;
		event?: string;
		name?: string;
		capBroken?: boolean;
		onThrow?: "refuse";
		args?: string[];
		env?: Record<string, string>;
	} = {},
) {
	const payload = {
		...(session === null ? {} : { session_id: session }),
		...(agent ? { agent_id: agent } : {}),
		hook_event_name: "PreToolUse",
		tool_name: "Bash",
		tool_input: { command: "anything" },
		cwd: dir,
	};
	const r = runInProcess(entry, args, {
		cwd: dir,
		stdin: stdin ?? JSON.stringify(payload),
		env: {
			...process.env,
			CLAUDE_PROJECT_DIR: dir,
			CLAUDE_CONFIG_DIR: config,
			WFC_RULES_DIR: store,
			WFC_TEST_DECISION: JSON.stringify(decision),
			...(event ? { WFC_TEST_EVENT: event } : {}),
			...(name ? { WFC_TEST_NAME: name } : {}),
			...(capBroken ? { WFC_TEST_CAP_BROKEN: "1" } : {}),
			...(onThrow ? { WFC_TEST_ON_THROW: onThrow } : {}),
			...env,
		},
	});
	const out = r.stdout.trim();
	return {
		status: r.status,
		stderr: r.stderr,
		out: out ? JSON.parse(out).hookSpecificOutput : null,
	};
}

const buildInject = (...ids: string[]) => ({ injectRules: ids });

describe("injecting a rule", () => {
	const markersIn = () => fs.readdirSync(path.join(dir, ".claude/tmp/markers"));

	it("joins two fragments that both fit with one blank line, in the order given", () => {
		fragment("alpha", 30);
		fragment("beta", 30);
		expect(call(buildInject("alpha", "beta")).out.additionalContext).toBe(
			`${"alpha ".padEnd(30, "x")}\n\n${"beta ".padEnd(30, "x")}`,
		);
	});

	it("hands a rule again to a different session", () => {
		fragment("alpha");
		call(buildInject("alpha"));
		expect(call(buildInject("alpha"), { session: "s2" }).out).not.toBeNull();
		expect(markersIn()).toContain(".rule-injected-alpha-main-s2");
	});

	it("latches `rule:x` and `x` as one, across calls, in either order (mantahostels#2719)", () => {
		fragment("alpha");
		expect(call(buildInject("rule:alpha")).out).not.toBeNull();
		expect(markersIn()).toEqual([".rule-injected-alpha-main-s1"]);
		expect(call(buildInject("alpha")).out).toBeNull();
		expect(call(buildInject("alpha"), { session: "s2" }).out).not.toBeNull();
		expect(call(buildInject("rule:alpha"), { session: "s2" }).out).toBeNull();
	});

	it("makes a session id a path segment before it names a marker", () => {
		fragment("alpha");
		call(buildInject("alpha"), { session: "../escape" });
		expect(markersIn()).toEqual([".rule-injected-alpha-main-___escape"]);
	});

	it("tells two subagents of the same parent apart (mantahostels#1804)", () => {
		fragment("alpha");
		call(buildInject("alpha"), { agent: "aaa1" });
		expect(call(buildInject("alpha"), { agent: "bbb2" }).out).not.toBeNull();
		expect(markersIn().sort()).toEqual([
			".rule-injected-alpha-aaaa1-s1",
			".rule-injected-alpha-abbb2-s1",
		]);
	});

	it("fills the cap exactly where two fragments and their separator reach it", () => {
		fragment("a", 2000);
		fragment("b", RULE_CAP - 2002);
		const { out } = call(buildInject("a", "b"));
		expect(Buffer.byteLength(out.additionalContext)).toBe(RULE_CAP);
		expect(markersIn()).toContain(".rule-injected-b-main-s1");
	});

	it("counts the separator against the cap, deferring a fragment one byte over", () => {
		fragment("a", 2000);
		fragment("b", RULE_CAP - 2001);
		expect(call(buildInject("a", "b")).out.additionalContext).toBe(
			"a ".padEnd(2000, "x"),
		);
		expect(markersIn()).not.toContain(".rule-injected-b-main-s1");
	});

	it("latches nothing where the envelope's write dies, so the next call hands it (mantahostels#2261)", () => {
		fragment("alpha");
		const broken = path.join(dir, "broken.js");
		fs.writeFileSync(
			broken,
			'const fs = require("node:fs");\nconst real = fs.writeSync;\nfs.writeSync = (fd, ...rest) => {\n\tif (fd === 1) throw new Error("stdout gone");\n\treturn real(fd, ...rest);\n};\nrequire("./guard-fixture.js");\n',
		);
		const r = keptSpawn("boundary").spawnSync(process.execPath, [broken], {
			cwd: dir,
			encoding: "utf8",
			input: JSON.stringify({
				session_id: "s1",
				hook_event_name: "PreToolUse",
				tool_name: "Bash",
				tool_input: { command: "anything" },
				cwd: dir,
			}),
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: dir,
				CLAUDE_CONFIG_DIR: config,
				WFC_RULES_DIR: store,
				WFC_TEST_DECISION: JSON.stringify({
					injectRules: ["alpha"],
					prelude: "P",
					latchAfter: "k",
				}),
			},
		});
		expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
		const markers = path.join(dir, ".claude/tmp/markers");
		expect(
			fs.existsSync(path.join(markers, ".rule-injected-alpha-main-s1")),
		).toBe(false);
		expect(
			fs.existsSync(path.join(markers, ".rule-injected-warn.k-main-s1")),
		).toBe(false);
		expect(readGuardErrorsLog(config)).toMatch(
			/guard threw — allowed unchecked: stdout gone/,
		);
		expect(call(buildInject("alpha")).out.additionalContext).toMatch(
			/^alpha x+$/,
		);
	});

	it("hands the fragment once per session, latched under the markers dir", () => {
		fragment("alpha");
		const first = call(buildInject("alpha"));
		expect(first.status).toBe(0);
		expect(first.out).toEqual({
			hookEventName: "PreToolUse",
			additionalContext: fs.readFileSync(path.join(store, "alpha.txt"), "utf8"),
		});
		expect(
			fs.existsSync(
				path.join(dir, ".claude/tmp/markers/.rule-injected-alpha-main-s1"),
			),
		).toBe(true);
		expect(call(buildInject("alpha")).out).toBeNull();
	});

	it("tells a subagent apart from its parent (mantahostels#1804)", () => {
		fragment("alpha");
		expect(call(buildInject("alpha")).out).not.toBeNull();
		expect(call(buildInject("alpha"), { agent: "x/1" }).out).not.toBeNull();
		expect(
			fs.existsSync(
				path.join(dir, ".claude/tmp/markers/.rule-injected-alpha-ax_1-s1"),
			),
		).toBe(true);
		expect(call(buildInject("alpha"), { agent: "x/1" }).out).toBeNull();
	});

	it("bares one `rule:` and says a twice-named id once (mantahostels#2719)", () => {
		fragment("alpha");
		const { out } = call(buildInject("rule:alpha", "alpha"));
		expect(out.additionalContext).toBe(
			fs.readFileSync(path.join(store, "alpha.txt"), "utf8"),
		);
	});

	it("joins fragments in priority order and defers, unlatched, what the cap leaves out", () => {
		fragment("alpha", 30);
		fragment("beta", RULE_CAP - 20);
		fragment("gamma", 30);
		const first = call(buildInject("alpha", "beta", "gamma"));
		expect(first.out.additionalContext).toMatch(/^alpha x+$/);
		const second = call(buildInject("alpha", "beta", "gamma"));
		expect(second.out.additionalContext).toMatch(/^beta x+$/);
		const third = call(buildInject("alpha", "beta", "gamma"));
		expect(third.out.additionalContext).toMatch(/^gamma x+$/);
	});

	it("counts the cap in bytes, not characters", () => {
		fs.writeFileSync(path.join(store, "wide.txt"), "é".repeat(RULE_CAP / 2));
		fragment("tail", 2);
		expect(call(buildInject("wide", "tail")).out.additionalContext).toBe(
			"é".repeat(RULE_CAP / 2),
		);
	});

	it("emits nothing where every id is latched", () => {
		fragment("alpha");
		call(buildInject("alpha"));
		const r = call(buildInject("alpha"));
		expect(r.status).toBe(0);
		expect(r.out).toBeNull();
	});
});

describe("a guard's own text and latches beside the rules (#2785)", () => {
	const marker = (name: string) =>
		path.join(dir, ".claude/tmp/markers", `.rule-injected-${name}-main-s1`);

	it("skips an id the skip spells with `rule:`, as one spelt bare (mantahostels#2719)", () => {
		fragment("alpha");
		fragment("beta");
		expect(
			call({ injectRules: ["alpha", "beta"], skip: ["rule:alpha"] }).out
				.additionalContext,
		).toMatch(/^beta x+$/);
		expect(fs.existsSync(marker("alpha"))).toBe(false);
	});

	it("latches `warn.rule:x` and `warn.x` as one told() latch (mantahostels#2719)", () => {
		call({ injectRules: [], prelude: "P", latchAfter: "rule:w" });
		expect(fs.existsSync(marker("warn.w"))).toBe(true);
		const told = (id: string) =>
			JSON.parse(call({ probe: id }).out.additionalContext).told;
		expect([told("w"), told("rule:w")]).toEqual([true, true]);
	});

	it("keys told() on the session and the agent, so either is told afresh (mantahostels#2275)", () => {
		call({ injectRules: [], prelude: "P", latchAfter: "w" });
		const told = (o: { session?: string; agent?: string }) =>
			JSON.parse(call({ probe: "w" }, o).out.additionalContext).told;
		expect(told({})).toBe(true);
		expect(told({ session: "s2" })).toBe(false);
		expect(told({ agent: "aa1" })).toBe(false);
	});

	it("keeps told() and the injection latch apart, in either direction (mantahostels#2275)", () => {
		fragment("alpha");
		call({ injectRules: [], prelude: "P", latchAfter: "alpha" });
		expect(call(buildInject("alpha")).out.additionalContext).toMatch(
			/^alpha x+$/,
		);
		fragment("beta");
		call(buildInject("beta"));
		expect(JSON.parse(call({ probe: "beta" }).out.additionalContext).told).toBe(
			false,
		);
	});

	it("records each told() it cannot answer for want of a session (mantahostels#2423)", () => {
		call({ probe: "w" }, { session: null });
		expect(readGuardErrorsLog(config)).toMatch(
			/no session key — rule w unlatchable, delivered again/,
		);
	});

	it.skipIf(AS_ROOT)(
		"records a latch it could not write, and still emits",
		() => {
			const markers = path.join(dir, ".claude/tmp/markers");
			fs.mkdirSync(markers, { recursive: true });
			fs.chmodSync(markers, 0o500);
			try {
				expect(
					call({ injectRules: [], prelude: "P", latchAfter: "w" }).out
						.additionalContext,
				).toBe("P");
			} finally {
				fs.chmodSync(markers, 0o700);
			}
			expect(fs.readdirSync(markers)).toEqual([]);
			expect(readGuardErrorsLog(config)).toMatch(
				/latch warn\.w unwritable — said again on the next trigger/,
			);
		},
	);

	it("marks latchAfter beside the fragments it rides with (mantahostels#2528)", () => {
		fragment("alpha", 30);
		expect(
			call({ injectRules: ["alpha"], prelude: "P", latchAfter: "k" }).out
				.additionalContext,
		).toBe(`P\n\n${"alpha ".padEnd(30, "x")}`);
		expect(fs.existsSync(marker("warn.k"))).toBe(true);
	});

	it("marks no key it was not handed, and marks latchAfter on the prelude-only path (mantahostels#2528)", () => {
		fragment("alpha", 30);
		call({ injectRules: ["alpha"], prelude: "P" });
		expect(fs.readdirSync(path.join(dir, ".claude/tmp/markers"))).toEqual([
			".rule-injected-alpha-main-s1",
		]);
		expect(
			call({ injectRules: ["alpha"], prelude: "P", latchAfter: "k" }).out
				.additionalContext,
		).toBe("P");
		expect(fs.existsSync(marker("warn.k"))).toBe(true);
	});

	it("leaves a skipped id out, unlatched, so a later call hands it", () => {
		fragment("alpha");
		fragment("beta");
		expect(
			call({ injectRules: ["alpha", "beta"], skip: ["beta"] }).out
				.additionalContext,
		).toMatch(/^alpha x+$/);
		expect(fs.existsSync(marker("beta"))).toBe(false);
		expect(call(buildInject("alpha", "beta")).out.additionalContext).toMatch(
			/^beta x+$/,
		);
	});

	it("still resolves a skipped id, so one naming nothing refuses (mantahostels#1805)", () => {
		fragment("alpha");
		expect(
			call({ injectRules: ["alpha", "ghost"], skip: ["ghost"] }).out
				.permissionDecision,
		).toBe("deny");
	});

	it("puts the prelude ahead of the fragments, in one envelope, spending the cap", () => {
		fragment("alpha", 30);
		fragment("beta", RULE_CAP - 30);
		const { out } = call({ injectRules: ["alpha", "beta"], prelude: "P" });
		expect(out.additionalContext).toMatch(/^P\n\nalpha x+$/);
		expect(fs.existsSync(marker("beta"))).toBe(false);
	});

	it("emits a prelude whole, over the cap, with every id latched", () => {
		fragment("alpha");
		call(buildInject("alpha"));
		const long = "p".repeat(RULE_CAP + 10);
		expect(call({ injectRules: ["alpha"], prelude: long }).out).toEqual({
			hookEventName: "PreToolUse",
			additionalContext: long,
		});
	});

	it("emits the prelude where the payload has no session, logged and latching nothing", () => {
		fragment("alpha");
		const { out } = call(
			{ injectRules: ["alpha"], prelude: "P", latchAfter: "w" },
			{ session: null },
		);
		expect(out.additionalContext).toBe("P");
		expect(readGuardErrorsLog(config)).toContain("no session_id in payload");
		expect(fs.existsSync(path.join(dir, ".claude/tmp/markers"))).toBe(false);
	});

	it("rides a held prelude in the over-cap refusal too", () => {
		fragment("huge", RULE_CAP + 1);
		expect(
			call({ injectRules: ["huge"], prelude: "P" }).out
				.permissionDecisionReason,
		).toMatch(/\n\nThe guard also had this to say:\nP$/);
	});

	it("emits a prelude naming no rule where the cap is unreadable, and refuses one naming a rule", () => {
		fragment("a");
		const warn = call({ injectRules: [], prelude: "P" }, { capBroken: true });
		expect(warn.out).toEqual({
			hookEventName: "PreToolUse",
			additionalContext: "P",
		});
		const rule = call(buildInject("a"), { capBroken: true });
		expect(rule.out.permissionDecision).toBe("deny");
		expect(rule.out.permissionDecisionReason).toContain("cap unreadable");
	});

	it("rides a held prelude in the store fault's refusal", () => {
		const { out } = call({ injectRules: ["ghost"], prelude: "P" });
		expect(out.permissionDecisionReason).toMatch(
			/\n\nThe guard also had this to say:\nP$/,
		);
	});

	it("marks the prelude's latch told once the envelope is out, which told() then reads", () => {
		expect(JSON.parse(call({ probe: "w" }).out.additionalContext).told).toBe(
			false,
		);
		call({ injectRules: [], prelude: "P", latchAfter: "w" });
		expect(fs.existsSync(marker("warn.w"))).toBe(true);
		expect(JSON.parse(call({ probe: "w" }).out.additionalContext).told).toBe(
			true,
		);
	});

	it("writes the guard's own latches with the envelope, which readLatch() reads back", () => {
		expect(
			JSON.parse(call({ probe: "sum.x" }).out.additionalContext).latch,
		).toBeNull();
		call({
			injectRules: [],
			prelude: "P",
			latchWrites: [{ name: "sum.x", text: "abc" }],
		});
		expect(
			JSON.parse(call({ probe: "sum.x" }).out.additionalContext).latch,
		).toBe("abc");
	});

	it("reads a latch that will not read as unwritten, logged (#4132)", () => {
		const at = path.join(
			dir,
			".claude/tmp/markers/.rule-injected-sum.x-main-s1",
		);
		fs.mkdirSync(at, { recursive: true });
		expect(
			JSON.parse(call({ probe: "sum.x" }).out.additionalContext).latch,
		).toBeNull();
		expect(readGuardErrorsLog(config)).toMatch(
			/latch sum\.x unreadable — read as unwritten.*EISDIR/,
		);
	});

	it("tells an unkeyed session from a keyed one, where both read no latch (#3018)", () => {
		const probe = (session: string | null) =>
			JSON.parse(call({ probe: "sum.x" }, { session }).out.additionalContext);
		expect(probe("s1")).toEqual({ told: false, latch: null, keyed: true });
		expect(probe(null)).toEqual({ told: false, latch: null, keyed: false });
	});
});

describe("a context answer", () => {
	it("spells a context's core paths at the plugin root in an install (#1010)", () => {
		const plugin = path.join(dir, "plugin");
		fs.mkdirSync(path.join(plugin, "docs", "agents"), { recursive: true });
		fs.writeFileSync(path.join(plugin, "docs", "agents", "t.md"), "");
		expect(
			call(
				{ context: "Rules: docs/agents/t.md." },
				{ env: { WFC_SCRIPT_ROOT: plugin } },
			).out,
		).toEqual({
			hookEventName: "PreToolUse",
			additionalContext: `Rules: ${plugin}/docs/agents/t.md.`,
		});
	});

	it("spells an injection prelude's core paths at the plugin root in an install (#4134)", () => {
		const plugin = path.join(dir, "plugin");
		fs.mkdirSync(path.join(plugin, "docs", "agents"), { recursive: true });
		fs.writeFileSync(path.join(plugin, "docs", "agents", "t.md"), "");
		expect(
			call(
				{ injectRules: [], prelude: "Rules: docs/agents/t.md." },
				{ env: { WFC_SCRIPT_ROOT: plugin } },
			).out.additionalContext,
		).toBe(`Rules: ${plugin}/docs/agents/t.md.`);
	});

	it("leaves a script path already spelt at the plugin root as it is, not resolving it a second time (#1758)", () => {
		const plugin = path.join(dir, "plugin");
		fs.mkdirSync(path.join(plugin, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(plugin, "scripts", "bg-run.sh"), "");
		const text = `Instead: \`${plugin}/scripts/bg-run.sh wait <name>\``;
		expect(
			call({ context: text }, { env: { WFC_SCRIPT_ROOT: plugin } }).out
				.additionalContext,
		).toBe(text);
	});

	it("hands its text as additionalContext under the entry's event", () => {
		expect(call({ context: "told" }).out).toEqual({
			hookEventName: "PreToolUse",
			additionalContext: "told",
		});
		expect(call({ context: "told" }, { event: "PostToolUse" }).out).toEqual({
			hookEventName: "PostToolUse",
			additionalContext: "told",
		});
	});

	it("answers a UserPromptSubmit entry under its own event (#2792)", () => {
		expect(
			call({ context: "told" }, { event: "UserPromptSubmit" }).out,
		).toEqual({ hookEventName: "UserPromptSubmit", additionalContext: "told" });
	});
});

describe("a PostToolUse guard (#2785)", () => {
	const post = { event: "PostToolUse" };

	it("drops an injection, logged, since only PreToolUse reads one", () => {
		fragment("alpha");
		const r = call(buildInject("alpha"), post);
		expect(r.out).toBeNull();
		expect(readGuardErrorsLog(config)).toContain(
			"a PostToolUse guard answered a PreToolUse decision",
		);
	});

	it("starts a launch detached on its own Node, never PATH's, its output appended to its log under the markers dir", async () => {
		const done = path.join(dir, "launched");
		const script = path.join(dir, "launch.js");
		fs.writeFileSync(
			script,
			`console.log("ran"); require("fs").writeFileSync(${JSON.stringify(done)}, "");\n`,
		);
		const decoy = path.join(dir, "decoy-bin");
		fs.mkdirSync(decoy);
		fs.writeFileSync(path.join(decoy, "node"), "#!/bin/sh\nexit 1\n", {
			mode: 0o755,
		});
		const r = call(
			{ launch: { script, log: ".launch.log" } },
			{
				...post,
				env: {
					PATH: `${decoy}${path.delimiter}${process.env.PATH}`,
					WFC_NODE: "",
				},
			},
		);
		expect(r.status).toBe(0);
		expect(r.out).toBeNull();
		await waitUntil("the launch to finish", () => fs.existsSync(done));
		expect(
			fs.readFileSync(
				path.join(dir, ".claude/tmp/markers/.launch.log"),
				"utf8",
			),
		).toBe("ran\n");
	});

	it("starts a launch on the Node WFC_NODE names", async () => {
		const done = path.join(dir, "launched");
		const node = path.join(dir, "stub-node");
		fs.writeFileSync(node, `#!/bin/sh\necho "$*" > ${JSON.stringify(done)}\n`, {
			mode: 0o755,
		});
		const script = path.join(dir, "launch.js");
		const r = call(
			{ launch: { script, log: ".launch.log" } },
			{ ...post, env: { WFC_NODE: node } },
		);
		expect(r.status).toBe(0);
		await waitUntil("the stub to write its arguments", () =>
			expect(fs.readFileSync(done, "utf8")).toBe(`${script}\n`),
		);
	});

	it("starts no launch whose script is no absolute path, logging it as the guard's throw (#4790)", () => {
		const r = call(
			{ launch: { script: "launch.js", log: ".launch.log" } },
			post,
		);
		expect(r.status).toBe(0);
		expect(r.out).toBeNull();
		expect(readGuardErrorsLog(config)).toContain(
			"launch script launch.js is no absolute path",
		);
		expect(
			fs.existsSync(path.join(dir, ".claude/tmp/markers/.launch.log")),
		).toBe(false);
	});
});

describe("a store fault refuses the call, as JSON on exit 0 (mantahostels#1762)", () => {
	it("refuses a doubly-prefixed id as not a rule id, writing no marker", () => {
		fragment("alpha");
		const { out } = call(buildInject("rule:rule:alpha"));
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toMatch(
			/"rule:rule:alpha" is not a rule id/,
		);
		expect(fs.existsSync(path.join(dir, ".claude/tmp/markers"))).toBe(false);
	});

	it("refuses the whole call where one of several ids is unknown, handing and latching none", () => {
		fragment("alpha");
		const { out } = call(buildInject("alpha", "missing"));
		expect(out.permissionDecision).toBe("deny");
		expect(out.additionalContext).toBeUndefined();
		expect(
			fs.existsSync(
				path.join(dir, ".claude/tmp/markers/.rule-injected-alpha-main-s1"),
			),
		).toBe(false);
	});

	it("refuses an id no fragment answers to", () => {
		const r = call(buildInject("missing"));
		expect(r.status).toBe(0);
		expect(r.out.permissionDecision).toBe("deny");
		expect(r.out.permissionDecisionReason).toMatch(
			/^guard-fixture\.js: rule-text: no fragment for rule id "missing"/,
		);
		expect(readGuardErrorsLog(config)).toMatch(
			/guard-fixture\.js\trule fragment unreadable — refusing/,
		);
	});

	it("refuses a fragment that alone is over the cap", () => {
		fragment("huge", RULE_CAP + 1);
		const r = call(buildInject("huge"));
		expect(r.out.permissionDecision).toBe("deny");
		expect(r.out.permissionDecisionReason).toContain(
			`"huge" resolves to ${RULE_CAP + 1} bytes, from ${RULE_CAP + 1} in ${path.join(store, "huge.txt")}, over the ${RULE_CAP}-byte emission ceiling`,
		);
		expect(readGuardErrorsLog(config)).toMatch(
			/guard-fixture\.js\trule fragment over the emission ceiling — refusing: huge/,
		);
	});

	it("names the bytes an include adds to a fragment its own file keeps under the cap (#5439)", () => {
		fragment("part", RULE_CAP - 2);
		fs.writeFileSync(path.join(store, "whole.txt"), "lead {rule:part}");
		const r = call(buildInject("whole"));
		expect(r.out.permissionDecision).toBe("deny");
		expect(r.out.permissionDecisionReason).toContain(
			`"whole" resolves to ${RULE_CAP + 3} bytes, 16 of them ${path.join(store, "whole.txt")}'s own and ${RULE_CAP - 13} added by its {rule:} includes`,
		);
	});

	it("defers, without refusing, one a higher-priority fragment pushes out", () => {
		fragment("alpha", 30);
		fragment("big", RULE_CAP - 10);
		expect(
			call(buildInject("alpha", "big")).out.permissionDecision,
		).toBeUndefined();
	});
});

describe("a decision", () => {
	it("to deny is permissionDecision JSON on exit 0", () => {
		const r = call({ deny: "no" });
		expect(r.status).toBe(0);
		expect(r.out).toEqual({
			hookEventName: "PreToolUse",
			permissionDecision: "deny",
			permissionDecisionReason: "no",
		});
	});

	it("to deny writes its latches once the refusal is out", () => {
		const latch = path.join(
			dir,
			".claude/tmp/markers",
			".rule-injected-once.k-main-s1",
		);
		expect(
			call({ deny: "no", latchWrites: [{ name: "once.k", text: "" }] }).out
				.permissionDecision,
		).toBe("deny");
		expect(fs.existsSync(latch)).toBe(true);
	});

	it("of null allows in silence", () => {
		const r = call(null);
		expect(r).toEqual({ status: 0, stderr: "", out: null });
		expect(readGuardErrorsLog(config)).toBe("");
	});
});

describe("an entry run by hand (#3556)", () => {
	it("refuses arguments on exit 1 before reading stdin, naming itself and the hook it is", () => {
		fragment("alpha");
		const r = call(buildInject("alpha"), { args: ["3435"] });
		expect(r.status).toBe(1);
		expect(r.out).toBeNull();
		expect(r.stderr).toBe(
			"guard-fixture.js: a PreToolUse hook, which reads its payload on stdin and takes no arguments — refused before reading stdin, nothing done\n",
		);
		expect(readGuardErrorsLog(config)).toBe("");
	});

	it("spells the command it names at the plugin root in an install (#3690)", () => {
		const plugin = path.join(dir, "plugin");
		fs.mkdirSync(path.join(plugin, "scripts"), { recursive: true });
		fs.writeFileSync(path.join(plugin, "scripts", "claim-issue.js"), "");
		const r = call(null, {
			args: ["3435"],
			env: {
				WFC_SCRIPT_ROOT: plugin,
				WFC_TEST_BY_HAND: "`node scripts/claim-issue.js <n>` to claim",
			},
		});
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			`; run \`node ${plugin}/scripts/claim-issue.js <n>\` to claim\n`,
		);
	});
});

describe("everything else fails open, on the record (mantahostels#103)", () => {
	it.each([
		["not json", /payload did not parse as JSON — command allowed unchecked/],
		[
			JSON.stringify({ session_id: "s1", tool_input: {} }),
			/no command in payload — command allowed unchecked/,
		],
	])("allows a payload of %s, logged", (stdin, record) => {
		fragment("alpha");
		const r = call(buildInject("alpha"), { stdin });
		expect(r).toEqual({ status: 0, stderr: "", out: null });
		expect(readGuardErrorsLog(config)).toMatch(record);
	});

	it("allows stdin that will not read, logged rather than read as an empty payload (#4132)", () => {
		const fd = fs.openSync(dir, "r");
		try {
			const r = keptSpawn("fd").spawnSync(process.execPath, [entry], {
				cwd: dir,
				encoding: "utf8",
				stdio: [fd, "pipe", "pipe"],
				env: {
					...process.env,
					CLAUDE_PROJECT_DIR: dir,
					CLAUDE_CONFIG_DIR: config,
					WFC_RULES_DIR: store,
					WFC_TEST_DECISION: JSON.stringify(buildInject("alpha")),
				},
			});
			expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
			expect(readGuardErrorsLog(config)).toMatch(
				/guard threw — allowed unchecked: stdin unreadable: .*EISDIR/,
			);
		} finally {
			fs.closeSync(fd);
		}
	});

	it("allows an empty payload unrecorded", () => {
		const r = call(buildInject("alpha"), { stdin: "" });
		expect(r.out).toBeNull();
		expect(readGuardErrorsLog(config)).toBe("");
	});

	it("skips injection where the payload has no session id, logged", () => {
		fragment("alpha");
		const r = call(buildInject("alpha"), { session: null });
		expect(r.out).toBeNull();
		expect(readGuardErrorsLog(config)).toMatch(/no session_id in payload/);
	});

	it("writes a core's detail as the record's own fourth field, as gl_log does (#320)", () => {
		call({ log: ["tree unresolved", "a\tb\x01c"] });
		const record = readGuardErrorsLog(config).trimEnd().split("\n").at(-1);
		expect(record?.split("\t").slice(2)).toEqual(["tree unresolved", "a bc"]);
	});

	it("allows the call where the core throws, logged", () => {
		const r = call("throw");
		expect(r).toEqual({ status: 0, stderr: "", out: null });
		expect(readGuardErrorsLog(config)).toMatch(
			/guard threw — allowed unchecked: core broke/,
		);
	});

	it('refuses, naming the entry, where an `onThrow: "refuse"` core throws (#3018)', () => {
		const r = call("throw", { onThrow: "refuse" });
		expect(r).toEqual({
			status: 0,
			stderr: "",
			out: {
				hookEventName: "PreToolUse",
				permissionDecision: "deny",
				permissionDecisionReason:
					"guard-fixture.js could not judge this command, so it refuses it: core broke",
			},
		});
		expect(readGuardErrorsLog(config)).toMatch(
			/core threw — the command was refused\tcore broke/,
		);
	});
});

describe("the host's config", () => {
	it("stands a guard listed under disabled down unread (#2)", () => {
		writeConfig(
			JSON.stringify({ contract: 1, disabled: ["guard-fixture.js"] }),
		);
		fragment("alpha");
		expect(call(buildInject("alpha")).out).toBeNull();
	});

	it("stands down under the name it is given, not its file's, where one is (#2792)", () => {
		writeConfig(JSON.stringify({ contract: 1, disabled: ["shared-name"] }));
		expect(call({ context: "told" }, { name: "shared-name" }).out).toBeNull();
		expect(call({ context: "told" }).out).not.toBeNull();
		writeConfig(
			JSON.stringify({ contract: 1, disabled: ["guard-fixture.js"] }),
		);
		expect(
			call({ context: "told" }, { name: "shared-name" }).out,
		).not.toBeNull();
	});

	it("lets a module that is on gate its ids in", () => {
		writeConfig(JSON.stringify({ contract: 1, modules: ["roadmap"] }));
		fragment("alpha");
		expect(
			call({ module: "roadmap", decision: buildInject("alpha") }).out,
		).not.toBeNull();
	});

	it("reads a module as off on a config fault, logged once a run (#2409)", () => {
		writeConfig("{ broken");
		fragment("alpha");
		expect(
			call({ module: "roadmap", decision: buildInject("alpha") }).out,
		).toBeNull();
		expect(
			readGuardErrorsLog(config).match(
				/module roadmap read as off on a config fault/g,
			),
		).toHaveLength(1);
	});
});

describe("the root adapter is timed (#2784)", () => {
	it("answers the working directory where git runs past its timeout", () => {
		const git = path.join(dir, "slow-git");
		fs.writeFileSync(git, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CLAUDE_CONFIG_DIR: config,
			WFC_GIT: git,
			WFC_TEST_DECISION: "null",
		};
		delete env.CLAUDE_PROJECT_DIR;
		const started = Date.now();
		const r = runInProcess(entry, [], {
			cwd: dir,
			stdin: JSON.stringify({ tool_input: { command: "x" } }),
			env,
		});
		expect(r.status).toBe(0);
		expect(Date.now() - started).toBeLessThan(10_000);
	}, 15_000);

	const underFailingGit = (decision: unknown, payload: object) => {
		const calls = path.join(dir, "git-calls");
		const git = path.join(dir, "failing-git");
		fs.writeFileSync(
			git,
			`#!/bin/sh\necho x >> ${shellQuote(calls)}\nexit 128\n`,
			{
				mode: 0o755,
			},
		);
		const env: NodeJS.ProcessEnv = {
			...process.env,
			CLAUDE_CONFIG_DIR: config,
			WFC_GIT: git,
			WFC_TEST_DECISION: JSON.stringify(decision),
		};
		delete env.CLAUDE_PROJECT_DIR;
		delete env.WFC_RULES_DIR;
		const r = runInProcess(entry, [], {
			cwd: dir,
			stdin: JSON.stringify(payload),
			env,
		});
		const spawns = fs
			.readFileSync(calls, "utf8")
			.split("\n")
			.filter(Boolean).length;
		return { r, spawns };
	};

	it("writes its fail-open record off that one root read (#3038)", () => {
		const { r, spawns } = underFailingGit("throw", {
			tool_input: { command: "x" },
		});
		expect(r.status).toBe(0);
		expect(spawns).toBe(1);
		expect(readGuardErrorsLog(config)).toMatch(
			/guard threw — allowed unchecked/,
		);
	}, 40_000);

	it.each([
		["an injecting decision", { injectRules: ["alpha"] }],
		["the ruleText port", { ruleText: "alpha" }],
	])(
		"reads the rule store off that one root read through %s (#3142)",
		(_, decision) => {
			const hostStore = path.join(dir, "docs", "agents", "rules");
			fs.mkdirSync(hostStore, { recursive: true });
			fs.writeFileSync(path.join(hostStore, "alpha.txt"), "alpha rule");
			const { r, spawns } = underFailingGit(decision, {
				session_id: "s1",
				hook_event_name: "PreToolUse",
				tool_input: { command: "x" },
			});
			expect(r.status).toBe(0);
			expect(r.stdout).toMatch(/alpha rule/);
			expect(spawns).toBe(1);
		},
		40_000,
	);
});
