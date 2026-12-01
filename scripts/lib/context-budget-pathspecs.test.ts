import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { baselineInputs } from "./context-budget-pathspecs.js";
import { EMPTY_TREE } from "./git.js";

const ctx = {
	script: path.join(__dirname, "..", "check-context-budget.js"),
} as Parameters<typeof baselineInputs>[0];

describe("baselineInputs (#6237)", () => {
	beforeEach(() => {
		for (const name of [
			"WFC_CAP_FILE",
			"WFC_RULES_DIR",
			"WFC_RULES_FALLBACK_DIR",
			"WFC_TRACKER_TEXT_FILE",
		])
			vi.stubEnv(name, "");
	});

	it("keys a rev that reads its own tree on env and core alone, not the live config or file set", () => {
		const inputs = baselineInputs(ctx, "HEAD");
		expect(Object.keys(inputs ?? {}).sort()).toEqual(["core", "env"]);
	});

	it("names no inputs for a rev whose checker reads the live config and file set", () => {
		expect(baselineInputs(ctx, EMPTY_TREE)).toBeUndefined();
	});
});
