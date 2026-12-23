// @vitest-environment node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { AS_ROOT } from "./as-root-testkit.ts";
import type { CoreDecision } from "./core-contract.js";
import { decide, type EchoContext } from "./echo-call.js";
import { buildHostPorts } from "./echo-call-host.js";
import chain from "./echo-chain.js";
import { fakeTreeClassifier } from "./git-tree-fake.js";
import { buildToolCall, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { kitContext } from "./kit-context.js";
import { resolveScriptPaths } from "./script-path.js";
import { PARENT_TURN } from "./wait-text.js";

let dir: string;
let tmp: string;
let logs: string[];

interface Payload {
	session_id?: string;
	agent_id?: string;
	tool_name?: string;
	tool_input?: Record<string, unknown>;
	tool_response?: unknown;
}

const judge = (payload: Payload, over: Partial<EchoContext> = {}) =>
	refusal(
		decide(payload.session_id ?? "", {
			...kitContext(
				{ root: dir, payload: { ...payload }, log: (what) => logs.push(what) },
				{ moduleOn: () => false, treeClass: fakeTreeClassifier({}) },
			),
			corePaths: resolveScriptPaths,
			...buildHostPorts({ root: dir, log: (what) => logs.push(what) }),
			...over,
		}),
	);

const refusal = (d: CoreDecision | null): { deny: string } | null => {
	if (d === null || "deny" in d) return d;
	throw new Error(`not a deny: ${JSON.stringify(d)}`);
};

const record = (payload: Payload) => {
	const r = runCore(
		"record-tool-echo",
		{ ...payload },
		{ root: dir, event: "PostToolUse" },
	);
	expect(r.output).toBeNull();
	logs.push(...r.logs);
};

const call = (
	input: Record<string, unknown>,
	response: unknown,
	opts: { tool?: string; session?: string; agent?: string } = {},
) => {
	const base: Payload = {
		session_id: opts.session ?? "s1",
		...(opts.agent === undefined ? {} : { agent_id: opts.agent }),
		tool_name: opts.tool ?? "Bash",
		tool_input: input,
	};
	const verdict = judge(base);
	if (!verdict) record({ ...base, tool_response: response });
	return verdict;
};

const expectSilentAllow = (v: { deny: string } | null) => expect(v).toBeNull();

const expectDeny = (v: { deny: string } | null) => {
	expect(v).toHaveProperty("deny");
	return (v as { deny: string }).deny;
};

const stateFile = (session = "s1", agent = "main") =>
	path.join(tmp, "wfc-echo-chain", `${session}.${agent}`);

const SAME = { stdout: "1 passed", stderr: "", interrupted: false };
const LS = { command: "ls" };

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "echo-call-"));
	tmp = path.join(dir, "tmp");
	fs.mkdirSync(tmp);
	logs = [];
	vi.stubEnv("TMPDIR", tmp);
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("the chain", () => {
	it("passes two identical answers and denies the third call", () => {
		expectSilentAllow(call(LS, SAME));
		expectSilentAllow(call(LS, SAME));
		expectDeny(call(LS, SAME));
	});

	it("never fires on a first call, however long the session runs", () => {
		for (let i = 0; i < 5; i++)
			expectSilentAllow(call({ command: `echo ${i}` }, { stdout: `${i}` }));
	});

	it("resets on a differing answer", () => {
		call(LS, SAME);
		call(LS, { stdout: "2 passed" });
		expectSilentAllow(call(LS, SAME));
	});

	it("counts a run, not a total: one A after A A B is not the third A", () => {
		call(LS, SAME);
		call(LS, SAME);
		call(LS, { stdout: "changed" });
		expectSilentAllow(call(LS, SAME));
		call(LS, SAME);
		expectDeny(call(LS, SAME));
	});

	it("clears the chain on the deny, so the identical call passes next time", () => {
		call(LS, SAME);
		call(LS, SAME);
		expectDeny(call(LS, SAME));
		expectSilentAllow(call(LS, SAME));
	});

	it("keeps a cleared record readable — an empty field would shift the columns", () => {
		call(LS, SAME);
		call(LS, SAME);
		expectDeny(call(LS, SAME));
		const parsed = spawnSync(
			"bash",
			[
				"-c",
				`while IFS=$'\\t' read -r s h r t d; do printf '%s|%s|%s\\n' "$h" "$r" "$d"; done < "$1"`,
				"_",
				stateFile(),
			],
			{ encoding: "utf8" },
		);
		const lines = (parsed.stdout ?? "").trim().split("\n").filter(Boolean);
		expect(lines).toEqual(["-|0|1"]);
	});

	it("escalates: the second refusal on a call does not clear its chain", () => {
		call(LS, SAME);
		call(LS, SAME);
		expectDeny(call(LS, SAME));
		call(LS, SAME);
		call(LS, SAME);
		expectDeny(call(LS, SAME));
		expectDeny(call(LS, SAME));
		expectDeny(call(LS, SAME));
	});

	it("still lets a VARIED command through after the escalation", () => {
		for (let i = 0; i < 8; i++) call(LS, SAME);
		expectSilentAllow(call({ command: "ls -l" }, SAME));
	});
});

