// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { MAX_BLOCKS } from "./lib/hook-block.js";
import {
	answering,
	answerWith,
	ask,
	buildBoth,
	buildCallable,
	configWithDisabled,
	dir,
	GUARD,
	gitleaksStub,
	marker,
	outcomeOf,
	PLAIN,
	REPORTER,
	ROUND,
	readLogLines,
	run,
	saidBy,
	sid,
	stub,
	UNREACHABLE,
} from "./lib/jev-advisory-testkit.ts";
import { keptSpawn } from "./lib/kept-spawn.js";
import { runInProcess, runInProcessAsync } from "./lib/run-in-process.js";
import { copyLibs, readProgramLibs } from "./lib-closure-fixture.ts";

describe("the round-marker gate", () => {
	it("leaves a message the other guard already owns to it", async () => {
		const { res } = await ask(ROUND, 0.99);
		expect(saidBy(res)).toBe("");
		const [line] = readLogLines();
		expect(line.outcome).toBe("skipped-marker");
		expect(line).not.toHaveProperty("confidence");
	});

	it("takes the switch first, before every other limb", async () => {
		expect(await outcomeOf(ROUND, { WFC_JEV_ADVISORY: "0" })).toBe(
			"skipped-disabled",
		);
	});

	it("never calls the vendor on a round-marked message once the notices are spent", async () => {
		fs.writeFileSync(marker(`.fix-or-file-nagged-${sid}`), `${MAX_BLOCKS}\n`);
		const { res, asks } = await ask(ROUND, 0.99);
		expect(asks).toEqual([]);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-marker");
	});
});

describe("the master switch", () => {
	it("skips when the check name is in the disabled list", async () => {
		configWithDisabled(["jev-advisory"]);
		expect(await outcomeOf(PLAIN)).toBe("skipped-disabled");
	});

	it.each(["0", "false", "OFF"])(
		"skips on WFC_JEV_ADVISORY=%s",
		async (value) => {
			expect(await outcomeOf(PLAIN, { WFC_JEV_ADVISORY: value })).toBe(
				"skipped-disabled",
			);
		},
	);

	it("runs on an override that does not spell 'off'", async () => {
		expect(await outcomeOf(PLAIN, { WFC_JEV_ADVISORY: "1" })).toBe(
			"skipped-no-sdk",
		);
	});

	it("sends nothing and says nothing while the switch is set", async () => {
		const { res, asks } = await ask(PLAIN, 0.99, { WFC_JEV_ADVISORY: "0" });
		expect(asks).toEqual([]);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-disabled");
	});

	it("logs nothing at all when the script basename is disabled instead", async () => {
		configWithDisabled(["guard-jev-advisory.js"]);
		await run(PLAIN);
		expect(readLogLines()).toEqual([]);
	});
});

describe("the warn budget", () => {
	it("skips once the session's warns are spent", async () => {
		fs.writeFileSync(marker(`.jev-advisory-nagged-${sid}`), `${MAX_BLOCKS}\n`);
		const { res } = await ask(PLAIN, 0.99);
		expect(saidBy(res)).toBe("");
		expect(readLogLines()[0].outcome).toBe("skipped-budget");
	});

	it("runs while the budget is only part spent", async () => {
		fs.writeFileSync(
			marker(`.jev-advisory-nagged-${sid}`),
			`${MAX_BLOCKS - 1}\n`,
		);
		expect(await outcomeOf(PLAIN)).toBe("skipped-no-sdk");
	});

	it("is spent by a flag and by nothing else", async () => {
		const counter = marker(`.jev-advisory-nagged-${sid}`);
		await ask(PLAIN, 0.2);
		expect(fs.existsSync(counter)).toBe(false);
		await ask(PLAIN, 0.9);
		expect(fs.readFileSync(counter, "utf8").trim()).toBe("1");
	});
});

describe("no rate gate (#703)", () => {
	it("checks a second turn straight after the first", async () => {
		const { base, asks } = await answering(0.2);
		const env = buildCallable(base);
		await run(PLAIN, env);
		await run(`${PLAIN} Again.`, env);
		expect(asks).toHaveLength(2);
		expect(readLogLines().map((l) => l.outcome)).toEqual(["clear", "clear"]);
	});
});

