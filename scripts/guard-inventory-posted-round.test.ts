// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildAgentsBranch, buildLiveEnv } from "./lib/agents-stop-fake.ts";
import { writeClaudeStub } from "./lib/claude-stub.ts";
import { coreFile } from "./lib/core-path-testkit.ts";
import {
	buildIssue,
	claim,
	dir,
	gh,
	PRICED,
	RESULT,
	readCalls,
	run,
	serve,
	sid,
} from "./lib/guard-inventory-testkit.ts";
import { NEEDS_INPUT, POSTED, ROUND } from "./lib/round-ending-fixture.ts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";

describe("the posted round", () => {
	it("passes where a cited issue this session claims holds the round among its newest comments", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
		expect(readCalls()).toContain("comments(last: 5)");
	});

	it("refuses a round on an issue no session claims, naming claim-issue.js for it (#1066)", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		const reason = run(NEEDS_INPUT);
		expect(reason).toContain(
			"round sits on #31, which this session holds no claim on",
		);
		expect(reason).toContain(
			`\`node ${coreFile("scripts/claim-issue.js")} 31\``,
		);
	});

	it("matches a tracker configured with capitals against a claimed issue (#1247)", () => {
		fs.writeFileSync(
			path.join(dir, ".claude", "workflow-core.json"),
			JSON.stringify({ tracker: "O/Here" }),
		);
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		expect(run(NEEDS_INPUT)).toContain(
			`\`node ${coreFile("scripts/claim-issue.js")} 31\``,
		);
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
	});

	it("refuses a round on an issue only a dead session claims, offering the claim-issue.js command as the way out", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		const reason = run(NEEDS_INPUT, { env: buildLiveEnv(dir, sid) });
		expect(reason).toContain(
			`\`node ${coreFile("scripts/claim-issue.js")} 31\``,
		);
		expect(reason).toContain("**claimed** — MISSING");
	});

	it("reads the claim as met by collision where a live session other than this one holds the round's issue (#7485)", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		expect(
			run(NEEDS_INPUT, { env: buildLiveEnv(dir, sid, `${sid}-other`) }),
		).toBe("");
	});

	it("still owes the claim on a round's issue no session holds, beside one a live session holds", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [POSTED]),
				n32: buildIssue("OPEN", [POSTED]),
			},
		});
		claim(31, `${sid}-other`);
		const reason = run(
			NEEDS_INPUT.replace(
				"- #31 (answer Q1, round posted on the issue)",
				"- #31 (answer Q1, round posted on the issue)\n- #32 (answer Q1 there too)",
			).replace("waits on you: #31", "waits on you: #31, #32"),
			{ env: buildLiveEnv(dir, sid, `${sid}-other`) },
		);
		expect(reason).toContain("round sits on #32, which this session holds");
	});

	it("owes the claim where liveness cannot be read, whoever holds the issue", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31, `${sid}-other`);
		const env = {
			WFC_CLAUDE_BIN: writeClaudeStub(path.join(dir, "claude"), [
				buildAgentsBranch(null),
			]),
		};
		expect(run(NEEDS_INPUT, { env })).toContain("**claimed** — MISSING");
	});

	it("passes where any one of several issues holding the round is claimed", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [POSTED]),
				n32: buildIssue("OPEN", [POSTED]),
			},
		});
		claim(32);
		expect(
			run(
				NEEDS_INPUT.replace(
					"- #31 (answer Q1, round posted on the issue)",
					"- #31 (answer Q1, round posted on the issue)\n- #32 (answer Q1 there too)",
				).replace("waits on you: #31", "waits on you: #31, #32"),
			),
		).toBe("");
	});

	it("passes a round on an issue outside the tracker, which claim-issue.js cannot claim", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		expect(run(NEEDS_INPUT.replaceAll("#31", "elsewhere/repo#31"))).toBe("");
	});

	it("refuses where no cited issue holds it, naming the round to post", () => {
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		const reason = run(NEEDS_INPUT);
		expect(reason).toContain("no issue the block cites holds it");
		expect(reason).toContain("`❓ **Q1** Which parser ships first?`");
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		expect(
			run(NEEDS_INPUT.replace("**Q1**", "**Q2**"), { sid: `${sid}-q2` }),
		).toContain("(answer Q2, round posted on the issue)");
	});

	it("refuses a posted round with another question's title", () => {
		serve({
			r0: {
				n31: buildIssue("OPEN", [
					{ ...POSTED, body: "❓ **Q1** Which release first?" },
				]),
			},
		});
		expect(run(NEEDS_INPUT)).toContain("no issue the block cites holds it");
	});

	it("refuses `nothing` beside a round, saying no issue the block cites holds the round", () => {
		expect(
			run(
				`${ROUND}\n\nwaits on you: nothing\n\nneeds input: which parser — nothing waits on you`,
			),
		).toContain("no issue the block cites holds it");
	});

	it("asks for no comments at a `result:` ending", () => {
		serve({ r0: { n31: buildIssue("OPEN") } });
		run(RESULT);
		expect(readCalls()).not.toContain("comments");
	});
});