const READ_INPUT = { file_path: "/repo/.claude/tmp/echo-target.txt" };

const READ_FIRST = {
	type: "text",
	file: {
		filePath: "/repo/.claude/tmp/echo-target.txt",
		content: "alpha\nbeta\ngamma\n",
		numLines: 4,
		startLine: 1,
		totalLines: 4,
	},
};

const READ_UNCHANGED = {
	type: "file_unchanged",
	file: { filePath: "/repo/.claude/tmp/echo-target.txt" },
};

describe("what counts as the same call", () => {
	it("separates two different commands", () => {
		call({ command: "a" }, SAME);
		call({ command: "a" }, SAME);
		expectSilentAllow(call({ command: "b" }, SAME));
	});

	it("separates the same bytes read through a different tool", () => {
		call({ command: "x" }, SAME);
		call({ command: "x" }, SAME);
		expectSilentAllow(call({ command: "x" }, SAME, { tool: "Read" }));
	});

	it("separates two sessions", () => {
		call(LS, SAME);
		call(LS, SAME);
		expectSilentAllow(call(LS, SAME, { session: "s2" }));
	});

	it("separates the parent and each subagent under one session", () => {
		const read = (agent?: string) =>
			call(READ_INPUT, READ_FIRST, { tool: "Read", agent });
		expectSilentAllow(read());
		expectSilentAllow(read("sibling"));
		expectSilentAllow(read("late"));
	});

	it("still refuses one agent's own third identical call, parent or subagent", () => {
		for (const agent of [undefined, "sub"]) {
			expectSilentAllow(call(LS, SAME, { agent }));
			expectSilentAllow(call(LS, SAME, { agent }));
			expectDeny(call(LS, SAME, { agent }));
		}
	});

	it("reads an empty agent_id as the parent, as the latch key does", () => {
		call(LS, SAME);
		call(LS, SAME);
		expectDeny(call(LS, SAME, { agent: "" }));
		call(LS, SAME, { agent: "" });
		call(LS, SAME, { agent: "" });
		expectDeny(call(LS, SAME));
	});

	it("ignores field order in the input", () => {
		call({ command: "y", description: "d" }, SAME);
		call({ description: "d", command: "y" }, SAME);
		expectDeny(call({ command: "y", description: "d" }, SAME));
	});

	it("leaves lib/agent-poll.js's two shapes alone — the timed beat and the no-op", () => {
		for (const command of ["sleep 595; echo tick", "true", "  :  "]) {
			call({ command }, SAME);
			call({ command }, SAME);
			expectSilentAllow(call({ command }, SAME));
		}
	});

	it("never refuses a wait re-run until it reports, on a DONE or a CEILING answer (#5726)", () => {
		const done = {
			stdout:
				"DONE: this session holds no live touched, named, changed, isolated or queued test run",
			stderr: "",
			interrupted: false,
		};
		const ceiling = {
			stdout: "CEILING: 540 s passed with 1 run live — re-run this wait",
			stderr: "",
			interrupted: false,
		};
		for (const command of [
			"node scripts/in-flight-runs.js wait",
			"scripts/bg-run.sh wait suite 540",
			"timeout 540 node scripts/watch-artefact.js a.md 120 530 --log o.txt",
		])
			for (const answer of [done, ceiling]) {
				call({ command, timeout: 600_000 }, answer);
				call({ command, timeout: 600_000 }, answer);
				expectSilentAllow(call({ command, timeout: 600_000 }, answer));
			}
	});

	it("still refuses the third identical call that runs the wait script with no verb, or only reads it", () => {
		for (const command of [
			"node scripts/in-flight-runs.js",
			"cat scripts/in-flight-runs.js",
		]) {
			call({ command }, SAME);
			call({ command }, SAME);
			expectDeny(call({ command }, SAME));
		}
	});

	it("does not mistake a Read whose path merely starts with sleep", () => {
		const input = { file_path: "/tmp/sleep 600" };
		call(input, SAME, { tool: "Read" });
		call(input, SAME, { tool: "Read" });
		expectDeny(call(input, SAME, { tool: "Read" }));
	});

	it("leaves every tool but Bash and Read alone — ListAgents is lib/agent-poll.js's", () => {
		for (const tool of ["ListAgents", "Edit", "Grep"]) {
			call(LS, SAME, { tool });
			call(LS, SAME, { tool });
			expectSilentAllow(call(LS, SAME, { tool }));
		}
	});
});

