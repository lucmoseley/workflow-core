// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	appendDecision,
	readCreated,
	reviewAt,
	seed,
	stub,
	wfc,
} from "./morning-review-filing-testkit.ts";

afterEach(() => vi.unstubAllEnvs());

describe("morning-review-filing.js (#2011, #5148)", () => {
	describe("a repo that does not read (#3831)", () => {
		afterEach(() => vi.useRealTimers());

		const second = () => path.join(path.dirname(wfc()), "second");
		const writeSecondConfig = (text: string) =>
			fs.writeFileSync(
				path.join(second(), ".claude", "workflow-core.json"),
				text,
			);
		const configureSecond = (config: object) =>
			writeSecondConfig(
				JSON.stringify({ contract: 1, founder: "T", ...config }),
			);
		const buildClose = (number: number, closedAt: string) => ({
			number,
			title: `Close ${number}`,
			url: `https://github.com/acme/wfc/issues/${number}`,
			closedAt,
			comments: [{ body: `**Door:** one-way — close ${number}` }],
		});
		const once = (body: string, text: string) =>
			expect(body.split(text)).toHaveLength(2);
		const hidden = (body: string) => body.slice(body.indexOf("<!--"));
		const bodies = () => readCreated().map((c: { body: string }) => c.body);
		const buildPreviousReview = (body = "") => ({
			number: 800,
			title: "Morning review — 2026-10-10",
			state: "CLOSED",
			createdAt: "2026-10-10T07:00:00.000Z",
			body: `Window: 2026-10-09T07:00:00.000Z → 2026-10-10T07:00:00.000Z, from #1\n${body}`,
			labels: [],
		});
		const makeSecond = () => {
			fs.mkdirSync(path.join(second(), ".git"), { recursive: true });
			fs.mkdirSync(path.join(second(), ".claude", "tmp", "markers"), {
				recursive: true,
			});
		};
		const stubCloses = (...issues: object[]) =>
			fs.writeFileSync(stub("closed.json"), JSON.stringify(issues));
		const dotGit = () => path.join(second(), ".git");
		const configPath = () =>
			path.join(second(), ".claude", "workflow-core.json");
		const makeLinkedWorktree = () => {
			fs.rmSync(dotGit(), { recursive: true });
			fs.writeFileSync(dotGit(), "gitdir: elsewhere\n");
		};
		const Absences = [
			{
				absence: "its .git missing",
				why: "no .git",
				remove: () => fs.rmSync(dotGit(), { recursive: true }),
				restore: () => fs.mkdirSync(dotGit()),
			},
			{
				absence: "its config deleted",
				why: "no workflow-core config",
				remove: () => fs.rmSync(configPath()),
				restore: () => configureSecond({ tracker: "acme/second" }),
			},
		];

		it("lists its closes and decisions in the first review to read it, and a repo that read throughout lists each event once", async () => {
			seed([buildPreviousReview()]);
			makeSecond();
			configureSecond({});
			const c80 = buildClose(80, "2026-10-10T12:00:00.000Z");
			const c81 = buildClose(81, "2026-10-11T12:00:00.000Z");
			const c82 = buildClose(82, "2026-10-12T12:00:00.000Z");

			appendDecision(second(), "2026-10-10T12:00:00.000Z", 3, "Second: failed");
			appendDecision(wfc(), "2026-10-10T12:00:00.000Z", 3, "Wfc: read");
			stubCloses(c80);
			await reviewAt("2026-10-11T07:00:00.000Z");

			appendDecision(
				second(),
				"2026-10-11T12:00:00.000Z",
				4,
				"Second: failed again",
			);
			stubCloses(c80, c81);
			await reviewAt("2026-10-12T07:00:00.000Z");

			appendDecision(second(), "2026-10-12T12:00:00.000Z", 5, "Second: read");
			stubCloses(c80, c81, c82);
			configureSecond({ tracker: "acme/second" });
			await reviewAt("2026-10-13T07:00:00.000Z");
			await reviewAt("2026-10-14T07:00:00.000Z");

			const [failed, failedAgain, recovered, after] = bodies();
			for (const body of [failed, failedAgain]) {
				expect(body).toContain(
					"Events unread since 2026-10-10T07:00:00.000Z in second.",
				);
				expect(body).not.toContain("acme/second#8");
				expect(body).not.toContain("Second:");
			}
			once(failed, "acme/wfc#80");
			once(failed, "Wfc: read");

			for (const event of [
				"Second: failed`",
				"Second: failed again",
				"Second: read",
				"acme/second#80",
				"acme/second#81",
				"acme/second#82",
				"acme/wfc#82",
			])
				once(recovered, event);
			expect(recovered).not.toContain("acme/wfc#80");
			expect(recovered).not.toContain("Wfc: read");
			expect(recovered).not.toContain("Events unread since");
			expect(recovered).toContain(
				"- acme/second: 3 from 2026-10-10T06:45:00.000Z, as the reviews since did not read it",
			);
			const searches = fs.readFileSync(stub("calls.log"), "utf8");
			expect(searches).toContain(
				"--repo acme/second --state closed --search closed:>=2026-10-10T06:45:00+00:00",
			);
			expect(searches).toContain(
				"--repo acme/wfc --state closed --search closed:>=2026-10-12T06:45:00+00:00",
			);

			for (const event of ["acme/second#8", "acme/wfc#8", "Second:"])
				expect(after).not.toContain(event);
		});

		describe("a part of a checkout that does not read (#3928)", () => {
			const dayOne = "2026-10-10T07:00:00.000Z";
			const dayTwo = "2026-10-11T07:00:00.000Z";
			const dayThree = "2026-10-12T07:00:00.000Z";
			const closesCalls = () =>
				fs
					.readFileSync(stub("calls.log"), "utf8")
					.split("\n")
					.filter(
						(l) => l.includes("--search closed:") && !l.includes("--label"),
					);
			const ledger = () =>
				path.join(
					wfc(),
					".claude",
					"tmp",
					"markers",
					"delegated-decisions.jsonl",
				);

			it("retries a closes read that fails once, listing its closes with nothing unread", async () => {
				seed([buildPreviousReview()]);
				stubCloses(buildClose(80, "2026-10-10T12:00:00.000Z"));
				fs.writeFileSync(stub("fail-closes-once"), "");
				await reviewAt(dayTwo);
				const [body] = bodies();
				once(body, "acme/wfc#80");
				expect(body).toContain("- acme/wfc: 1");
				expect(body).not.toContain("`closes: ");
				expect(body).not.toContain("unread since");
				expect(closesCalls()).toHaveLength(2);
			});

			it("lists the decisions where closes fail every try, carries the closes alone, and repeats no decision", async () => {
				seed([buildPreviousReview()]);
				appendDecision(wfc(), "2026-10-10T12:00:00.000Z", 3, "Wfc: day one");
				stubCloses(buildClose(80, "2026-10-10T12:00:00.000Z"));
				fs.writeFileSync(stub("fail-closes"), "");
				await reviewAt(dayTwo);

				appendDecision(wfc(), "2026-10-11T12:00:00.000Z", 4, "Wfc: day two");
				stubCloses(
					buildClose(80, "2026-10-10T12:00:00.000Z"),
					buildClose(81, "2026-10-11T12:00:00.000Z"),
				);
				fs.rmSync(stub("fail-closes"));
				await reviewAt(dayThree);

				const [failed, recovered] = bodies();
				once(failed, "Wfc: day one");
				expect(failed).toMatch(/- acme\/wfc: `closes: /);
				expect(failed).toContain(`Closes unread since ${dayOne} in wfc.`);
				expect(failed).not.toContain("Events unread since");
				expect(failed).not.toContain("Decisions unread since");
				expect(failed).toContain("- acme/wfc: not read");
				expect(failed).not.toContain("acme/wfc#80");
				expect(hidden(failed)).toContain("Events read in wfc.");
				expect(closesCalls()).toHaveLength(3);

				once(recovered, "acme/wfc#80");
				once(recovered, "acme/wfc#81");
				once(recovered, "Wfc: day two");
				expect(recovered).not.toContain("Wfc: day one");
				expect(recovered).not.toContain("unread since");
				expect(closesCalls().at(-1)).toContain(
					"closed:>=2026-10-10T06:45:00+00:00",
				);
			});

			it("lists the closes where the ledger will not read, names and carries the decisions, and repeats no close", async () => {
				seed([buildPreviousReview()]);
				appendDecision(wfc(), "2026-10-10T12:00:00.000Z", 3, "Wfc: carried");
				const text = fs.readFileSync(ledger(), "utf8");
				fs.rmSync(ledger());
				fs.mkdirSync(ledger());
				stubCloses(buildClose(80, "2026-10-10T12:00:00.000Z"));
				await reviewAt(dayTwo);

				fs.rmdirSync(ledger());
				fs.writeFileSync(ledger(), text);
				await reviewAt(dayThree);

				const [failed, recovered] = bodies();
				once(failed, "acme/wfc#80");
				expect(failed).toMatch(/- acme\/wfc: `ledger: /);
				expect(failed).toContain(`Decisions unread since ${dayOne} in wfc.`);
				expect(failed).not.toContain("Closes unread since");
				expect(failed).not.toContain("Wfc: carried");
				expect(failed).toContain("- acme/wfc: not read, so the next review");

				once(recovered, "Wfc: carried");
				expect(recovered).not.toContain("acme/wfc#80");
				expect(recovered).not.toContain("unread since");
			});

			it("lists a decision a crash prefixed with zero bytes, and names a zeroed record by its neighbours' times (#5765)", async () => {
				seed([buildPreviousReview()]);
				appendDecision(wfc(), "2026-10-10T10:00:00.000Z", 3, "Wfc: before");
				fs.appendFileSync(ledger(), "\0".repeat(698));
				appendDecision(wfc(), "2026-10-10T12:00:00.000Z", 4, "Wfc: after");
				stubCloses();
				await reviewAt(dayTwo);

				const [body] = bodies();
				once(body, "Wfc: before");
				once(body, "Wfc: after");
				expect(body).toContain(
					"- acme/wfc: `1 ledger record(s) zeroed by a crash, written between 2026-10-10T10:00:00.000Z and 2026-10-10T12:00:00.000Z`",
				);
			});

			it("lists no zeroed record whose later neighbour predates the window, and still lists one that does not (#5795)", async () => {
				seed([buildPreviousReview()]);
				appendDecision(
					wfc(),
					"2026-10-09T10:00:00.000Z",
					1,
					"Wfc: before window",
				);
				fs.appendFileSync(ledger(), "\0".repeat(64));
				appendDecision(
					wfc(),
					"2026-10-09T12:00:00.000Z",
					2,
					"Wfc: last before window",
				);
				fs.appendFileSync(ledger(), "\0".repeat(64));
				appendDecision(wfc(), "2026-10-10T12:00:00.000Z", 3, "Wfc: inside");
				stubCloses();
				await reviewAt(dayTwo);

				expect(bodies()[0]).toContain(
					"- acme/wfc: `1 ledger record(s) zeroed by a crash, written between 2026-10-09T12:00:00.000Z and 2026-10-10T12:00:00.000Z`",
				);
			});

			it("lists a zeroed record whose later neighbour is undated, even after a row dated before the window (#5795)", async () => {
				seed([buildPreviousReview()]);
				appendDecision(
					wfc(),
					"2026-10-09T10:00:00.000Z",
					1,
					"Wfc: before window",
				);
				fs.appendFileSync(ledger(), "\0".repeat(64));
				fs.appendFileSync(ledger(), '{"note":"undated"}\n');
				stubCloses();
				await reviewAt(dayTwo);

				expect(bodies()[0]).toContain(
					"- acme/wfc: `1 ledger record(s) zeroed by a crash, written between 2026-10-09T10:00:00.000Z and an undated row`",
				);
			});

			it("names a zeroed record's missing neighbour as the ledger's end, and an undated one as undated", async () => {
				seed([buildPreviousReview()]);
				fs.appendFileSync(ledger(), '{"note":"undated"}\n');
				fs.appendFileSync(ledger(), "\0".repeat(16));
				stubCloses();
				await reviewAt(dayTwo);

				expect(bodies()[0]).toContain(
					"- acme/wfc: `1 ledger record(s) zeroed by a crash, written between an undated row and its end`",
				);
			});

			it("keeps each kind's own start where a whole read fails after a part did", async () => {
				const closesStart = "2026-10-09T07:00:00.000Z";
				seed([
					buildPreviousReview(
						`Closes unread since ${closesStart} in second.\n`,
					),
				]);
				makeSecond();
				configureSecond({});
				await reviewAt(dayTwo);

				const [whole] = bodies();
				expect(whole).toContain(
					`Closes unread since ${closesStart} in second.`,
				);
				expect(whole).toContain(`Decisions unread since ${dayOne} in second.`);
				expect(whole).not.toContain("Events unread since");
			});
		});

		describe("a checkout discovery leaves out (#3834)", () => {
			it("names one whose config will not parse, on one line, keeps a failed read's start, and lands every event in the first review to read it", async () => {
				seed([buildPreviousReview()]);
				makeSecond();
				const c80 = buildClose(80, "2026-10-10T12:00:00.000Z");
				const c81 = buildClose(81, "2026-10-11T12:00:00.000Z");
				const c82 = buildClose(82, "2026-10-12T12:00:00.000Z");

				configureSecond({});
				appendDecision(
					second(),
					"2026-10-10T12:00:00.000Z",
					3,
					"Second: unread",
				);
				stubCloses(c80);
				await reviewAt("2026-10-11T07:00:00.000Z");

				writeSecondConfig('{\n  "tracker": }\n');
				appendDecision(
					second(),
					"2026-10-11T12:00:00.000Z",
					4,
					"Second: broken",
				);
				stubCloses(c80, c81);
				await reviewAt("2026-10-12T07:00:00.000Z");

				configureSecond({ tracker: "acme/second" });
				stubCloses(c80, c81, c82);
				await reviewAt("2026-10-13T07:00:00.000Z");

				const [, broken, fixed] = bodies();
				expect(broken).toMatch(/^- second: `.*does not parse.*`$/m);
				expect(broken).toContain(
					"Events unread since 2026-10-10T07:00:00.000Z in second.",
				);
				expect(broken).not.toContain("Second:");
				expect(broken).not.toContain("acme/second#8");

				for (const event of [
					"Second: unread",
					"Second: broken",
					"acme/second#80",
					"acme/second#81",
					"acme/second#82",
				])
					once(fixed, event);
				expect(fixed).not.toContain("Events unread since");
			});

			it("starts one whose config never read at the window it first broke in", async () => {
				seed([buildPreviousReview()]);
				makeSecond();
				writeSecondConfig("{");
				await reviewAt("2026-10-11T07:00:00.000Z");
				await reviewAt("2026-10-12T07:00:00.000Z");

				for (const { body } of readCreated())
					expect(body).toContain(
						"Events unread since 2026-10-10T07:00:00.000Z in second.",
					);
			});

			it("neither names nor carries one its owner opted out, and drops a start it had carried", async () => {
				seed([
					buildPreviousReview(
						"Events unread since 2026-10-09T07:00:00.000Z in second.\n",
					),
				]);
				makeSecond();
				appendDecision(
					second(),
					"2026-10-09T12:00:00.000Z",
					3,
					"Second: unread",
				);
				configureSecond({ tracker: "acme/second", refillLoop: false });
				await reviewAt("2026-10-11T07:00:00.000Z");

				configureSecond({ tracker: "acme/second" });
				await reviewAt("2026-10-12T07:00:00.000Z");

				const [optedOut, back] = bodies();
				expect(optedOut).not.toMatch(/\bsecond\b/);
				expect(back).not.toContain("Second: unread");
				expect(back).not.toContain("Events unread since");
			});
		});

		describe("a carried checkout discovery no longer lists (#3835)", () => {
			const carried = "Events unread since 2026-10-09T07:00:00.000Z in second.";
			const seedCarried = () => {
				seed([buildPreviousReview(`${carried}\n`)]);
				makeSecond();
				configureSecond({ tracker: "acme/second" });
			};

			it.each(Absences)(
				"names one with $absence under the same start, and lands its events in the first review to read it",
				async ({ why, remove, restore }) => {
					seedCarried();
					const c80 = buildClose(80, "2026-10-09T12:00:00.000Z");
					const c81 = buildClose(81, "2026-10-11T12:00:00.000Z");
					appendDecision(
						second(),
						"2026-10-09T12:00:00.000Z",
						3,
						"Second: old",
					);
					appendDecision(
						second(),
						"2026-10-11T12:00:00.000Z",
						4,
						"Second: new",
					);
					stubCloses(c80, c81);

					remove();
					await reviewAt("2026-10-11T07:00:00.000Z");
					await reviewAt("2026-10-12T07:00:00.000Z");
					restore();
					await reviewAt("2026-10-13T07:00:00.000Z");
					await reviewAt("2026-10-14T07:00:00.000Z");

					const [absent, absentAgain, read, after] = bodies();
					for (const body of [absent, absentAgain]) {
						expect(body).toContain(`- second: \`${why}\``);
						expect(body).toContain(carried);
						expect(body).not.toContain("Second:");
						expect(body).not.toContain("acme/second#8");
					}
					for (const event of [
						"Second: old",
						"Second: new",
						"acme/second#80",
						"acme/second#81",
					])
						once(read, event);
					expect(read).not.toContain("Events unread since");
					expect(after).not.toContain("Second:");
					expect(after).not.toContain("acme/second#8");
				},
			);

			it("ends the carry of one absent over 30 days on the filing's clock, saying what it gives up", async () => {
				seedCarried();
				fs.rmSync(dotGit(), { recursive: true });
				await reviewAt("2026-11-10T07:00:00.000Z");

				const [ended] = bodies();
				expect(ended).toContain(
					"- second: `no .git and carried over 30 days, so its events since 2026-10-09T07:00:00.000Z reach no review`",
				);
				expect(ended).not.toContain("Events unread since");
			});

			it("keeps a linked worktree out, unnamed, whether or not a line names it", async () => {
				seedCarried();
				makeLinkedWorktree();
				await reviewAt("2026-10-11T07:00:00.000Z");
				await reviewAt("2026-10-12T07:00:00.000Z");

				for (const body of bodies()) {
					expect(body).not.toMatch(/\bsecond\b/);
					expect(body).not.toContain("Events unread since");
				}
			});

			it("ends the carry of one whose directory is gone: named once, with what it gives up, then never", async () => {
				seedCarried();
				fs.rmSync(second(), { recursive: true });
				await reviewAt("2026-10-11T07:00:00.000Z");
				await reviewAt("2026-10-12T07:00:00.000Z");

				const [ended, later] = bodies();
				expect(ended).toContain(
					"- second: `directory gone, so its events since 2026-10-09T07:00:00.000Z reach no review`",
				);
				expect(ended).not.toContain("Events unread since");
				expect(later).not.toMatch(/\bsecond\b/);
			});
		});

		describe("a checkout's first absence from discovery (#3844)", () => {
			const firstReview = "2026-10-11T07:00:00.000Z";
			const seedSecond = (previous: string) => {
				seed([buildPreviousReview(previous)]);
				makeSecond();
				configureSecond({ tracker: "acme/second" });
			};

			it.each(Absences)(
				"names one read last review with $absence, and lands the absent window's events in the first review to read it",
				async ({ why, remove, restore }) => {
					seedSecond("");
					const c80 = buildClose(80, "2026-10-10T12:00:00.000Z");
					const c81 = buildClose(81, "2026-10-11T12:00:00.000Z");
					appendDecision(
						second(),
						"2026-10-10T12:00:00.000Z",
						3,
						"Second: before",
					);
					appendDecision(
						second(),
						"2026-10-11T12:00:00.000Z",
						4,
						"Second: absent",
					);
					stubCloses(c80, c81);

					await reviewAt(firstReview);
					remove();
					await reviewAt("2026-10-12T07:00:00.000Z");
					restore();
					await reviewAt("2026-10-13T07:00:00.000Z");
					await reviewAt("2026-10-14T07:00:00.000Z");

					const [read, absent, back, after] = bodies();
					expect(hidden(read)).toContain("Events read in second.");
					once(read, "Second: before");
					once(read, "acme/second#80");
					expect(absent).toContain(`- second: \`${why}\``);
					expect(absent).toContain(
						`Events unread since ${firstReview} in second.`,
					);
					expect(absent).not.toContain("Events read in second.");
					expect(absent).not.toContain("Second:");
					expect(absent).not.toContain("acme/second#8");
					once(back, "Second: absent");
					once(back, "acme/second#81");
					expect(back).not.toContain("Second: before");
					expect(back).not.toContain("acme/second#80");
					expect(back).not.toContain("Events unread since");
					expect(after).not.toContain("Second:");
					expect(after).not.toContain("acme/second#8");
				},
			);

			it.each([
				{
					out: "its owner opted out",
					leave: () =>
						configureSecond({ tracker: "acme/second", refillLoop: false }),
				},
				{
					out: "now a linked worktree",
					leave: makeLinkedWorktree,
				},
			])("keeps one read last review out, unnamed, $out", async ({ leave }) => {
				seedSecond("<!--\nEvents read in second.\n-->\n");
				leave();
				await reviewAt(firstReview);

				const [out] = bodies();
				expect(out).not.toMatch(/\bsecond\b/);
			});
		});
	});
});
