// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox, issueClaims } from "./lib/arbiter-testkit.ts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-priced-options.js");
const ME = "sess-declined";
const REFUSED = "carries a `**Declined:**` block";

const sb = freshSandbox();

const writeRows = (rows: Record<string, unknown>[]) => {
	const file = path.join(sb.repo, ".claude", "declines", "register.jsonl");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
};

const buildRow = (id: string, paths: string[], extra = {}) => ({
	id,
	ticket: Number(id.slice(1).split("-")[0]),
	paths,
	route: "code-review",
	finding: `finding ${id}`,
	disposition: "declined",
	reason: "costs more than it saves",
	acceptedBy: "",
	...extra,
});

const stop = (message: string) =>
	readStopGuardReason(GUARD, {
		dir: sb.repo,
		sid: ME,
		config: sb.home,
		message,
	});

const question = (title: string, declined = "") =>
	`❓ **Q1** ${title}\n\n` +
	"(A) The rebuilt page goes live as rendered.\nConfidence: 80% (70% - 90%). The critic passed it.\n" +
	"(B) The rebuilt page stays off the app until it is reworked.\nConfidence: 20% (10% - 30%). Slower.\n" +
	`Relation: rivals\n${declined ? `\n${declined}\n` : ""}\n➡️ (A)`;

const APPROVAL = "Should the Suspects page go live as it looks in the render?";

describe("an approval-worded question", () => {
	it("is refused with no Declined block, naming the shape", () => {
		const reason = stop(question(APPROVAL));
		expect(reason).toContain(REFUSED);
		expect(reason).toContain("Q1: asks for an approval");
		expect(reason).toContain("- <finding>: <reason>");
	});

	it.each([
		"May I publish the page as rendered above?",
		"Do you approve the shell?",
		"Will you sign off the brand sheet?",
		"Does the new shell look right at 1536 px?",
	])("is recognised: %s", (title) => {
		const plain = (t: string) =>
			`❓ **Q1** ${t}\n\n(A) Yes.\nConfidence: 80% (70% - 90%). Fine.\n(B) No.\nConfidence: 20% (10% - 30%). Slower.\nRelation: rivals\n\n➡️ (A)`;
		expect(stop(plain(title))).toContain(REFUSED);
	});

	it("passes with `**Declined:** none`", () => {
		expect(
			stop(question(APPROVAL, "**Declined:** `site/suspects.html` — none")),
		).toBe("");
	});

	it("is refused where its Declined line names no artefact path", () => {
		expect(stop(question(APPROVAL, "**Declined:** none"))).toContain(
			"names no artefact path",
		);
	});

	it("passes a list set off from its Declined line by a blank line", () => {
		const block =
			"**Declined:** `site/suspects.html`\n\n- Overview widths: within the minimum";
		expect(stop(question(APPROVAL, block))).toBe("");
	});

	it("is refused where a listed finding's only reason is a link", () => {
		const block =
			"**Declined:** `site/suspects.html`\n- Overview widths https://github.com/x/y/issues/1";
		expect(stop(question(APPROVAL, block))).toContain("give no reason");
	});

	it("passes with a list of findings, each with its reason", () => {
		const block =
			"**Declined:** `site/suspects.html`\n" +
			"- Overview widths: the columns already meet the ruled minimum\n" +
			"- Axis compression — the log scale was ruled out on #12";
		expect(stop(question(APPROVAL, block))).toBe("");
	});

	it("is refused where a listed finding gives no reason", () => {
		const reason = stop(
			question(
				APPROVAL,
				"**Declined:** `site/suspects.html`\n- Overview widths",
			),
		);
		expect(reason).toContain("give no reason");
	});
});

describe("a question that asks for no approval", () => {
	it("passes with no Declined block", () => {
		const message =
			"❓ **Q1** Which typeface for log codes?\n\n" +
			"(A) Keep Source Sans 3 at 600.\nConfidence: 70% (60% - 80%). One face.\n" +
			"(B) Use a monospace face.\nConfidence: 30% (20% - 40%). Reads as code.\n" +
			"Relation: rivals\n\n➡️ (A)";
		expect(stop(message)).toBe("");
	});

	it.each([
		"Must an approval with no declined findings say so?",
		"Whether a bulk yes may clear an approval that carries declined findings",
		"Which plugin tag ships next?",
	])("passes a round about approvals: %s", (title) => {
		const message =
			`❓ **Q1** ${title}\n\n` +
			"(A) A question that asks the founder to approve a render lists its declines.\nConfidence: 70% (60% - 80%). Seen twice.\n" +
			"(B) Release the next design-vault plugin tag.\nConfidence: 30% (20% - 40%). Faster.\n" +
			"Relation: rivals\n\n➡️ (A)";
		expect(stop(message)).toBe("");
	});
});

describe("the decline register cross-check", () => {
	it("refuses a block that leaves out an open row on its paths", () => {
		writeRows([buildRow("D900-1", ["site/suspects.html"])]);
		const reason = stop(
			question(
				APPROVAL,
				"**Declined:** `site/suspects.html`\n- Overview widths: within the minimum",
			),
		);
		expect(reason).toContain("leaves out");
		expect(reason).toContain("D900-1");
		expect(reason).toContain("--fixed D<ticket>-<n>=<sha>");
	});

	it("refuses `none` where an open row matches a folder named", () => {
		writeRows([buildRow("D900-1", ["site/suspects.html"])]);
		const reason = stop(question(APPROVAL, "**Declined:** `site` — none"));
		expect(reason).toContain("says `none`, yet");
		expect(reason).toContain("D900-1");
	});

	it("passes a block citing every matching row", () => {
		writeRows([
			buildRow("D900-1", ["site/suspects.html"]),
			buildRow("D900-2", ["rounds/other.png"]),
		]);
		const block =
			"**Declined:** `site/suspects.html`\n- D900-1 Overview widths: within the minimum";
		expect(stop(question(APPROVAL, block))).toBe("");
	});

	it("counts an id only where the Declined block cites it", () => {
		writeRows([buildRow("D900-1", ["site/suspects.html"])]);
		const reason = stop(
			question(
				APPROVAL,
				"D900-1 was fixed upstream.\n\n**Declined:** `site/suspects.html` — none",
			),
		);
		expect(reason).toContain("says `none`, yet");
	});

	it.each([
		["accepted", { acceptedBy: "R900-3" }],
		["fixed", { fixedBy: "abc1234" }],
	])(
		"does not demand a row since %s, on its path or its claimed ticket",
		(_name, closed) => {
			writeRows([buildRow("D900-1", ["site/suspects.html"], closed)]);
			issueClaims.claimIssue(900, { sessionId: ME });
			expect(
				stop(question(APPROVAL, "**Declined:** `site/suspects.html` — none")),
			).toBe("");
		},
	);

	it("refuses a round where an open row on the claimed ticket is in no question", () => {
		writeRows([buildRow("D901-1", ["elsewhere/page.html"])]);
		issueClaims.claimIssue(901, { sessionId: ME });
		const reason = stop(
			question(APPROVAL, "**Declined:** `site/suspects.html` — none"),
		);
		expect(reason).toContain("ticket this session holds");
		expect(reason).toContain("D901-1");
	});
});
