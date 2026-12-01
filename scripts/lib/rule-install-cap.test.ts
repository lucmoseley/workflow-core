// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { asInstall } from "./install-probe.js";
import { reachableByTool } from "./rule-emission.js";
import { coreIsCheckout } from "./script-path.js";

const {
	readRuleText,
}: typeof import("./rule-text.js") = require("./rule-text.js");

const REPO = path.resolve(__dirname, "..", "..");
const RULES = path.join(REPO, "docs", "agents", "rules");

beforeEach(() => {
	vi.stubEnv("WFC_SCRIPT_ROOT", "");
});

describe("an injected fragment as an install spells it", () => {
	it("comes from a probe tree read as an install, not a checkout", () => {
		expect(asInstall(REPO, () => coreIsCheckout())).toBe(false);
	});

	it("has its bare citations qualified, as an install's are", () => {
		const texts = asInstall(REPO, () =>
			fs
				.readdirSync(RULES)
				.filter((f) => f.endsWith(".txt"))
				.map((f) => readRuleText(f.slice(0, -4), REPO)),
		);
		expect(texts.some((t: string) => t.includes("(workflow-core#"))).toBe(true);
	});

	it("fits RULE_CAP, so no adopter's guard refuses the call it fires on", () => {
		const { cap, overCap } = asInstall(REPO, () =>
			reachableByTool({ root: REPO }),
		);
		expect(overCap.map((o) => `${o.id}: ${o.bytes} B over ${cap} B`)).toEqual(
			[],
		);
	});
});
