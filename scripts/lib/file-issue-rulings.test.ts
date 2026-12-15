// @vitest-environment node

import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { NEW } from "./file-issue-gh-fake.ts";
import { fileIssueKit, filing, ME } from "./file-issue-testkit.ts";
import { dropTicketFiler } from "./fix-ticket.js";
import type { Drop } from "./queue-lander.js";
import { digestOf, OVERSIZE_TOKENS, renderInForce } from "./rulings.mts";
import {
	buildDelegated,
	buildEntry,
	buildRegister,
} from "./rulings-testkit.ts";

const kit = fileIssueKit();
const { setUp, readCreates, readGhCalls } = kit;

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

describe("the filing refusal on the rulings register (#7736)", () => {
	it.each([
		["no Rulings: line", "Keys: dose\n", "carries no `Rulings:` line"],
		[
			"a line leaving out an entry on a declared key",
			"Keys: form-video, dose\nRulings: R3\n",
			'it leaves out R1 (binding; keys: form-video) — "Every move\'s form video explains form aloud."',
		],
		[
			"a line leaving out an entry on a declared path",
			"Paths: guides/page.html\nRulings: none — keys checked: form-video\n",
			"it leaves out R4 (delegated, evidence; governs: guides/page.html)",
		],
		[
			"a superseded id",
			"Rulings: R2\n",
			"R2 is superseded; cite its successor R3",
		],
		[
			"a binding departure",
			"Keys: form-video\nRulings: R1 departed — distinguished: a stretch needs no voice\n",
			"R1 binds fully, means included, so it cannot be departed from",
		],
	])("refuses %s, filing nothing", (_name, body, said) => {
		const r = fileWith(body);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(said);
		expect(r.stderr).toContain("Back-fill incomplete");
		expect(r.stderr).toContain("Nothing filed.");
		expect(readCreates()).toEqual([]);
	});

	it("files a line naming every entry on its keys and paths", () => {
		const r = fileWith(
			"Keys: form-video, dose\nPaths: guides/page.html\nRulings: R1, R3, R4\n",
		);
		expect(r.status).toBe(0);
		expect(readCreates()).toHaveLength(1);
		expect(r.stderr).toContain("file-issue: Back-fill incomplete");
	});

	it("files a synonym-only hit with an advisory", () => {
		const r = fileWith(
			"Pick a silent clip.\nRulings: none — keys checked: dose\n",
		);
		expect(r.status).toBe(0);
		expect(r.stderr).toContain(
			'file-issue: the body says "silent clip" but declares no key form-video',
		);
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
});

describe("the whole-set read at map and spec filing (#7736, #7936)", () => {
	const mapLabels = ["takes:wayfinder", "wayfinder:map"];
	const mapWith = (body: string, extra: string[] = [], over = {}) => {
		setUp();
		return kit.core(
			[...filing(mapLabels, ["--standalone", "a new effort"]), ...extra],
			{ stdin: body, ports: { readRulings: () => REGISTER, ...over } },
		);
	};
	const Body = "## Destination\n\nShip it.\n\nKeys: form-video\nRulings: R1\n";
	const digestIn = (stderr: string) =>
		/--rulings-read ([0-9a-f]+)/.exec(stderr)?.[1];
	const setNamedIn = (stderr: string) => {
		const file = /are in (\S+rulings-set-[0-9a-f]+\.txt)\./.exec(stderr)?.[1];
		return file ? fs.readFileSync(file, "utf8") : null;
	};
	// measured, #7936: 985 in-force rulings at filing; the harness previews tool output past ~30 KB in 2 KB
	const LiveCount = 985;
	const StatementChars = 250;
	const PreviewBytes = 2048;

	it("writes the compact in-force set and the unswept search to a file, and files nothing until it is read", () => {
		const r = mapWith(Body);
		expect(r.status).toBe(2);
		const set = setNamedIn(r.stderr) ?? "";
		expect(set).toContain("The rulings register holds 2 in-force ruling(s):");
		expect(set).toContain(
			`  R1 (binding) — "Every move's form video explains form aloud."\n`,
		);
		expect(set).not.toContain("keys:");
		expect(set).not.toContain("R4");
		expect(set).toContain("Back-fill incomplete");
		expect(set).toContain("Search every closed issue on this subject");
		expect(r.stderr).toContain("fresh read-only subagent");
		expect(r.stderr).not.toContain("Every move's form video");
		expect(digestIn(r.stderr)).toBe(digestOf(set));
		expect(readCreates()).toEqual([]);
	});

	it("prints under the harness's preview size at the live register's count", () => {
		const live = buildRegister(
			Array.from({ length: LiveCount }, (_, i) =>
				buildEntry(`R${i + 1}`, {
					keys: ["form-video"],
					statement: "z".repeat(StatementChars),
				}),
			),
			KEYS,
		);
		const r = mapWith(Body, [], { readRulings: () => live });
		expect(r.status).toBe(2);
		expect(
			Buffer.byteLength(r.stdout) + Buffer.byteLength(r.stderr),
		).toBeLessThan(PreviewBytes);
		expect(r.stderr).toContain(`${LiveCount} in-force ruling(s)`);
		const lines = (setNamedIn(r.stderr) ?? "").split("\n");
		expect(lines.filter((l) => l.startsWith("  R"))).toHaveLength(LiveCount);
	});

	it("files once the digest of the file's text comes back", () => {
		const digest = digestIn(mapWith(Body).stderr);
		expect(digest).toBeDefined();
		const r = mapWith(Body, ["--rulings-read", String(digest)]);
		expect(r.status).toBe(0);
		expect(setNamedIn(r.stderr)).toBeNull();
		expect(readCreates()).toHaveLength(1);
	});

	it("answers a stale digest by rewriting the set and naming its current digest", () => {
		const r = mapWith(Body, ["--rulings-read", "0123456789ab"]);
		expect(r.status).toBe(2);
		const set = setNamedIn(r.stderr) ?? "";
		expect(r.stderr).toContain(`--rulings-read ${digestOf(set)} once`);
		expect(readCreates()).toEqual([]);
	});

	it("still holds the line to the register once the set is read", () => {
		const read = digestOf(renderInForce(REGISTER).text);
		const r = mapWith(
			"## Destination\n\nShip it.\n\nKeys: form-video\nRulings: none — keys checked: form-video\n",
			["--rulings-read", read],
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("it leaves out R1");
		expect(r.stderr).not.toMatch(/re-run with --rulings-read/i);
	});

	it("files a found-in-passing review once the compact set passes its token limit", () => {
		const big = buildRegister(
			Array.from({ length: 900 }, (_, i) =>
				buildEntry(`R${i + 1}`, { statement: "y".repeat(700) }),
			),
			KEYS,
		);
		const filed: { title: string; body: string }[] = [];
		const r = mapWith(Body, [], {
			readRulings: () => big,
			fileRuleReview: (title: string, body: string) => {
				filed.push({ title, body });
				return { n: 900 };
			},
		});
		expect(filed).toHaveLength(1);
		expect(filed[0]?.body).toContain(`past the ${OVERSIZE_TOKENS}-token limit`);
		expect(r.stderr).toContain(
			"file-issue: the in-force ruling set holds 900 entries",
		);
		expect(r.stderr).toContain("filed #900 to review the read rule.");
		expect(readGhCalls().filter((c) => c.startsWith("issue create"))).toEqual(
			[],
		);
	});
});

describe("a scripted filing's Rulings: line (#7811)", () => {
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
	const fileDrop = (reg = REGISTER) => {
		setUp();
		const tracker = dropTicketFiler({
			subjectsOf: () => ["Tidy the widget"],
			openUnits: () => [],
			openTitled: () => [],
			fileIssue: (args: string[], input: string) =>
				kit.core(args, { stdin: input, ports: { readRulings: () => reg } }),
		} as unknown as Parameters<typeof dropTicketFiler>[0]);
		return tracker.fileDropTicket(drop, [{ ref: drop.ref, sha: drop.sha }]);
	};
	const posted = () => kit.readBodySeen();

	it("files the lander's fix ticket against a live register, under the register's keys", () => {
		const filed = fileDrop();
		expect(filed.number).toBeGreaterThan(0);
		expect(posted()).toContain(
			"Rulings: none — keys checked: form-video, dose",
		);
	});

	it("leaves the body alone against an inert register", () => {
		fileDrop(buildRegister([], KEYS));
		expect(posted()).not.toContain("Rulings:");
	});

	it("keeps a scripted body's own Rulings: line and holds it to the register", () => {
		const r = fileWith(
			"Keys: form-video\nRulings: none — keys checked: form-video\n",
			undefined,
			["--rulings-none"],
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("it leaves out R1");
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
