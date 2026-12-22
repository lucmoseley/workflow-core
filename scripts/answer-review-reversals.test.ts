// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	buildOpenReview,
	home,
	REQUEST_URL,
	readCreated,
	readReplies,
	refillFile,
	run,
	runFromClone,
	seed,
	stub,
	wfc,
	writeTrackerConfig,
} from "./lib/answer-review-reversals-testkit.ts";

const recordFile = () => refillFile("review-reversals-acme__wfc.jsonl");

describe("answer-review-reversals.js (#2017)", () => {
	it("files a takes:implement ticket carrying the recipe and replies naming it", async () => {
		seed([buildOpenReview()]);
		const r = await run();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		const [ticket, ...more] = readCreated();
		expect(more).toHaveLength(0);
		expect(ticket.labels).toEqual(["takes:implement", "origin:founder"]);
		expect(ticket.title).toBe(
			"Reverse a delegated decision on #2: Inside the window",
		);
		expect(ticket.body).toContain("- To reverse: `drop it`");
		expect(ticket.body).toContain(
			`entry 1 of the morning review acme/wfc#5 ([#5 comment](${REQUEST_URL}))`,
		);
		const [filed, notFiled] = readReplies();
		expect(filed).toMatch(
			/^\*\*Reversal filed:\*\* entry 1 → acme\/wfc#9\d\d, for/,
		);
		expect(notFiled).toContain(
			"**Reversal not filed:** entry 9, for [#5 request]",
		);
		expect(notFiled).toContain("the review lists no entry 9");
	});

	it("routes a decision its ledger row gives an id through record-ruling.mts, superseding that id", async () => {
		seed([buildOpenReview()]);
		const ledger = path.join(
			wfc(),
			".claude",
			"tmp",
			"markers",
			"delegated-decisions.jsonl",
		);
		fs.writeFileSync(
			ledger,
			fs
				.readFileSync(ledger, "utf8")
				.replace(
					'"issue":2,',
					'"issue":2,"id":"R2-1","governs":["docs/a.md"],',
				),
		);
		const r = await run();
		expect(r.status).toBe(0);
		const [ticket] = readCreated();
		expect(ticket.body).toContain(
			`record-ruling.mts <this ticket> --reverses R2-1 --words founder-words --statement "<the runner-up, as built>" --source "${REQUEST_URL}" --governs docs/a.md`,
		);
		expect(ticket.body).toContain("`Supersedes: R2-1 -> <the new id>`");
		expect(ticket.body).not.toContain("Rulings:");
	});

	it("names no register step for a decision its ledger row gives no id", async () => {
		seed([buildOpenReview()]);
		await run();
		const [ticket] = readCreated();
		expect(ticket.body).not.toContain("record-ruling.mts");
		expect(ticket.body).not.toContain("Rulings:");
	});

	it("files a primitives-table entry's reversal in that entry's repo, off the review line alone (#3465)", async () => {
		seed([
			{
				...buildOpenReview(),
				body: "## Primitives\n\n### acme/wfc\n\n2. acme/wfc — local row added: `'cli-args.js'` — job `Reading argv` — fff6666\n",
				comments: [{ url: REQUEST_URL, body: "reverse 2" }],
			},
		]);
		const r = await run();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		const [ticket, ...more] = readCreated();
		expect(more).toHaveLength(0);
		expect(ticket.labels).toEqual(["takes:implement", "origin:founder"]);
		expect(ticket.title).toBe(
			"Reverse a primitives-table change in fff6666: 'cli-args.js'",
		);
		expect(ticket.body).toContain(
			"commit fff6666 added the local primitives-table row in `docs/code-standards.md`. Remove the row it added",
		);
		expect(readReplies()[0]).toMatch(
			/^\*\*Reversal filed:\*\* entry 2 → acme\/wfc#9\d\d, for/,
		);
	});

	it("records an entry filed on another repo under the review's tracker (#3829)", async () => {
		seed([
			{
				...buildOpenReview(),
				body: "## Primitives\n\n### acme/other\n\n2. acme/other — local row added: `'cli-args.js'` — job `Reading argv` — fff6666\n",
				comments: [{ url: REQUEST_URL, body: "reverse 2" }],
			},
		]);
		const other = path.join(home(), "other");
		fs.mkdirSync(path.join(other, ".git"), { recursive: true });
		writeTrackerConfig(other, "acme/other");
		const r = await run();
		expect(r.stderr).toBe("");
		expect(r.status).toBe(0);
		expect(fs.readFileSync(recordFile(), "utf8")).toMatch(
			/"filed":"acme\/other#9\d\d"/,
		);
	});

	it("reads the record another checkout of the tracker wrote (#3829)", async () => {
		seed([buildOpenReview()]);
		fs.writeFileSync(stub("fail-comment"), "");
		expect((await run()).status).toBe(1);
		fs.rmSync(stub("fail-comment"));
		fs.writeFileSync(stub("fail-issues-since"), "");
		const again = runFromClone();
		expect(again.stderr).toBe("");
		expect(again.status).toBe(0);
		expect(readCreated()).toHaveLength(1);
		expect(readReplies()[0]).toMatch(
			/^\*\*Reversal filed:\*\* entry 1 → acme\/wfc#9\d\d/,
		);
	});

	it("files nothing for a request already answered", async () => {
		seed([buildOpenReview()]);
		await run();
		const again = await run();
		expect(again.status).toBe(0);
		expect(readCreated()).toHaveLength(1);
		expect(readReplies()).toHaveLength(2);
	});

	it("answers a request on a review closed since it was written", async () => {
		seed([{ ...buildOpenReview(), state: "CLOSED" }]);
		const r = await run();
		expect(r.status).toBe(0);
		expect(readCreated()).toHaveLength(1);
		expect(readReplies()).toHaveLength(2);
	});
});
