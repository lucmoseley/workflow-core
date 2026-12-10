import { describe, expect, it } from "vitest";
import { childStatus, signalStatus, statusSignal } from "./signal-status.js";

describe("signalStatus", () => {
	it("encodes a signal as the shell's 128 + its number", () => {
		expect(signalStatus("SIGTERM")).toBe(143);
		expect(signalStatus("SIGKILL")).toBe(137);
	});
});

describe("childStatus", () => {
	it("keeps an exit code", () => {
		expect(childStatus(3, null, 1)).toBe(3);
	});

	it("encodes the signal a child died to", () => {
		expect(childStatus(null, "SIGINT", 1)).toBe(130);
	});

	it("falls back where the child neither exited nor signalled", () => {
		expect(childStatus(null, null, 1)).toBe(1);
	});

	it("falls back on a signal name the platform does not know", () => {
		expect(childStatus(null, "SIGBOGUS" as NodeJS.Signals, 7)).toBe(7);
	});
});

describe("statusSignal", () => {
	it("decodes a status above 128 to the signal's number", () => {
		expect(statusSignal(signalStatus("SIGTERM"))).toBe(15);
	});

	it("reads 128 and below as no signal", () => {
		expect(statusSignal(128)).toBeNull();
		expect(statusSignal(1)).toBeNull();
	});

	it("reads a status whose n names no signal, such as 255, as no signal (#7383)", () => {
		expect(statusSignal(255)).toBeNull();
	});
});
