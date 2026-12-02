// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catFixture, type StubGh, stubGhScript } from "./lib/gh-stub.ts";
import { runInProcess } from "./lib/run-in-process.js";

const SCRIPT = path.resolve(__dirname, "check-ticket-criteria.js");

let dir: string;

interface Issue {
	number: number;
	title?: string;
	body?: string;
	labels?: { name: string }[];
	stateReason?: string;
}

const stubGh = (closed: Issue[], { failing = false } = {}) => {
	const fixture = path.join(dir, "closed.json");
	fs.writeFileSync(
		fixture,
		JSON.stringify(
			closed.map((i) => ({
				title: `t${i.number}`,
				body: "",
				labels: [],
				stateReason: "COMPLETED",
				closedAt: "2026-07-01T00:00:00Z",
				url: `http://example/${i.number}`,
				...i,
			})),
		),
	);
	return stubGhScript(dir, catFixture(fixture), { failing });
};

const run = (args: string[], stub: StubGh) => {
	const r = runInProcess(SCRIPT, args, {
		env: { ...process.env, ...stub?.env },
	});
	return { status: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

const buildTicket = (
	number: number,
	body: string,
	extra: Partial<Issue> = {},
) => ({
	number,
	body,
	labels: [{ name: "kind:ticket" }],
	...extra,
});

const CRITERIA = (...items: string[]) =>
	`## What to build\n\nStuff.\n\n## Acceptance criteria\n\n${items.join("\n")}\n`;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "criteria-test-"));
});
afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

describe("detection", () => {
	it("reports a closed ticket whose criteria are all unticked", () => {
		const stub = stubGh([
			buildTicket(
				52,
				CRITERIA("- [ ] retractions applied", "- [ ] figures re-derived"),
			),
		]);
		const r = run([], stub);
		expect(r.out).toContain("UNVERIFIED");
		expect(r.out).toContain("#52");
		expect(r.out).toContain("2/2 unticked");
		expect(r.out).toContain("retractions applied");
		expect(r.status).toBe(1);
	});

	it("reports a partially ticked ticket, listing only the unticked ones", () => {
		const stub = stubGh([
			buildTicket(
				53,
				CRITERIA("- [x] dateFrom used", "- [ ] import has no side effects"),
			),
		]);
		const r = run([], stub);
		expect(r.out).toContain("1/2 unticked");
		expect(r.out).toContain("import has no side effects");
		expect(r.out).not.toContain("dateFrom used");
		expect(r.status).toBe(1);
	});

	it("passes a fully ticked ticket", () => {
		const stub = stubGh([buildTicket(54, CRITERIA("- [x] one", "- [X] two"))]);
		const r = run([], stub);
		expect(r.out).toContain("OK: no closed ticket has unticked");
		expect(r.status).toBe(0);
	});
});

describe("section scoping", () => {
	it("ignores task items outside the acceptance-criteria section", () => {
		const body =
			"## What to build\n\n- [ ] not a criterion, quoted prose\n\n## Acceptance criteria\n\n- [x] done\n\n## Blocked by\n\n- [ ] #51\n";
		const r = run([], stubGh([buildTicket(55, body)]));
		expect(r.out).toContain("OK: no closed ticket has unticked");
		expect(r.status).toBe(0);
	});

	it("reads a bare Acceptance heading as the criteria section (#2481)", () => {
		const body = "## Acceptance\n\n- [x] met\n- [ ] not met\n";
		const r = run([], stubGh([buildTicket(58, body)]));
		expect(r.out).toContain("not met");
		expect(r.status).toBe(1);
	});

	it("does not read a heading that only opens with Acceptance", () => {
		const body =
			"## Acceptance notes\n\n- [ ] a stray box\n\n## Acceptance\n\n- [x] met\n";
		const r = run([], stubGh([buildTicket(59, body)]));
		expect(r.status).toBe(0);
	});

	it("stops the section at the next same-level heading", () => {
		const body =
			"## Acceptance criteria\n\n- [x] met\n\n## Notes\n\n- [ ] a stray box\n";
		const r = run([], stubGh([buildTicket(56, body)]));
		expect(r.status).toBe(0);
	});

	it("does not stop the section at a deeper heading", () => {
		const body =
			"## Acceptance criteria\n\n- [x] met\n\n### Sub-group\n\n- [ ] also a criterion\n";
		const r = run([], stubGh([buildTicket(57, body)]));
		expect(r.out).toContain("also a criterion");
		expect(r.status).toBe(1);
	});
});