describe("the Read short-circuit, on payloads captured at mantahostels#2616", () => {
	const read = (response: unknown) =>
		call(READ_INPUT, response, { tool: "Read" });

	it("refuses the THIRD call on an unchanged file, as on Bash", () => {
		expectSilentAllow(read(READ_FIRST));
		expectSilentAllow(read(READ_UNCHANGED));
		expectDeny(read(READ_UNCHANGED));
	});

	it("folds after a refusal cleared the chain, refusing again on the third", () => {
		expectSilentAllow(read(READ_FIRST));
		expectSilentAllow(read(READ_UNCHANGED));
		expectDeny(read(READ_UNCHANGED));
		expectSilentAllow(read(READ_UNCHANGED));
		expectSilentAllow(read(READ_UNCHANGED));
		expectDeny(read(READ_UNCHANGED));
	});
});

describe("a Read of a file rewritten since its last reads", () => {
	const target = () => path.join(dir, "shot.png");
	const read = () =>
		call({ file_path: target() }, READ_UNCHANGED, { tool: "Read" });
	const armed = () => {
		fs.writeFileSync(target(), "v1");
		expectSilentAllow(read());
		expectSilentAllow(read());
	};

	it("still refuses the third identical read of a file nobody touched", () => {
		armed();
		expectDeny(read());
	});

	it("lands the refusal on the third call after a real first read", () => {
		fs.writeFileSync(target(), "v1");
		const real = (response: unknown) =>
			call({ file_path: target() }, response, { tool: "Read" });
		expectSilentAllow(real(READ_FIRST));
		expectSilentAllow(real(READ_UNCHANGED));
		expectDeny(real(READ_UNCHANGED));
	});

	it("signs a missing file on its input alone", () => {
		const missing = { file_path: path.join(dir, "absent.png") };
		call(missing, READ_UNCHANGED, { tool: "Read" });
		call(missing, READ_UNCHANGED, { tool: "Read" });
		expectDeny(call(missing, READ_UNCHANGED, { tool: "Read" }));
		expect(logs).toEqual([]);
	});

	it("is allowed when the file read through a symlink was rewritten", () => {
		fs.writeFileSync(target(), "v1");
		const link = path.join(dir, "link.png");
		fs.symlinkSync(target(), link);
		const viaLink = () =>
			call({ file_path: link }, READ_UNCHANGED, { tool: "Read" });
		viaLink();
		viaLink();
		fs.writeFileSync(target(), "v2");
		expectSilentAllow(viaLink());
	});

	it("is allowed when the rewrite changed only the mtime, not the size", () => {
		armed();
		fs.writeFileSync(target(), "v2");
		const later = new Date(Date.now() + 5000);
		fs.utimesSync(target(), later, later);
		expectSilentAllow(read());
	});

	it("is allowed when a rename replaced the file, as a generator does", () => {
		const at = new Date(1_700_000_000_000);
		armed();
		fs.utimesSync(target(), at, at);
		expectSilentAllow(read());
		expectSilentAllow(read());
		const staged = path.join(dir, "shot.tmp");
		fs.writeFileSync(staged, "v1");
		fs.utimesSync(staged, at, at);
		fs.renameSync(staged, target());
		expectSilentAllow(read());
	});
});

