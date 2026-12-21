// @vitest-environment node
// #7986

import { describe, expect, it } from "vitest";
import {
	closeAfter,
	saying,
	silenced,
	tidied,
} from "./lib/resolve-ticket-commits-testkit.ts";

describe("census rows the ticket's commits expired (#1876)", () => {
	describe("a payload replay through a file the digest leaves out (#7477)", () => {
		describe("a row another ticket left owed (#8297)", () => {
			it("passes a close whose commit moved it no further", () => {
				const r = closeAfter([silenced, tidied]);
				expect(r.status, r.stderr).toBe(0);
			});

			it.each([
				["before another ticket's outcome move", []],
				["on both sides of another ticket's outcome move", [tidied]],
			])("passes a close that only reworded the row %s", (_when, after) => {
				const r = closeAfter([
					{ body: saying('word + "!"'), message: "Reword it (#534)" },
					silenced,
					...after,
				]);
				expect(r.status, r.stderr).toBe(0);
			});
		});
	});
});
