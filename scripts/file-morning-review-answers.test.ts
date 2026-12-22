// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	ago,
	readCreated,
	run,
	seed,
	stub,
	TODAY,
} from "./lib/file-morning-review-testkit.ts";

describe("file-morning-review.js (#2011)", () => {
	describe("answering reversals on the same run (#3388)", () => {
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

		it("files today's review and a takes:implement ticket for each unanswered reverse <n>", async () => {
			seed([buildReviewWithRequest()]);
			const r = await run();
			expect(r.stderr).toBe("");
			expect(r.status).toBe(0);
			expect(readCreated().map((c) => c.title)).toEqual([
				TODAY,
				"Reverse a delegated decision on #2: Inside the window",
			]);
			expect(readReplies()).toHaveLength(1);
		});

		it("files and answers nothing on --dry-run", async () => {
			seed([buildReviewWithRequest()]);
			const r = await run(["--dry-run"]);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain("would file in acme/wfc: Reverse");
			expect(readCreated()).toHaveLength(0);
			expect(readReplies()).toHaveLength(0);
		});
	});

	it("prints the body and files nothing on --dry-run, counting the real core's primitives", async () => {
		seed([]);
		const r = await run(["--dry-run"], { WFC_SCRIPT_ROOT: "" });
		expect(r.status).toBe(0);
		expect(r.stdout).toMatch(
			/`primitives: [1-9]\d* enforced, \d+ open breaches/,
		);
		expect(r.stdout).toContain(`${TODAY}\n\n## Question`);
		expect(r.stdout).toContain("no previous review issue");
		expect(readCreated()).toHaveLength(0);
	});
});