describe("hygiene", () => {
	it("forgets a record older than the age bound", () => {
		call(LS, SAME);
		call(LS, SAME);
		const stale = fs
			.readFileSync(stateFile(), "utf8")
			.trim()
			.split("\n")
			.map((l) => {
				const f = l.split("\t");
				f[3] = String(Number(f[3]) - 7200);
				return f.join("\t");
			})
			.join("\n");
		fs.writeFileSync(stateFile(), `${stale}\n`);
		expectSilentAllow(call(LS, SAME));
		expectSilentAllow(call(LS, SAME));
	});

	it("takes over a crashed holder's `<file>.dlock`, the lock it shares with the recorder, and leaves none", () => {
		call(LS, SAME);
		call(LS, SAME);
		const lock = `${stateFile()}.dlock`;
		fs.mkdirSync(lock);
		const old = Date.now() / 1000 - 60;
		fs.utimesSync(lock, old, old);
		expectDeny(call(LS, SAME));
		expect(fs.existsSync(lock)).toBe(false);
		expectSilentAllow(call(LS, SAME));
	});

	it("writes nothing inside the repo", () => {
		call(LS, SAME);
		expect(fs.existsSync(stateFile())).toBe(true);
		expect(stateFile().startsWith(tmp)).toBe(true);
	});
});

describe("the deny", () => {
	it("tells the session what to do instead", () => {
		call(LS, SAME);
		call(LS, SAME);
		const reason = expectDeny(call(LS, SAME));
		expect(reason).toContain("hold the turn (`rule:job-holds-turn`)");
		expect(reason).toContain("VARY THE COMMAND");
	});

	it("gives the parent the poll guard's waiting instruction (#1779, #8491)", () => {
		call(LS, SAME);
		call(LS, SAME);
		expect(expectDeny(call(LS, SAME))).toContain(PARENT_TURN);
	});

	it("tells a subagent to wait inside its turn, never to end it", () => {
		call(LS, SAME, { agent: "sub1" });
		call(LS, SAME, { agent: "sub1" });
		const reason = expectDeny(call(LS, SAME, { agent: "sub1" }));
		expect(reason).toContain("wait inside the turn");
		expect(reason).toContain("ends your work for good");
		expect(reason).toContain("timeout: 600000");
		expect(reason).toContain("scripts/bg-run.sh wait <name>");
		expect(reason).toContain("retried directly");
		expect(reason).not.toContain(PARENT_TURN);
		expect(reason).toContain("VARY THE COMMAND");
	});
});

describe("fail-open, on the record", () => {
	it.skipIf(AS_ROOT)(
		"allows rather than denying forever when the reset cannot be written",
		() => {
			call(LS, SAME);
			call(LS, SAME);
			const chainDir = path.dirname(stateFile());
			fs.chmodSync(chainDir, 0o500);
			try {
				expectSilentAllow(
					judge({ session_id: "s1", tool_name: "Bash", tool_input: LS }),
				);
				expect(logs.join("\n")).toContain(
					"could not record the refusal — repeat allowed unchecked",
				);
			} finally {
				fs.chmodSync(chainDir, 0o700);
			}
		},
	);

	it("allows on a payload carrying no session at all, through the dispatcher", () => {
		const r = runCore(
			"guard-echo-call",
			{ tool_name: "Bash", tool_input: LS },
			{ root: dir },
		);
		expect(r.output).toBeNull();
		expect(r.logs.join("\n")).toContain(
			"no session_id in payload — repeat check allowed unchecked",
		);
	});
});

