// @vitest-environment node
// #7986

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
	closing,
	FINDINGS_HEAD,
	reviewRecordSandbox,
	TIER_LINE,
} from "./lib/resolve-ticket-review-testkit.ts";
import { DECISION } from "./lib/resolve-ticket-testkit.ts";

const { state, put, setUp, run, readCalls, posted, onTicket, refused, passes } =
	reviewRecordSandbox();

describe("a review record in the close comment (#3846)", () => {
	it("refuses a note after the landed sha, naming the remedy, under a tier on an earlier comment or its own", () => {
		setUp();
		onTicket(TIER_LINE);
		refused(
			`${FINDINGS_HEAD} (queued on landing), paths a.ts`,
			"record not in the form",
		);
		onTicket();
		refused(
			`${TIER_LINE}\n${FINDINGS_HEAD.replace("ccccccc3", "pending (ccccccc3 on landing)")}`,
			"need not have reached main yet",
		);
	});

	it("refuses disposition lines cut off from their record", () => {
		setUp();
		onTicket(TIER_LINE);
		refused(
			`${FINDINGS_HEAD}, paths a.ts\nThe findings were:\n- FIXED: a leak (Focus)`,
			"1 - FIXED, - TICKETED or - LOGGED line past a line that ends its list",
		);
	});

	it("passes a plain pushed sha with its list straight under it, prose after", () => {
		setUp();
		onTicket(TIER_LINE);
		passes(
			`${FINDINGS_HEAD}, paths a.ts\n- FIXED: a leak (Focus)\nFocus 1, Standards 0.`,
		);
	});

	it("passes a LOGGED line naming its fingerprint, inside the list (#8129)", () => {
		setUp();
		onTicket(TIER_LINE);
		passes(
			`${FINDINGS_HEAD}, paths a.ts\n- LOGGED (fingerprint \`scripts/lib/a.js read-cwd defect\`): a corner it exposed (Spec)`,
		);
	});

	it("passes prose under a record whose defects sit under the next, as #3737's does", () => {
		setUp();
		onTicket(TIER_LINE);
		passes(
			`${FINDINGS_HEAD}, paths a.ts\nIts defects are under the next.\n${FINDINGS_HEAD.replace("ccccccc3", "ddddddd4")}, paths b.ts\n- FIXED: a leak (Focus)`,
		);
	});

	it("passes an ordinary review report with no counted tier above it, a backticked mention, and a declined line past the prose", () => {
		setUp();
		onTicket("**Review tier:** standard");
		passes("**Review findings:** 2 fixed, 1 declined.");
		setUp();
		onTicket(TIER_LINE);
		passes(
			`\`**Review findings:** base <sha>\` names the form.\n${FINDINGS_HEAD}\nProse.\n- DECLINED: not one (Spec)`,
		);
	});

	it("reads a dash with no space as a disposition line, so one past prose is refused", () => {
		setUp();
		onTicket(TIER_LINE);
		refused(
			`${FINDINGS_HEAD}, paths a.ts\n-FIXED: a leak (Focus)\nProse.\n-TICKETED #9: a lock (Spec)`,
			"1 - FIXED, - TICKETED or - LOGGED line past a line that ends its list",
		);
	});

	it("fails open with a note where the ticket's comments cannot be read, the second-post check then stopping the close", () => {
		setUp();
		put("comments-fail", "");
		const r = run(DECISION, closing(`${FINDINGS_HEAD} (queued)`));
		expect(r.stdout).toContain("review record check skipped");
		expect(r.status).toBe(1);
		fs.rmSync(state("comments-fail"));
		expect(posted()).toBe(0);
	});

	it("adds no comments read for a close that names no record, beside the second-post check's and the named gates'", () => {
		setUp();
		expect(run(DECISION).status).toBe(0);
		expect(readCalls().filter((c) => c.includes("/comments"))).toHaveLength(2);
	});
});
