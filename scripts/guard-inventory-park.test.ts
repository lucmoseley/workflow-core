// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { GH_FAILING_SCRIPT } from "./lib/gh-stub.ts";
import {
	buildIssue,
	claim,
	dir,
	gh,
	NOTHING,
	PRICED,
	run,
	serve,
	sid,
} from "./lib/guard-inventory-testkit.ts";
import { buildHandOffComment } from "./lib/hand-off.js";
import { parkedPromptOf } from "./lib/loop-prompts.js";
import {
	HAND_OFF,
	NEEDS_INPUT,
	POSTED,
	ROUND,
} from "./lib/round-ending-fixture.ts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";
import {
	buildBashCall,
	failOpenLog,
	transcriptRecords,
	writeTranscript,
} from "./lib/transcript-testkit.ts";

const PARKED_PROMPT = parkedPromptOf(undefined);

const buildToolCallAt = (timestamp: string) =>
	JSON.stringify(buildBashCall("git status", "t1", { timestamp }));

describe("the hand-off on a park that asks no round (#2849)", () => {
	const pointerPark =
		"Q1 on #31 still stands.\n\nwaits on you:\n- #31 (answer Q1, round posted on the issue)\n\nneeds input: answer Q1 on #31 — waits on you: #31";
	const handoverPark =
		"Run `! npm run deploy` and send back its last line.\n\nwaits on you:\n- #31 (run the deploy, send back its output)\n\nneeds input: run the deploy — waits on you: #31";
	const buildComment = (body: string, createdAt = "2026-10-09T00:00:00Z") => ({
		...POSTED,
		body,
		createdAt,
	});
	const deployHandOff = HAND_OFF.replace(
		"Blocked on: Q1",
		"Blocked on: the deploy",
	);

	for (const [park, message, handOff] of [
		["pointer", pointerPark, HAND_OFF],
		["hand-over", handoverPark, deployHandOff],
	] as const) {
		it(`refuses a ${park} park whose cited issue carries no hand-off`, () => {
			serve({ r0: { n31: buildIssue("OPEN", [buildComment(ROUND)]) } });
			const reason = run(message);
			expect(reason).toContain(
				"park leaves no well-formed hand-off on its ticket",
			);
			expect(reason).toContain(
				"- Blocked on: <the round's Q numbers, or what the park waits on>",
			);
		});

		it(`passes a ${park} park whose cited issue carries a well-formed hand-off`, () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [buildComment(`Parked.\n\n${handOff}`)]),
				},
			});
			expect(run(message)).toBe("");
		});
	}

	describe("against this session's start (#2944)", () => {
		const transcript = () => path.join(dir, "t.jsonl");
		beforeEach(() => {
			const r = transcriptRecords("2026-10-09T12:00:00Z");
			writeTranscript(
				transcript(),
				r.founder(),
				r.assistant("ok"),
				buildToolCallAt("2026-10-09T12:30:00Z"),
			);
		});

		it("refuses a hand-off posted before this session began, naming both times", () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, "2026-10-08T09:00:00Z"),
					]),
				},
			});
			const reason = run(handoverPark, { transcript: transcript() });
			expect(reason).toContain(
				"posted at 2026-10-08T09:00:00Z, before this session began or last resumed at 2026-10-09T12:00:01.000Z",
			);
			expect(reason).toContain(
				"- Blocked on: <the round's Q numbers, or what the park waits on>",
			);
		});

		it("passes a hand-off posted in the second this session began", () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, "2026-10-09T12:00:01Z"),
					]),
				},
			});
			expect(run(handoverPark, { transcript: transcript() })).toBe("");
		});

		describe("a hand-off whose diff runs on in a continuation comment (#8336)", () => {
			const files = ["a.js", "b.js"];
			const [first = "", second = ""] = buildHandOffComment({
				head: "Parked.",
				narration: "",
				base: "abc1234",
				done: "none",
				left: "finish it",
				blockedOn: "the deploy",
				files,
				diff: files
					.map((f) =>
						[
							`diff --git a/${f} b/${f}`,
							"@@ -1,2500 +1,2500 @@",
							...Array.from({ length: 2500 }, (_, i) => `-old ${i}\n+new ${i}`),
							"",
						].join("\n"),
					)
					.join(""),
			});
			const posted = (...comments: [string, string][]) =>
				serve({
					r0: {
						n31: buildIssue(
							"OPEN",
							comments.map(([body, at]) => buildComment(body, at)),
						),
					},
				});

			it("passes it fresh, its continuation read as part of it", () => {
				expect(second).toMatch(/^\*\*Hand-off diff, part 2\/2:\*\*/);
				posted(
					[first, "2026-10-09T12:10:00Z"],
					[second, "2026-10-09T12:10:01Z"],
				);
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});

			it("refuses it stale, though its continuation was posted since", () => {
				posted(
					[first, "2026-10-08T09:00:00Z"],
					[second, "2026-10-09T12:10:01Z"],
				);
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"posted at 2026-10-08T09:00:00Z, before this session began",
				);
			});

			it("refuses it missing its continuation, naming the part", () => {
				posted([first, "2026-10-09T12:10:00Z"]);
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"its diff part 2/2 is missing",
				);
			});

			it("reads a continuation alone as no hand-off", () => {
				posted([second, "2026-10-09T12:10:01Z"]);
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"park leaves no well-formed hand-off on its ticket",
				);
			});
		});

		const handOffAt = (createdAt: string) =>
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, createdAt),
					]),
				},
			});

		describe("after a resume in place, its transcript's resume mark (#2950)", () => {
			beforeEach(() => {
				const r = transcriptRecords("2026-10-09T12:00:00Z");
				writeTranscript(
					transcript(),
					r.founder(),
					JSON.stringify({
						type: "attachment",
						attachment: {
							type: "hook_success",
							hookName: "SessionStart:resume",
						},
						timestamp: "2026-10-09T15:00:00Z",
					}),
					r.assistant("ok"),
					buildToolCallAt("2026-10-09T15:05:00Z"),
				);
			});

			it("refuses a hand-off this conversation posted before the resume", () => {
				handOffAt("2026-10-09T14:30:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"posted at 2026-10-09T14:30:00Z, before this session began or last resumed at 2026-10-09T15:00:00.000Z",
				);
			});

			it("passes a hand-off posted after the resume", () => {
				handOffAt("2026-10-09T15:10:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});
		});

		describe("after a `--bg --resume` copy, its job record's creation (#2950)", () => {
			const record = () =>
				path.join(dir, "config", "jobs", sid.slice(0, 8), "state.json");
			const writeJob = (
				sessionId: string,
				createdAt = "2026-10-09T16:00:00Z",
			) => {
				fs.mkdirSync(path.dirname(record()), { recursive: true });
				fs.writeFileSync(record(), JSON.stringify({ sessionId, createdAt }));
			};
			beforeEach(() => {
				const r = transcriptRecords("2026-10-09T12:00:00Z");
				writeTranscript(
					transcript(),
					r.founder(),
					r.assistant("ok"),
					buildToolCallAt("2026-10-09T16:30:00Z"),
				);
			});

			it("refuses a hand-off posted before the job, though after the copied first record", () => {
				writeJob(sid);
				handOffAt("2026-10-09T15:00:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"before this session began or last resumed at 2026-10-09T16:00:00.000Z",
				);
			});

			it("passes a hand-off posted after the job was created", () => {
				writeJob(sid);
				handOffAt("2026-10-09T16:05:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});

			it("ignores a job record naming another session", () => {
				writeJob("other");
				handOffAt("2026-10-09T15:00:00Z");
				expect(run(handoverPark, { transcript: transcript() })).toBe("");
			});

			describe("beside a transcript that will not read (#3951)", () => {
				const tailDisagrees = handoverPark.replace(/#31$/, "#32");
				const states = [
					["missing", () => path.join(dir, "gone.jsonl")],
					[
						"unreadable",
						() => {
							const unreadable = path.join(dir, "unreadable.jsonl");
							fs.mkdirSync(unreadable, { recursive: true });
							return unreadable;
						},
					],
				] as const;
				beforeEach(() => {
					writeJob(sid);
					handOffAt("2026-10-09T15:00:00Z");
				});

				it.each(states)(
					"passes the freshness test alone on a %s one",
					(_, makeTranscript) => {
						expect(run(handoverPark, { transcript: makeTranscript() })).toBe(
							"",
						);
					},
				);

				it.each(states)(
					"still refuses an ending another limb faults on a %s one",
					(_, makeTranscript) => {
						const reason = run(tailDisagrees, { transcript: makeTranscript() });
						expect(reason).toContain("where the block lists o/here#31");
						expect(reason).toContain("both name the same issues");
					},
				);
			});
		});

		describe("woken by the refill loop's parked-resume prompt (#3939)", () => {
			const CloseRoundPark = NEEDS_INPUT.replace(
				"70% (60% - 80%)",
				"55% (45% - 65%)",
			).replace("30% (20% - 40%)", "45% (35% - 55%)");
			const RoundPointer =
				"Q1 above still stands.\n\nwaits on you:\n- #31 (answer Q1, round posted on the issue)\n\nneeds input: Q1 above — which parser ships first — waits on you: #31";
			const FencedHandover =
				"Paste this into this session:\n\n```\n! npm run deploy\n```\n\nSend back its last line.\n\nwaits on you:\n- #31 (run the deploy, send back its output)\n\nneeds input: run the deploy — waits on you: #31";
			const priced = (message: string) =>
				readStopGuardReason(PRICED, {
					dir,
					sid,
					message,
					job: true,
					transcript: transcript(),
					env: { WFC_GH: gh },
				});
			const resumedAt = "2026-10-09T16:00:00Z";
			const afterResume = "2026-10-09T16:00:10Z";
			const staleAt = "2026-10-09T15:00:00Z";
			const freshAt = "2026-10-09T16:00:30Z";
			beforeEach(() => {
				const job = path.join(dir, "config", "jobs", sid.slice(0, 8));
				fs.mkdirSync(job, { recursive: true });
				fs.writeFileSync(
					path.join(job, "state.json"),
					JSON.stringify({ sessionId: sid, createdAt: resumedAt }),
				);
			});
			const wokenBy = (prompt: string, ...since: string[]) => {
				const r = transcriptRecords("2026-10-09T12:00:00Z");
				writeTranscript(
					transcript(),
					r.founder(),
					buildToolCallAt("2026-10-09T12:30:00Z"),
					r.assistant(CloseRoundPark),
					JSON.stringify({
						type: "user",
						timestamp: "2026-10-09T16:00:01Z",
						origin: { kind: "human" },
						message: { role: "user", content: prompt },
					}),
					...since,
				);
			};
			const woken = (...since: string[]) => wokenBy(PARKED_PROMPT, ...since);
			const roundAt = (createdAt: string) =>
				serve({ r0: { n31: buildIssue("OPEN", [{ ...POSTED, createdAt }]) } });
			const runRound = () => {
				claim(31);
				return run(NEEDS_INPUT, { transcript: transcript() });
			};

			it("tells the session to make no tool call, post nothing and point at its round", () => {
				expect(PARKED_PROMPT).toContain(
					"make no tool call and post nothing to the issue",
				);
				expect(PARKED_PROMPT).toContain(
					"needs input: Qn above — <the decision>",
				);
				expect(PARKED_PROMPT).toContain(
					"A tool call since this resume owes a fresh hand-off",
				);
			});

			it("followed, a round park passes both guards, where a re-print of a close round would not", () => {
				woken();
				roundAt(staleAt);
				claim(31);
				expect(priced(CloseRoundPark)).toContain("Go and look for it");
				expect(priced(RoundPointer)).toBe("");
				expect(run(RoundPointer, { transcript: transcript() })).toBe("");
			});

			it("followed, passes a hand-over park on the hand-off from before the resume", () => {
				woken();
				handOffAt(staleAt);
				expect(run(FencedHandover, { transcript: transcript() })).toBe("");
				expect(priced(FencedHandover)).toBe("");
			});

			it("passes a re-printed round from before the resume", () => {
				woken();
				roundAt(staleAt);
				expect(runRound()).toBe("");
			});

			it("still judges a stale hand-off's shape", () => {
				woken();
				serve({
					r0: {
						n31: buildIssue("OPEN", [
							buildComment(
								HAND_OFF.replace("Blocked on: Q1", "Blocked on:"),
								staleAt,
							),
						]),
					},
				});
				expect(run(handoverPark, { transcript: transcript() })).toContain(
					"`Blocked on:` line is missing or empty",
				);
			});

			it("refuses a hand-over park after a tool call since the resume", () => {
				woken(buildToolCallAt(afterResume));
				handOffAt(staleAt);
				const reason = run(handoverPark, { transcript: transcript() });
				expect(reason).toContain(
					"before this session began or last resumed at 2026-10-09T16:00:00.000Z",
				);
				expect(reason).toContain("post this session's own hand-off");
			});

			it("refuses a round park after a tool call since the resume", () => {
				woken(buildToolCallAt(afterResume));
				roundAt(staleAt);
				const reason = runRound();
				expect(reason).toContain(
					"before this session began or last resumed at 2026-10-09T16:00:00.000Z",
				);
				expect(reason).toContain("post this session's own hand-off");
			});

			describe("from a park with no round and no hand-off (#3949)", () => {
				const LoopParkComment =
					"Refill loop: stopped PERMISSION park (normal mode); labelled parked: #31. The conversation is kept: `claude attach` reopens it.";
				const parkCommentThen = (
					...rest: { body: string; createdAt: string }[]
				) =>
					serve({
						r0: {
							n31: buildIssue("OPEN", [
								buildComment(LoopParkComment, staleAt),
								...rest,
							]),
						},
					});
				const expectBothPass = (message: string) => {
					expect(run(message, { transcript: transcript() })).toBe("");
					expect(priced(message)).toBe("");
				};

				const Permission = parkedPromptOf("PERMISSION");
				const NothingToRepeat = parkedPromptOf("API_ERROR");

				it("a permission park is told to bring the prompt back, and to say why not where it cannot", () => {
					expect(Permission).toContain("Repeat the tool call that raised it");
					expect(Permission).toContain(
						"Where you cannot repeat it, post a `**Hand-off:**` on the issue saying why",
					);
				});

				it("followed, a permission park it cannot repeat passes both guards on its fresh hand-off", () => {
					wokenBy(Permission, buildToolCallAt(afterResume));
					parkCommentThen(
						buildComment(`Cannot repeat it.\n\n${deployHandOff}`, freshAt),
					);
					expectBothPass(FencedHandover);
				});

				it("refuses that park on the loop's own comment alone, naming the hand-off", () => {
					wokenBy(Permission, buildToolCallAt(afterResume));
					parkCommentThen();
					expect(run(FencedHandover, { transcript: transcript() })).toContain(
						"leaves no well-formed hand-off",
					);
				});

				it("followed, a park on neither a round nor an act that was waiting on him passes both guards on the round it posts", () => {
					expect(PARKED_PROMPT).toContain(
						"post your question on the issue as a `❓ **Qn**` round carrying a `**Hand-off:**`",
					);
					wokenBy(PARKED_PROMPT, buildToolCallAt(afterResume));
					parkCommentThen({
						...POSTED,
						body: `${POSTED.body}\n\n${HAND_OFF}`,
						createdAt: freshAt,
					});
					claim(31);
					expectBothPass(RoundPointer);
				});

				it("refuses a prose raise from that park", () => {
					const prose =
						"Which parser ships first?\n\nwaits on you:\n- #31 (which parser ships first)\n\nneeds input: which parser ships first — waits on you: #31";
					wokenBy(PARKED_PROMPT);
					parkCommentThen();
					expect(run(prose, { transcript: transcript() })).toContain(
						"leaves no well-formed hand-off",
					);
					expect(priced(prose)).not.toBe("");
				});

				it.each([
					["a repeated permission", Permission],
					["an API error or limit park", NothingToRepeat],
					["a park on neither", PARKED_PROMPT],
				])(
					"followed by continuing, %s owes nothing at a `result:`, which reaches no park limb",
					(_, prompt) => {
						wokenBy(prompt, buildToolCallAt(afterResume));
						parkCommentThen();
						expectBothPass(NOTHING);
					},
				);

				it("tells an API error or limit park to continue", () => {
					expect(NothingToRepeat).toContain("continue your task");
				});
			});

			it("passes that round park once a hand-off follows the resume", () => {
				woken(buildToolCallAt(afterResume));
				serve({
					r0: {
						n31: buildIssue("OPEN", [
							{ ...POSTED, createdAt: staleAt },
							buildComment(HAND_OFF, freshAt),
						]),
					},
				});
				expect(runRound()).toBe("");
			});
		});

		it("passes a hand-off of any age where no record carries a timestamp", () => {
			fs.writeFileSync(transcript(), '{"type":"summary"}\n');
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(`Parked.\n\n${deployHandOff}`, "2026-10-08T09:00:00Z"),
					]),
				},
			});
			expect(run(handoverPark, { transcript: transcript() })).toBe("");
		});
	});

	it("refuses a hand-off with an empty `Blocked on:`", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					buildComment(HAND_OFF.replace("Blocked on: Q1", "Blocked on:")),
				]),
			},
		});
		expect(run(handoverPark)).toContain(
			"`Blocked on:` line is missing or empty",
		);
	});

	it("refuses on the newest cited hand-off, naming its `HEAD` base", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					buildComment(deployHandOff, "2026-10-09T00:00:00Z"),
				]),
				n32: buildIssue("OPEN", [
					buildComment(
						deployHandOff.replace("abc1234", "HEAD"),
						"2026-10-10T00:00:00Z",
					),
				]),
			},
		});
		expect(
			run(
				handoverPark
					.replace(
						"- #31 (run the deploy, send back its output)",
						"- #31 (run the deploy, send back its output)\n- #32 (the deploy's ticket)",
					)
					.replace("waits on you: #31", "waits on you: #31, #32"),
			),
		).toContain("`Base:` is `HEAD`");
	});

	it("refuses a pointer park whose hand-off names another question", () => {
		serve({ r0: { n31: buildIssue("OPEN", [buildComment(deployHandOff)]) } });
		expect(run(pointerPark)).toContain("does not name the round's Q1");
	});

	it("judges the newest line-opening header, not a later comment quoting it", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					buildComment(deployHandOff),
					buildComment(
						"Review: the `**Hand-off:**` above reads well.",
						"2026-10-10T00:00:00Z",
					),
				]),
			},
		});
		expect(run(handoverPark)).toBe("");
	});

	it("refuses a park that cites no issue, naming where the hand-off goes", () => {
		expect(
			run(
				"Run `! npm run deploy`.\n\nwaits on you: nothing\n\nneeds input: run the deploy — nothing waits on you",
			),
		).toContain("park cites no issue");
	});

	it("passes where the cited issue could not be read, logged", () => {
		serve({}, GH_FAILING_SCRIPT);
		expect(run(handoverPark)).toBe("");
		expect(failOpenLog(path.join(dir, "config"))).toContain(
			"open-check skipped",
		);
	});

	describe("beside a cited issue that could not be read (#2965)", () => {
		const twoIssuePark = handoverPark
			.replace(
				"- #31 (run the deploy, send back its output)",
				"- #31 (run the deploy, send back its output)\n- other/repo#5 (the deploy's ticket)",
			)
			.replace("waits on you: #31", "waits on you: #31, other/repo#5");

		it("refuses a malformed hand-off on the readable one, naming its `HEAD` base", () => {
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(deployHandOff.replace("abc1234", "HEAD")),
					]),
				},
			});
			expect(run(twoIssuePark)).toContain("`Base:` is `HEAD`");
		});

		it("refuses a stale hand-off on the readable one", () => {
			const transcript = path.join(dir, "t.jsonl");
			const r = transcriptRecords("2026-10-09T12:00:00Z");
			writeTranscript(
				transcript,
				r.founder(),
				buildToolCallAt("2026-10-09T12:30:00Z"),
			);
			serve({
				r0: {
					n31: buildIssue("OPEN", [
						buildComment(deployHandOff, "2026-10-08T09:00:00Z"),
					]),
				},
			});
			expect(run(twoIssuePark, { transcript })).toContain(
				"posted at 2026-10-08T09:00:00Z, before this session began",
			);
		});

		it("passes where the readable one carries no hand-off", () => {
			serve({ r0: { n31: buildIssue("OPEN", [buildComment(ROUND)]) } });
			expect(run(twoIssuePark)).toBe("");
		});
	});

	it("owes none in an interactive session", () => {
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		expect(run(handoverPark, { job: false })).toBe("");
	});
});
