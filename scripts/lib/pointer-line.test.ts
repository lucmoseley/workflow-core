import { describe, expect, it } from "vitest";
import { parsePointerLine } from "./pointer-line.js";

describe("parsePointerLine", () => {
	it.each([
		["// #12", ["#12"]],
		["  # acme/tracker#432 #733  ", ["acme/tracker#432", "#733"]],
		["// full-sweep-only: #5", []],
		["// @vitest-environment node", []],
		["#", []],
		["import os", null],
	])("reads %j as %j", (line, refs) => {
		expect(parsePointerLine(line)).toEqual(refs);
	});
});
