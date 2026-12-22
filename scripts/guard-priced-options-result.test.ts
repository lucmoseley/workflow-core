// @vitest-environment node

import { describe, expect, it } from "vitest";
import { GOOD, GOOD_B, withRound } from "./lib/priced-options-guard-testkit.ts";
import {
	pricedOptionsSandbox,
	run,
	runInJob,
	transcriptWith,
} from "./lib/priced-options-run-testkit.ts";

pricedOptionsSandbox();

describe("a result: that is still waiting on the founder (mantahostels#822)", () => {
	const offer =
		"Assessed the three CLIs. shellcheck is the one worth adding.\n\n" +
		"result: three CLIs assessed, shellcheck recommended.\n\n" +
		"Say the word and I'll add shellcheck plus the wiring.";

	it("blocks the message that motivated it, quoting its offer and pointing to needs input:", () => {
		const reason = runInJob(transcriptWith(offer))?.reason ?? "";
		expect(reason).toContain("say the word");
		expect(reason).toContain("needs input:");
	});

	it("does not fire in an interactive session, which has no status line", () => {
		expect(run(transcriptWith(offer))).toBeNull();
	});

	it("allows a completion that offers nothing back", () => {
		const text =
			"Landed the fix, ran the suite green and pushed it.\n\n" +
			"result: shellcheck wired into npm run lint, suite green.";
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("allows an approval-seeking message that claims no result", () => {
		const text =
			"Assessed the three CLIs. Shall I add shellcheck?\n\n" +
			"needs input: whether to add it.";
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it("reads result: only on a line of its own", () => {
		const text =
			"The result: nothing worth adding. Say the word and I'll stop there.\n\n" +
			"needs input: whether to stop there.";
		expect(runInJob(transcriptWith(withRound(text)))).toBeNull();
	});

	it.each([
		["Shall I wire it in?", "shall i"],
		["Want me to wire it in?", "want me to"],
		["Would you like me to wire it in?", "would you like me to"],
		["Let me know if you want the wiring too.", "let me know if"],
		["I'll add the wiring if you want it.", "i'll … if you"],
		["The change is pending approval.", "pending approval"],
		["I'm ready to add the wiring.", "ready to"],
		["I can add the wiring if you'd like.", "if you'd like"],
	])("catches %j", (phrase, gist) => {
		const text = `result: assessed.\n\n${phrase}`;
		expect(runInJob(transcriptWith(text))?.reason ?? "").toContain(gist);
	});

	it("leaves a bare 'ready to' about the work alone", () => {
		const text = "result: the branch is ready to merge, suite green.";
		expect(runInJob(transcriptWith(text))).toBeNull();
	});

	it("says how to clear it", () => {
		const reason = runInJob(transcriptWith(offer))?.reason ?? "";
		expect(reason).toContain("needs input:");
		expect(reason).toContain("result:");
	});

	it("reports all four defects in one block, charging each counter (mantahostels#2786)", () => {
		const text =
			GOOD.replace(`${GOOD_B} `, "") +
			"\n\nresult: expiry options priced.\n\nSay the word and I'll implement (A).";
		const transcript = transcriptWith(text);
		const phrases = [
			"carries no Confidence line",
			"nothing but a human will wake this session",
			"say the word",
			"and then keeps going",
		];
		for (let i = 0; i < 3; i++) {
			const reason = runInJob(transcript)?.reason ?? "";
			for (const phrase of phrases) expect(reason).toContain(phrase);
		}
		expect(runInJob(transcript)).toBeNull();
	});
});

describe("an offer of work beyond the delivered task (mantahostels#2445)", () => {
	const nextTicket =
		"Landed the fix, suite green, pushed.\n\n" +
		"result: #2401 closed, the root-scratch warn now latches once a session.\n\n" +
		"Want me to take #2403 next?";

	it("leads with deleting the offer, not with switching marker", () => {
		const reason = runInJob(transcriptWith(nextTicket))?.reason ?? "";
		expect(reason).toContain("want me to");
		expect(reason).toContain("offers to take on the next ticket");
		expect(reason).toContain("Do NOT switch to `needs input:`");
		expect(reason).toContain("`/pick-next`'s call");
		expect(reason.indexOf("delete the")).toBeLessThan(
			reason.indexOf("Switch to `needs input:`"),
		);
	});

	it("keeps the escape's other half — dropping the result: line", () => {
		const reason = runInJob(transcriptWith(nextTicket))?.reason ?? "";
		expect(reason).toContain("dropping the `result:` line");
	});

	it("catches an offer naming a command rather than a number", () => {
		const text =
			"result: map charted.\n\nShall I run /wayfinder on it from here?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("offers to take on the next ticket");
	});

	it("catches an offer naming the next unit of work in words", () => {
		const text =
			"result: #2401 closed.\n\nLet me know if you want the next ticket opened.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("offers to take on the next ticket");
	});

	it("reads a slash command only where one can start, never inside a path", () => {
		const text =
			"result: findings landed.\n\n" +
			"They sit in docs/agents/triage-labels.md — want me to fold them in?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("keeps the original refusal where a blocking ask sits alongside", () => {
		const text =
			"result: assessed.\n\nShall I use the wider timeout?\n\n" +
			"Separately, want me to take #2403 next?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("names every gist when all of them are next-work offers", () => {
		const text =
			"result: #2401 closed.\n\nWant me to take #2403 next? " +
			"Shall I open #2404 as well?";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("want me to");
		expect(reason).toContain("shall i");
	});

	it("gives the same advice when its own refusal is pasted back", () => {
		const emitted = runInJob(transcriptWith(nextTicket))?.reason ?? "";
		const reason =
			runInJob(transcriptWith(`Blocked earlier with:\n\n${emitted}`))?.reason ??
			"";
		expect(reason).not.toContain("still asks the founder for approval");
	});

	it("leaves an offer about the delivered task on the original refusal", () => {
		const text =
			"result: three CLIs assessed, shellcheck recommended.\n\n" +
			"Say the word and I'll add shellcheck plus the wiring.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("wants the offer and the ticket in one sentence, not merely one message", () => {
		const text =
			"result: #2401 closed, suite green.\n\n" +
			"Say the word and I'll add the wiring too.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("splits on a full stop too, not only on a line break", () => {
		const text =
			"result: #2401 closed, suite green. Say the word and I'll add the wiring.";
		const reason = runInJob(transcriptWith(text))?.reason ?? "";
		expect(reason).toContain("still asks the founder for approval");
		expect(reason).not.toContain("offers to take on the next ticket");
	});

	it("does not fire in an interactive session", () => {
		expect(run(transcriptWith(nextTicket))).toBeNull();
	});
});
