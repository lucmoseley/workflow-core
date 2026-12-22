// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answerReversals } from "../answer-review-reversals.js";
import { localDate } from "./local-date.js";
import { buildReviewTitle } from "./morning-review.js";
import {
	ago,
	appendDecision,
	buildRunEnv,
	buildTableRepo,
	file,
	readCreated,
	refillFile,
	reviewAt,
	row,
	sb,
	seed,
	stub,
	wfc,
} from "./morning-review-filing-testkit.ts";
import { HOUR } from "./morning-review-fixture.ts";
import { raiseHold } from "./repo-holds.js";
import { restoreStderr, spyStderr } from "./write-fd-testkit.ts";

afterEach(() => vi.unstubAllEnvs());

const TODAY = buildReviewTitle(localDate(new Date()));

describe("morning-review-filing.js (#2011, #5148)", () => {
	describe("an event readable only after a window's reads (#3827)", () => {
		afterEach(() => vi.useRealTimers());

		it("puts a commit stamped before a window's end that reaches HEAD after it in the next review only", async () => {
			seed([]);
			const { table, commit } = buildTableRepo();
			commit(table(row("Old")), "2026-10-10T01:00:00Z");
			await reviewAt("2026-10-10T07:00:00.000Z");
			const sha = commit(
				table(row("Old"), row("Late")),
				"2026-10-10T06:59:00Z",
			);
			await reviewAt("2026-10-11T07:00:00.000Z");
			await reviewAt("2026-10-12T07:00:00.000Z");

			const created = readCreated();
			expect(created).toHaveLength(3);
			expect(created[0].body).not.toContain("Late");
			expect(created[1].body).toContain(
				`local row added: \`'Late'\` — job \`Late\` — ${sha}`,
			);
			expect(created[2].body).not.toContain("Late");
		});

		it("reads the default branch's table commits once, whichever branch the checkout is on", async () => {
			seed([]);
			const { git, table, commit } = buildTableRepo();
			git(["checkout", "-q", "-b", "main"]);
			git([
				"symbolic-ref",
				"refs/remotes/origin/HEAD",
				"refs/remotes/origin/main",
			]);
			commit(table(row("Old")), "2026-10-10T01:00:00Z");
			await reviewAt("2026-10-10T07:00:00.000Z");
			const landed = commit(
				table(row("Old"), row("Landed")),
				"2026-10-10T08:00:00Z",
			);
			git(["checkout", "-q", "-b", "side", "HEAD~1"]);
			commit(table(row("Old"), row("Unmerged")), "2026-10-10T09:00:00Z");
			await reviewAt("2026-10-11T07:00:00.000Z");
			git(["checkout", "-q", "main"]);
			await reviewAt("2026-10-12T07:00:00.000Z");

			const [, onSide, back] = readCreated();
			expect(onSide.body).toContain(`job \`Landed\` — ${landed}`);
			expect(onSide.body).not.toContain("Unmerged");
			expect(back.body).not.toContain("Landed");
			expect(back.body).not.toContain("Found by commit time");
		});

		it("falls back on commit time, saying so, where the last review's commit left HEAD", async () => {
			seed([]);
			const { git, table, commit } = buildTableRepo();
			commit(table(row("Old")), "2026-10-10T01:00:00Z");
			await reviewAt("2026-10-10T07:00:00.000Z");
			git(["commit", "-q", "--amend", "-m", "rewritten"]);
			await reviewAt("2026-10-11T07:00:00.000Z");
			expect(readCreated()[1].body).toMatch(
				/Found by commit time, as [0-9a-f]{40}, where the last review read to, is not on the branch read: /,
			);
		});

		it("puts a close stamped just before a window's end in the next review only, where the search index missed it", async () => {
			seed([]);
			const late = {
				number: 79,
				title: "Closed as the review read",
				url: "https://github.com/acme/wfc/issues/79",
				closedAt: "2026-10-10T06:59:00.000Z",
				comments: [{ body: "**Door:** one-way — late" }],
			};
			fs.writeFileSync(stub("closed.json"), JSON.stringify([]));
			await reviewAt("2026-10-10T07:00:00.000Z");
			fs.writeFileSync(stub("closed.json"), JSON.stringify([late]));
			await reviewAt("2026-10-11T07:00:00.000Z");
			await reviewAt("2026-10-12T07:00:00.000Z");

			const created = readCreated();
			expect(created[0].body).not.toContain("acme/wfc#79");
			expect(created[1].body).toContain("acme/wfc#79");
			expect(created[2].body).not.toContain("acme/wfc#79");
		});

		it("puts a ledger line appended after a window's end, for an older comment, in the next review only", async () => {
			seed([]);
			await reviewAt("2026-10-10T07:00:00.000Z");
			appendDecision(wfc(), "2026-10-10T08:00:00.000Z", 3, "Re-run decision");
			await reviewAt("2026-10-11T07:00:00.000Z");
			await reviewAt("2026-10-12T07:00:00.000Z");

			const created = readCreated();
			expect(created[1].body).toContain("Re-run decision");
			expect(created[2].body).not.toContain("Re-run decision");
		});
	});

	describe("open repo holds (#3865)", () => {
		afterEach(() => vi.unstubAllEnvs());

		const Heading = "## Open repo holds";
		const readFiledBody = async () => {
			const filed = await file();
			expect(filed.status).toBe(0);
			const [issue] = readCreated();
			expect(issue.title).toBe(TODAY);
			return issue.body as string;
		};
		const raiseIn = (
			root: string,
			hold: Partial<Parameters<typeof raiseHold>[1]> = {},
		) => {
			vi.stubEnv("WFC_REFILL_DIR", buildRunEnv().WFC_REFILL_DIR);
			return raiseHold(root, {
				kind: "park",
				act: "repair main",
				issue: 12,
				clearCheck: { issueClosed: 12 },
				session: "raiser",
				now: Date.now() - 3 * HOUR,
				...hold,
			});
		};
		const addCheckout = (name: string, tracker: string) => {
			const root = path.join(path.dirname(wfc()), name);
			fs.mkdirSync(path.join(root, ".git"), { recursive: true });
			fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(root, ".claude", "workflow-core.json"),
				JSON.stringify({ contract: 1, founder: "T", tracker }),
			);
			return root;
		};

		it("lists each hold's act, issue, kind, age, attached count and notice state, for every served checkout", async () => {
			seed([]);
			raiseIn(wfc());
			raiseIn(addCheckout("second", "acme/other"), {
				kind: "probe",
				act: "repair the shared .git: fetch origin: no route",
				issue: 13,
				clearCheck: { issueClosed: 13 },
				now: Date.now() - 25 * HOUR,
			});

			const body = await readFiledBody();

			expect(body).toContain(Heading);
			expect(body).toContain(
				"- wfc: `repair main` — acme/wfc#12 — park — age 3h 0m — 1 attached — notice: raise not sent, clear not sent",
			);
			expect(body).toContain(
				"- second: `repair the shared .git: fetch origin: no route` — acme/other#13 — probe, which stops launches — age 25h 0m — 1 attached — notice: raise not sent, clear not sent",
			);
		});

		it("still lists a hold where the checkout's tracker reads fail, as the store is local", async () => {
			seed([]);
			raiseIn(wfc());
			fs.rmSync(stub("closed.json"));

			expect(await readFiledBody()).toContain(
				"- wfc: `repair main` — acme/wfc#12",
			);
		});

		it("lists a hold under a bare issue number where the checkout's tracker will not resolve", async () => {
			seed([]);
			const root = addCheckout("second", "acme/other");
			fs.writeFileSync(
				path.join(root, ".claude", "workflow-core.json"),
				JSON.stringify({ contract: 1, founder: "T" }),
			);
			raiseIn(root);

			expect(await readFiledBody()).toContain(
				"- second: `repair main` — #12 — park",
			);
		});

		it("lists a hold in a checkout a loop serves by name outside discovery", async () => {
			seed([]);
			const outside = path.join(sb.dir, "elsewhere", "third");
			fs.mkdirSync(path.join(outside, ".git"), { recursive: true });
			fs.mkdirSync(path.join(outside, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(outside, ".claude", "workflow-core.json"),
				JSON.stringify({ contract: 1, founder: "T", tracker: "acme/other" }),
			);
			raiseIn(outside);
			fs.mkdirSync(path.dirname(refillFile("x")), { recursive: true });
			fs.writeFileSync(
				refillFile(".refill-loop-control.json"),
				JSON.stringify({
					runFrom: Date.now(),
					scope: { mode: "normal", repos: [outside] },
				}),
			);

			expect(await readFiledBody()).toContain(
				"- third: `repair main` — acme/other#12",
			);
		});

		it("files the review and says so where the hold store will not read", async () => {
			seed([]);
			fs.mkdirSync(path.dirname(refillFile("repo-holds")), { recursive: true });
			fs.writeFileSync(refillFile("repo-holds"), "a file, not a directory\n");

			const body = await readFiledBody();

			expect(body).toContain("**Not read, so missing below:**");
			expect(body).toMatch(
				/- acme\/wfc: `repo holds: .*not a directory.*repair the directory/i,
			);
			expect(body).not.toContain(Heading);
		});

		it("lists the holds that read beside a record that will not", async () => {
			seed([]);
			raiseIn(wfc());
			const [store = ""] = fs.readdirSync(refillFile("repo-holds"));
			fs.writeFileSync(
				path.join(refillFile("repo-holds"), store, "torn.json"),
				"{",
			);

			const body = await readFiledBody();

			expect(body).toContain("- wfc: `repair main`");
			expect(body).toMatch(
				/- acme\/wfc: `repo holds: .*torn\.json.*remove the file/,
			);
		});
	});

	describe("the window between two reviews (#3813)", () => {
		afterEach(() => vi.useRealTimers());

		it("puts a close stamped after a filing's reads begin and before its issue exists in the next review only", async () => {
			seed([]);
			const during = {
				number: 78,
				title: "Closed during the filing",
				url: "https://github.com/acme/wfc/issues/78",
				closedAt: "2026-10-10T07:05:00.000Z",
				comments: [{ body: "**Door:** one-way — made mid-filing" }],
			};
			fs.writeFileSync(stub("closed.json"), JSON.stringify([during]));

			await reviewAt("2026-10-10T07:00:00.000Z");
			const reviews = JSON.parse(fs.readFileSync(stub("reviews.json"), "utf8"));
			reviews[0].createdAt = "2026-10-10T07:13:00.000Z";
			fs.writeFileSync(stub("reviews.json"), JSON.stringify(reviews));
			await reviewAt("2026-10-11T07:00:00.000Z");

			const [first, next] = readCreated();
			expect(first.body).not.toContain("Closed during the filing");
			expect(next.body).toContain(
				"Window: 2026-10-10T07:00:00.000Z → 2026-10-11T07:00:00.000Z",
			);
			expect(next.body).toContain(
				"- acme/wfc#78 — `Closed during the filing` — `made mid-filing`",
			);
		});

		it("falls back to the previous issue's creation where its Window line will not read", async () => {
			const createdAt = ago(5);
			seed([
				{
					number: 5,
					title: "Morning review — 2000-01-01",
					state: "OPEN",
					createdAt,
					body: "Edited by hand.\n",
				},
			]);
			expect((await file()).status).toBe(0);
			const [issue] = readCreated();
			expect(issue.body).toContain(`Window: ${createdAt} → `);
			expect(issue.body).toContain(
				"- acme/wfc: `#5's Window line, so an event during its filing`",
			);
		});
	});

	describe("answering reversals after the filing (#3388)", () => {
		const buildReviewWithRequest = () => ({
			number: 5,
			title: "Morning review — 2000-01-01",
			state: "OPEN",
			createdAt: ago(24),
			body: "1. acme/wfc#2 — `Inside the window` — taken: `(A) keep` (52%) — [#2 comment](https://github.com/acme/wfc/issues/2#issuecomment-1)\n",
			comments: [
				{
					url: "https://github.com/acme/wfc/issues/5#issuecomment-50",
					body: "reverse 1",
				},
			],
		});
		const readReplies = () =>
			JSON.parse(fs.readFileSync(stub("reviews.json"), "utf8"))
				.find((i: { number: number }) => i.number === 5)
				.comments.slice(1);

		const fileAnswering = async (opts: Parameters<typeof file>[0] = {}) => {
			const env = buildRunEnv();
			for (const key of ["WFC_GH", "STUB_DIR", "WFC_SCRIPT_ROOT"] as const)
				vi.stubEnv(key, env[key]);
			const fd2 = spyStderr();
			try {
				const r = await file({ ...opts, answer: answerReversals });
				return {
					...r,
					stderr: r.stderr + fd2.mock.calls.map(([t]) => t).join(""),
				};
			} finally {
				restoreStderr();
			}
		};

		it("exits 1 when the answering fails after a filing, the reply's failure on stderr", async () => {
			seed([buildReviewWithRequest()]);
			fs.writeFileSync(stub("fail-comment"), "");
			const r = await fileAnswering();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain(
				"the reply failed (GraphQL: Could not resolve",
			);
			expect(readCreated().map((c) => c.title)).toContain(TODAY);
		});

		it("answers reversals and exits 1 when the filing fails", async () => {
			seed([buildReviewWithRequest()]);
			fs.writeFileSync(stub("fail-review-create"), "");
			const r = await fileAnswering();
			expect(r.status).toBe(1);
			expect(r.stderr).toContain("GraphQL: Could not resolve");
			expect(readCreated().map((c) => c.title)).toEqual([
				"Reverse a delegated decision on #2: Inside the window",
			]);
			expect(readReplies()).toHaveLength(1);
		});

		it("answers reversals and exits 1 with the stack when the filing throws", async () => {
			seed([buildReviewWithRequest()]);
			const r = await fileAnswering({
				filer: () => {
					throw new Error("filer gone");
				},
			});
			expect(r.status).toBe(1);
			expect(r.stderr).toMatch(
				/^file-morning-review: Error: filer gone\n {4}at /m,
			);
			expect(readCreated().map((c) => c.title)).toEqual([
				"Reverse a delegated decision on #2: Inside the window",
			]);
			expect(readReplies()).toHaveLength(1);
		});
	});
});
