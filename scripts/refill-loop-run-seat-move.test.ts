// @vitest-environment node
// full-sweep-only: #5528
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentsBranch, buildJobRow } from "./lib/agents-stop-fake.ts";
import { buildRekeyedResponse, FAKE_COPY } from "./lib/bg-resume-fake.ts";
import { buildBgBranch, writeClaudeStub } from "./lib/claude-stub.ts";
import { ledgerPath, readOverflowLookup } from "./lib/dispatch-ledger.js";
import { foldHome } from "./lib/home-path.js";
import { MOVED_NOTE, MOVED_PROMPT } from "./lib/loop-prompts.js";
import { projectSlug } from "./lib/project-slug.js";
import {
	at,
	buildBlockedJobRecord,
	dir,
	fakeResumeClaude,
	LISTED,
	launchState,
	oneTick,
	readHeadlessResumes,
	readLines,
	readLoopState,
	refillSandbox,
	repo,
	seat,
	weekAt,
	writeKeyCostTable,
} from "./lib/refill-loop-run-testkit.ts";
import {
	jobFile,
	LIMIT_HELD_JOB,
	LIMIT_HELD_RUN,
	seedLimitHeld,
} from "./lib/refill-seat-limit-testkit.ts";
import { shellQuote } from "./lib/sh-quote.mts";
import { buildUsageCache } from "./lib/usage-probe-fake.ts";

refillSandbox();

const keySecrets = () => String(process.env.WFC_SECRETS_FILE);

const declareKey = (keyVar: string) => {
	fs.mkdirSync(at(".claude"), { recursive: true });
	fs.writeFileSync(
		at(".claude/refill-seats"),
		`${seat}\n${seat} api key=${keyVar} grant=200 cycle-day=20\n`,
	);
	fs.mkdirSync(path.dirname(keySecrets()), { recursive: true });
	fs.writeFileSync(keySecrets(), `${keyVar}=sk-fake-overflow\n`);
};

