// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { decide } from "./dispatch-gate.js";
import { latchesAt, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { noop } from "./noop.js";
import { runInProcessAsync } from "./run-in-process.js";

const FILE = "/repo/.claude/tmp/agents/d-0badf00d.md";
const FIXTURE = path.resolve(
	__dirname,
	"../fixtures/model-routing/fixture.json",
);
let routes = new Set<string>();
beforeEach(() => {
	vi.stubEnv("WFC_MODEL_ROUTING", FIXTURE);
	routes = new Set();
});
const WATCHER = path.join(__dirname, "..", "watch-artefact.js");
let tags = 0;
const stemmed = (prompt: string) =>
	`${prompt}\nScratch stem: \`s1-${(tags++).toString(16).padStart(6, "0")}\`.`;
const ready = (prompt = "Do it.") =>
	stemmed(
		/^Artefact:/m.test(prompt)
			? prompt
			: `${prompt}\nArtefact: .claude/tmp/x.md`,
	);
const stemOf = (text: string) =>
	/^Scratch stem: `([^`]+)`/m.exec(text)?.[1] ?? null;
const blockOf = (reason: string) =>
	/\n```\n([\s\S]*?)\n```\n/.exec(reason)?.[1] ??
	expect.fail("the refusal names no lines to add");
const fieldsOf = (reason: string): Record<string, string> =>
	Object.fromEntries(
		[
			...(/\n```\n((?:(?:model|effort): "[^"\n]*"\n?)+)```\n/
				.exec(reason)?.[1]
				?.matchAll(/^(model|effort): "([^"]*)"$/gm) ??
				expect.fail("the refusal names no fields to set")),
		].map((m) => [m[1], m[2]]),
	);

function decideWith(
	input: unknown,
	{
		file = FILE,
		burn = false,
		home = "/home/u",
		model = "",
		job = false,
		markFails = false,
		claimFails = false,
		readFails = false,
		writeFails = false,
	},
) {
	const made: string[] = [];
	const logged: string[] = [];
	const out = decide(
		"",
		fakeKitContext({
			sessionModel: () => model,
			input: input as Record<string, unknown>,
			env: {
				WFC_BURN_MARKER: "/burn-marker",
				HOME: home,
				...(job ? { CLAUDE_JOB_DIR: "/seat/jobs/0badf00d" } : {}),
			},
			session: "s1",
			artefactFile: () => file,
			claimStem: () => {
				if (claimFails) throw new Error("EROFS");
				return true;
			},
			hasRoute: (_s: string, line: string) => {
				if (readFails) throw new Error("EIO");
				return routes.has(line);
			},
			recordRoute: (_s: string, line: string) => {
				if (writeFails) throw new Error("EROFS");
				routes.add(line);
			},
			makeDir: (at: string) => made.push(at) > 0,
			markReviewInFlight: () => {
				if (markFails) throw new Error("EACCES");
			},
			isFile: () => burn,
			log: (what: string) => logged.push(what),
			ruleText: () => "",
		}),
	);
	return { out, made, logged };
}

type Opts = Parameters<typeof decideWith>[1];

function gate(input: unknown, opts: Opts) {
	const { out, made, logged } = decideWith(input, opts);
	if (out && "deny" in out) throw new Error(`refused: ${out.deny}`);
	return out
		? {
				...out,
				made,
				logged,
				tripped: out.injectRules.filter((id) => !out.skip.includes(id)),
			}
		: null;
}

function refusal(input: unknown, opts: Opts) {
	const { out, made } = decideWith(input, opts);
	if (!out || !("deny" in out)) throw new Error("not refused");
	return { deny: out.deny, made };
}

