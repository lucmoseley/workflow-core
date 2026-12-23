// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { OVERRIDE_LINE, OVERRIDE_REASON } from "./lib/gate-judge-fake.ts";
import { overrideFingerprint } from "./lib/issue-gate.js";
import { dir, run, stubGh } from "./lib/issue-labels-testkit.ts";

describe("a gate whose condition is the founder typing a command (#411)", () => {
	const gated = (condition: string) =>
		`**Gated on:** ${condition} — abandon if: the map is abandoned`;

	it("flags #388's original line and names the relabel", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 388,
					labels: ["wayfinder:map", "takes:wayfinder"],
					body: gated(
						"the founder types `/to-spec 388` (the skill refuses a model call)",
					),
				},
			]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("COMMAND-GATE");
		expect(r.out).toContain("#388");
		expect(r.out).toContain("relabel takes:to-spec");
	});

	it("flags a command no takes: value names, without inventing a label", async () => {
		fs.mkdirSync(path.join(dir, ".claude", "commands"), { recursive: true });
		fs.writeFileSync(
			path.join(dir, ".claude", "commands", "card-close.md"),
			"",
		);
		const r = await run(
			[],
			stubGh([{ number: 389, body: gated("the founder runs /card-close") }]),
		);
		expect(r.status).toBe(1);
		expect(r.out).toContain("COMMAND-GATE");
		expect(r.out).toContain("give it the takes: value of the command");
		expect(r.out).not.toContain("takes:card-close");
	});

	it("leaves a malformed gate alone, which holds nothing", async () => {
		const r = await run(
			[],
			stubGh([
				{ number: 390, body: "**Gated on:** the founder types /implement" },
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves a path or a product route alone", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 394,
					body: gated("the founder runs the export to /tmp/dump"),
				},
				{ number: 395, body: gated("the founder launches /book on staging") },
			]),
		);
		expect(r.status).toBe(0);
	});

	it("reads the command case-blind", async () => {
		const r = await run(
			[],
			stubGh([{ number: 396, body: gated("the founder types /To-Spec 396") }]),
		);
		expect(r.out).toContain("relabel takes:to-spec");
	});

	it("leaves a data condition alone", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 391,
					body: gated("the founder has signed the Supabase DPA"),
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("leaves a path in the condition alone", async () => {
		const r = await run(
			[],
			stubGh([
				{
					number: 392,
					body: gated("the founder runs the audit and docs/x.md lands"),
				},
			]),
		);
		expect(r.status).toBe(0);
	});

	it("ignores a command named outside any gate line", async () => {
		const r = await run(
			[],
			stubGh([{ number: 393, body: "The founder types /to-spec 393 later." }]),
		);
		expect(r.status).toBe(0);
	});
});

describe("a gate judge override on the body (#4970)", () => {
	const line = OVERRIDE_LINE;
	const report = async (body: string, state = "open") =>
		(await run([], stubGh([{ number: 451, state, body }]))).out;

	it("warns on an open issue carrying one, quoting its reason", async () => {
		const out = await report(`Build it.\n\n${line}\n`);
		expect(out).toContain("GATE-JUDGE-OVERRIDE");
		expect(out).toContain("#451");
		expect(out).toContain(`"${OVERRIDE_REASON}"`);
		expect(out).not.toContain("NO-GATE-BASIS");
	});

	it("raises none on a closed issue, an empty line or one in a fence", async () => {
		expect(await report(line, "closed")).not.toContain("GATE-JUDGE-OVERRIDE");
		expect(await report("**Gate judge override:**\n")).not.toContain(
			"GATE-JUDGE-OVERRIDE",
		);
		expect(await report(`\`\`\`\n${line}\n\`\`\`\n`)).not.toContain(
			"GATE-JUDGE-OVERRIDE",
		);
	});

	const key = overrideFingerprint(OVERRIDE_REASON);
	const reviewed = `**Gate judge override reviewed:** ${key} — 2026-11-23 — #251`;

	it("keys a reason to a fixed 8-hex digest, blind to whitespace (#5673)", () => {
		expect(key).toBe("6664daf1");
		expect(
			overrideFingerprint(` ${OVERRIDE_REASON.replace(/ /g, "  \t")} `),
		).toBe(key);
	});

	it("names the reviewed line to add, keyed to the reason (#5673)", async () => {
		const out = await report(`${line}\n`);
		expect(out).toContain(`**Gate judge override reviewed:** ${key} — <date>`);
	});

	it("raises none once a reviewed line records the reason's key (#5673)", async () => {
		expect(await report(`${line}\n${reviewed}\n`)).not.toContain(
			"GATE-JUDGE-OVERRIDE",
		);
	});

	it("warns again once the reason is edited after its review (#5673)", async () => {
		const out = await report(
			`**Gate judge override:** ${OVERRIDE_REASON}, and more\n${reviewed}\n`,
		);
		expect(out).toContain("GATE-JUDGE-OVERRIDE");
		expect(out).toContain("does not match this reason");
	});

	it("still warns on a reviewed line in a fence or with no date and source (#5673)", async () => {
		expect(await report(`${line}\n\`\`\`\n${reviewed}\n\`\`\`\n`)).toContain(
			"GATE-JUDGE-OVERRIDE",
		);
		expect(
			await report(`${line}\n**Gate judge override reviewed:** ${key}\n`),
		).toContain("GATE-JUDGE-OVERRIDE");
	});
});

