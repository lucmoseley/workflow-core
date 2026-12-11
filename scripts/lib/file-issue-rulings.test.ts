// @vitest-environment node

import { describe, expect, it } from "vitest";
import { fileIssueKit, filing } from "./file-issue-testkit.ts";
import { parseRegister, renderInForce } from "./rulings.js";
import { digestOf } from "./rulings-filing.js";

const kit = fileIssueKit();
const { setUp, readCreates, readGhCalls } = kit;

const KEYS = { "form-video": ["silent clip", "narrated"], dose: ["squeezes"] };

const buildEntry = (id: string, over: object = {}) => ({
	id,
	kind: "ruling",
	class: "binding",
	statement: `statement of ${id}`,
	wordsKind: "founder-words",
	confirmed: true,
	source: "acme/widgets#387",
	date: "2026-12-01",
	governs: [],
	keys: [],
	status: "in-force",
	...over,
});

const REGISTER = parseRegister(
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
		buildEntry("R4", {
			kind: "delegated",
			class: "evidence",
			wordsKind: undefined,
			governs: ["guides/page.html"],
		}),
	]
		.map((e) => JSON.stringify(e))
		.join("\n"),
	JSON.stringify(KEYS),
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
			"R1 is binding, so it cannot be departed from",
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
		const inert = parseRegister(
			JSON.stringify(
				buildEntry("R1", { status: "superseded", supersededBy: "R1" }),
			),
			JSON.stringify(KEYS),
		);
		const r = fileWith("No line at all.\n", undefined, [], inert);
		expect(r.status).toBe(0);
		expect(r.stderr).not.toContain("Rulings");
		expect(readCreates()).toHaveLength(1);
	});
});

describe("the whole-set read at map and spec filing (#7736)", () => {
	const mapLabels = ["takes:wayfinder", "wayfinder:map"];
	const mapWith = (body: string, extra: string[] = [], over = {}) => {
		setUp();
		return kit.core(
			[...filing(mapLabels, ["--standalone", "a new effort"]), ...extra],
			{ stdin: body, ports: { readRulings: () => REGISTER, ...over } },
		);
	};
	const Body = "## Destination\n\nShip it.\n\nKeys: form-video\nRulings: R1\n";

	it("prints the in-force rulings and the unswept search, and files nothing until they are read", () => {
		const r = mapWith(Body);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain(
			"The rulings register holds 2 in-force ruling(s):",
		);
		expect(r.stderr).toContain("R1 (binding; keys: form-video)");
		expect(r.stderr).not.toContain("R4 (delegated");
		expect(r.stderr).toContain("Search every closed issue on this subject");
		expect(r.stderr).toMatch(/re-run with --rulings-read [0-9a-f]{12}/);
		expect(readCreates()).toEqual([]);
	});

	it("files once the digest of the set it printed comes back", () => {
		const first = mapWith(Body);
		const digest = /--rulings-read ([0-9a-f]{12})/.exec(first.stderr)?.[1];
		expect(digest).toBeDefined();
		const r = mapWith(Body, ["--rulings-read", String(digest)]);
		expect(r.status).toBe(0);
		expect(readCreates()).toHaveLength(1);
	});

	it("still holds the line to the register once the set is read", () => {
		const read = digestOf(renderInForce(REGISTER).text);
		const r = mapWith(
			"## Destination\n\nShip it.\n\nKeys: form-video\nRulings: none — keys checked: form-video\n",
			["--rulings-read", read],
		);
		expect(r.status).toBe(2);
		expect(r.stderr).toContain("it leaves out R1");
		expect(r.stderr).not.toContain("re-run with --rulings-read");
	});

	it("files a found-in-passing review once the set passes its size limit", () => {
		const big = parseRegister(
			Array.from({ length: 601 }, (_, i) =>
				JSON.stringify(buildEntry(`R${i + 1}`, { statement: "x" })),
			).join("\n"),
			JSON.stringify(KEYS),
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
		expect(filed[0]?.body).toContain(
			"Rulings: none — keys checked: form-video, dose",
		);
		expect(r.stderr).toContain(
			"file-issue: the in-force ruling set holds 601 entries",
		);
		expect(r.stderr).toContain("filed #900 to review the read rule.");
		expect(readGhCalls().filter((c) => c.startsWith("issue create"))).toEqual(
			[],
		);
	});

	it("names the digest of exactly the set it prints", () => {
		const r = mapWith(Body);
		const printed = r.stderr.slice(
			0,
			r.stderr.indexOf("Search every closed issue"),
		);
		expect(r.stderr).toContain(`--rulings-read ${digestOf(printed)}`);
	});
});