describe("the vendor gate", () => {
	it("skips because the key is absent, naming which half was missing", async () => {
		await run(PLAIN);
		expect(readLogLines()[0].why).toBe("key");
	});

	it("skips with no throw where the SDK itself is unreachable", async () => {
		const bin = path.join(dir, "scripts");
		copyLibs(path.join(bin, "lib"), readProgramLibs("guard-jev-advisory.js"));
		fs.copyFileSync(GUARD, path.join(bin, "guard-jev-advisory.js"));

		const res = keptSpawn("boundary").spawnSync(
			process.execPath,
			[path.join(bin, "guard-jev-advisory.js")],
			{
				input: JSON.stringify({
					hook_event_name: "Stop",
					session_id: sid,
					last_assistant_message: PLAIN,
					transcript_path: path.join(dir, "absent.jsonl"),
				}),
				cwd: dir,
				encoding: "utf8",
				env: {
					...process.env,
					WFC_REPO_ROOT: dir,
					AI_GATEWAY_API_KEY: "test-key",
					WFC_GITLEAKS: gitleaksStub(0),
				},
			},
		);
		expect(res.status).toBe(0);
		expect(res.stdout).toBe("");
		expect(res.stderr).toBe("");
		expect(readLogLines()).toHaveLength(1);
		expect(readLogLines()[0].outcome).toBe("skipped-no-sdk");
		expect(readLogLines()[0].why).toBe("sdk");
	}, 20_000);

	it("takes the key from the secrets file where the environment has none", async () => {
		fs.mkdirSync(path.join(dir, "workflow-core"));
		fs.writeFileSync(
			path.join(dir, "workflow-core", "secrets.env"),
			'AI_GATEWAY_API_KEY="from-the-file"\n',
		);
		const { base, asks } = await answering(0.9);
		await run(PLAIN, { WFC_JEV_BASE_URL: base });
		expect(asks).toHaveLength(1);
		expect(readLogLines()[0].outcome).toBe("flagged");
	});

	it("prefers the environment over the secrets file", async () => {
		fs.mkdirSync(path.join(dir, "workflow-core"));
		fs.writeFileSync(
			path.join(dir, "workflow-core", "secrets.env"),
			"AI_GATEWAY_API_KEY=from-the-file\n",
		);
		const { base, asks } = await answering(0.9);
		await run(PLAIN, {
			AI_GATEWAY_API_KEY: "from-the-environment",
			WFC_JEV_BASE_URL: base,
		});
		expect(asks).toHaveLength(1);
	});

	it("writes the key nowhere — not the log, not the advisory line", async () => {
		const { res } = await ask(PLAIN, 0.9, {
			AI_GATEWAY_API_KEY: "sk-a-very-distinctive-key",
		});
		const raw = fs.readFileSync(marker(".jev-advisory-log.jsonl"), "utf8");
		expect(raw).not.toContain("sk-a-very-distinctive-key");
		expect(res.stdout).not.toContain("sk-a-very-distinctive-key");
	});
});

describe("what the vendor is asked", () => {
	it("posts the spike's question, verbatim, to the evaluation endpoint", async () => {
		const { asks } = await ask(PLAIN, 0.9);
		expect(asks).toHaveLength(1);
		expect(asks[0].method).toBe("POST");
		expect(asks[0].url).toBe("/evaluation-model");
		expect(asks[0].body.state).toBe(PLAIN);
	});

	it("asks the choice question as one boolean with both criteria spelled out", async () => {
		const { asks } = await ask(PLAIN, 0.9);
		const questions = asks[0].body.questions as Record<
			string,
			{ type: string; instructions: string; criteria: object }
		>;
		const q = questions.puts_choice;
		expect(Object.keys(questions)).toEqual(["puts_choice", "leaves_problem"]);
		expect(q.type).toBe("boolean");
		expect(q.instructions).toContain(
			"two or more alternative courses of action offered for the founder to pick between",
		);
		expect(Object.keys(q.criteria).sort()).toEqual(["false", "true"]);
	});

	it("sends the message text and nothing else about the session", async () => {
		const { asks } = await ask(PLAIN, 0.9);
		expect(Object.keys(asks[0].body).sort()).toEqual([
			"providerOptions",
			"questions",
			"state",
		]);
		expect(JSON.stringify(asks[0].body)).not.toContain(sid);
	});
});

