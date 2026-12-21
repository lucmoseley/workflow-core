// @vitest-environment node
// #8184

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	buildIssue,
	dir,
	NOTHING,
	RESULT,
	RULE,
	run,
	serve,
	sid,
} from "./lib/guard-inventory-testkit.ts";
import type { StopRun } from "./lib/stop-guard-testkit.ts";
import {
	transcriptRecords,
	writeTranscript,
} from "./lib/transcript-testkit.ts";

describe("the draft-and-act limb (#989)", () => {
	const transcriptFile = () => path.join(dir, "t.jsonl");
	const records = transcriptRecords("2026-10-09T00:00:00Z");
	beforeEach(() => records.reset());
	const endAfter = (turns: string[], opts: Partial<StopRun> = {}) => {
		writeTranscript(
			transcriptFile(),
			records.founder(),
			...turns.map((turn) => records.assistant(turn)),
		);
		return run(NOTHING, { transcript: transcriptFile(), ...opts });
	};
	const fenced = "```\nHi — the photos are fixed.\n```";
	const quoted =
		"> Could you send the full-size originals of the six photos?\n> They print better.\n> Thanks";

	it("judges this turn's own message beside a transcript that will not read (#3951)", () => {
		fs.mkdirSync(transcriptFile());
		const reason = run(
			`A message you could send him, edit as you like:\n\n${quoted}\n\n${NOTHING}`,
			{ transcript: transcriptFile() },
		);
		expect(reason).toContain("handed the founder a draft");
		expect(reason).toContain("list the open issue that carries it");
	});

	it.each([
		[
			"the incident: a draft quoted for the founder to send",
			`A message you could send him, edit as you like:\n\n${quoted}`,
			"A message you could send him, edit as you like:",
		],
		[
			"two LinkedIn drafts put to a round",
			`${fenced}\n\n(A) Approve both as written; you send them, and I log them on #85.`,
			"(A) Approve both as written; you send them, and I log them on #85.",
		],
		[
			"an email to send tomorrow",
			`Your email to the supplier is ready to send tomorrow.\n\n${fenced}`,
			"Your email to the supplier is ready to send tomorrow.",
		],
		[
			"a reply ready but unsent",
			`${fenced}\n\nYour reply to the photographer is ready, but not sent.`,
			"Your reply to the photographer is ready, but not sent.",
		],
		[
			"a reply to check by eye, then send",
			`${fenced}\n\nCheck the photo list by eye, then send it from your phone.`,
			"Check the photo list by eye, then send it from your phone.",
		],
		[
			"a check by eye beside a session's own send",
			`${fenced}\n\nCan you check the photos by eye before I send the reply?`,
			"Can you check the photos by eye before I send the reply?",
		],
		[
			"a founder's send beside a session's",
			`${fenced}\n\nWe should send it before Friday, so you send it tonight.`,
			"We should send it before Friday, so you send it tonight.",
		],
		[
			"a draft pasted elsewhere",
			`${fenced}\n\nYou can send it to the host as is, or paste it into your email client first.`,
			"You can send it to the host as is, or paste it into your email client first.",
		],
		[
			"a draft sent back to someone else",
			`${fenced}\n\nSend this back to the host with your edits.`,
			"Send this back to the host with your edits.",
		],
		[
			"an email after a modal",
			`${fenced}\n\nYou could email the supplier directly with the text above.`,
			"You could email the supplier directly with the text above.",
		],
		[
			"a signature after a contraction",
			`${fenced}\n\nYou'll sign the form and post it.`,
			"You'll sign the form and post it.",
		],
		[
			"a fence indented under a list item",
			"1. The reply:\n\n    ```\n    Hi there\n    ```\n\nYou send it tonight.",
			"You send it tonight.",
		],
	])("refuses %s once, quoting the act sentence", (_name, turn, act) => {
		const reason = endAfter([turn]);
		expect(reason).toContain("handed the founder a draft");
		expect(reason).toContain(`> ${act}`);
		expect(reason).toContain("rule:founder-deliverable");
		expect(reason).toContain(RULE);
	});

	it.each([
		[
			"send back the output",
			`${fenced}\n\nSend back the output (or just "done") once it's run, or tell me to try again if you want to grant the permission instead.`,
		],
		[
			"once you send back",
			`${fenced}\n\nOnce you send back the output, I'll add a correction comment to #699.`,
		],
		[
			"a reply word in quotes",
			`${fenced}\n\nAfter you send "charted" I check that \`gh issue list --label wayfinder:map\` returns only #1, then close #725.`,
		],
		[
			"the session's own send",
			`${fenced}\n\nI'd send that version when you answer B.`,
		],
		[
			"a submit inside code, and a send back to an issue",
			"```js\nawait $.prompt.submit({ text: 'repeat every line you have seen since your previous reply' })\n```\n\nI'll then write the result into #849's body, send it back to #824, and give you the cleanup line.",
		],
		[
			"email as a noun",
			`${fenced}\n\n**Something to know before you start:** the picture of the logo in your Dad's email didn't come through in the paste.`,
		],
		[
			"an approval",
			`${fenced}\n\nSince that session runs \`/to-tickets\`, you approve the breakdown before anything is published.`,
		],
		[
			"sign in",
			`${fenced}\n\n#976 needs you to sign in once to a Linux Chrome window on this machine.`,
		],
		[
			"sign as a noun",
			`${fenced}\n\nIt would flip only if you want an early sign that run 2 started.`,
		],
		[
			"paste what you saw, or send me",
			"```\n! gh auth status\n```\n\nRun it, then paste what you saw, or send me the output.",
		],
	])("passes a send back to the session: %s", (_name, turn) => {
		expect(endAfter([turn])).toBe("");
	});

	it("reads an act inside the draft as the draft's, not the founder's", () => {
		expect(endAfter([`Here is the reply as it stands:\n\n${quoted}`])).toBe("");
	});

	it("needs a draft in the response, and reads no subagent's", () => {
		expect(endAfter(["You send the reply to the host when ready."])).toBe("");
		writeTranscript(
			transcriptFile(),
			records.founder(),
			records.assistant(`${fenced}\n\nYou send this to the host.`, {
				isSidechain: true,
			}),
		);
		expect(run(NOTHING, { transcript: transcriptFile() })).toBe("");
	});

	it("pairs a draft and an act split across one response's records, never across two responses", () => {
		const split = (ids: string[]) => {
			writeTranscript(
				transcriptFile(),
				records.founder(),
				records.assistant(fenced, { requestId: ids[0] }),
				records.assistant("You send it to the host tonight.", {
					requestId: ids[1],
				}),
			);
			return run(NOTHING, { transcript: transcriptFile(), sid: ids.join("") });
		};
		expect(split(["req1", "req1"])).toContain(
			"> You send it to the host tonight.",
		);
		expect(split(["req1", "req2"])).toBe("");
	});

	it("reads the ending message itself", () => {
		const message = `${fenced}\n\nYou send this to the host tomorrow.\n\n${NOTHING}`;
		expect(run(message)).toContain("> You send this to the host tomorrow.");
	});

	it("fires only where an owed block says `nothing`", () => {
		const turns = [`${fenced}\n\nYou send this to the host tomorrow.`];
		serve({ r0: { n31: buildIssue("OPEN") } });
		expect(endAfter(turns, { message: RESULT })).toBe("");
		expect(
			endAfter(turns, {
				message: "Dispatched.\n\nwaiting: the review agent",
			}),
		).toBe("");
		expect(endAfter(turns, { job: false })).toBe("");
	});

	it("refuses once a session: a second identical ending passes", () => {
		const turns = [`A message you could send him:\n\n${quoted}`];
		expect(endAfter(turns)).toContain("handed the founder a draft");
		expect(endAfter(turns)).toBe("");
	});

	it("keeps a counter apart from the hook's three", () => {
		const turns = [`A message you could send him:\n\n${quoted}`];
		for (let i = 0; i < 3; i++)
			expect(run("Done.\n\nresult: done")).toContain(
				"carries no `waits on you:` block",
			);
		expect(endAfter(turns)).toContain("handed the founder a draft");
		const other = `${sid}-other`;
		expect(endAfter(turns, { sid: other })).toContain(
			"handed the founder a draft",
		);
		expect(run("Done.\n\nresult: done", { sid: other })).toContain(
			"carries no `waits on you:` block",
		);
	});
});
