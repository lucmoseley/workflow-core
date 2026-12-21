// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { coreFile } from "./lib/core-path-testkit.ts";
import { GH_FAILING_SCRIPT } from "./lib/gh-stub.ts";
import {
	buildIssue,
	claim,
	dir,
	gh,
	ITEM,
	NOTHING,
	PRICED,
	RESULT,
	RULE,
	readCalls,
	run,
	serve,
	sid,
} from "./lib/guard-inventory-testkit.ts";
import { INVENTORY } from "./lib/inventory-format.js";
import { NEEDS_INPUT, POSTED, ROUND } from "./lib/round-ending-fixture.ts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";
import {
	failOpenLog,
	transcriptRecords,
	writeTranscript,
} from "./lib/transcript-testkit.ts";

describe("where the block is owed", () => {
	it("refuses a background job's `result:` and `needs input:` with no block, printing the rule", () => {
		for (const marker of ["result: done", "needs input: which parser"]) {
			const reason = run(`Done.\n\n${marker}`, { sid: `${sid}-${marker[0]}` });
			expect(reason).toContain("carries no `waits on you:` block");
			expect(reason).toContain(
				"The shape: one `- #N (what to do)` line per item, each citing an open issue, or the single line `nothing`.",
			);
			expect(reason).toContain("rule:founder-deliverable");
			expect(reason).toContain(RULE);
		}
	});

	it("prints a stand-in naming the restore where the rule's fragment is gone", () => {
		const empty = fs.mkdtempSync(path.join(dir, "rules-"));
		const reason = run("Done.\n\nresult: done", {
			env: { WFC_RULES_DIR: empty },
		});
		expect(reason).toContain(
			`the rule could not be read from ${coreFile("docs/agents/rules/founder-deliverable.txt")}. Restore that file from origin/main, or revert the change that removed it, then read it before doing anything else.`,
		);
		expect(reason).not.toContain(RULE);
	});

	it("passes a `waiting:` ending with no block", () => {
		expect(run("Dispatched the review.\n\nwaiting: the review agent")).toBe("");
	});

	it("passes an interactive turn with no block", () => {
		expect(run("Done.\n\nresult: done", { job: false })).toBe("");
	});

	it("checks a stray block in an interactive session, without asking for a tail", () => {
		serve({ r0: { n31: buildIssue("CLOSED") } });
		expect(run(`Done.\n\n${ITEM}`, { job: false })).toContain("is closed");
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(run(`Done.\n\n${ITEM}`, { job: false })).toBe("");
	});

	it("passes a block and tail that agree, and reads the message off the transcript", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(run(RESULT)).toBe("");
		const t = path.join(dir, "t.jsonl");
		const r = transcriptRecords("2026-10-09T00:00:00Z");
		writeTranscript(t, r.founder(), r.assistant("Done.\n\nresult: done"));
		expect(run(undefined, { transcript: t })).toContain(
			"carries no `waits on you:` block",
		);
	});

	it("passes `nothing` with its tail, never asking GitHub", () => {
		expect(run(NOTHING)).toBe("");
		expect(readCalls()).toBe("");
	});
});

describe("the shape", () => {
	it("refuses a block below the status line, naming where it belongs", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		const reason = run(`Done.\n\nresult: done — waits on you: #31\n\n${ITEM}`);
		expect(reason).toContain("sits below the status line");
		expect(reason).toContain("It sits directly above the status line");
	});

	it("refuses an item that cites no issue, and prose between the block and the status line", () => {
		expect(
			run(
				"waits on you:\n- send the reply\n\nresult: done — waits on you: #31",
			),
		).toContain("an item starts with its issue");
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(
			run(
				`${ITEM}\nAlso the tests are green.\n\nresult: done — waits on you: #31`,
			),
		).toContain("each item is its own `- #N (gist)` line");
	});

	it("ignores a block quoted inside a fence", () => {
		expect(
			run("The form:\n```\nwaits on you:\n- #31 (x)\n```\n\nresult: done"),
		).toContain("carries no `waits on you:` block");
	});

	it("reads a capitalised `Waits on you:` as prose, not a block", () => {
		expect(
			run("Waits on you: nothing urgent, the tests are green.", { job: false }),
		).toBe("");
	});

	it("reads `Nothing` as the parser does, in any letter case (#1247)", () => {
		expect(
			run(
				"Landed.\n\nwaits on you: Nothing\n\nresult: shipped — nothing waits on you",
			),
		).toBe("");
	});

	it("refuses an item on the header line, and `nothing` below it, naming the passing shape for each", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(
			run("waits on you: - #31 (x)\n\nresult: done — waits on you: #31"),
		).toContain("each item goes below it, one per line");
		expect(
			run("waits on you:\nnothing\n\nresult: done — nothing waits on you"),
		).toContain("the empty block is the single line `waits on you: nothing`");
	});
});