describe("what answered (#702)", () => {
	async function naming(model: string, provider: string) {
		return stub((_body, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					answers: buildBoth(0.2),
					model,
					providerMetadata: {
						gateway: { routing: { finalProvider: provider } },
					},
				}),
			);
		});
	}

	it("logs the model and provider the reply names, and the question digest", async () => {
		await run(
			PLAIN,
			buildCallable(await naming("typesafe-ai/jev", "digitalocean")),
		);
		expect(readLogLines()[0]).toMatchObject({
			outcome: "clear",
			model: "typesafe-ai/jev",
			provider: "digitalocean",
		});
		expect(readLogLines()[0].questionHash).toMatch(/^[0-9a-f]{12}$/);
	});

	it("falls back to the id asked for where the reply names no model", async () => {
		await ask(PLAIN, 0.9);
		const [line] = readLogLines();
		expect(line.outcome).toBe("flagged");
		expect(line.model).toBe("typesafe-ai/jev");
		expect(line.provider).toBeUndefined();
	});

	it("digests the question set the same way on every turn", async () => {
		await ask(PLAIN, 0.2);
		await ask(`${PLAIN} Again.`, 0.9);
		const [a, b] = readLogLines();
		expect(a.questionHash).toBe(b.questionHash);
	});

	it("puts the digest and no model on an outage", async () => {
		await run(PLAIN, buildCallable(UNREACHABLE));
		const [line] = readLogLines();
		expect(line.outcome).toBe("outage");
		expect(line.questionHash).toMatch(/^[0-9a-f]{12}$/);
		expect(line.model).toBeUndefined();
	});

	it("puts the digest and no model on a reply the SDK could not read", async () => {
		await run(PLAIN, buildCallable(await malformedStub()));
		const [line] = readLogLines();
		expect(line.outcome).toBe("malformed");
		expect(line.questionHash).toMatch(/^[0-9a-f]{12}$/);
		expect(line.model).toBeUndefined();
	});

	it("puts neither on a turn that never reached the vendor", async () => {
		await run(PLAIN);
		const [line] = readLogLines();
		expect(line.outcome).toBe("skipped-no-sdk");
		expect(line.questionHash).toBeUndefined();
		expect(line.model).toBeUndefined();
	});
});

describe("a flagged turn", () => {
	it("says exactly one systemMessage and carries no decision field", async () => {
		const { res } = await ask(PLAIN, 0.91);
		expect(saidBy(res)).toContain("JEV ADVISORY");
		expect(res.stdout.trimEnd().split("\n")).toHaveLength(1);
		expect(res.stderr).toBe("");
	});

	it("carries the hash the log names it by, and the verdict command", async () => {
		// #253
		const { res } = await ask(PLAIN, 0.91);
		const { messageHash } = readLogLines()[0];

		expect(saidBy(res)).toContain(
			`node ${coreFile("scripts/jev-verdict.js")} ${messageHash} right|wrong`,
		);
	});

	it("logs the confidence to two decimals, as a number", async () => {
		await ask(PLAIN, 0.912_34);
		const [line] = readLogLines();
		expect(line.outcome).toBe("flagged");
		expect(line.confidence).toBe(0.91);
		expect(typeof line.confidence).toBe("number");
	});

	it("logs the latency as the time the vendor took to answer", async () => {
		// #2102
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const base = await stub((_body, res) => {
				vi.setSystemTime(Date.now() + 250);
				answerWith(res, 0.9);
			});
			await run(PLAIN, buildCallable(base));
		} finally {
			vi.useRealTimers();
		}
		expect(readLogLines()[0].latencyMs).toBe(250);
	});

	it("renders as check-jev-flags.js's p= suffix", async () => {
		// #204
		await ask(PLAIN, 0.91);
		const report = runInProcess(REPORTER, ["--root", dir], {
			cwd: dir,
			env: {
				...process.env,
				WFC_REPO_ROOT: dir,
				CLAUDE_PROJECT_DIR: dir,
				WFC_NOTIFY_PERSIST: "",
			},
		});
		expect(`${report.stdout}${report.stderr}`).toContain("p=0.91");
	});
});