describe("the composed gate", () => {
	it("refuses a prompt naming no artefact and a routed model in one deny, naming both and making its directory (#7369, #7536)", () => {
		const out = refusal(
			{ prompt: stemmed("Do it."), description: "d", model: "haiku" },
			{ file: FILE, burn: true },
		);
		expect(out.deny).toContain(`\n\`\`\`\nArtefact: ${FILE}\n`);
		expect(out.deny).not.toContain("Scratch stem:");
		expect(out.deny).toContain("\nAlso refused: the routing file runs");
		expect(fieldsOf(out.deny)).toEqual({ model: "fable", effort: "high" });
		expect(out.made).toEqual([path.dirname(FILE)]);
	});

	it("passes the re-send of such a call, its lines added and its fields as named, unrouted (#7536)", () => {
		const call = {
			prompt: stemmed("Do it."),
			description: "d",
			model: "haiku",
		};
		const first = refusal(call, { file: FILE, burn: true });
		const out = gate(
			{
				...call,
				...fieldsOf(first.deny),
				prompt: `${call.prompt}\n${blockOf(first.deny)}`,
			},
			{ file: FILE, burn: true },
		);
		expect(out?.prelude).toContain(`names its artefact: ${FILE}.`);
	});

	it("refuses a routed model on a prompt carrying its lines, naming the fields and why, making no directory (#7536)", () => {
		const prompt = ready("Artefact: a/b.md");
		const out = refusal({ prompt, model: "haiku" }, { file: FILE, burn: true });
		expect(out.deny).toMatch(
			/^Refused: the routing file runs this dispatch on other settings\. Burn mode routes this dispatch from `haiku` to `fable` at `high`/,
		);
		expect(out.deny).toContain(
			'Re-send the same call with these fields as written; a re-send naming them passes unchanged:\n\n```\nmodel: "fable"\neffort: "high"\n```\n',
		);
		expect(out.made).toEqual([]);
	});

	it('applies the standard rows while burn mode is off, naming the one field set as "it", where the two-field case above says "them" (#7896)', () => {
		const out = refusal(
			{ prompt: ready("x"), model: "sonnet" },
			{ file: FILE, burn: false },
		);
		expect(fieldsOf(out.deny)).toEqual({ model: "opus" });
		expect(out.deny).toContain(
			"with this field as written; a re-send naming it passes unchanged:",
		);
	});

	it("carries the tier note on a model refusal, as the rule's injection waits for the re-send", () => {
		const out = refusal(
			{ prompt: ready("x"), model: "sonnet" },
			{ file: FILE, burn: false },
		);
		expect(out.deny).toContain("This dispatch names `sonnet`, a departure");
	});

	it("tells the watch on a prompt's own artefact, changing nothing (#2013, #7369)", () => {
		const out = gate(
			{ prompt: ready("Artefact: a/b.md"), model: "haiku", effort: "low" },
			{ file: FILE, burn: false },
		);
		expect(out?.prelude).toContain("This dispatch names its artefact: a/b.md.");
		expect(out?.prelude).toContain("watch-artefact.js a/b.md 120");
	});

	it("watches a prompt's `~/` artefact at its absolute path, which the watcher finds (#4034)", async () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-home-"));
		try {
			const file = path.join(home, "x", "a.md");
			fs.mkdirSync(path.dirname(file));
			fs.writeFileSync(file, "found");
			const out = gate({ prompt: stemmed("Artefact: ~/x/a.md") }, { home });
			expect(out?.prelude).toContain(`names its artefact: ${file}.`);
			const watched = /watch-artefact\.js'? '?([^' ]+)'? 120/.exec(
				out?.prelude ?? "",
			)?.[1];
			expect(watched).toBe(file);
			const r = await runInProcessAsync(WATCHER, [
				String(watched),
				"0.1",
				"--first-write",
				"0.1",
			]);
			expect(r.stdout).toMatch(/^STALLED /);
			expect(r.status).toBe(3);
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	});

	it("leaves a `~/` artefact as written where HOME is relative", () => {
		const out = gate(
			{ prompt: stemmed("Artefact: ~/x/a.md") },
			{ home: "rel" },
		);
		expect(out?.prelude).toContain("names its artefact: ~/x/a.md.");
	});

	it("tells an agent with no artefact to watch to end the turn", () => {
		const out = gate(
			{ prompt: stemmed("Find it."), subagent_type: "Explore" },
			{ file: FILE, burn: false },
		);
		expect(out?.prelude).toMatch(/^While this agent runs, end the turn/);
	});

	it("hands a web-fetch agent, which cannot write a file, no artefact watch (#5496)", () => {
		const out = gate(
			{ prompt: "Read https://example.com.", subagent_type: "web-fetch" },
			{ file: FILE },
		);
		expect(out?.prelude).not.toContain("watch-artefact");
		expect(out?.prelude).toMatch(/^While this agent runs, end the turn/);
	});

	describe("in a background job, which holds its turn (#5496)", () => {
		it("refuses a prompt lacking its lines as an interactive session does, rewriting nothing (#7369)", () => {
			const out = refusal({ prompt: "Do it." }, { job: true });
			expect(blockOf(out.deny)).toContain(`Artefact: ${FILE}`);
			expect(stemOf(blockOf(out.deny))).toMatch(/^s1-[0-9a-f]{6}$/);
		});

		it("prescribes a backgrounded watch while work remains, a foreground one once idle, for the prompt's own artefact, never ending the turn (#5554)", () => {
			const prelude = String(gate({ prompt: ready() }, { job: true })?.prelude);
			expect(prelude).toMatch(/hold the turn on `node .*watch-artefact\.js/);
			expect(prelude).toContain(
				"Run it with `run_in_background` while other work remains, in the foreground once idle, as `rule:job-holds-turn` says (#5554).",
			);
			expect(prelude).toContain("A `DONE` means the agent has stopped");
			expect(prelude).not.toMatch(/end the turn|backgrounded/);
		});

		it("hands an agent with no artefact a log-only wait, foreground once idle (#5515, #5554)", () => {
			const prelude = String(
				gate(
					{ prompt: stemmed("Find it."), subagent_type: "Explore" },
					{ job: true },
				)?.prelude,
			);
			expect(prelude).toMatch(
				/hold the turn on `node .*watch-artefact\.js --no-artefact 120 530 --log <output_file>`/,
			);
			expect(prelude).toContain(
				"Run it with `run_in_background` while other work remains, in the foreground once idle",
			);
			expect(prelude).not.toContain("end the turn");
		});
	});

	it.each([
		[
			"a tier the guide routes away from",
			{ model: "opus", effort: "high", prompt: "Do it." },
			["dispatch-tier"],
		],
		[
			"a tracker-less search of the repo",
			{ prompt: "Search the repo for it." },
			["dispatch-search-tracker"],
		],
		["neither", { model: "haiku", prompt: "Do it." }, []],
	])("names the rules %s trips", (_n, call, rules) => {
		const out = gate(
			{ ...call, prompt: ready(call.prompt) },
			{ file: FILE, burn: false },
		);
		expect(out?.tripped).toEqual(rules);
	});

	it("judges the tier on a re-send that names its routed target", () => {
		const call = { prompt: ready(), model: "opus", description: "d" };
		const first = refusal(call, { file: FILE, burn: true });
		expect(fieldsOf(first.deny)).toEqual({ model: "sonnet" });
		const out = gate(
			{ ...call, ...fieldsOf(first.deny) },
			{ file: FILE, burn: true },
		);
		expect(out?.tripped).toEqual(["dispatch-tier"]);
	});

	it.each([
		["a non-object", "x"],
		["null", null],
	])("is null for %s", (_n, input) => {
		expect(gate(input, { file: FILE, burn: true })).toBeNull();
	});
});

const watchCommand = (named: string, home?: string) =>
	/backgrounded `([^`]+)`/.exec(
		String(
			gate({ prompt: stemmed(`Artefact: ${named}`) }, home ? { home } : {})
				?.prelude,
		),
	)?.[1] ?? expect.fail("the context names no backgrounded watch");

describe("a routed-away session, in either mode (#4992)", () => {
	const Away = "test-sonnet-1[1m]";
	it.each([false, true])(
		"refuses a dispatch that would inherit the session's model, naming the standard row's, and passes its re-send as named, burn %s (#7536)",
		(burn) => {
			const call = { prompt: ready(), description: "d" };
			const first = refusal(call, { model: Away, burn });
			expect(first.deny).toContain("would have inherited");
			expect(fieldsOf(first.deny)).toEqual({ model: "opus" });
			expect(
				gate({ ...call, model: "opus" }, { model: Away, burn }),
			).not.toBeNull();
		},
	);

	it("refuses a fork, whose model no field moves, with the rule and the model to name instead", () => {
		const out = decide(
			"",
			fakeKitContext({
				sessionModel: () => Away,
				input: { subagent_type: "fork", prompt: "p", description: "d" },
				env: { WFC_BURN_MARKER: "/burn-marker", HOME: "/home/u" },
				session: "s1",
				artefactFile: () => FILE,
				claimStem: () => true,
				hasRoute: () => false,
				recordRoute: () => undefined,
				makeDir: () => true,
				markReviewInFlight: noop,
				isFile: () => false,
				log: noop,
				ruleText: (id: string) => `rule ${id}`,
			}),
		);
		expect(out).toEqual({
			deny: 'rule dispatch-fable-fork\n\nFor this session: `model: "opus"`.\n',
		});
	});

	it("lets a fork through from a session not routed away", () => {
		const v = gate(
			{ subagent_type: "fork", prompt: ready("p"), description: "d" },
			{ model: "test-opus-2" },
		);
		expect(v).not.toBeNull();
	});
});

const product = (...axes: string[][]) =>
	axes.reduce<string[][]>(
		(rows, axis) => rows.flatMap((row) => axis.map((v) => [...row, v])),
		[[]],
	);
const fieldIf = (key: string, value: string) => (value ? { [key]: value } : {});

describe("a routed model, refused and its re-send passed, on the shipped routing file (#7536)", () => {
	const Shipped = path.resolve(__dirname, "model-routing.json");
	const FableSession = "claude-fable-5-2[1m]";
	beforeEach(() => {
		vi.stubEnv("WFC_MODEL_ROUTING", Shipped);
	});
	const send = (call: Record<string, unknown>, opts: Opts) =>
		decideWith({ description: "d", prompt: ready(), ...call }, opts).out;
	const deniedFields = (call: Record<string, unknown>, opts: Opts) => {
		const out = send(call, opts);
		if (!out || !("deny" in out)) return expect.fail("not refused");
		return fieldsOf(out.deny);
	};
	const passes = (call: Record<string, unknown>, opts: Opts) => {
		const out = send(call, opts);
		return out !== null && !("deny" in out);
	};

	it("standard mode: refuses `haiku` at `low`, naming `xhigh`, and passes it re-sent as named", () => {
		const call = { model: "haiku", effort: "low" };
		expect(deniedFields(call, {})).toEqual({ model: "haiku", effort: "xhigh" });
		expect(passes({ ...call, effort: "xhigh" }, {})).toBe(true);
	});

	it("passes a bare `haiku` call naming no effort, for an agent type whose definition names none", () => {
		expect(passes({ model: "haiku" }, {})).toBe(true);
		expect(
			passes({ model: "haiku", subagent_type: "general-purpose" }, {}),
		).toBe(true);
	});

	it("burn mode: refuses `opus`, naming `fable` at `low`, and passes the re-send as named, never routing it back to `opus`", () => {
		const call = { model: "opus" };
		expect(deniedFields(call, { burn: true })).toEqual({
			model: "fable",
			effort: "low",
		});
		expect(passes({ model: "fable", effort: "low" }, { burn: true })).toBe(
			true,
		);
	});

	it("burn mode: still routes a hand-named `fable` with no record to `opus`, by refusal", () => {
		expect(
			deniedFields(
				{ model: "fable", effort: "low", description: "hand" },
				{ burn: true },
			).model,
		).toBe("opus");
	});

	it.each([false, true])(
		"a Fable session, burn %s: refuses an inheriting dispatch naming `opus`, and passes the re-send as named",
		(burn) => {
			const opts = { burn, model: FableSession };
			expect(deniedFields({}, opts)).toEqual({ model: "opus" });
			expect(passes({ model: "opus" }, opts)).toBe(true);
		},
	);

	it.each([
		[
			"cannot be read",
			{ readFails: true },
			"routed-target record unread — dispatch left as written: EIO",
		],
		[
			"cannot be written",
			{ writeFails: true },
			"routed-target record not written — dispatch left as written: EROFS",
		],
	])(
		"lets a routed call launch as written, logged, where its record %s, so burn never loops on a target it cannot keep",
		(_n, fails, line) => {
			const out = gate(
				{ description: "d", prompt: ready(), model: "opus" },
				{ burn: true, ...fails },
			);
			expect(out?.logged).toEqual([line]);
		},
	);

	it.each([false, true])(
		"over the whole input space, burn %s, every refused call passes re-sent as its deny names",
		(burn) => {
			const models = [
				"",
				"haiku",
				"sonnet",
				"opus",
				"fable",
				"inherit",
				"claude-fable-5-2",
				"gpt-4",
			];
			const efforts = ["", "low", "medium", "high", "xhigh", "max"];
			const types = [
				"",
				"general-purpose",
				"code-reviewer",
				"concision-reader",
				"Explore",
			];
			const sessions = [
				"",
				"claude-opus-5-5",
				FableSession,
				"claude-sonnet-5-5",
			];
			const cases = product(models, efforts, types, sessions).map(
				([model = "", effort = "", type = "", session = ""]) => ({
					call: {
						...fieldIf("model", model),
						...fieldIf("effort", effort),
						...fieldIf("subagent_type", type),
					},
					session,
				}),
			);
			let refused = 0;
			for (const [n, { call, session }] of cases.entries()) {
				const sent = { ...call, description: `d${n}` };
				const opts = { burn, model: session };
				const out = send(sent, opts);
				if (!out || !("deny" in out)) continue;
				refused++;
				const resent = { ...sent, ...fieldsOf(out.deny) };
				expect(passes(resent, opts), JSON.stringify(resent)).toBe(true);
			}
			expect(refused).toBeGreaterThan(0);
		},
	);
});

// guess (#5520): room for node to start before `timeout` fires
const NODE_START_S = 5;

describe("the watch command", () => {
	it("names the watcher that ships beside this file", () => {
		const watcher = String(
			/^node '?(.*?)'? \S+ 120 --log <output_file>$/.exec(
				watchCommand(FILE),
			)?.[1],
		);
		expect(path.basename(watcher)).toBe("watch-artefact.js");
		expect(fs.existsSync(watcher)).toBe(true);
	});

	it("leaves a plain path bare", () => {
		expect(
			watchCommand(FILE).endsWith(` ${FILE} 120 --log <output_file>`),
		).toBe(true);
	});

	it("ends a job's watch on its own ceiling, with room for node to start, inside the rule's timeout", () => {
		const job = String(
			/hold the turn on `([^`]+)`/.exec(
				String(
					gate({ prompt: stemmed(`Artefact: ${FILE}`) }, { job: true })
						?.prelude,
				),
			)?.[1],
		);
		const ceiling = Number(
			new RegExp(` ${FILE} 120 (\\d+) --log <output_file>$`).exec(job)?.[1],
		);
		const rule = fs.readFileSync(
			path.join(__dirname, "../../docs/agents/rules/job-holds-turn.txt"),
			"utf8",
		);
		const [, timeout, spelled] =
			/timeout (\d+) node \S*watch-artefact\.js <its artefact> 120 (\d+)\s/.exec(
				rule,
			) ?? [];
		expect(Number(spelled)).toBe(ceiling);
		expect(ceiling).toBeGreaterThan(0);
		expect(Number(timeout) - ceiling).toBeGreaterThanOrEqual(NODE_START_S);
	});

	it("quotes a path a shell would split, apostrophe included", () => {
		expect(
			watchCommand("~/it's.md", "/my repo").endsWith(
				` '/my repo/it'\\''s.md' 120 --log <output_file>`,
			),
		).toBe(true);
	});
});

let dir: string;
let project: string;
let marker: string;
let logs: string[];

beforeEach(() => {
	dir = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-gate-")),
	);
	project = path.join(dir, "project");
	fs.mkdirSync(project);
	marker = path.join(dir, "burn-mode");
	logs = [];
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const buildBareDispatch = (input: Record<string, unknown>) => ({
	tool_name: "Agent",
	session_id: "s1",
	tool_input: { prompt: "Do the work.", description: "do a thing", ...input },
});

const buildDispatch = ({
	prompt = "Do the work.",
	...input
}: Record<string, unknown>) =>
	buildBareDispatch({ ...input, prompt: ready(String(prompt)) });

const run = (
	payload: Record<string, unknown>,
	env: Record<string, string> = { WFC_BURN_MARKER: marker },
) => {
	const r = runCore("guard-dispatch-gate", payload, { root: project, env });
	logs.push(...r.logs);
	return r.output;
};

interface HookOut {
	permissionDecision?: string;
	permissionDecisionReason?: string;
	additionalContext?: string;
}

const envelopeOf = (payload: Record<string, unknown>) => {
	const out = run(payload);
	expect(out).not.toBeNull();
	return out as unknown as HookOut;
};

const burnOn = () => fs.writeFileSync(marker, "");

const FRAGMENTS: Record<string, string> = {
	"dispatch-tier": path.resolve(
		__dirname,
		"../../docs/agents/rules/dispatch-tier.txt",
	),
	"dispatch-search-tracker": path.resolve(
		__dirname,
		"../../docs/agents/rules/dispatch-search-tracker.txt",
	),
	"dispatch-grandchild": path.resolve(
		__dirname,
		"../../docs/agents/rules/dispatch-grandchild.txt",
	),
};
const readFragment = (id: string) =>
	fs.readFileSync(FRAGMENTS[id] as string, "utf8").trimEnd();

const artefactOf = (text: string) =>
	/^Artefact: (\S+)$/m.exec(text)?.[1] ?? null;

describe("a dispatch whose prompt lacks its artefact line (#7369)", () => {
	it("is refused, never rewritten, naming a line under .claude/tmp/agents to add and making its directory", () => {
		const v = envelopeOf(
			buildBareDispatch({ prompt: stemmed("Do the work.") }),
		);
		expect(v.permissionDecision).toBe("deny");
		const reason = String(v.permissionDecisionReason);
		expect(reason).toMatch(
			/^Refused: this dispatch's prompt lacks its `Artefact:` line\. Re-send the same call with these lines in its prompt, as written — the `Artefact:` block at the end:/,
		);
		const file = String(artefactOf(blockOf(reason)));
		expect(file.startsWith(`${project}/.claude/tmp/agents/do-a-thing-`)).toBe(
			true,
		);
		expect(blockOf(reason)).toContain("as each one lands");
		expect(blockOf(reason)).not.toContain("Scratch stem:");
		expect(fs.existsSync(path.dirname(file))).toBe(true);
	});

	it("passes once re-sent with the refusal's lines, unchanged, the session told to watch the artefact", () => {
		const sent = buildBareDispatch({});
		const reason = String(envelopeOf(sent).permissionDecisionReason);
		expect(reason).toContain(
			"lacks its `Artefact:` line or a scratch stem of its own",
		);
		const block = blockOf(reason);
		const file = String(artefactOf(block));
		const v = envelopeOf(
			buildBareDispatch({ prompt: `${sent.tool_input.prompt}\n\n${block}` }),
		);
		expect(v).not.toHaveProperty("permissionDecision");
		expect(v.additionalContext).toContain(
			`This dispatch names its artefact: ${file}.`,
		);
		expect(v.additionalContext).toContain(` ${file} 120 --log <output_file>\``);
	});

	it("is left alone where the prompt names a usable one, the session told to watch it (#2013)", () => {
		const v = envelopeOf(
			buildDispatch({ prompt: "Do it.\nArtefact: .claude/tmp/x.md" }),
		);
		expect(v).not.toHaveProperty("permissionDecision");
		expect(v.additionalContext).toContain(
			"This dispatch names its artefact: .claude/tmp/x.md.",
		);
		expect(v.additionalContext).toContain(
			" .claude/tmp/x.md 120 --log <output_file>`",
		);
		expect(v.additionalContext).toContain(
			"When the agent's completion notification arrives, `TaskStop` the watcher first.",
		);
	});

	it("names the placeholder its line replaces", () => {
		const v = envelopeOf(
			buildBareDispatch({
				prompt: stemmed("Do it.\n- **Artefact:** <path>\nThen report."),
			}),
		);
		expect(v.permissionDecisionReason).toContain(
			"as written — the `Artefact:` block in place of `- **Artefact:** <path>`:",
		);
	});

	it("is not owed by an agent type with no file-writing tool, told only to end the turn", () => {
		const v = envelopeOf(
			buildBareDispatch({ subagent_type: "statusline-setup" }),
		);
		expect(v).not.toHaveProperty("permissionDecision");
		expect(v.additionalContext).toBe(
			"While this agent runs, end the turn: its completion notification wakes this session, so a poll learns nothing.",
		);
	});

	it("is owed by a fork", () => {
		const v = envelopeOf(
			buildBareDispatch({ subagent_type: "fork", prompt: stemmed("Do it.") }),
		);
		expect(artefactOf(String(v.permissionDecisionReason))).toMatch(/^\//);
	});

	it("names a different absolute path on each refusal", () => {
		const pathOf = () =>
			String(
				artefactOf(
					String(envelopeOf(buildBareDispatch({})).permissionDecisionReason),
				),
			);
		const [a, b] = [pathOf(), pathOf()];
		expect(path.isAbsolute(a)).toBe(true);
		expect(path.isAbsolute(b)).toBe(true);
		expect(a).not.toBe(b);
	});
});

describe("a dispatch whose prompt lacks a scratch stem of its own (#7432, #7369)", () => {
	const Artefact = "Do it.\nArtefact: .claude/tmp/x.md";

	it("is refused, naming a stem of this session's after any artefact line", () => {
		const reason = String(
			envelopeOf(buildBareDispatch({})).permissionDecisionReason,
		);
		const block = blockOf(reason);
		expect(stemOf(block)).toMatch(/^s1-[0-9a-f]{6}$/);
		expect(block.indexOf("Scratch stem:")).toBeGreaterThan(
			block.indexOf("Artefact:"),
		);
		expect(reason).toContain(
			"the `Artefact:` block at the end; the `Scratch stem:` line at the end:",
		);
	});

	it("names a different stem on each refusal", () => {
		const stem = () =>
			stemOf(
				blockOf(
					String(
						envelopeOf(buildBareDispatch({ prompt: Artefact }))
							.permissionDecisionReason,
					),
				),
			);
		expect(stem()).not.toBe(stem());
	});

	it("passes once re-sent with the stem, and refuses that stem to a later dispatch, so a copied prompt never shares it", () => {
		const block = blockOf(
			String(
				envelopeOf(buildBareDispatch({ prompt: Artefact }))
					.permissionDecisionReason,
			),
		);
		const prompt = `${Artefact}\n${block}`;
		expect(envelopeOf(buildBareDispatch({ prompt }))).not.toHaveProperty(
			"permissionDecision",
		);
		const copied = String(
			envelopeOf(buildBareDispatch({ prompt })).permissionDecisionReason,
		);
		expect(copied).toContain(
			"lacks a scratch stem of its own: an earlier send this session claimed its stem, this same call's included where another check refused it. Re-send the same call with this line in its prompt, as written — the `Scratch stem:` line in place of every one it carries:",
		);
		expect(stemOf(blockOf(copied))).not.toBe(stemOf(block));
	});

	it("takes no stem for a call refused on its artefact, so the re-send keeps it", () => {
		const prompt = stemmed("Do it.");
		const reason = String(
			envelopeOf(buildBareDispatch({ prompt })).permissionDecisionReason,
		);
		expect(reason).not.toContain("scratch stem");
		const v = envelopeOf(
			buildBareDispatch({ prompt: `${prompt}\n${blockOf(reason)}` }),
		);
		expect(v).not.toHaveProperty("permissionDecision");
	});

	it("lets a dispatch with a stem launch, logged, where the stem cannot be recorded (#7432)", () => {
		const out = gate({ prompt: ready() }, { claimFails: true });
		expect(out?.prelude).toContain("names its artefact");
		expect(out?.logged).toEqual([
			"scratch stem not recorded — a prompt copied from this dispatch may share its stem: EROFS",
		]);
	});

	it("is refused where the prompt carries two stem lines, even both its own", () => {
		const v = envelopeOf(buildBareDispatch({ prompt: stemmed(ready()) }));
		expect(v.permissionDecisionReason).toContain(
			"the `Scratch stem:` line in place of every one it carries",
		);
	});

	it("is refused where its stem is another session's", () => {
		const v = envelopeOf(
			buildBareDispatch({
				prompt: `${Artefact}\nScratch stem: \`s2-aaaaaa\`.`,
			}),
		);
		expect(v.permissionDecisionReason).toContain(
			"lacks a scratch stem of its own",
		);
	});

	it.each(["Explore", "Plan"])(
		"is owed by an %s agent, which has a shell though no artefact",
		(type) => {
			const reason = String(
				envelopeOf(buildBareDispatch({ subagent_type: type }))
					.permissionDecisionReason,
			);
			expect(stemOf(blockOf(reason))).not.toBeNull();
			expect(reason).not.toContain("Artefact:");
		},
	);

	it.each(["web-fetch", "statusline-setup"])(
		"is not owed by a %s agent, which has no shell",
		(type) => {
			const v = envelopeOf(buildBareDispatch({ subagent_type: type }));
			expect(v).not.toHaveProperty("permissionDecision");
		},
	);

	it("is not owed with no session id", () => {
		const v = envelopeOf({
			...buildBareDispatch({ prompt: Artefact }),
			session_id: "",
		});
		expect(v).not.toHaveProperty("permissionDecision");
	});
});

describe("a review-axis dispatch, recorded as in flight (#6220)", () => {
	const record = (sid = "s1") =>
		path.join(
			project,
			".claude",
			"tmp",
			"markers",
			`.codereview-inflight-${sid}`,
		);

	it.each(["standards", "spec", "comments"])(
		"writes this session's record, holding the dispatch time, for the %s axis",
		(axis) => {
			const r = runCore(
				"guard-dispatch-gate",
				buildDispatch({
					prompt: `Review it.\nArtefact: .claude/tmp/review-${axis}-s1.md`,
				}),
				{
					root: project,
					env: { WFC_BURN_MARKER: marker, WFC_NOW: "2026-12-02T01:00:00Z" },
				},
			);
			expect(r.output).not.toBeNull();
			expect(fs.readFileSync(record(), "utf8")).toBe(
				`${Date.parse("2026-12-02T01:00:00Z") / 1000}\n`,
			);
		},
	);

	it("writes the record for an absolute artefact path, as a worktree dispatch names it", () => {
		envelopeOf(
			buildDispatch({
				prompt: `Review it.\nArtefact: ${path.join(project, ".claude", "tmp", "review-spec-s1.md")}`,
			}),
		);
		expect(fs.existsSync(record())).toBe(true);
	});

	it("lets the dispatch launch and logs why where the record cannot be written", () => {
		const out = gate(
			{
				prompt: stemmed("Review it.\nArtefact: .claude/tmp/review-spec-s1.md"),
			},
			{ markFails: true },
		);
		expect(out?.prelude).toContain("names its artefact");
		expect(out?.logged).toEqual([
			expect.stringContaining("review in-flight record not written"),
		]);
	});

	it("writes none for a dispatch it refuses", () => {
		envelopeOf(
			buildBareDispatch({
				prompt: "Review it.\nArtefact: .claude/tmp/review-spec-s1.md",
			}),
		);
		expect(fs.existsSync(record())).toBe(false);
	});

	it.each([
		["another artefact path", "Artefact: .claude/tmp/agents/review-s1.md"],
		[
			"another session's review path",
			"Artefact: .claude/tmp/review-spec-s2.md",
		],
		["an unsuffixed review path", "Artefact: .claude/tmp/review-spec.md"],
		["a review name outside .claude/tmp/", "Artefact: docs/review-spec-s1.md"],
		[
			"a directory merely ending in .claude",
			"Artefact: x.claude/tmp/review-spec-s1.md",
		],
	])("writes none on %s", (_, prompt) => {
		envelopeOf(buildDispatch({ prompt }));
		expect(fs.existsSync(record())).toBe(false);
	});
});

describe("burn mode, in the same gate", () => {
	it("refuses a routed model, never rewriting the call, and passes the same call re-sent with the fields it names, though burn would route it again (#7536)", () => {
		burnOn();
		const sent = buildDispatch({ model: "opus", effort: "high" });
		const v = envelopeOf(sent);
		expect(v.permissionDecision).toBe("deny");
		const fields = fieldsOf(String(v.permissionDecisionReason));
		expect(fields).toEqual({ model: "sonnet", effort: "high" });
		const again = envelopeOf(
			buildBareDispatch({ ...sent.tool_input, ...fields }),
		);
		expect(again).not.toHaveProperty("permissionDecision");
		expect(again.additionalContext).toContain("names its artefact");
	});

	it("routes a call naming the target with no record, by refusal, so a hand-named target still runs through the rows", () => {
		burnOn();
		const v = envelopeOf(buildDispatch({ model: "sonnet", effort: "high" }));
		expect(fieldsOf(String(v.permissionDecisionReason))).toEqual({
			model: "sonnet",
			effort: "max",
		});
	});

	it("keeps a record per session and per mode, so neither another session nor the other mode reads it", () => {
		burnOn();
		const sent = buildDispatch({ model: "opus", effort: "high" });
		const fields = fieldsOf(String(envelopeOf(sent).permissionDecisionReason));
		const resent = { ...sent.tool_input, ...fields };
		expect(
			envelopeOf({ ...buildBareDispatch(resent), session_id: "s2" })
				.permissionDecision,
		).toBe("deny");
		fs.rmSync(marker);
		expect(envelopeOf(buildBareDispatch(resent)).permissionDecision).toBe(
			"deny",
		);
	});

	it("names burn mode's row on a model refusal, saying so", () => {
		burnOn();
		const v = envelopeOf(buildDispatch({ model: "haiku" }));
		expect(fieldsOf(String(v.permissionDecisionReason))).toEqual({
			model: "fable",
			effort: "high",
		});
		expect(v.permissionDecisionReason).toContain(
			"from `haiku` to `fable` at `high`",
		);
	});

	it.each([
		["a row that keeps model and effort", { model: "sonnet", effort: "max" }],
		["no model", {}],
	])("changes nothing on %s", (_n, call) => {
		burnOn();
		const v = envelopeOf(buildDispatch(call));
		expect(v).not.toHaveProperty("permissionDecision");
	});

	it("routes by the standard rows while the marker is absent", () => {
		const v = envelopeOf(buildDispatch({ model: "haiku", effort: "max" }));
		expect(fieldsOf(String(v.permissionDecisionReason))).toEqual({
			model: "haiku",
			effort: "low",
		});
	});

	it("routes by the standard rows, never burn mode's, in a session on an overflow seat (#4919)", () => {
		burnOn();
		const overflow = { WFC_BURN_MARKER: marker, WFC_OVERFLOW_SESSION: "s1" };
		const routedTo = (
			call: Record<string, unknown>,
			env: Record<string, string>,
		) =>
			fieldsOf(
				String(
					(run(buildDispatch(call), env) as unknown as HookOut)
						.permissionDecisionReason,
				),
			).model;
		expect(routedTo({ model: "opus", effort: "low" }, overflow)).toBe("opus");
		expect(routedTo({ model: "sonnet" }, overflow)).toBe("opus");
		expect(
			routedTo(
				{ model: "opus" },
				{ WFC_BURN_MARKER: marker, WFC_OVERFLOW_SESSION: "s2" },
			),
		).toBe("sonnet");
	});

	it("judges a Task payload, the other spelling of a dispatch", () => {
		burnOn();
		const v = envelopeOf({
			tool_name: "Task",
			session_id: "s1",
			tool_input: { model: "haiku", prompt: ready("Artefact: a/b.md") },
		});
		expect(fieldsOf(String(v.permissionDecisionReason)).model).toBe("fable");
	});
});

describe("the dispatch rules, printed at the call (#2013)", () => {
	it("hands over the effort guide rule whole on a tier it routes away from, once a session", () => {
		const opus = { model: "opus", effort: "high" };
		const first = envelopeOf(buildDispatch(opus));
		expect(first.additionalContext).toContain("This dispatch names `opus`");
		expect(first.additionalContext).toContain(readFragment("dispatch-tier"));
		const again = envelopeOf(buildDispatch(opus));
		expect(again.additionalContext).toContain("This dispatch names `opus`");
		expect(again.additionalContext).not.toContain(
			readFragment("dispatch-tier"),
		);
	});

	it("hands over the tracker rule whole on a search of the repo that names none", () => {
		const v = envelopeOf(
			buildDispatch({ prompt: "Search the repo for the figure." }),
		);
		expect(v.additionalContext).toContain(
			"This prompt asks for a search of the repo and names no tracker.",
		);
		expect(v.additionalContext).toContain(
			readFragment("dispatch-search-tracker"),
		);
	});

	it("prints neither off its trigger", () => {
		const v = envelopeOf(
			buildDispatch({
				model: "haiku",
				prompt: "Search the repo and the tracker for the figure.",
			}),
		);
		expect(v.additionalContext).not.toContain(readFragment("dispatch-tier"));
		expect(v.additionalContext).not.toContain(
			readFragment("dispatch-search-tracker"),
		);
	});

	it("puts the notes first, then each tripped rule in turn", () => {
		const sent = buildDispatch({
			model: "opus",
			effort: "high",
			prompt: "Search the repo for the figure.",
		});
		const v = envelopeOf(sent);
		const notes = gate(sent.tool_input, { burn: false })?.prelude;
		expect(v.additionalContext).toBe(
			`${notes}\n\n${readFragment("dispatch-tier")}\n\n${readFragment("dispatch-search-tracker")}`,
		);
	});

	it("denies a dispatch from inside a subagent, with the rule whole", () => {
		const v = envelopeOf({ ...buildDispatch({}), agent_id: "a1" });
		expect(v.permissionDecision).toBe("deny");
		expect(v.permissionDecisionReason).toBe(
			readFragment("dispatch-grandchild"),
		);
	});

	it("lets the parent's own dispatch through", () => {
		expect(envelopeOf(buildDispatch({}))).not.toHaveProperty(
			"permissionDecision",
		);
	});
});

it("stays out of another tool's input", () => {
	burnOn();
	expect(
		run({ tool_name: "SomeOtherTool", tool_input: { model: "sonnet" } }),
	).toBeNull();
});

function breakModule(lib: string, e: Error & { code?: string }) {
	const req = createRequire(__filename);
	const id = req.resolve(lib);
	const saved = req.cache[id];
	req.cache[id] = {
		id,
		filename: id,
		loaded: true,
		exports: new Proxy(
			{},
			{
				get() {
					throw e;
				},
			},
		),
	} as unknown as NodeJS.Module;
	return () => {
		if (saved) req.cache[id] = saved;
		else delete req.cache[id];
	};
}

describe("failing open", () => {
	it("leaves the dispatch as written, recorded, when a transform throws", () => {
		const input: Record<string, unknown> = { prompt: ready() };
		Object.defineProperty(input, "model", {
			enumerable: true,
			get() {
				throw new Error("broken");
			},
		});
		expect(
			run({ tool_name: "Agent", session_id: "s1", tool_input: input }),
		).toBeNull();
		expect(logs).toContain(
			"dispatch gate threw — dispatch left as written: broken",
		);
	});

	it("still refuses a prompt lacking its lines, and records the lost remap, when the model table is broken", () => {
		burnOn();
		const restore = breakModule("./model-table.js", new Error("broken"));
		let v: HookOut;
		let refused: HookOut;
		try {
			v = envelopeOf(buildDispatch({ model: "sonnet" }));
			refused = envelopeOf(buildBareDispatch({ model: "sonnet" }));
		} finally {
			restore();
		}
		expect(v).not.toHaveProperty("permissionDecision");
		expect(refused.permissionDecision).toBe("deny");
		expect(logs).toContain(
			"lib/model-table.js unreadable — the model table left this dispatch unmapped: broken",
		);
	});

	it("leaves the model as written, with the unreadable note, where the routing file will not load", () => {
		burnOn();
		const broken = path.join(dir, "routing.json");
		fs.writeFileSync(broken, JSON.stringify({ models: {} }));
		vi.stubEnv("WFC_MODEL_ROUTING", broken);
		const v = envelopeOf(buildDispatch({ model: "haiku" }));
		expect(v).not.toHaveProperty("permissionDecision");
		expect(logs).toContain(
			`lib/model-table.js unreadable — the model table left this dispatch unmapped: ${broken}: \`models\` names no alias`,
		);
	});

	it("records an unreadable model table as such", () => {
		burnOn();
		const restore = breakModule(
			"./model-table.js",
			Object.assign(new Error("gone"), { code: "MODULE_NOT_FOUND" }),
		);
		let v: HookOut;
		try {
			v = envelopeOf(buildDispatch({ model: "sonnet" }));
		} finally {
			restore();
		}
		expect(v).not.toHaveProperty("permissionDecision");
		expect(logs).toContain(
			"lib/model-table.js unreadable — the model table left this dispatch unmapped: gone",
		);
	});

	it("still names the line, and records it, when the artefact directory cannot be made", () => {
		fs.mkdirSync(path.join(project, ".claude", "tmp"), { recursive: true });
		fs.writeFileSync(path.join(project, ".claude", "tmp", "agents"), "");
		const v = envelopeOf(buildBareDispatch({}));
		expect(artefactOf(String(v.permissionDecisionReason))).toMatch(/^\//);
		expect(logs).toContain(
			"artefact directory not made — the agent's first shell append will fail",
		);
	});

	it("routes by the standard rows, recorded, when the burn marker cannot be placed", () => {
		const out = run(
			buildDispatch({ model: "haiku", effort: "max" }),
			{},
		) as unknown as HookOut;
		expect(fieldsOf(String(out.permissionDecisionReason))).toEqual({
			model: "haiku",
			effort: "low",
		});
		expect(logs).toContain(
			"burn-mode marker path unresolved — burn mode left this dispatch unmapped",
		);
	});

	it("routes by the standard rows, recorded, when lib/burn-mode.js will not load", () => {
		burnOn();
		const restore = breakModule("./burn-mode.js", new Error("broken"));
		let v: HookOut;
		try {
			v = envelopeOf(buildDispatch({ model: "haiku", effort: "max" }));
		} finally {
			restore();
		}
		expect(fieldsOf(String(v.permissionDecisionReason))).toEqual({
			model: "haiku",
			effort: "low",
		});
		expect(logs).toContain(
			"lib/burn-mode.js unreadable — burn mode left this dispatch unmapped: broken",
		);
	});

	it("leaves a payload with no prompt alone, recorded", () => {
		expect(run({ tool_name: "Agent", session_id: "s1" })).toBeNull();
		expect(logs).toContain(
			"no prompt in payload — agent dispatch allowed unchecked",
		);
	});
});

describe("the cases a mutant must not survive (#2791)", () => {
	it("denies a subagent's Task dispatch that names its own artefact", () => {
		const v = envelopeOf({
			tool_name: "Task",
			session_id: "s1",
			agent_id: "abc",
			tool_input: { prompt: "Artefact: a/b.md" },
		});
		expect(v.permissionDecision).toBe("deny");
	});

	it("reads an empty agent_id as the parent's", () => {
		const v = envelopeOf({ ...buildDispatch({}), agent_id: "" });
		expect(v).not.toHaveProperty("permissionDecision");
	});

	it("reads the marker as present only where it is a file", () => {
		fs.mkdirSync(marker);
		const v = envelopeOf(buildDispatch({ model: "haiku" }));
		expect(v).not.toHaveProperty("permissionDecision");
	});

	it("latches a rule only once it is said, so the other is still owed", () => {
		const opus = { model: "opus", effort: "high" };
		envelopeOf(buildDispatch(opus));
		const v = envelopeOf(
			buildDispatch({ ...opus, prompt: "Search the repo for the figure." }),
		);
		expect(v.additionalContext).not.toContain(readFragment("dispatch-tier"));
		expect(v.additionalContext).toContain(
			readFragment("dispatch-search-tracker"),
		);
	});
});

describe("from a linked worktree, the artefact is the main checkout's (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	it("names an artefact under the main checkout's .claude/tmp/agents, never the worktree's", () => {
		const out = runCore("guard-dispatch-gate", buildBareDispatch({}), {
			root: at.main,
			worktree: at.worktree,
			env: { WFC_BURN_MARKER: marker },
		}).output;
		const text = JSON.stringify(out);
		expect(text).toContain(path.join(at.main, ".claude", "tmp", "agents"));
		expect(text).not.toContain(at.worktree);
		expect(latchesAt(at.worktree)).toEqual([]);
	});
});

describe("its deliberate limits", () => {
	it("lets the dispatch that trips a rule launch, the rule riding on its result to correct only the next", () => {
		const v = envelopeOf(buildDispatch({ model: "opus", effort: "high" }));
		expect(v).not.toHaveProperty("permissionDecision");
		expect(v.additionalContext).toContain(readFragment("dispatch-tier"));
	});
});