describe("the status-line tail", () => {
	beforeEach(() =>
		serve({ r0: { n31: buildIssue("OPEN"), n32: buildIssue("OPEN") } }),
	);

	it("refuses a missing tail, naming the two tail forms", () => {
		expect(run(`${ITEM}\n\nresult: done`)).toContain(
			"the status line ends with no tail",
		);
	});

	it("refuses a tail naming other issues than the block", () => {
		expect(run(`${ITEM}\n\nresult: done — waits on you: #32`)).toContain(
			"the status line's tail lists o/here#32 where the block lists o/here#31",
		);
		expect(run(`${ITEM}\n\nresult: done — nothing waits on you`)).toContain(
			"says nothing waits on you, but the block lists o/here#31",
		);
		expect(
			run("waits on you: nothing\n\nresult: done — waits on you: #31"),
		).toContain("where the block lists nothing");
	});

	it("refuses a tail that is not refs", () => {
		expect(run(`${ITEM}\n\nresult: done — waits on you: the reply`)).toContain(
			"lists issue refs only, `— waits on you: #N, owner/repo#M` — read: `the reply`",
		);
	});

	const growth = (long: string, short: string) =>
		Buffer.byteLength(long) - Buffer.byteLength(short);

	it("quotes at most 200 characters of a long tail", () => {
		const reason = run(
			`${ITEM}\n\nresult: done — waits on you: #31${" ".repeat(100_000)}x`,
		);
		const short = run(`${ITEM}\n\nresult: done — waits on you: #31 x`);
		expect(reason).toContain("lists issue refs only");
		expect(reason).toContain("… (99804 more characters)");
		expect(growth(reason, short)).toBeLessThan(400);
	});

	it("caps a long mismatched ref list the same way", () => {
		const refs = Array.from({ length: 2000 }, (_, i) => `#${i + 100}`);
		const reason = run(
			`${ITEM}\n\nresult: done — waits on you: ${refs.join(", ")}`,
		);
		const short = run(`${ITEM}\n\nresult: done — waits on you: #100`);
		expect(reason).toMatch(
			/the status line's tail lists o\/here#100, .*… \(\d+ more characters\) where the block lists o\/here#31/,
		);
		expect(growth(reason, short)).toBeLessThan(400);
	});

	it("matches the tail and the block across ref spellings", () => {
		expect(
			run(
				"waits on you:\n- o/here#31 (x)\n- #32 (y)\n\nresult: done — waits on you: #31 and here#32.",
			),
		).toBe("");
	});
});

describe("the open-check", () => {
	it.each([
		[
			"a closed issue, the ticket just closed among them",
			{ n31: buildIssue("CLOSED") },
			"is closed",
		],
		[
			"a pull request",
			{ n31: { __typename: "PullRequest" } },
			"is a pull request",
		],
		["a missing number", { n31: null }, "does not exist"],
	])("refuses %s", (_name, repo, text) => {
		serve({ r0: repo });
		expect(run(RESULT)).toContain(text);
	});
});

describe("the counter", () => {
	it("refuses three times a session and then lets the ending through", () => {
		const bare = "Done.\n\nresult: done";
		for (let i = 0; i < 3; i++) expect(run(bare)).not.toBe("");
		expect(run(bare)).toBe("");
	});

	it("keeps its own count, unspent by guard-priced-options.js's", () => {
		const markers = path.join(dir, ".claude", "tmp", "markers");
		fs.mkdirSync(markers, { recursive: true });
		fs.writeFileSync(
			path.join(markers, `.priced-options-session-nagged-${sid}`),
			"3\n",
		);
		fs.writeFileSync(
			path.join(markers, `.priced-options-nagged-${sid}`),
			"3\n",
		);
		expect(run("Done.\n\nresult: done")).not.toBe("");
	});
});

