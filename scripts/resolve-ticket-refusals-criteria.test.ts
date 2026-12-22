// @vitest-environment node

import { describe, expect, it } from "vitest";
import {
	DECISION,
	resolveTicketSandbox,
} from "./lib/resolve-ticket-testkit.ts";

const { put, setUp, run, untouched } = resolveTicketSandbox();

describe("refusals, all before any write", () => {
	const labellings: [string, string[]][] = [
		["a kind:ticket", ["takes:implement", "kind:ticket"]],
		["an issue without kind:ticket", ["takes:implement", "wayfinder:task"]],
	];

	it.each(labellings)(
		"refuses %s with an unticked criterion carrying no waived note",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] still open\n",
			});
			const r = run(DECISION);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain("- [ ] still open");
			expect(r.stderr).toContain(
				"Tick each one you verified (issue-body.js tick), or annotate it **waived:** <why>",
			);
			untouched();
		},
	);

	it.each(labellings)(
		"skips the criteria on a not-planned close of %s",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [ ] never started\n",
			});
			expect(run([...DECISION, "--reason", "not planned"]).status).toBe(0);
		},
	);

	it.each(labellings)(
		"passes %s whose criteria are all ticked or waived",
		(_, labels) => {
			setUp({
				labels,
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] not met **waived:** out of reach\n",
			});
			expect(run(DECISION).status).toBe(0);
		},
	);

	describe("a criterion waived to a follow-up (#8028)", () => {
		const waivedTo = () =>
			setUp({
				body: "## Acceptance criteria\n\n- [x] done\n- [ ] the live run **waived:** moved to #540, no data yet\n",
			});

		it("refuses while the open follow-up lacks a Waived check line naming the ticket", () => {
			waivedTo();
			put("issue-540.json", { number: 540, state: "open", body: "" });
			const r = run(DECISION);
			expect(r.status).toBe(2);
			expect(r.stderr).toContain(
				"#534 waives acceptance criteria to open follow-ups that carry no `**Waived check:**` line naming #534:\n  - #540 ← the live run\n",
			);
			untouched();
		});

		it("passes once the follow-up carries the line", () => {
			waivedTo();
			put("issue-540.json", {
				number: 540,
				state: "open",
				body: "**Waived check:** the live run — from #534\n",
			});
			expect(run(DECISION).status).toBe(0);
		});

		it("passes, saying so, where the follow-up cannot be read", () => {
			waivedTo();
			const r = run(DECISION);
			expect(r.status).toBe(0);
			expect(r.stdout).toContain(
				"#534: Waived check line unchecked — could not read #540",
			);
		});
	});

	it("passes an issue with no criteria section", () => {
		setUp({
			labels: ["takes:implement"],
			body: "## What to build\n\n- [ ] a list that is not criteria\n",
		});
		expect(run(DECISION).status).toBe(0);
	});
});
