// @vitest-environment node

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { decide } from "./dispatch-rewrite.js";
import { latchesAt, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { runInProcessAsync } from "./run-in-process.js";

const FILE = "/repo/.claude/tmp/agents/d-0badf00d.md";
const FIXTURE = path.resolve(
	__dirname,
	"../fixtures/model-routing/fixture.json",
);
beforeEach(() => {
	vi.stubEnv("WFC_MODEL_ROUTING", FIXTURE);
});
const WATCHER = path.join(__dirname, "..", "watch-artefact.js");
const STEM_TAIL = /\n\nScratch stem: `s1-[0-9a-f]{6}`\.[^\n]*\n$/;
const unstemmed = (prompt: string) => {
	expect(prompt).toMatch(STEM_TAIL);
	return prompt.replace(STEM_TAIL, "");
};

function rewrite(
	input: unknown,
	{
		file = FILE,
		burn = false,
		home = "/home/u",
		model = "",
		job = false,
		markFails = false,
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
			makeDir: (at: string) => made.push(at) > 0,
			markReviewInFlight: () => {
				if (markFails) throw new Error("EACCES");
			},
			isFile: () => burn,
			log: (what: string) => logged.push(what),
			ruleText: () => "",
		}),
	);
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

describe("the composed rewrite", () => {
	it("carries both changes in one updatedInput", () => {
		const out = rewrite(
			{ prompt: "Do it.", description: "d", model: "haiku" },
			{ file: FILE, burn: true },
		);
		expect(out?.updatedInput).toMatchObject({
			model: "fable",
			effort: "high",
			description: "d",
			prompt: expect.stringContaining(`Artefact: ${FILE}`),
		});
		expect(out?.prelude).toContain("watch-artefact.js");
		expect(out?.prelude).toContain("from `haiku` to `fable` at `high`");
		expect(out?.made).toEqual([path.dirname(FILE)]);
	});

	it("names no artefact where only the model moved", () => {
		const out = rewrite(
			{ prompt: "Artefact: a/b.md", model: "haiku" },
			{ file: FILE, burn: true },
		);
		expect(out?.updatedInput).toMatchObject({ model: "fable" });
		expect(out?.made).toEqual([]);
	});

	it("applies the standard rows while burn mode is off", () => {
		const out = rewrite(
			{ prompt: "x", model: "sonnet" },
			{ file: FILE, burn: false },
		);
		expect(out?.updatedInput).toMatchObject({ model: "opus" });
		expect(out?.updatedInput).not.toHaveProperty("effort");
	});

	it("tells the watch on a prompt's own artefact, changing nothing (#2013)", () => {
		const out = rewrite(
			{ prompt: "Artefact: a/b.md", model: "haiku", effort: "low" },
			{ file: FILE, burn: false },
		);
		expect(Object.keys(out?.updatedInput ?? {}).sort()).toEqual([
			"effort",
			"model",
			"prompt",
		]);
		expect(out?.updatedInput).toMatchObject({ model: "haiku", effort: "low" });
		expect(unstemmed(String(out?.updatedInput?.prompt))).toBe(
			"Artefact: a/b.md",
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
			const out = rewrite({ prompt: "Artefact: ~/x/a.md" }, { home });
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
		const out = rewrite({ prompt: "Artefact: ~/x/a.md" }, { home: "rel" });
		expect(out?.prelude).toContain("names its artefact: ~/x/a.md.");
	});

	it("tells an agent with no artefact to watch to end the turn", () => {
		const out = rewrite(
			{ prompt: "Find it.", subagent_type: "Explore" },
			{ file: FILE, burn: false },
		);
		expect(out?.prelude).toMatch(/^While this agent runs, end the turn/);
	});

	it("hands a web-fetch agent, which cannot write a file, no artefact watch (#5496)", () => {
		const out = rewrite(
			{ prompt: "Read https://example.com.", subagent_type: "web-fetch" },
			{ file: FILE },
		);
		expect(out?.updatedInput).toBeUndefined();
		expect(out?.prelude).not.toContain("watch-artefact");
		expect(out?.prelude).toMatch(/^While this agent runs, end the turn/);
	});

	describe("in a background job, which holds its turn (#5496)", () => {
		it.each([
			["a supplied artefact", { prompt: "Do it." }],
			["the prompt's own artefact", { prompt: "Artefact: .claude/tmp/x.md" }],
		])(
			"prescribes a backgrounded watch while work remains, a foreground one once idle, for %s, never ending the turn (#5554)",
			(_n, input) => {
				const prelude = String(rewrite(input, { job: true })?.prelude);
				expect(prelude).toMatch(/hold the turn on `node .*watch-artefact\.js/);
				expect(prelude).toContain(
					"Run it with `run_in_background` while other work remains, in the foreground once idle, as `rule:job-holds-turn` says (#5554).",
				);
				expect(prelude).toContain("A `DONE` means the agent has stopped");
				expect(prelude).not.toMatch(/end the turn|backgrounded/);
			},
		);

		it("hands an agent with no artefact a log-only wait, foreground once idle (#5515, #5554)", () => {
			const prelude = String(
				rewrite({ prompt: "Find it.", subagent_type: "Explore" }, { job: true })
					?.prelude,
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
			{ model: "sonnet" },
			["dispatch-tier"],
		],
		[
			"a tracker-less search of the repo",
			{ prompt: "Search the repo for it." },
			["dispatch-search-tracker"],
		],
		["neither", { model: "haiku" }, []],
	])("names the rules %s trips", (_n, call, rules) => {
		const out = rewrite(
			{ prompt: "Do it.", ...call },
			{ file: FILE, burn: false },
		);
		expect(out?.tripped).toEqual(rules);
	});

	it("judges the tier as asked, before the table's remap", () => {
		const out = rewrite(
			{ prompt: "Do it.", model: "sonnet" },
			{ file: FILE, burn: false },
		);
		expect(out?.updatedInput).toMatchObject({ model: "opus" });
		expect(out?.tripped).toEqual(["dispatch-tier"]);
	});

	it.each([
		["a non-object", "x"],
		["null", null],
	])("is null for %s", (_n, input) => {
		expect(rewrite(input, { file: FILE, burn: true })).toBeNull();
	});
});

const watchCommand = (file: string) =>
	/backgrounded `([^`]+)`/.exec(
		String(rewrite({ prompt: "Do it." }, { file })?.prelude),
	)?.[1] ?? expect.fail("the context names no backgrounded watch");

describe("a routed-away session, in either mode (#4992)", () => {
	const Away = "test-sonnet-1[1m]";
	it("pins a dispatch that would inherit the session's model to the standard row", () => {
		const v = rewrite(
			{ prompt: "Artefact: .claude/tmp/x.md", description: "d" },
			{ model: Away },
		);
		expect(v?.updatedInput?.model).toBe("opus");
		expect(v?.prelude).toContain("would have inherited");
	});

	it("pins it while burn mode is on too", () => {
		const v = rewrite(
			{ prompt: "Artefact: .claude/tmp/x.md", description: "d" },
			{ model: Away, burn: true },
		);
		expect(v?.updatedInput?.model).toBe("opus");
	});

	it("refuses a fork, whose model no field moves, with the rule and the model to name instead", () => {
		const out = decide(
			"",
			fakeKitContext({
				sessionModel: () => Away,
				input: { subagent_type: "fork", prompt: "p", description: "d" },
				env: { WFC_BURN_MARKER: "/burn-marker", HOME: "/home/u" },
				session: "s1",
				artefactFile: () => FILE,
				makeDir: () => true,
				markReviewInFlight: () => undefined,
				isFile: () => false,
				log: () => undefined,
				ruleText: (id: string) => `rule ${id}`,
			}),
		);
		expect(out).toEqual({
			deny: 'rule dispatch-fable-fork\n\nFor this session: `model: "opus"`.\n',
		});
	});

	it("lets a fork through from a session not routed away", () => {
		const v = rewrite(
			{ subagent_type: "fork", prompt: "p", description: "d" },
			{ model: "test-opus-2" },
		);
		expect(v).not.toBeNull();
	});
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
					rewrite({ prompt: "Do it." }, { file: FILE, job: true })?.prelude,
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
			watchCommand("/my repo/it's.md").endsWith(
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
		fs.mkdtempSync(path.join(os.tmpdir(), "dispatch-rewrite-")),
	);
	project = path.join(dir, "project");
	fs.mkdirSync(project);
	marker = path.join(dir, "burn-mode");
	logs = [];
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const buildDispatch = (input: Record<string, unknown>) => ({
	tool_name: "Agent",
	session_id: "s1",
	tool_input: { prompt: "Do the work.", description: "do a thing", ...input },
});

const run = (
	payload: Record<string, unknown>,
	env: Record<string, string> = { WFC_BURN_MARKER: marker },
) => {
	const r = runCore("guard-dispatch-rewrite", payload, { root: project, env });
	logs.push(...r.logs);
	return r.output;
};

interface HookOut {
	permissionDecision?: string;
	permissionDecisionReason?: string;
	additionalContext?: string;
	updatedInput: Record<string, string>;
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

describe("the artefact line", () => {
	it("is supplied where the prompt names none, and the session told the path and the check", () => {
		const v = envelopeOf(buildDispatch({}));
		expect(v.permissionDecision).toBe("allow");
		const m = /^Artefact: (\S+)$/m.exec(v.updatedInput.prompt);
		expect(m).not.toBeNull();
		const file = m?.[1] as string;
		expect(file.startsWith(`${project}/.claude/tmp/agents/do-a-thing-`)).toBe(
			true,
		);
		expect(v.updatedInput.prompt).toContain("as each one lands");
		expect(v.additionalContext).toContain(file);
		expect(v.additionalContext).toContain("watch-artefact.js");
		expect(v.additionalContext).toContain(` ${file} 120 --log <output_file>\``);
		expect(fs.existsSync(path.dirname(file))).toBe(true);
	});

	it("is left alone where the prompt names a usable one, the session told to watch it (#2013)", () => {
		const v = envelopeOf(
			buildDispatch({ prompt: "Do it.\nArtefact: .claude/tmp/x.md" }),
		);
		expect(unstemmed(v.updatedInput.prompt)).toBe(
			"Do it.\nArtefact: .claude/tmp/x.md",
		);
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

	it("replaces a placeholder in place", () => {
		const v = envelopeOf(
			buildDispatch({ prompt: "Do it.\nArtefact: <path>\nThen report." }),
		);
		const lines = v.updatedInput.prompt.split("\n");
		expect(lines[0]).toBe("Do it.");
		expect(lines[1]).toMatch(/^Artefact: \/.+\.md$/);
		expect(unstemmed(v.updatedInput.prompt).split("\n").at(-1)).toBe(
			"Then report.",
		);
		expect(v.updatedInput.prompt).not.toContain("<path>");
	});

	it("is not supplied to an agent type with no file-writing tool, told only to end the turn", () => {
		const v = envelopeOf(buildDispatch({ subagent_type: "statusline-setup" }));
		expect(v).not.toHaveProperty("updatedInput");
		expect(v.additionalContext).toBe(
			"While this agent runs, end the turn: its completion notification wakes this session, so a poll learns nothing.",
		);
	});

	it("is supplied to a fork", () => {
		const v = envelopeOf(buildDispatch({ subagent_type: "fork" }));
		expect(v.updatedInput.prompt).toMatch(/^Artefact: \//m);
	});

	it("gets a different absolute path on each call", () => {
		const a = envelopeOf(buildDispatch({})).updatedInput.prompt;
		const b = envelopeOf(buildDispatch({})).updatedInput.prompt;
		const pathOf = (p: string) => /^Artefact: (\S+)$/m.exec(p)?.[1] as string;
		expect(path.isAbsolute(pathOf(a))).toBe(true);
		expect(path.isAbsolute(pathOf(b))).toBe(true);
		expect(pathOf(a)).not.toBe(pathOf(b));
	});
});

describe("the scratch stem line (#7432)", () => {
	const stemOf = (prompt: string) =>
		/^Scratch stem: `([^`]+)`/m.exec(prompt)?.[1] ?? null;

	it("ends every dispatch's prompt, after the artefact line", () => {
		const prompt = envelopeOf(buildDispatch({})).updatedInput.prompt;
		expect(stemOf(prompt)).toMatch(/^s1-[0-9a-f]{6}$/);
		expect(prompt.indexOf("Scratch stem:")).toBeGreaterThan(
			prompt.indexOf("Artefact:"),
		);
	});

	it("differs between two dispatches of one session", () => {
		const a = stemOf(envelopeOf(buildDispatch({})).updatedInput.prompt);
		const b = stemOf(envelopeOf(buildDispatch({})).updatedInput.prompt);
		expect(a).not.toBe(b);
	});

	it.each(["Explore", "Plan"])(
		"reaches an %s agent, which has a shell though no artefact",
		(type) => {
			const v = envelopeOf(buildDispatch({ subagent_type: type }));
			expect(stemOf(v.updatedInput.prompt)).not.toBeNull();
		},
	);

	it.each(["web-fetch", "statusline-setup"])(
		"is not given to a %s agent, which has no shell",
		(type) => {
			expect(
				envelopeOf(buildDispatch({ subagent_type: type })),
			).not.toHaveProperty("updatedInput");
		},
	);

	it("is not doubled on a prompt that already carries one", () => {
		const prompt =
			"Do it.\nArtefact: .claude/tmp/x.md\n\nScratch stem: `s1-000000`. x";
		expect(envelopeOf(buildDispatch({ prompt }))).not.toHaveProperty(
			"updatedInput",
		);
	});

	it("is not given with no session id", () => {
		const v = envelopeOf({
			...buildDispatch({ prompt: "Artefact: .claude/tmp/x.md" }),
			session_id: "",
		});
		expect(v).not.toHaveProperty("updatedInput");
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
				"guard-dispatch-rewrite",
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
		const out = rewrite(
			{ prompt: "Review it.\nArtefact: .claude/tmp/review-spec-s1.md" },
			{ markFails: true },
		);
		expect(out?.prelude).toContain("names its artefact");
		expect(out?.logged).toEqual([
			expect.stringContaining("review in-flight record not written"),
		]);
	});

	it.each([
		["no artefact line", "Review it."],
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

describe("burn mode, in the same rewrite", () => {
	it("moves the model and supplies the line in one rewrite", () => {
		burnOn();
		const v = envelopeOf(buildDispatch({ model: "haiku" }));
		expect(v.updatedInput.model).toBe("fable");
		expect(v.updatedInput.effort).toBe("high");
		expect(v.updatedInput.prompt).toMatch(/^Artefact: \//m);
		expect(v.updatedInput.description).toBe("do a thing");
		expect(v.additionalContext).toContain("from `haiku` to `fable` at `high`");
		expect(v.additionalContext).toContain("watch-artefact.js");
	});

	it("changes only the model and effort where the prompt already names an artefact", () => {
		burnOn();
		const prompt = "Do it.\nArtefact: .claude/tmp/x.md";
		const v = envelopeOf(
			buildDispatch({ model: "opus", effort: "high", prompt }),
		);
		expect(v.updatedInput).toEqual({
			prompt: expect.stringMatching(STEM_TAIL),
			description: "do a thing",
			model: "sonnet",
			effort: "high",
		});
		expect(unstemmed(v.updatedInput.prompt)).toBe(prompt);
		expect(v.additionalContext).toContain("names its artefact");
	});

	it.each([
		["a row that keeps model and effort", { model: "sonnet", effort: "max" }],
		["no model", {}],
	])("changes nothing on %s with a usable line", (_n, call) => {
		burnOn();
		const v = envelopeOf(
			buildDispatch({ ...call, prompt: "Artefact: .claude/tmp/x.md" }),
		);
		expect(v.updatedInput).toEqual({
			...call,
			description: "do a thing",
			prompt: expect.stringMatching(STEM_TAIL),
		});
	});

	it("routes by the standard rows while the marker is absent", () => {
		const v = envelopeOf(buildDispatch({ model: "haiku" }));
		expect(v.updatedInput.model).toBe("haiku");
		expect(v.updatedInput.effort).toBe("low");
	});

	it("routes by the standard rows, never burn mode's, in a session on an overflow seat (#4919)", () => {
		burnOn();
		const overflow = { WFC_BURN_MARKER: marker, WFC_OVERFLOW_SESSION: "s1" };
		const opus = run(
			buildDispatch({ model: "opus" }),
			overflow,
		) as unknown as HookOut;
		expect(opus.updatedInput.model).toBe("opus");
		const sonnet = run(
			buildDispatch({ model: "sonnet" }),
			overflow,
		) as unknown as HookOut;
		expect(sonnet.updatedInput.model).toBe("opus");
		const other = run(buildDispatch({ model: "opus" }), {
			WFC_BURN_MARKER: marker,
			WFC_OVERFLOW_SESSION: "s2",
		}) as unknown as HookOut;
		expect(other.updatedInput.model).toBe("sonnet");
	});

	it("judges a Task payload, the other spelling of a dispatch", () => {
		burnOn();
		const v = envelopeOf({
			tool_name: "Task",
			tool_input: { model: "haiku", prompt: "Artefact: a/b.md" },
		});
		expect(v.updatedInput.model).toBe("fable");
	});
});

describe("the dispatch rules, printed at the call (#2013)", () => {
	it("hands over the effort guide rule whole on a tier it routes away from, once a session", () => {
		const first = envelopeOf(buildDispatch({ model: "sonnet" }));
		expect(first.additionalContext).toContain("This dispatch names `sonnet`");
		expect(first.additionalContext).toContain(readFragment("dispatch-tier"));
		const again = envelopeOf(buildDispatch({ model: "sonnet" }));
		expect(again.additionalContext).toContain("This dispatch names `sonnet`");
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
		const v = envelopeOf(
			buildDispatch({
				model: "sonnet",
				prompt: "Search the repo for the figure.",
			}),
		);
		const notes = rewrite(
			{
				prompt: v.updatedInput.prompt.split("\nArtefact:")[0],
				description: "do a thing",
				model: "sonnet",
			},
			{
				file: /^Artefact: (\S+)$/m.exec(v.updatedInput.prompt)?.[1] ?? "",
				burn: false,
			},
		)?.prelude;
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
		expect(envelopeOf(buildDispatch({})).permissionDecision).toBe("allow");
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
		const input: Record<string, unknown> = { prompt: "Do it." };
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
			"dispatch rewrite threw — dispatch left as written: broken",
		);
	});

	it("still supplies the line, and records the lost remap, when the model table is broken", () => {
		burnOn();
		const restore = breakModule("./model-table.js", new Error("broken"));
		let v: HookOut;
		try {
			v = envelopeOf(buildDispatch({ model: "sonnet" }));
		} finally {
			restore();
		}
		expect(v.updatedInput.model).toBe("sonnet");
		expect(v.updatedInput.prompt).toMatch(/^Artefact: \//m);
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
		expect(v.updatedInput.model).toBe("haiku");
		expect(v.updatedInput.prompt).toMatch(/^Artefact: \//m);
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
		expect(v.updatedInput.model).toBe("sonnet");
		expect(logs).toContain(
			"lib/model-table.js unreadable — the model table left this dispatch unmapped: gone",
		);
	});

	it("still supplies the line, and records it, when the artefact directory cannot be made", () => {
		fs.mkdirSync(path.join(project, ".claude", "tmp"), { recursive: true });
		fs.writeFileSync(path.join(project, ".claude", "tmp", "agents"), "");
		const v = envelopeOf(buildDispatch({}));
		expect(v.updatedInput.prompt).toMatch(/^Artefact: \//m);
		expect(logs).toContain(
			"artefact directory not made — the agent's first shell append will fail",
		);
	});

	it("routes by the standard rows, recorded, when the burn marker cannot be placed", () => {
		const out = run(
			buildDispatch({ model: "haiku" }),
			{},
		) as unknown as HookOut;
		expect(out.updatedInput.model).toBe("haiku");
		expect(out.updatedInput.effort).toBe("low");
		expect(out.updatedInput.prompt).toMatch(/^Artefact: \//m);
		expect(logs).toContain(
			"burn-mode marker path unresolved — burn mode left this dispatch unmapped",
		);
	});

	it("routes by the standard rows, recorded, when lib/burn-mode.js will not load", () => {
		burnOn();
		const restore = breakModule("./burn-mode.js", new Error("broken"));
		let v: HookOut;
		try {
			v = envelopeOf(buildDispatch({ model: "haiku" }));
		} finally {
			restore();
		}
		expect(v.updatedInput.model).toBe("haiku");
		expect(v.updatedInput.effort).toBe("low");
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
		expect(v.permissionDecision).toBe("allow");
	});

	it("reads the marker as present only where it is a file", () => {
		fs.mkdirSync(marker);
		const v = envelopeOf(buildDispatch({ model: "haiku" }));
		expect(v.updatedInput.model).toBe("haiku");
	});

	it("latches a rule only once it is said, so the other is still owed", () => {
		envelopeOf(buildDispatch({ model: "sonnet" }));
		const v = envelopeOf(
			buildDispatch({
				model: "sonnet",
				prompt: "Search the repo for the figure.",
			}),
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
		const out = runCore("guard-dispatch-rewrite", buildDispatch({}), {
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
		const v = envelopeOf(buildDispatch({ model: "sonnet" }));
		expect(v.permissionDecision).toBe("allow");
		expect(v.additionalContext).toContain(readFragment("dispatch-tier"));
	});
});