describe("a founder act override on the body (#8431)", () => {
	const reason = "the console asks for his passkey";
	const line = `**Founder act override:** ${reason}`;
	const report = async (body: string) =>
		(await run(["--warn"], stubGh([{ number: 451, body }]))).out;

	it("is listed until a reviewed line records its reason's key", async () => {
		const listed = await report(`${line}\n`);
		expect(listed).toContain("FOUNDER-ACT-OVERRIDE");
		expect(listed).toContain(`"${reason}"`);
		const reviewed = `**Founder act override reviewed:** ${overrideFingerprint(reason)}`;
		expect(listed).toContain(`${reviewed} — <date>`);
		expect(
			await report(`${line}\n${reviewed} — 2026-12-23 — #8431\n`),
		).not.toContain("FOUNDER-ACT-OVERRIDE");
	});
});

describe("a gate line with no basis (#577)", () => {
	const until = "**Gated until:** 2099-01-01 — waiting on the data";
	const on = "**Gated on:** 4 weeks of data — abandon if: the map is abandoned";
	const basis =
		"**Gate basis:** #12 measured the weekly export, so 4 weeks is the first sample";
	const faulted = async (body: string) => {
		const r = await run([], stubGh([{ number: 450, body }]));
		return { r, fault: r.out.includes("NO-GATE-BASIS") };
	};

	it("warns on a Gated until line with none, naming the line to add", async () => {
		const { r, fault } = await faulted(until);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain("#450");
		expect(r.out).toContain("**Gate basis:**");
		expect(r.out).toContain("beneath the Gated until line");
	});

	it("warns on a Gated on line with none", async () => {
		const { r, fault } = await faulted(on);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain("beneath the Gated on line");
	});

	it("warns on a basis whose own figures do not give its window (#5406)", async () => {
		const fisher = (n: number) =>
			`**Gated on:** ${n} boots with no leap — abandon if: the machine leaves WSL2\n**Gate basis:** baseline 3/30 boots (10.0%, #4081); target the baseline point; 95% one-sided, one-sided Fisher; pass = 0 leaps in n = ${n} boots`;
		const { r, fault } = await faulted(fisher(107));
		expect(fault).toBe(true);
		expect(r.out).toContain("it states n = 107");
		expect(r.out).toContain("gives n = 50");
		expect(r.out).toContain(
			"re-gate to the window the basis's own figures give, or correct the figures",
		);
		expect((await faulted(fisher(50))).fault).toBe(false);
	});

	it("raises one WARN for two faults worded alike, not one each", async () => {
		const line =
			"**Gate basis:** baseline 3/30 boots (10.0%, #4081); target the baseline point; 95% one-sided, one-sided Fisher; pass = 0 leaps in n = 107 boots";
		const { r } = await faulted(
			`**Gated on:** 107 boots with no leap — abandon if: the machine leaves WSL2\n${line}\n\n${line}`,
		);
		expect(r.status).toBe(0);
		expect(r.out.split("it states n = 107")).toHaveLength(2);
		expect(
			r.out.split(
				"re-gate to the window the basis's own figures give, or correct the figures",
			),
		).toHaveLength(2);
	});

	it("passes either gate carrying a basis", async () => {
		expect((await faulted(`${until}\n${basis}`)).fault).toBe(false);
		expect((await faulted(`${on}\n${basis}`)).fault).toBe(false);
	});

	it("warns on a window the basis does not name, naming the window (#4946)", async () => {
		const { r, fault } = await faulted(
			`${on}\n**Gate basis:** #12 ruled 2 weeks`,
		);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			'writes the window "4 weeks", which its `**Gate basis:**` does not name',
		);
		expect(r.out).not.toContain("with no warrant");
	});

	it("warns on a basis with no warrant, quoting it, its own number no warrant (#4946)", async () => {
		const { r, fault } = await faulted(
			`${on}\n**Gate basis:** #450 asks for 4 weeks`,
		);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
		expect(r.out).toContain(
			'`**Gate basis:**` with no warrant — "#450 asks for 4 weeks"',
		);
		expect(r.out).toContain(
			"one of the three warrants in docs/agents/issue-tracker.md §Gating an issue",
		);
		expect(r.out).not.toContain("does not name");
	});

	describe("whose basis only cites another issue (#5007)", () => {
		const CitedOn = { WFC_GATE_CITED: "" };
		const Count =
			"**Gate basis:** 4 weeks: baseline 27/449 attempts (6.0%, `jq`); pass = 0 refusals in 69 attempts a week";
		beforeEach(() => {
			fs.mkdirSync(path.join(dir, ".claude"), { recursive: true });
			fs.writeFileSync(
				path.join(dir, ".claude", "workflow-core.json"),
				JSON.stringify({ contract: 1, tracker: "o/r" }),
			);
		});
		const graphqlCalls = (log: string) =>
			fs
				.readFileSync(log, "utf8")
				.split("\n")
				.filter((l) => l.includes("issueOrPullRequest")).length;

		it("warns where the cited issue has no basis, naming it, reading every gate's citations in one call", async () => {
			const stub = stubGh(
				[
					{ number: 450, body: `${on}\n${basis}` },
					{ number: 451, body: `${on}\n**Gate basis:** #13 set the 4 weeks` },
				],
				{
					cited: { "o/r": { 12: { body: "No basis." }, 13: { body: Count } } },
				},
			);
			const r = await run([], stub, CitedOn);
			expect(r.status).toBe(0);
			expect(r.out).toContain(
				`\`**Gate basis:**\` with no warrant — "${basis.replace("**Gate basis:** ", "")}" (it cites #12, which has no \`**Gate basis:**\` line)`,
			);
			expect(r.out).not.toMatch(
				/#451[^\n]*NO-GATE-BASIS|NO-GATE-BASIS[^\n]*#451/,
			);
			expect(graphqlCalls(stub.callLog)).toBe(1);
		});

		it("says which cited issues went unread, judging their bases on form", async () => {
			const r = await run(
				[],
				stubGh([{ number: 450, body: `${on}\n${basis}` }]),
				CitedOn,
			);
			expect(r.out).toContain("Unread: the issues open gates' bases cite (");
			expect(r.out).toContain(
				"): o/r#12, so a basis whose only warrant is one of them was judged on its form alone.",
			);
			expect(r.out).not.toContain("NO-GATE-BASIS");
		});
	});

	it("raises no basis fault on a closed issue", async () => {
		const r = await run(
			[],
			stubGh([{ number: 450, state: "closed", body: on }]),
		);
		expect(r.out).not.toContain("NO-GATE-BASIS");
	});

	it("warns on an empty basis", async () => {
		const { r, fault } = await faulted(`${until}\n**Gate basis:**   `);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
	});

	it("warns where the only basis is quoted in a fenced block", async () => {
		const { r, fault } = await faulted(`${on}\n\n\`\`\`\n${basis}\n\`\`\``);
		expect(fault).toBe(true);
		expect(r.status).toBe(0);
	});

	it("raises no basis fault on a date gate quoted in a fenced block (#612)", async () => {
		expect((await faulted(`\`\`\`\n${until}\n\`\`\``)).fault).toBe(false);
	});

	it("raises no basis fault on a malformed gate line", async () => {
		expect((await faulted("**Gated until:** someday")).fault).toBe(false);
		expect((await faulted("**Gated on:** 4 weeks of data")).fault).toBe(false);
	});

	it("raises no basis fault on a body carrying both gate markers", async () => {
		expect((await faulted(`${until}\n${on}`)).fault).toBe(false);
	});

	it("says nothing where there is no gate", async () => {
		expect((await faulted("Plain body.")).fault).toBe(false);
	});
});