describe("waivers", () => {
	it("reports a waived criterion without failing", () => {
		const stub = stubGh([
			buildTicket(
				62,
				CRITERIA("- [x] one", "- [ ] two **waived:** shipped a third fix"),
			),
		]);
		const r = run([], stub);
		expect(r.out).toContain("WAIVED");
		expect(r.out).toContain("shipped a third fix");
		expect(r.out).not.toContain("UNVERIFIED");
		expect(r.status).toBe(0);
	});

	it("still fails a waiver marker carrying no reason", () => {
		const stub = stubGh([buildTicket(63, CRITERIA("- [ ] two **waived:**"))]);
		const r = run([], stub);
		expect(r.out).toContain("UNVERIFIED");
		expect(r.status).toBe(1);
	});

	it("still fails when an unwaived criterion sits beside a waived one, naming it and the unticked count", () => {
		const stub = stubGh([
			buildTicket(
				64,
				CRITERIA("- [ ] plain unticked", "- [ ] **waived:** reason"),
			),
		]);
		const r = run([], stub);
		expect(r.out).toContain("1/2 unticked");
		expect(r.out).toContain("plain unticked");
		expect(r.status).toBe(1);
	});

	it("does not treat a criterion merely mentioning waivers as waived", () => {
		const stub = stubGh([
			buildTicket(
				65,
				CRITERIA("- [ ] the click-tie is waived for seeded reviews"),
			),
		]);
		const r = run([], stub);
		expect(r.out).toContain("UNVERIFIED");
		expect(r.status).toBe(1);
	});
});

describe("exclusions", () => {
	it("skips issues closed as not planned", () => {
		const stub = stubGh([
			buildTicket(58, CRITERIA("- [ ] never done"), {
				stateReason: "NOT_PLANNED",
			}),
		]);
		const r = run([], stub);
		expect(r.out).toContain("OK: no closed ticket has unticked");
		expect(r.status).toBe(0);
	});

	it("ignores an unlabelled issue that carries no criteria section", () => {
		const r = run(
			[],
			stubGh([{ number: 33, body: "A decision.", labels: [] }]),
		);
		expect(r.out).toContain("OK: no closed ticket has unticked");
		expect(r.out).not.toContain("NO-CRITERIA");
		expect(r.status).toBe(0);
	});

	it("flags a kind:ticket with no criteria section as NO-CRITERIA, naming the issue, without failing on it", () => {
		const r = run(
			[],
			stubGh([buildTicket(59, "## What to build\n\nStuff.\n")]),
		);
		expect(r.out).toContain("NO-CRITERIA");
		expect(r.out).toContain("#59");
		expect(r.status).toBe(0);
	});
});

describe("flags and environment", () => {
	it("--warn reports but exits 0", () => {
		const stub = stubGh([buildTicket(60, CRITERIA("- [ ] unmet"))]);
		const r = run(["--warn"], stub);
		expect(r.out).toContain("WARN");
		expect(r.status).toBe(0);
	});

	it("--json emits machine-readable findings", () => {
		const stub = stubGh([buildTicket(61, CRITERIA("- [ ] unmet"))]);
		const r = run(["--json"], stub);
		const parsed = JSON.parse(r.out);
		expect(parsed.unverifiedCount).toBe(1);
		expect(parsed.unverified[0].number).toBe(61);
		expect(parsed.unverified[0].items).toEqual(["unmet"]);
		expect(r.status).toBe(1);
	});

	it("exits 0 with SKIP when gh is unavailable, drawing no conclusion", () => {
		const r = run([], stubGh([], { failing: true }));
		expect(r.out).toContain("SKIP");
		expect(r.out).not.toContain("OK:");
		expect(r.status).toBe(0);
	});

	it("is BROKEN, never a shorter list, when a closed issue row has no title (#6132), against reports a closed ticket whose criteria are all unticked", () => {
		const r = run(
			[],
			stubGh([
				buildTicket(61, CRITERIA("- [ ] unmet")),
				{ number: 62, title: null } as unknown as Issue,
			]),
		);
		expect(r.out).toContain("row 1: field title is not a string");
		expect(r.out).not.toContain("OK:");
		expect(r.status).toBe(2);
	});
});