describe("failing open", () => {
	it("falls back to the shape check on an unreachable GitHub, logged", () => {
		serve({}, GH_FAILING_SCRIPT);
		expect(run(RESULT)).toBe("");
		expect(run(NEEDS_INPUT)).toBe("");
		expect(failOpenLog(path.join(dir, "config"))).toContain(
			"open-check skipped",
		);
		expect(run(`${ITEM}\n\nresult: done — waits on you: #32`)).toContain(
			"where the block lists o/here#31",
		);
	});

	it("passes the claim check on an unreadable claim store (#1066)", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		const claims = execFileSync(
			"find",
			[path.join(dir, "config"), "-type", "d", "-name", "issue-claims"],
			{ encoding: "utf8" },
		).trim();
		expect(claims).not.toBe("");
		fs.chmodSync(claims, 0o000);
		try {
			expect(run(NEEDS_INPUT)).toBe("");
		} finally {
			fs.chmodSync(claims, 0o755);
		}
	});

	it("passes a park on shape, logged, where an issue's comments answer is malformed (#6132), against passes where a cited issue this session claims holds the round", () => {
		serve({
			r0: {
				n31: { __typename: "Issue", state: "OPEN", comments: { nodes: 5 } },
			},
		});
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
		expect(failOpenLog(path.join(dir, "config"))).toContain(
			"comment check skipped for o/here#31",
		);
	});
});

describe("beside guard-priced-options.js, unchanged (#913 Q7)", () => {
	const priced = (message: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid,
			message,
			job: true,
			env: { WFC_GH: gh },
		});

	it("passes a `result:` ending carrying the block and its tail", () => {
		expect(priced(RESULT.replace(/\nresult: .*$/, ""))).toContain(
			"neither status marker",
		);
		expect(priced(RESULT)).toBe("");
	});

	it("passes a `needs input:` ending: round, then block, then status line with tail", () => {
		expect(priced(NEEDS_INPUT)).toBe("");
	});
});

describe("the status line each guard teaches, read by the other (#2374)", () => {
	const priced = (message: string, tag: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid: `${sid}-${tag}`,
			message,
			job: true,
			env: { WFC_GH: gh },
		});
	const fill = (line: string) =>
		line.replace(/<[^>]*>/g, "which parser ships first").replace("#N", "#31");
	const taught = (reason: string, marker: string) =>
		[
			...reason.matchAll(
				new RegExp(`(?:^|\`)(${marker}[^\`\n]*<[^\`\n]*)`, "gm"),
			),
		].map((m) => fill(m[1] ?? ""));
	const withLine = (message: string, line: string) =>
		message.replace(/\n[^\n]*$/, `\n${line}`);

	it("guard-inventory.js passes every `needs input:` line guard-priced-options.js teaches", () => {
		const lines = [
			...taught(
				priced("Done.\n\nneeds input: which parser", "prose"),
				"needs input:",
			),
			...taught(
				priced(`${ROUND}\n\nneeds input: which parser\n\nThen more.`, "below"),
				"needs input:",
			),
			...taught(priced("Done.", "none"), "needs input:"),
			...taught(priced("Done.\n\nneeds input:", "empty"), "needs input:"),
		];
		expect(lines.some((l) => l.includes("Q1 above"))).toBe(true);
		expect(lines.length).toBeGreaterThanOrEqual(5);
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31);
		for (const line of lines) expect(run(withLine(NEEDS_INPUT, line))).toBe("");
	});

	it("guard-inventory.js passes every `result:` line guard-priced-options.js teaches", () => {
		const lines = [
			...taught(priced("Done.", "none"), "result:"),
			...taught(priced("Done.\n\nresult:", "empty"), "result:"),
		];
		expect(lines).toHaveLength(2);
		for (const line of lines) expect(run(withLine(NOTHING, line))).toBe("");
	});

	it("guard-priced-options.js passes a status line written to guard-inventory.js's tail", () => {
		const reason = run(`${ITEM}\n\nneeds input: which parser ships first`);
		expect(reason).toContain(INVENTORY.statusTail);
		const needs = `needs input: which parser ships first ${INVENTORY.refsTail.replace("#N", "#31")}`;
		expect(priced(withLine(NEEDS_INPUT, needs), "needs")).toBe("");
		expect(
			priced(
				withLine(
					NOTHING,
					`result: shipped the parser ${INVENTORY.nothingTail}`,
				),
				"result",
			),
		).toBe("");
	});
});
