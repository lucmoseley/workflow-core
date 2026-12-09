// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
	decisionMarks,
	hasWayfinderType,
	isDecisionTicket,
	isFrontierStep,
} from "./decision-labels.js";

describe("isDecisionTicket", () => {
	it("names takes:wayfinder alone a decision ticket", () => {
		expect(isDecisionTicket(["takes:wayfinder", "kind:ticket"])).toBe(true);
	});

	it("names any wayfinder: label a decision ticket", () => {
		expect(isDecisionTicket(["takes:implement", "wayfinder:task"])).toBe(true);
		expect(isDecisionTicket(["wayfinder:map"])).toBe(true);
	});

	it("names no other label a decision ticket", () => {
		expect(isDecisionTicket(["takes:implement", "kind:ticket"])).toBe(false);
		expect(isDecisionTicket(["takes:to-spec", "wayfinder"])).toBe(false);
		expect(isDecisionTicket([])).toBe(false);
	});
});

describe("hasWayfinderType", () => {
	it("reads a wayfinder: label and not takes:wayfinder", () => {
		expect(hasWayfinderType(["wayfinder:research"])).toBe(true);
		expect(hasWayfinderType(["takes:wayfinder"])).toBe(false);
	});
});

describe("isFrontierStep (#7431)", () => {
	it("keeps a decision-unblocking task and drops a build", () => {
		expect(isFrontierStep(["wayfinder:task", "takes:wayfinder"])).toBe(true);
		expect(
			isFrontierStep(["wayfinder:task", "kind:ticket", "takes:implement"]),
		).toBe(false);
		expect(isFrontierStep(["takes:implement"])).toBe(false);
	});
});

describe("decisionMarks", () => {
	it("returns the marking labels in order", () => {
		expect(
			decisionMarks(["wayfinder:grilling", "urgent", "takes:wayfinder"]),
		).toEqual(["wayfinder:grilling", "takes:wayfinder"]);
	});
});