describe("a clear turn", () => {
	it("says nothing at all", async () => {
		const { res } = await ask(PLAIN, 0.12);
		expect(res.stdout).toBe("");
		expect(res.stderr).toBe("");
	});

	it("still logs the confidence, so the sample is not only the flags", async () => {
		await ask(PLAIN, 0.12);
		const [line] = readLogLines();
		expect(line.outcome).toBe("clear");
		expect(line.confidence).toBe(0.12);
	});

	it("reads the answer out at 0.5 before the log rounds it", async () => {
		await ask(PLAIN, 0.499);
		expect(readLogLines()[0].outcome).toBe("clear");
		expect(readLogLines()[0].confidence).toBe(0.5);
	});
});

async function refusingStub(status: number): Promise<string> {
	return stub((_body, res) => {
		res.writeHead(status, { "content-type": "application/json" });
		res.end(
			JSON.stringify({
				error: { message: "Invalid API key", type: "authentication_error" },
			}),
		);
	});
}

describe("a refused key (#4144)", () => {
	it.each([401, 403])(
		"logs a %i as refused and never as an outage",
		async (status) => {
			await run(PLAIN, buildCallable(await refusingStub(status)));
			const outcomes = readLogLines().map((l) => l.outcome);
			expect(outcomes).toEqual(["refused"]);
		},
	);

	it("names the fix rather than an unreachable vendor", async () => {
		const res = await run(PLAIN, buildCallable(await refusingStub(401)));
		expect(saidBy(res)).toContain("refused its key");
		expect(saidBy(res)).toContain("write-secret.js");
		expect(saidBy(res)).not.toContain("could not reach its vendor");
	});

	it("spends its own counter and neither the outage nor the warn budget", async () => {
		await run(PLAIN, buildCallable(await refusingStub(401)));
		expect(
			fs.readFileSync(marker(`.jev-advisory-refused-${sid}`), "utf8").trim(),
		).toBe("1");
		expect(fs.existsSync(marker(`.jev-advisory-outage-${sid}`))).toBe(false);
		expect(fs.existsSync(marker(`.jev-advisory-nagged-${sid}`))).toBe(false);
	});

	it("notices once a session and logs every time after", async () => {
		const env = buildCallable(await refusingStub(401));
		const first = await run(PLAIN, env);
		const second = await run(PLAIN, env);
		expect(saidBy(first)).toContain("refused its key");
		expect(saidBy(second)).toBe("");
		expect(readLogLines().map((l) => l.outcome)).toEqual([
			"refused",
			"refused",
		]);
	});
});

// #226
async function malformedStub(body: unknown = { answers: {} }): Promise<string> {
	return stub((_body, res) => {
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify(body));
	});
}

describe("a malformed reply", () => {
	it.each([
		["answers that match no question", { answers: {} }],
		[
			"a probability of the wrong type",
			{ answers: { puts_choice: { type: "boolean", probability: "0.9" } } },
		],
		["a body with no answers at all", { wat: 1 }],
		[
			"an answer to the choice question alone",
			{ answers: { puts_choice: { type: "boolean", probability: 0.9 } } },
		],
	])("is its own outcome on %s", async (_name, body) => {
		await run(PLAIN, buildCallable(await malformedStub(body)));
		expect(readLogLines()[0].outcome).toBe("malformed");
	});

	it("says it is a repo fix rather than an outage", async () => {
		const res = await run(PLAIN, buildCallable(await malformedStub()));
		expect(saidBy(res)).toContain("cannot read");
		expect(saidBy(res)).not.toContain("could not reach its vendor");
	});

	it("spends neither the warn budget nor the outage counter", async () => {
		await run(PLAIN, buildCallable(await malformedStub()));
		expect(
			fs.readFileSync(marker(`.jev-advisory-malformed-${sid}`), "utf8").trim(),
		).toBe("1");
		expect(fs.existsSync(marker(`.jev-advisory-outage-${sid}`))).toBe(false);
		expect(fs.existsSync(marker(`.jev-advisory-nagged-${sid}`))).toBe(false);
	});

	it("notices once a session and logs every time after", async () => {
		const env = buildCallable(await malformedStub());
		const first = await run(PLAIN, env);
		const second = await run(PLAIN, env);
		expect(saidBy(first)).toContain("cannot read");
		expect(saidBy(second)).toBe("");
		expect(readLogLines().map((l) => l.outcome)).toEqual([
			"malformed",
			"malformed",
		]);
	});

	it("never claims an unreachable host answered", async () => {
		await run(PLAIN, buildCallable(UNREACHABLE));
		expect(readLogLines()[0].outcome).toBe("outage");
		expect(fs.existsSync(marker(`.jev-advisory-malformed-${sid}`))).toBe(false);
	});

	it("calls a socket dropped mid-answer an outage", async () => {
		const base = await stub((_body, res) => {
			res.writeHead(200, {
				"content-type": "application/json",
				"transfer-encoding": "chunked",
			});
			res.write('{"answers":');
			setTimeout(() => res.socket?.destroy(), 40);
		});
		await run(PLAIN, buildCallable(base));
		expect(readLogLines()[0].outcome).toBe("outage");
	});
});