describe("the checklist of every piece a `needs input:` ending owes (#4206)", () => {
	const Head = "EVERY PIECE THIS `needs input:` ENDING OWES";
	const Pointer = "in the other Stop refusal this turn";
	const Bare = "Done.\n\nneeds input: which parser ships first";
	const priced = (message: string) =>
		readStopGuardReason(PRICED, {
			dir,
			sid,
			message,
			job: true,
			env: { WFC_GH: gh },
		});
	const count = (text: string, needle: string) => text.split(needle).length - 1;
	const listOf = (reason: string) => reason.slice(reason.indexOf(Head));

	it("names every piece of a bare ending at once, missing or not yet judged, and both guards print it once between them", () => {
		const inventory = run(Bare);
		const pricedReason = priced(Bare);
		expect(inventory).toContain("carries no `waits on you:` block");
		expect(pricedReason).toContain("no `\u2753 **Qn**` round");
		const both = `${inventory}\n${pricedReason}`;
		expect(count(both, Head)).toBe(1);
		expect(count(both, Pointer)).toBe(1);
		const list = listOf(inventory);
		for (const piece of [
			"research",
			"round",
			"posted",
			"claimed",
			"hand-off",
			"block",
			"status",
			"practice",
		])
			expect(list).toMatch(
				new RegExp(`\\*\\*${piece}\\*\\* — (MISSING|not yet judged)`),
			);
		expect(list).not.toContain("— met.");
	});

	it("passes both guards once every piece it names is written, in one re-send", () => {
		expect(run(Bare)).toContain(Head);
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		claim(31);
		expect(run(NEEDS_INPUT)).toBe("");
		expect(priced(NEEDS_INPUT)).toBe("");
	});

	it("shows what the refusing guard judged met, and the one piece still missing", () => {
		serve({ r0: { n31: buildIssue("OPEN", [POSTED]) } });
		const list = listOf(run(NEEDS_INPUT));
		expect(list).toContain("**posted** — met.");
		expect(list).toContain("**claimed** — MISSING");
		expect(list).toContain("**block** — met.");
		expect(list).toMatch(/\*\*hand-off\*\* — not yet judged \(guard-inventory/);
	});

	it("prints the guard-priced-options.js copy where that guard claims the turn first", () => {
		expect(priced(Bare)).toContain(Head);
		expect(run(Bare)).toContain(Pointer);
	});

	it("gives a founder hand-over its own shape, judging only its hand-off", () => {
		serve({ r0: { n31: buildIssue("OPEN", []) } });
		const list = listOf(
			run(
				"Run this:\n\n! gh auth login\n\nSend back what it prints.\n\nwaits on you:\n- #31 (run the login)\n\nneeds input: the login — waits on you: #31",
			),
		);
		expect(list).toContain("a founder hand-over");
		expect(list).toContain("**act** — met.");
		expect(list).toContain("**hand-off** — MISSING");
		expect(list).not.toContain("**round**");
		expect(list).not.toContain("**claimed**");
	});

	it("leaves a refused `result:` or `waiting:` ending without it", () => {
		const result = run("Done.\n\nresult: done");
		expect(result).not.toBe("");
		expect(result).not.toContain(Head);
		const waiting = priced("Done.\n\nwaiting:");
		expect(waiting).not.toBe("");
		expect(waiting).not.toContain(Head);
	});
});