describe("through the dispatcher row (#2791)", () => {
	it("refuses the third identical Bash call off the recorder's store, under the env's TMPDIR", () => {
		const base = { session_id: "s1", tool_name: "Bash", tool_input: LS };
		const viaRow = () => runCore("guard-echo-call", base, { root: dir });
		for (let i = 0; i < 2; i++) {
			expect(viaRow().output).toBeNull();
			record({ ...base, tool_response: SAME });
		}
		const out = viaRow().output;
		expect(out?.permissionDecision).toBe("deny");
		expect(out?.permissionDecisionReason).toContain("VARY THE COMMAND");
	});

	it("keys a subagent's chain by the payload's agent_id, and tells it to wait in the turn (#1004, #1732)", () => {
		const base = {
			session_id: "s1",
			agent_id: "sub1",
			tool_name: "Bash",
			tool_input: LS,
		};
		const viaRow = () => runCore("guard-echo-call", base, { root: dir });
		for (let i = 0; i < 2; i++) {
			expect(viaRow().output).toBeNull();
			record({ ...base, tool_response: SAME });
		}
		expect(fs.existsSync(stateFile("s1", "asub1"))).toBe(true);
		expect(fs.existsSync(stateFile())).toBe(false);
		const reason = viaRow().output?.permissionDecisionReason ?? "";
		expect(reason).toContain("You are a subagent");
		expect(reason).not.toContain(PARENT_TURN);
	});
});

