// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parkKind, shareChecklist } from "./needs-input-shape.js";

const ROUND =
	"❓ **Q1** Which parser?\n\nRelation: rivals.\n\n(A) Line.\nConfidence: 70% (60% - 80%). Readers.\n\n(B) Block.\nConfidence: 30% (20% - 40%). One.\n\n➡ (A).";
const PARKED = `${ROUND}\n\nwaits on you:\n- #31 (answer Q1, round posted on the issue)\n\nneeds input: which parser — waits on you: #31`;
const BARE = "Done.\n\nneeds input: which parser";
const HANDOVER =
	"Run this:\n\n! gh auth login\n\nSend back what it prints.\n\nneeds input: the login";
const HEAD = "EVERY PIECE THIS `needs input:` ENDING OWES";
const CLAIM_PREFIX = ".needs-input-checklist-";

let dir: string;
let n = 0;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "needs-input-shape-"));
	vi.stubEnv("WFC_REPO_ROOT", dir);
	vi.stubEnv("CLAUDE_PROJECT_DIR", dir);
});
afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(dir, { recursive: true, force: true });
});

const checklist = (
	message: string,
	judged?: Record<string, "met" | "missing">,
) =>
	shareChecklist({
		sessionId: `s${String(++n)}`,
		message,
		payload: message.slice(message.lastIndexOf("needs input:") + 12),
		judged,
	});

const states = (text: string) =>
	Object.fromEntries(
		[
			...text.matchAll(
				/^\d+\. \*\*([a-z-]+)\*\* — (met|MISSING|not yet judged)/gm,
			),
		].map((m) => [m[1], m[2]]),
	);

describe("parkKind", () => {
	it("reads a round, a hand-over and prose apart", () => {
		expect(parkKind(PARKED, "which parser")).toBe("round");
		expect(parkKind(HANDOVER, "the login")).toBe("handover");
		expect(parkKind(BARE, "which parser")).toBe("prose");
	});

	it("voids the hand-over on a letter", () => {
		expect(parkKind(`(A) or (B)?\n\n${HANDOVER}`, "the login")).toBe("prose");
	});
});

describe("the checklist", () => {
	it("shows a bare prose ending every piece missing or not yet judged, none met, in writing order", () => {
		const text = checklist(BARE);
		expect(text).toContain(HEAD);
		expect(Object.entries(states(text))).toEqual([
			["research", "not yet judged"],
			["round", "MISSING"],
			["posted", "not yet judged"],
			["claimed", "not yet judged"],
			["hand-off", "not yet judged"],
			["block", "MISSING"],
			["status", "MISSING"],
			["practice", "not yet judged"],
		]);
		expect(text).toContain(
			"**research** — not yet judged (once the round is written)",
		);
	});

	it("names what each unjudged piece waits on, the guard that judges it where nothing gates it", () => {
		const text = checklist(PARKED, { block: "met" });
		expect(text).toMatch(
			/\*\*posted\*\* — not yet judged \(guard-inventory\.js/,
		);
		expect(text).toContain(
			"**claimed** — not yet judged (once the round is posted on that issue)",
		);
		expect(text).toMatch(
			/\*\*practice\*\* — not yet judged \(the practice Stop hook outside this repo/,
		);
	});

	it("lets the message's own gap beat a guard's met", () => {
		expect(states(checklist(BARE, { block: "met" })).block).toBe("MISSING");
	});

	it("owes a hand-over no round and no research", () => {
		const shown = states(checklist(HANDOVER));
		expect(Object.keys(shown)).toEqual([
			"act",
			"hand-off",
			"block",
			"status",
			"practice",
		]);
		expect(shown.act).toBe("met");
	});
});

describe("once a turn", () => {
	const turn = { sessionId: "s0", message: BARE, payload: " which parser" };

	it("prints the checklist to the first guard and a pointer to the second", () => {
		expect(shareChecklist(turn)).toContain(HEAD);
		const second = shareChecklist(turn);
		expect(second).toContain("in the other Stop refusal this turn");
		expect(second).not.toContain(HEAD);
	});

	it("prints it afresh for another message, and for the same one re-sent after the claim lapses", () => {
		shareChecklist(turn);
		expect(shareChecklist({ ...turn, message: `${BARE} again` })).toContain(
			HEAD,
		);
		const markers = path.join(dir, ".claude", "tmp", "markers");
		const claims = fs
			.readdirSync(markers)
			.filter((f) => f.startsWith(`${CLAIM_PREFIX}s0-`));
		expect(claims).toHaveLength(2);
		expect(shareChecklist(turn)).not.toContain(HEAD);
		const old = new Date(Date.now() - 60_000);
		for (const claim of claims)
			fs.utimesSync(path.join(markers, claim), old, old);
		expect(shareChecklist(turn)).toContain(HEAD);
		expect(shareChecklist(turn)).not.toContain(HEAD);
	});
});
