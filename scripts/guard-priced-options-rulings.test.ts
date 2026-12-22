// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WORDS_RULE } from "./lib/rulings.mts";
import {
	addDebt,
	filingDebt,
	payDebt,
	reversalDebt,
} from "./lib/rulings-owed.mts";
import { readStopGuardReason } from "./lib/stop-guard-testkit.ts";

const GUARD = path.join(__dirname, "guard-priced-options.js");

let dir: string;
let sid: string;

beforeEach(() => {
	dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ruling-owed-")));
	sid = `ruling-owed-${Math.random().toString(36).slice(2)}`;
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

const stop = (message: string) =>
	readStopGuardReason(GUARD, { dir, sid, message, job: false });

const OWED = "the rulings register is owed an entry before this turn ends";

describe("the owed-entry limb (#7737)", () => {
	it("refuses a turn end while an answered round is owed an entry", () => {
		addDebt(
			sid,
			{ cause: "round", source: "round abc: Q1, Q2", questions: ["1", "2"] },
			dir,
		);
		const reason = stop("Done: recorded nothing yet.");
		expect(reason).toContain(OWED);
		expect(reason).toContain(
			"an answered round (round abc: Q1, Q2), questions still unrecorded: Q1, Q2",
		);
		expect(reason).toContain("--none");
		expect(reason).toContain(WORDS_RULE);
		expect(reason).toContain("--accepts D<ticket>-<n>[,…]|none");
	});

	it("still refuses with one question paid, naming only the other", () => {
		addDebt(
			sid,
			{ cause: "round", source: "round abc: Q1, Q2", questions: ["1", "2"] },
			dir,
		);
		payDebt(sid, { question: "1" }, dir);
		const reason = stop("Done.");
		expect(reason).toContain("questions still unrecorded: Q2");
		expect(reason).not.toContain("unrecorded: Q1");
	});

	it("passes once every question is paid", () => {
		addDebt(
			sid,
			{ cause: "round", source: "round abc: Q1", questions: ["1"] },
			dir,
		);
		payDebt(sid, { question: "1" }, dir);
		expect(stop("Done.")).toBe("");
	});

	it("refuses on a prose reversal owed, and passes once paid", () => {
		addDebt(sid, reversalDebt("I've changed my mind about the videos"), dir);
		expect(stop("Done.")).toContain("a reversal in the founder's prose");
		payDebt(sid, { cause: "reversal" }, dir);
		expect(stop("Done.")).toBe("");
	});

	it("refuses on a ticket filed from the founder's words, and passes once paid (#8140)", () => {
		addDebt(sid, filingDebt("acme/widgets", 8140), dir);
		const reason = stop("Done.");
		expect(reason).toContain(
			"a ticket filed from the founder's words (filed acme/widgets#8140)",
		);
		expect(reason).toContain('--source "<repo>#<n>"');
		payDebt(sid, { cause: "filing", repo: "acme/widgets", issue: 8140 }, dir);
		expect(stop("Done.")).toBe("");
	});

	it("owes nothing to another session", () => {
		addDebt(
			"someone-else",
			{ cause: "round", source: "round x: Q1", questions: ["1"] },
			dir,
		);
		expect(stop("Done.")).toBe("");
	});
});
