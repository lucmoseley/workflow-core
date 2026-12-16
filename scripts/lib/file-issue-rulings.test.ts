// @vitest-environment node

import { describe, expect, it } from "vitest";
import { NEW } from "./file-issue-gh-fake.ts";
import { fileIssueKit, filing, ME } from "./file-issue-testkit.ts";
import { dropTicketFiler } from "./fix-ticket.js";
import type { Drop } from "./queue-lander.js";
import {
	buildDelegated,
	buildEntry,
	buildRegister,
} from "./rulings-testkit.ts";

const kit = fileIssueKit();
const { setUp, readCreates } = kit;

const KEYS = { "form-video": ["silent clip", "narrated"], dose: ["squeezes"] };

const REGISTER = buildRegister(
	[
		buildEntry("R1", {
			keys: ["form-video"],
			statement: "Every move's form video explains form aloud.",
		}),
		buildEntry("R2", { status: "superseded", supersededBy: "R3" }),
		buildEntry("R3", {
			class: "evidence",
			keys: ["dose"],
			governs: ["plan/ramp.md"],
		}),
		buildDelegated("R4", { governs: ["guides/page.html"] }),
	],
	KEYS,
);

const fileWith = (
	body: string,
	labels = ["takes:implement"],
	extra: string[] = [],
	reg = REGISTER,
) => {
	setUp();
	return kit.core([...filing(labels), ...extra], {
		stdin: body,
		ports: { readRulings: () => reg },
	});
};

describe("the keyed rulings read at filing (#8175)", () => {
	it("prints the in-force entries its Keys: and Paths: lines name, and files", () => {
		const r = fileWith("Keys: form-video\nPaths: plan/ramp.md\n");
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			"Rulings in force on this body's keys and paths",
		);
		expect(r.stderr).toContain(
			'R1 (binding; keys: form-video) — "Every move\'s form video explains form aloud."',
		);
		expect(r.stderr).toContain(
			"R3 (evidence; keys: dose; governs: plan/ramp.md)",
		);
		expect(r.stderr).not.toContain("R2 (");
		expect(readCreates()).toHaveLength(1);
	});

	it.each([
		["no Rulings: line", "Keys: dose\n"],
		[
			"a line leaving out an entry on a declared key",
			"Keys: form-video, dose\nRulings: R3\n",
		],
		["a superseded id", "Rulings: R2\n"],
	])("files a body with %s", (_name, body) => {
		const r = fileWith(body);
		expect(r.status).toBe(0);
		expect(readCreates()).toHaveLength(1);
	});

	it("prints the key advisory for a body naming a key's terms it does not declare", () => {
		const r = fileWith("Pick a silent clip.\n");
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			'file-issue: the body says "silent clip" but declares no key form-video',
		);
		expect(readCreates()).toHaveLength(1);
	});

	it("refuses a Keys: value the key list does not hold, filing nothing", () => {
		const r = fileWith("Keys: form-vidoe\n");
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"key form-vidoe on the Keys: line is not in .claude/rulings/keys.json",
		);
		expect(r.stderr).toContain("Nothing filed.");
		expect(readCreates()).toEqual([]);
	});

	it("files a map on its declared keys and paths", () => {
		setUp();
		const r = kit.core(
			filing(
				["takes:wayfinder", "wayfinder:map"],
				["--standalone", "a new effort"],
			),
			{
				stdin: "## Destination\n\nShip it.\n",
				ports: { readRulings: () => REGISTER },
			},
		);
		expect(r.status).toBe(0);
		expect(readCreates()).toHaveLength(1);
	});

	it("files anything against an inert register", () => {
		const inert = buildRegister(
			[buildEntry("R1", { status: "superseded", supersededBy: "R1" })],
			KEYS,
		);
		const r = fileWith("No line at all.\n", undefined, [], inert);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("Rulings");
		expect(readCreates()).toHaveLength(1);
	});

	it("writes no Rulings: line into the lander's fix ticket", () => {
		const drop: Drop = {
			name: "wt-1",
			sha: "a".repeat(40),
			ref: "dropped/wt-1",
			onto: "f".repeat(40),
			cause: { kind: "conflict", name: "wt-1", files: ["x.js"] },
			ticket: null,
			at: 0,
			state: "open",
			decidedAt: 0,
		};
		setUp();
		const tracker = dropTicketFiler({
			subjectsOf: () => ["Tidy the widget"],
			openUnits: () => [],
			openTitled: () => [],
			fileIssue: (args: string[], input: string) =>
				kit.core(args, {
					stdin: input,
					ports: { readRulings: () => REGISTER },
				}),
		} as unknown as Parameters<typeof dropTicketFiler>[0]);
		const filed = tracker.fileDropTicket(drop, [
			{ ref: drop.ref, sha: drop.sha },
		]);
		expect(filed.number).toBeGreaterThan(0);
		expect(kit.readBodySeen()).not.toContain("Rulings:");
	});
});

describe("an accepted-option ruling cited as Luc's limit or as settled (#8019)", () => {
	const Advice = buildRegister(
		[
			buildEntry("R40-2", {
				wordsKind: "accepted-option",
				statement: "Sessions run about 50 minutes.",
			}),
		],
		{},
	);

	it("refuses the filing, naming the entry, and files nothing", () => {
		const r = fileWith(
			"Inside Luc's limits (R40-2), so recorded only.\n\nRulings: R40-2\n",
			undefined,
			[],
			Advice,
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("  - R40-2 — Sessions run about 50 minutes.");
		expect(r.stderr).toContain("Nothing filed");
		expect(readCreates()).toEqual([]);
	});

	it("files the same entry on its Rulings: line alone", () => {
		const r = fileWith(
			"Sessions run long.\n\nRulings: R40-2\n",
			undefined,
			[],
			Advice,
		);
		expect(r.status).toBe(0);
	});
});

describe("a ticket filed from the founder's words owes a record (#8140)", () => {
	const fileFrom = (origin: string, sessionId: string | null = ME) => {
		const owed: [string, string, number][] = [];
		setUp();
		const r = kit.core(
			[...filing(["takes:implement"]), "--origin", origin, "--no-fault"],
			{
				stdin: "> Every clip is narrated.\n\nKeys: form-video\nRulings: R1\n",
				sessionId,
				ports: {
					readRulings: () => REGISTER,
					oweFiling: (sid, repo, n) => {
						owed.push([sid, repo, n]);
					},
				},
			},
		);
		return { r, owed };
	};

	it("owes it to the filing session, saying how to pay it", () => {
		const { r, owed } = fileFrom("founder");
		expect(r.status).toBe(0);
		expect(owed).toEqual([[ME, "acme/widgets", NEW]]);
		expect(r.stdout).toContain(
			`#${NEW} is filed from the founder's words, so the rulings register is owed a record before this turn ends`,
		);
		expect(r.stdout).toContain('--none "<why>"');
	});

	it.each([
		["another origin", "triage", ME],
		["no session", "founder", null],
	])("owes nothing on %s", (_name, origin, sessionId) => {
		const { r, owed } = fileFrom(origin, sessionId);
		expect(r.status).toBe(0);
		expect(owed).toEqual([]);
		expect(r.stdout).not.toContain("filed from the founder's words");
	});
});