describe("the cases a mutant must not survive (#2791)", () => {
	const seeded = (run: number, denies: number) => {
		call(LS, SAME);
		const [sig] = fs.readFileSync(stateFile(), "utf8").split("\t");
		const now = Math.floor(Date.now() / 1000);
		fs.writeFileSync(stateFile(), `${sig}\th\t${run}\t${now}\t${denies}\n`);
		return sig;
	};

	it("leaves a neighbour's shapes and other tools alone even on an armed chain", () => {
		const now = Math.floor(Date.now() / 1000);
		const arm = (tool: string, input: Record<string, unknown>) => {
			fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
			fs.writeFileSync(
				stateFile(),
				`${chain.signature(tool, input, null)}\th\t2\t${now}\t0\n`,
			);
			return judge({ session_id: "s1", tool_name: tool, tool_input: input });
		};
		expectSilentAllow(arm("Bash", { command: "sleep 5; ls" }));
		expectSilentAllow(arm("Bash", { command: "true" }));
		expectSilentAllow(arm("ListAgents", LS));
		expectDeny(arm("Bash", LS));
	});

	it("says the refusal byte for byte, parent and subagent", () => {
		const said = (agent?: string) => {
			call(LS, SAME, { agent });
			call(LS, SAME, { agent });
			return expectDeny(call(LS, SAME, { agent }));
		};
		expect(said()).toBe(
			"This exact call has already run twice in a row and given the same answer both times — for a Read, the file unchanged since you last read it — so a third run is very unlikely to say anything new.\n\nIf you are waiting on a background job or a subagent, a repeat buys nothing. If this session is itself a background job, hold the turn (`rule:job-holds-turn`): work on while other work remains, then wait in the foreground. If not, end the turn on one line starting `waiting:`, with no tool call: the completion notification wakes the session or, arriving mid-call, is folded into the next tool result (97%, #845). Say nothing else about waiting.\n\nIf you genuinely need this again — the state it reads has changed since — VARY THE COMMAND and it will not match. The first refusal on a call clears its chain and lets the identical call through once more, but a second refusal on the same call does not, and from there only a varied command runs.",
		);
		expect(said("a1")).toBe(
			"This exact call has already run twice in a row and given the same answer both times — for a Read, the file unchanged since you last read it — so a third run is very unlikely to say anything new.\n\nIf you are waiting on a background job, wait inside the turn — what you wait on in the foreground with `timeout: 600000`, a bg-run.sh job with `scripts/bg-run.sh wait <name>`, a test run moved past `timeout: 15000` with `node scripts/in-flight-runs.js wait` in the foreground with `timeout: 600000`, re-run on `CEILING` (it also waits on your parent's runs, which share your session id), or the blocked operation retried directly. You are a subagent: ending your turn ends your work for good, since nothing wakes you to resume it.\n\nIf you genuinely need this again — the state it reads has changed since — VARY THE COMMAND and it will not match. The first refusal on a call clears its chain and lets the identical call through once more, but a second refusal on the same call does not, and from there only a varied command runs.",
		);
	});

	it("allows at run 1, refuses at run 2", () => {
		seeded(1, 0);
		expectSilentAllow(
			judge({ session_id: "s1", tool_name: "Bash", tool_input: LS }),
		);
		seeded(2, 0);
		expectDeny(judge({ session_id: "s1", tool_name: "Bash", tool_input: LS }));
	});

	it("writes the cleared record on a first refusal and the armed one on a second", () => {
		const sig = seeded(2, 0);
		judge({ session_id: "s1", tool_name: "Bash", tool_input: LS });
		expect(fs.readFileSync(stateFile(), "utf8")).toMatch(
			new RegExp(`^${sig}\\t-\\t0\\t\\d+\\t1\\n$`),
		);
		seeded(2, 1);
		judge({ session_id: "s1", tool_name: "Bash", tool_input: LS });
		expect(fs.readFileSync(stateFile(), "utf8")).toMatch(
			new RegExp(`^${sig}\\th\\t2\\t\\d+\\t2\\n$`),
		);
	});

	it("allows, logged, where the escalated refusal cannot be recorded", () => {
		seeded(2, 1);
		expectSilentAllow(
			judge(
				{ session_id: "s1", tool_name: "Bash", tool_input: LS },
				{ chain: () => false },
			),
		);
		expect(logs).toContain(
			"could not record the refusal — repeat allowed unchecked",
		);
	});

	it("allows, logged, where the store will not read", () => {
		expectSilentAllow(
			judge(
				{ session_id: "s1", tool_name: "Bash", tool_input: LS },
				{ readChain: () => null },
			),
		);
		expect(logs).toContain(
			"could not read the chain store — repeat allowed unchecked",
		);
	});

	it("signs a Read on its input alone where its file will not stat", () => {
		const input = { file_path: path.join(dir, "f") };
		fs.writeFileSync(input.file_path, "x");
		const now = Math.floor(Date.now() / 1000);
		fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
		fs.writeFileSync(
			stateFile(),
			`${chain.signature("Read", input, null)}\th\t2\t${now}\t0\n`,
		);
		const base = { session_id: "s1", tool_name: "Read", tool_input: input };
		expectSilentAllow(judge(base));
		expectDeny(judge(base, { fileState: () => null }));
	});

	it("spells the refusal's core paths through corePaths", () => {
		call(LS, SAME, { agent: "s" });
		call(LS, SAME, { agent: "s" });
		expect(
			expectDeny(
				judge(
					{
						session_id: "s1",
						agent_id: "s",
						tool_name: "Bash",
						tool_input: LS,
					},
					{ corePaths: (t: string) => t.replaceAll("scripts/", "ROOT/") },
				),
			),
		).toContain("ROOT/bg-run.sh wait <name>");
	});

	it("reads the chain named by the segmented session and the agent", () => {
		const seen: string[] = [];
		judge(
			{ session_id: "s/1", tool_name: "Bash", tool_input: LS },
			{
				readChain: (name: string) => {
					seen.push(name);
					return "";
				},
			},
		);
		expect(seen).toEqual(["s_1.main"]);
	});
});

describe("from a linked worktree, the echo chain is the machine's, not a tree's (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const judgeFrom = (worktree?: string) =>
		runCore("guard-echo-call", buildToolCall("Bash", LS), {
			root: at.main,
			...(worktree ? { worktree } : {}),
		}).output;
	const recordAtMain = () =>
		runCore(
			"record-tool-echo",
			buildToolCall("Bash", LS, { tool_response: SAME }),
			{
				root: at.main,
				event: "PostToolUse",
			},
		);

	it("refuses the worktree's third identical call after two answered in the main checkout", () => {
		for (let i = 0; i < 2; i++) {
			expect(judgeFrom()).toBeNull();
			recordAtMain();
		}
		expect(judgeFrom(at.worktree)?.permissionDecision).toBe("deny");
	});
});
