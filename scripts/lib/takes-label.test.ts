// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	outsideLineFault,
	takesLabel,
	takesRefusal,
	takesValue,
} from "./takes-label.js";

describe("a takes: value a script names", () => {
	it("builds the label for one of the seven", () => {
		expect(takesLabel("triage")).toBe("takes:triage");
		expect(takesValue("triage")).toBe("triage");
	});

	it("throws for a value outside the seven, naming the value (#2193)", () => {
		expect(() => takesLabel("retired")).toThrow(
			/retired is not a takes: value/,
		);
		expect(() => takesValue("retired")).toThrow(
			/retired is not a takes: value/,
		);
	});
});

describe("takesRefusal's Close-when line (#4129)", () => {
	it("comes from the rule store", () => {
		const rules = fs.mkdtempSync(path.join(os.tmpdir(), "takes-label-rules-"));
		fs.writeFileSync(path.join(rules, "close-when-line.txt"), "CLOSE LINE.\n");
		vi.stubEnv("WFC_RULES_DIR", rules);
		try {
			expect(
				takesRefusal(
					["takes:human"],
					"**Outside Claude Code:** email the hostel.",
				),
			).toContain("Add it — CLOSE LINE. Template:");
		} finally {
			fs.rmSync(rules, { recursive: true, force: true });
		}
	});
});

describe("takesRefusal's quote of the Outside line (#4665)", () => {
	it("prints the line whole, both ** pairs kept", () => {
		expect(
			takesRefusal(
				["takes:human"],
				"**Outside Claude Code:** watch the result on the dashboard.",
			),
		).toContain(
			'"**Outside Claude Code:** watch the result on the dashboard."',
		);
	});

	it("prints an unbolded line from its marker", () => {
		expect(
			takesRefusal(
				["takes:human"],
				"Outside Claude Code: watch the result on the dashboard.",
			),
		).toContain('"Outside Claude Code: watch the result on the dashboard."');
	});
});

describe("a WSL website-job hand-back's desktop-child run (#8345)", () => {
	const body = (tried: string[]) =>
		[
			"**Outside Claude Code:** add `nirvanalife.com` to the `food-log` environment's allowed domains at claude.ai/code, a website job a session could not reach.",
			"",
			"**Tried:**",
			...tried.map((t) => `- ${t}`),
			"",
			"**Close when:** both accounts list it.",
		].join("\n");
	const chromeOnly = [
		'Chrome child, `~/.claude3`: "Browser extension is not connected", twice',
		"Chrome child, `~/.claude2`: the same; no connected browsers listed",
		"Chrome launched by a one-off `schtasks /IT` task: stayed `Queued`",
	];

	it("is refused on WSL when the list names a Chrome child and no desktop child", () => {
		vi.stubEnv("WFC_WSL", "1");
		try {
			expect(outsideLineFault(body(chromeOnly))?.fault).toBe("DESKTOP-UNTRIED");
			expect(takesRefusal(["takes:human"], body(chromeOnly))).toContain(
				"claude-child.js desktop",
			);
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("passes once the list names a desktop child run", () => {
		vi.stubEnv("WFC_WSL", "1");
		try {
			const tried = [
				...chromeOnly,
				'`claude-child.js desktop --browser-profile "Profile 1"`: stopReason failed_twice at step 1',
			];
			expect(outsideLineFault(body(tried))).toBeNull();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("passes off WSL, where there is no desktop child", () => {
		vi.stubEnv("WFC_WSL", "0");
		try {
			expect(outsideLineFault(body(chromeOnly))).toBeNull();
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("leaves a founder act's list alone", () => {
		vi.stubEnv("WFC_WSL", "1");
		try {
			const pay = body(chromeOnly).replace(
				/add `nirvanalife.com`[^\n]*/,
				"pay the invoice at the supplier's portal.",
			);
			expect(outsideLineFault(pay)).toBeNull();
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("a WSL hand-back the desktop child does not serve (#8345)", () => {
	it("passes a bot wall a Chrome child met", () => {
		vi.stubEnv("WFC_WSL", "1");
		try {
			expect(
				outsideLineFault(
					"**Outside Claude Code:** look up the dorm prices on the Bunkward site.\n\nTried:\n- WebFetch: 403\n- browse.py text: Cloudflare challenge\n- Chrome child, 15 turns: Turnstile did not clear\n",
				),
			).toBeNull();
		} finally {
			vi.unstubAllEnvs();
		}
	});
});
