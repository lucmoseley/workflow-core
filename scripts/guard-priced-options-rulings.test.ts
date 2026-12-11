// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDebt, payDebt, reversalDebt } from "./lib/rulings-owed.mts";
import { buildEntry, writeRegister } from "./lib/rulings-testkit.ts";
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
const UNCONFIRMED =
	"The rulings register holds entries the founder has not confirmed";

const round = (extra = "") =>
	"❓ **Q1** — Which cache key?\n\nRelation: rivals\n\n" +
	"(A) Key on repo and issue.\nConfidence: 70% (60% - 80%). It survives a rename.\n\n" +
	`(B) Key on issue alone.${extra}\nConfidence: 30% (20% - 40%). It is shorter.\n\n➡ (A).`;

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

	it("owes nothing to another session", () => {
		addDebt(
			"someone-else",
			{ cause: "round", source: "round x: Q1", questions: ["1"] },
			dir,
		);
		expect(stop("Done.")).toBe("");
	});
});

describe("the confirmation limb (#7737)", () => {
	it("refuses a round that leaves an unconfirmed entry unasked, naming it", () => {
		writeRegister(
			dir,
			[buildEntry("R1", { confirmed: false, statement: "Videos talk." })],
			{},
		);
		const reason = stop(round());
		expect(reason).toContain(UNCONFIRMED);
		expect(reason).toContain('R1 (binding) — "Videos talk."');
	});

	it("names the entry a pending reversal would retire", () => {
		writeRegister(
			dir,
			[
				buildEntry("R1", { statement: "Videos talk." }),
				buildEntry("R2", {
					confirmed: false,
					status: "pending",
					wordsKind: "founder-prose",
					replaces: { id: "R1", as: "reversed" },
				}),
			],
			{},
		);
		expect(stop(round())).toContain("[pending: would make R1 reversed]");
	});

	it("passes a round carrying an option that names it", () => {
		writeRegister(dir, [buildEntry("R1", { confirmed: false })], {});
		const asked = round().replace(
			"\n\n➡ (A).",
			"\n\n(C) Confirm R1 as written, binding.\nConfidence: 90% (80% - 95%). It is his option text.\n\n➡ (A).",
		);
		expect(stop(asked)).not.toContain(UNCONFIRMED);
	});

	it("ignores a confirmed register and a message with no round", () => {
		writeRegister(dir, [buildEntry("R1")], {});
		expect(stop(round())).not.toContain(UNCONFIRMED);
		writeRegister(dir, [buildEntry("R1", { confirmed: false })], {});
		expect(stop("Done: no question here.")).toBe("");
	});
});