describe("what the guard emits", () => {
	it("writes nothing to stdout or stderr on any skip path", async () => {
		for (const text of [ROUND, PLAIN]) {
			const res = await run(text);
			expect(res.stdout).toBe("");
			expect(res.stderr).toBe("");
		}
	});

	it("appends rather than overwriting, one line per turn", async () => {
		await run(PLAIN);
		await run("A different message entirely.");
		expect(readLogLines().map((l) => l.outcome)).toEqual([
			"skipped-no-sdk",
			"skipped-no-sdk",
		]);
	});

	it("records a length and a digest on every line", async () => {
		await ask(PLAIN, 0.9);
		const [line] = readLogLines();
		expect(line.session).toBe(sid);
		expect(line.messageLen).toBe(PLAIN.length);
		expect(line.messageHash).toMatch(/^[0-9a-f]{12}$/);
	});

	it("stores the text on a flagged line, so the flag can be judged later", async () => {
		await ask(PLAIN, 0.9);
		expect(readLogLines()[0]).toMatchObject({
			outcome: "flagged",
			messageText: PLAIN,
		});
	});

	it("stores no text on any outcome but flagged", async () => {
		await ask(PLAIN, 0.2);
		await run(PLAIN);
		expect(readLogLines().map((l) => l.outcome)).toEqual([
			"clear",
			"skipped-no-sdk",
		]);
		for (const line of readLogLines()) expect(line.messageText).toBeUndefined();
		const raw = fs.readFileSync(marker(".jev-advisory-log.jsonl"), "utf8");
		expect(raw).not.toContain("Rebuild the index");
	});

	it("caps the stored text rather than letting one line grow without bound", async () => {
		const long = `${"choice ".repeat(1000)}(A) one (B) two`;
		await ask(long, 0.9);
		const [line] = readLogLines();
		expect(line.messageLen).toBe(long.length);
		expect(line.messageText).toBe(long.slice(0, 4000));
	});

	it("rotates the log at the cap rather than losing lines", async () => {
		const live = marker(".jev-advisory-log.jsonl");
		const old = `${JSON.stringify({ outcome: "skipped-no-sdk" })}\n`;
		fs.writeFileSync(live, old.repeat(Math.ceil(2_097_152 / old.length)));
		await run(PLAIN);
		expect(readLogLines()).toHaveLength(1);
		expect(
			fs.statSync(marker(".jev-advisory-log.1.jsonl")).size,
		).toBeGreaterThanOrEqual(2_097_152);
	});

	it("does not throw or emit on a payload with no message at all", async () => {
		const res = await runInProcessAsync(GUARD, [], {
			stdin: JSON.stringify({ hook_event_name: "Stop", session_id: sid }),
			cwd: dir,
			env: { ...process.env, WFC_REPO_ROOT: dir },
		});
		expect(res.status).toBe(0);
		expect(res.stdout).toBe("");
		expect(readLogLines()).toEqual([]);
	});
});

