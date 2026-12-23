// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { freshSandbox, issueClaims } from "./lib/arbiter-testkit.ts";
import { installJudgeFake } from "./lib/gate-judge-fake.ts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-priced-options.js");
const ME = "sess-declined";
const REFUSED = "carries a `**Declined:**` block";

const sb = freshSandbox();
const judgeFake = installJudgeFake();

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

const stop = (message: string, env: NodeJS.ProcessEnv = {}) =>
	readStopGuardReason(GUARD, {
		dir: sb.repo,
		sid: ME,
		config: sb.home,
		message,
		env,
	});

const stopRead = (message: string, approval: string[]) =>
	stop(
		message,
		judgeFake.env(sb.repo, {
			reading: {
				secret: { yes: false, quote: "" },
				approval: approval.map((n) => ({ question: n, quote: APPROVAL })),
				whoActs: [],
				stepsElsewhere: { yes: false, quote: "" },
			},
		}).env,
	);

const question = (title: string, declined = "") =>
	`❓ **Q1** ${title}\n\n` +
	"(A) The rebuilt page goes live as rendered.\nConfidence: 80% (70% - 90%). The critic passed it.\n" +
	"(B) The rebuilt page stays off the app until it is reworked.\nConfidence: 20% (10% - 30%). Slower.\n" +
	`Relation: rivals\n${declined ? `\n${declined}\n` : ""}\n➡️ (A)`;

const APPROVAL = "Should the Suspects page go live as it looks in the render?";

describe("a question the model reads as asking for approval", () => {
	it("is refused with no Declined block, naming the shape", () => {
		const reason = stopRead(question(APPROVAL), ["1"]);
		expect(reason).toContain(REFUSED);
		expect(reason).toContain("Q1: asks for an approval");
		expect(reason).toContain("- <finding>: <reason>");
	});

	it("passes with a Declined block of its own", () => {
		expect(
			stopRead(
				question(APPROVAL, "**Declined:** `site/suspects.html` — none"),
				["1"],
			),
		).toBe("");
	});

	it("is not refused where the model reads no approval in it", () => {
		expect(stopRead(question(APPROVAL), [])).toBe("");
	});
});

describe("a question carrying a Declined block", () => {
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
