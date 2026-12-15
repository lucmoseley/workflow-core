// @vitest-environment node
import { describe, expect, it } from "vitest";
import { waivedCheckRefusal } from "./waived-followups.mts";

const criteria = (...items: string[]) =>
	`## What to build\n\n- [ ] not a criterion, to #90\n\n## Acceptance criteria\n\n${items.join("\n")}\n`;

const reader =
	(
		issues: Record<number, { state?: string; body?: string }>,
		reads: number[] = [],
	) =>
	(n: number) => {
		reads.push(n);
		const i = issues[n];
		if (!i) throw new Error("HTTP 404: Not Found\nmore");
		return { state: i.state ?? "OPEN", body: i.body ?? "" };
	};

describe("which issues a waiver hands its check to (#8028)", () => {
	it("reads the issue a note hands the check to, and reports one it cites as a reason", () => {
		const reads: number[] = [];
		const { refusal, cited } = waivedCheckRefusal(
			7,
			criteria(
				"- [ ] The calibration run. **waived:** moved to #365. 0 rows, per #300.",
				"- [ ] The publish. **waived:** recorded on #20; waits on #22",
				"- [ ] The rest. **waived:** moved to follow-up #23, tracked in #24",
				"- [x] Done, then moved to #99.",
			),
			reader({}, reads),
		);
		expect(reads).toEqual([365, 22, 23, 24]);
		expect(refusal).toBe("");
		expect(cited).toEqual([
			"#300 is cited in a waiver note but not read as where the check went",
			"#20 is cited in a waiver note but not read as where the check went",
		]);
	});

	it("skips the closing issue itself and a founder round, and reports another tracker's issue", () => {
		const reads: number[] = [];
		const { unchecked, cited } = waivedCheckRefusal(
			7,
			criteria(
				"- [ ] A. **waived:** posted to #7 instead; ruled to #40 Q2",
				"- [ ] B. **waived:** goes to workflow-core#6001",
			),
			reader({}, reads),
		);
		expect(reads).toEqual([]);
		expect(cited).toEqual([]);
		expect(unchecked).toEqual([
			"waiver handed to workflow-core#6001 in another tracker — not read",
		]);
	});

	it("reads nothing in a body with no criteria section", () => {
		const reads: number[] = [];
		waivedCheckRefusal(7, "- [ ] x **waived:** moved to #3", reader({}, reads));
		expect(reads).toEqual([]);
	});
});

describe("the refusal (#8028)", () => {
	const body = criteria(
		"- [ ] The calibration run. **waived:** moved to #365.",
		"- [ ] The end-to-end round. **waived:** moved to #365.",
		"- [ ] The publish. **waived:** goes to #366",
	);

	it("names each open follow-up lacking the line, with the criterion it holds", () => {
		const { refusal, unchecked } = waivedCheckRefusal(
			268,
			body,
			reader({
				365: {},
				366: { body: "**Waived check:** the publish — from #268" },
			}),
		);
		expect(refusal).toContain(
			"#268 waives acceptance criteria to open follow-ups that carry no `**Waived check:**` line naming #268:\n  - #365 ← The calibration run.\n  - #365 ← The end-to-end round.\nOn each follow-up",
		);
		expect(refusal).not.toContain("#366 ←");
		expect(refusal).toContain(
			'--text "**Waived check:** <the check> — from #268"',
		);
		expect(unchecked).toEqual([]);
	});

	it("passes a follow-up whose line names the closing issue, and refuses one naming another", () => {
		const named = "Why.\n\n**Waived check:** both runs — from #268\n";
		expect(
			waivedCheckRefusal(
				268,
				body,
				reader({ 365: { body: named }, 366: { body: named } }),
			).refusal,
		).toBe("");
		expect(
			waivedCheckRefusal(
				268,
				body,
				reader({
					365: { body: "**Waived check:** both runs — from #2680" },
					366: { body: named },
				}),
			).refusal,
		).toContain("  - #365 ← The calibration run.");
	});

	it("does not count a line inside a code fence", () => {
		const fenced = "```\n**Waived check:** both runs — from #268\n```\n";
		expect(
			waivedCheckRefusal(
				268,
				body,
				reader({ 365: { body: fenced }, 366: { body: fenced } }),
			).refusal,
		).toContain("#365 ←");
	});

	it("passes a closed follow-up, and reports one it could not read without refusing", () => {
		const { refusal, unchecked } = waivedCheckRefusal(
			268,
			body,
			reader({ 365: { state: "CLOSED" } }),
		);
		expect(refusal).toBe("");
		expect(unchecked).toEqual(["could not read #366 (HTTP 404: Not Found)"]);
	});

	it("reads each follow-up once", () => {
		const reads: number[] = [];
		waivedCheckRefusal(268, body, reader({}, reads));
		expect(reads).toEqual([365, 366]);
	});
});