describe("a session held on its seat's limit (#3735)", () => {
	describe("moved to another plan seat (#3734)", () => {
		const Session = "s-job7000-full";
		const Short = "s-job700";
		const slug = () => projectSlug(repo);
		const target = () => at("seat2");
		const targetRecord = () => path.join(target(), "jobs", Short, "state.json");
		const oldTranscript = () =>
			path.join(seat, "projects", slug(), `${Session}.jsonl`);
		const newTranscript = () =>
			path.join(target(), "projects", slug(), `${Session}.jsonl`);

		const seedMove = () => {
			seedLimitHeld(Session, false);
			fs.mkdirSync(target());
			fs.writeFileSync(
				path.join(target(), ".claude.json"),
				JSON.stringify(buildUsageCache({ session: 10, week: 10 }, Date.now())),
			);
			weekAt(100);
			fs.mkdirSync(path.dirname(oldTranscript()), { recursive: true });
			fs.writeFileSync(
				oldTranscript(),
				`${JSON.stringify({
					type: "assistant",
					message: { content: [{ type: "text", text: "Working." }] },
				})}\n`,
			);
			fs.writeFileSync(
				jobFile(),
				JSON.stringify({
					...JSON.parse(
						buildBlockedJobRecord(
							"You've hit your weekly limit",
							oldTranscript(),
						),
					),
					sessionId: Session,
					cwd: repo,
				}),
			);
			fs.writeFileSync(
				at(".refill-loop-control.json"),
				JSON.stringify({
					runFrom: Date.now(),
					stopRequested: false,
					seats: [seat, target()],
					scope: { mode: "normal", repos: [repo], goal: null },
				}),
			);
		};
		const claudeFor = (onResume: string) => {
			const response = buildRekeyedResponse("continued", Short, FAKE_COPY);
			fs.writeFileSync(at("bg-stdout"), response.stdout);
			fs.writeFileSync(at("bg-stderr"), response.stderr);
			writeClaudeStub(at("claude"), [
				`calls=${shellQuote(at("calls"))}`,
				buildAgentsBranch([
					LISTED,
					buildJobRow(LIMIT_HELD_JOB, "blocked", { sessionId: Session }),
				]),
				`if [ "$1" = "stop" ] || [ "$1" = "rm" ]; then echo "$* in $CLAUDE_CONFIG_DIR" >> "$calls"; [ "$1" = "rm" ] && rm -rf "$CLAUDE_CONFIG_DIR/jobs/$2"; echo stopped; exit 0; fi`,
				buildBgBranch({
					out: at("bg-stdout"),
					err: at("bg-stderr"),
					onLaunch: `echo "$1 $2 $3 in $CLAUDE_CONFIG_DIR from $PWD" >> "$calls"; ${onResume}`,
				}),
			]);
		};
		const startsOnTarget = () => {
			const record = JSON.stringify({
				state: "running",
				sessionId: Session,
				cwd: repo,
				linkScanPath: newTranscript(),
			});
			return `mkdir -p ${shellQuote(path.dirname(targetRecord()))}; echo ${shellQuote(record)} > ${shellQuote(targetRecord())};`;
		};

		it("stops, copies into a missing slug directory, removes a stale record, resumes by id, confirms, rewrites, comments: all in one tick", async () => {
			seedMove();
			fs.mkdirSync(path.dirname(targetRecord()), { recursive: true });
			fs.writeFileSync(targetRecord(), JSON.stringify({ state: "stopped" }));
			claudeFor(
				`printf '%s' "$4" > ${shellQuote(at("prompt-seen"))}; ${startsOnTarget()}`,
			);
			const r = await oneTick(LIMIT_HELD_RUN, 1);
			expect(r.status).toBe(0);
			expect(fs.readFileSync(at("prompt-seen"), "utf8")).toBe(
				`${MOVED_PROMPT}\n\n${MOVED_NOTE}`,
			);
			expect(readLines(at("calls"))).toEqual([
				`stop ${LIMIT_HELD_JOB} in ${seat}`,
				`rm ${Short} in ${target()}`,
				`--bg --resume ${Session} in ${target()} from ${repo}`,
			]);
			expect(fs.readFileSync(newTranscript(), "utf8")).toBe(
				fs.readFileSync(oldTranscript(), "utf8"),
			);
			expect(launchState()).toMatchObject({
				seat: target(),
				reason: expect.stringMatching(/^moved from /),
				finishedAt: null,
				issues: [7],
				relaunchedAt: expect.any(Number),
			});
			const comments = readLines(at("gh-calls")).join("\n");
			expect(comments).toContain("issue comment 7 --repo o/r");
			expect(comments).toContain(
				`from ${foldHome(seat, dir)} to ${foldHome(target(), dir)}`,
			);
			expect(comments).toMatch(/weekly limit \(reset /);
			expect(comments).toContain("Lost: ");
			expect(r.stdout).toContain(`moved ${LIMIT_HELD_JOB}`);
		});
	});

	describe("moved onto an overflow seat (#3736)", () => {
		const transcript = () =>
			path.join(seat, "projects", projectSlug(repo), "s-job7.jsonl");

		const seedOverflow = () => {
			seedLimitHeld();
			weekAt(100);
			declareKey("K2");
			writeKeyCostTable();
			fs.mkdirSync(path.dirname(transcript()), { recursive: true });
			fs.writeFileSync(transcript(), `${JSON.stringify({ type: "user" })}\n`);
			const envSeen = `echo "env key=\${K2-unset} api=\${ANTHROPIC_API_KEY-unset} session=\${CLAUDE_CODE_SESSION_ID-unset} dir=$CLAUDE_CONFIG_DIR" >> "$calls";`;
			fakeResumeClaude(LIMIT_HELD_JOB, [LISTED], envSeen);
		};

		it("resumes it on the key in one tick, recorded as that key's launch with its allowance", async () => {
			seedOverflow();
			const r = await oneTick(LIMIT_HELD_RUN, 1, {
				K2: "sk-must-not-pass",
				ANTHROPIC_API_KEY: "sk-must-not-pass",
			});
			expect(r.status).toBe(0);
			expect(readLines(at("calls"))).toContain(
				`env key=unset api=unset session=unset dir=${seat}`,
			);
			const [resume, ...more] = readHeadlessResumes();
			expect(more).toEqual([]);
			expect(resume?.sessionId).toBe("s-job7");
			expect(resume?.flags["--resume"]).toBe("s-job7");
			expect(resume?.flags["--name"]).toBe("Overflow · /implement 7");
			const budget = resume?.flags["--max-budget-usd"];
			expect(Number(budget)).toBeGreaterThan(0);
			expect(
				JSON.parse(String(resume?.flags["--settings"])).apiKeyHelper,
			).toMatch(/overflow-key\.js'? '?K2/);
			const { jobId } = launchState();
			expect(jobId).toMatch(/^[0-9a-f]{8}$/);
			expect(launchState()).toMatchObject({
				seat,
				keyVar: "K2",
				reason: expect.stringMatching(/^moved from /),
				finishedAt: null,
				issues: [7],
			});
			const row = readOverflowLookup([repo])({ jobId });
			expect(row).toMatchObject({
				keyVar: "K2",
				sessionId: "s-job7",
				allowanceUsd: Number(budget),
			});
			expect(
				JSON.parse(readLines(ledgerPath(repo)).at(-1) ?? ""),
			).toMatchObject({ issues: [], jobId, kind: "overflow" });
			const comments = readLines(at("gh-calls")).join("\n");
			expect(comments).toContain(
				`to ${foldHome(seat, dir)} on overflow key K2`,
			);
			expect(comments).toContain("its allowance there $");
		});

		it("settles a move whose headless run ended before the next tick, never moving it back (#4580)", async () => {
			seedOverflow();
			fakeResumeClaude(LIMIT_HELD_JOB, [LISTED], "", { headless: "end" });
			const r = await oneTick(LIMIT_HELD_RUN, 1);
			expect(r.status).toBe(0);
			expect(r.stdout).not.toContain("could not move");
			expect(launchState()).toMatchObject({
				keyVar: "K2",
				jobId: expect.stringMatching(/^[0-9a-f]{8}$/),
			});
			expect(launchState().limitHeld).toBeUndefined();
		});

		it("records the overflow start on its first move onto a key, as a first overflow launch would (#4257)", async () => {
			seedOverflow();
			const outside = at(".claude9");
			fs.mkdirSync(outside, { recursive: true });
			fs.writeFileSync(path.join(outside, ".credentials.json"), "{}");
			const before = Date.now();
			const r = await oneTick(LIMIT_HELD_RUN, 1);
			expect(r.status).toBe(0);
			expect(launchState()).toMatchObject({ keyVar: "K2" });
			const start = readLoopState().overflowStart;
			expect(start).toMatchObject({
				seat,
				planSeats: [{ seat, percent: 100, weekFull: true }],
				omitted: [outside],
			});
			expect(start.at).toBeGreaterThanOrEqual(before);
			expect(launchState().movedAt).toBe(start.at);
			expect(r.stdout).toContain("first overflow launch on");
		});
	});
});