describe("the fix-or-file question (#5833)", () => {
	it("rides the choice question's one call", async () => {
		const { asks } = await ask(PLAIN, 0.1, {}, 0.8);
		expect(asks).toHaveLength(1);
		const questions = asks[0].body.questions as Record<
			string,
			{ type: string; criteria: object }
		>;
		expect(questions.leaves_problem.type).toBe("boolean");
		expect(Object.keys(questions.leaves_problem.criteria).sort()).toEqual([
			"false",
			"true",
		]);
	});

	it("logs its score and keeps the text from 0.5 up", async () => {
		await ask(PLAIN, 0.1, {}, 0.5);
		const [line] = readLogLines();
		expect(line.outcome).toBe("clear");
		expect(line.fixOrFileConfidence).toBe(0.5);
		expect(line.messageText).toBe(PLAIN);
	});

	it("keeps no text below 0.5", async () => {
		await ask(PLAIN, 0.1, {}, 0.49);
		const [line] = readLogLines();
		expect(line.fixOrFileConfidence).toBe(0.49);
		expect(line).not.toHaveProperty("messageText");
	});

	function toldBy(res: { stdout: string }): string {
		if (!res.stdout) return "";
		return JSON.parse(res.stdout).hookSpecificOutput?.additionalContext ?? "";
	}

	it("tells the session from 0.8 up, as Stop feedback", async () => {
		const { res } = await ask(PLAIN, 0.1, {}, 0.8);
		const out = JSON.parse(res.stdout);
		expect(out.hookSpecificOutput.hookEventName).toBe("Stop");
		expect(toldBy(res)).toContain("rule:fix-or-file");
		expect(toldBy(res)).toContain("--severe reached|fails-open|red-main");
		expect(toldBy(res)).toContain("--fingerprint-file/-check/-kind");
		expect(out).not.toHaveProperty("systemMessage");
		expect(readLogLines()[0].fixOrFileTold).toBe(true);
	});

	it("says nothing below 0.8", async () => {
		const { res } = await ask(PLAIN, 0.1, {}, 0.79);
		expect(res.stdout).toBe("");
		expect(readLogLines()[0]).not.toHaveProperty("fixOrFileTold");
	});

	it("never asks a turn a Stop hook already continued", async () => {
		const { base } = await answering(0.1, 0.99);
		const res = await run(PLAIN, buildCallable(base), {
			stop_hook_active: true,
		});
		expect(res.stdout).toBe("");
		expect(readLogLines()[0]).not.toHaveProperty("fixOrFileConfidence");
	});

	it("still asks it on a round-marked message", async () => {
		const { res, asks } = await ask(ROUND, 0.99, {}, 0.9);
		expect(asks).toHaveLength(1);
		const out = JSON.parse(res.stdout);
		expect(out).not.toHaveProperty("systemMessage");
		expect(toldBy(res)).toContain("rule:fix-or-file");
		const [line] = readLogLines();
		expect(line.outcome).toBe("skipped-marker");
		expect(line.fixOrFileConfidence).toBe(0.9);
		expect(line).not.toHaveProperty("confidence");
	});

	it("still asks it once the choice warns are spent", async () => {
		fs.writeFileSync(marker(`.jev-advisory-nagged-${sid}`), `${MAX_BLOCKS}\n`);
		const { res } = await ask(PLAIN, 0.99, {}, 0.9);
		expect(toldBy(res)).toContain("rule:fix-or-file");
		expect(readLogLines()[0].outcome).toBe("skipped-budget");
	});

	it("logs what the session did after a notice, on the turn it continued", async () => {
		const { base } = await answering(0.1, 0.9);
		await run(PLAIN, buildCallable(base));
		const transcript = path.join(dir, "followup.jsonl");
		const later = new Date(Date.now() + 60_000).toISOString();
		fs.writeFileSync(
			transcript,
			`${JSON.stringify({
				type: "assistant",
				timestamp: later,
				message: {
					content: [
						{
							type: "tool_use",
							name: "Bash",
							input: { command: "node scripts/file-issue.js --title x" },
						},
					],
				},
			})}\n`,
		);
		await run("Filed it as #12.", buildCallable(base), {
			stop_hook_active: true,
			transcript_path: transcript,
		});
		const followUp = readLogLines().find(
			(l) => l.outcome === "fix-or-file-followup",
		);
		expect(followUp?.tools).toEqual(["Bash"]);
		expect(followUp?.acted).toBe(true);
	});

	it("goes quiet once the session's budget is spent", async () => {
		fs.writeFileSync(marker(`.fix-or-file-nagged-${sid}`), `${MAX_BLOCKS}\n`);
		const { res } = await ask(PLAIN, 0.1, {}, 0.99);
		expect(res.stdout).toBe("");
	});

	it("carries the choice flag and the notice in one reply", async () => {
		const { res } = await ask(PLAIN, 0.9, {}, 0.9);
		const out = JSON.parse(res.stdout);
		expect(out.systemMessage).toContain("JEV ADVISORY");
		expect(toldBy(res)).toContain("rule:fix-or-file");
	});
});
