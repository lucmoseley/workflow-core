// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	buildOpenReview,
	REQUEST_URL,
	readCreated,
	readReplies,
	run,
	seed,
	stub,
} from "./lib/answer-review-reversals-testkit.ts";

describe("answer-review-reversals.js (#2017)", () => {
	it("files once for a review the open and closed reads both return (#3815)", async () => {
		seed([buildOpenReview(), { ...buildOpenReview(), state: "CLOSED" }]);
		expect((await run()).status).toBe(0);
		const calls = fs.readFileSync(stub("calls.log"), "utf8").split("\n");
		expect(calls.filter((c) => c.startsWith("issue create"))).toHaveLength(1);
	});

	it("files once when the reply fails, and replies on the next run", async () => {
		seed([buildOpenReview()]);
		fs.writeFileSync(stub("fail-comment"), "");
		const failed = await run();
		expect(failed.status).toBe(1);
		expect(failed.stderr).toContain("without filing it again");
		fs.rmSync(stub("fail-comment"));
		const again = await run();
		expect(again.status).toBe(0);
		expect(readCreated()).toHaveLength(1);
		expect(readReplies()[0]).toMatch(
			/^\*\*Reversal filed:\*\* entry 1 → acme\/wfc#9\d\d/,
		);
	});

	it("names a ticket whose create landed reporting failure, on the next run (#3828)", async () => {
		seed([buildOpenReview()]);
		fs.writeFileSync(stub("fail-after-create"), "");
		const failed = await run();
		expect(failed.status).toBe(1);
		expect(failed.stderr).toContain("left for the next run");
		expect(readCreated()).toHaveLength(1);
		fs.rmSync(stub("fail-after-create"));
		fs.writeFileSync(stub("fail-comment"), "");
		expect((await run()).status).toBe(1);
		expect(readCreated()).toHaveLength(1);
		fs.rmSync(stub("fail-comment"));
		fs.writeFileSync(stub("fail-issues-since"), "");
		const named = await run();
		expect(named.stderr).toBe("");
		expect(named.status).toBe(0);
		expect(readCreated()).toHaveLength(1);
		expect(readReplies().at(-1)).toMatch(
			/^\*\*Reversal filed:\*\* entry 1 → acme\/wfc#9\d\d, for/,
		);
	});

	it("looks again before filing where the read for a landed ticket comes back empty (#3828)", async () => {
		const review = buildOpenReview();
		seed([review]);
		fs.writeFileSync(stub("fail-after-create"), "");
		await run();
		fs.rmSync(stub("fail-after-create"));
		fs.writeFileSync(stub("empty-issues-since"), "");
		expect((await run()).status).toBe(0);
		expect(readCreated()).toHaveLength(1);
		expect(fs.readFileSync(stub("calls.log"), "utf8")).toContain(
			`since=${review.createdAt}`,
		);
	});

	it("files a reversal whose title another request's ticket already carries (#3828)", async () => {
		seed([buildOpenReview()]);
		fs.writeFileSync(
			stub("created-800.json"),
			JSON.stringify({
				title: "Reverse a delegated decision on #2: Inside the window",
				labels: ["takes:implement"],
				body: `The founder reversed entry 1 of the morning review acme/wfc#5 ([#5 comment](${REQUEST_URL}0)): the delegated decision.`,
			}),
		);
		expect((await run()).status).toBe(0);
		expect(readCreated()).toHaveLength(2);
		expect(readReplies()[0]).toMatch(/entry 1 → acme\/wfc#9\d\d, for/);
	});

	it("files nothing where the look for a landed ticket fails (#3828)", async () => {
		seed([buildOpenReview()]);
		fs.writeFileSync(stub("fail-issues-since"), "");
		const r = await run();
		expect(r.status).toBe(1);
		expect(r.stderr).toContain(
			"entry 1 of #5: could not look for a ticket already filed (gh: Not Found (HTTP 404)), left for the next run",
		);
		expect(readCreated()).toHaveLength(0);
	});
});
