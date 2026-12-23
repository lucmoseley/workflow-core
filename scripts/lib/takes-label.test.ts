// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	HUMAN_FAULTS,
	humanFault,
	takesLabel,
	takesRefusal,
	takesValue,
} from "./takes-label.js";
import { WSL_KERNEL, writeOsrelease } from "./wsl-fake.ts";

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
	const onKernel = (release: string) =>
		vi.stubEnv(
			"WFC_PROC",
			writeOsrelease(
				fs.mkdtempSync(path.join(os.tmpdir(), "takes-label-proc-")),
				release,
			),
		);
	const body = (outside: string, tried: string[]) =>
		[
			`**Outside Claude Code:** ${outside}`,
			"",
			"**Tried:**",
			...tried.map((t) => `- ${t}`),
			"",
			"**Close when:** both accounts list it.",
		].join("\n");
	const settings =
		"add `nirvanalife.com` to the `food-log` environment's allowed domains at claude.ai/code, a website job a session could not reach.";
	const dashboard =
		"change the alert threshold on the supplier's dashboard, a website job a session could not reach.";
	const website = {
		whose: "session",
		surface: "website",
		why: "no session reached it",
	} as const;
	const unreached = [
		'Chrome child, `~/.claude3`: "Browser extension is not connected", twice',
		"Chrome child, `~/.claude2`: the same; no connected browsers listed",
		"Chrome launched by a one-off `schtasks /IT` task: stayed `Queued`",
	];
	const elsewhere = [
		"WebFetch: login wall",
		"browse.py text: login wall",
		"Playwright headed: login wall",
	];
	const desktop =
		'`claude-child.js desktop --browser-profile "Profile 1"`: stopReason failed_twice at step 1';

	it("refuses a Chrome child that never reached the profile", () => {
		onKernel(WSL_KERNEL);
		expect(humanFault(body(dashboard, unreached), website)?.fault).toBe(
			"DESKTOP-UNTRIED",
		);
		expect(HUMAN_FAULTS["DESKTOP-UNTRIED"].fix()).toContain(
			"claude-child.js desktop",
		);
	});

	it("refuses a claude.ai page with no Chrome child run", () => {
		onKernel(WSL_KERNEL);
		expect(humanFault(body(settings, elsewhere), website)?.fault).toBe(
			"DESKTOP-UNTRIED",
		);
	});

	it("refuses a settings page named without claude.ai, in a named Chrome profile", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(
				body(
					"add a domain under Settings › Code › Cloud environments in Chrome Profile 1, a website job a session could not reach.",
					elsewhere,
				),
				website,
			)?.fault,
		).toBe("DESKTOP-UNTRIED");
	});

	it("refuses a Chrome child out of usage", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(
				body(dashboard, [
					"Chrome child: out of usage on every seat",
					...elsewhere.slice(1),
				]),
				website,
			)?.fault,
		).toBe("DESKTOP-UNTRIED");
	});

	it("refuses a settings page named before claude.ai", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(
				body("check the plan under Billing on claude.ai.", elsewhere),
				website,
			)?.fault,
		).toBe("DESKTOP-UNTRIED");
	});

	it("passes a cloud session page under claude.ai/code", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(
				body(
					"review and merge the diff in the cloud session at claude.ai/code/session_01abc.",
					elsewhere,
				),
				website,
			),
		).toBeNull();
	});

	it("passes a claude.ai page that is no settings page", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(
				body("rename the project at claude.ai/project/abc.", elsewhere),
				website,
			),
		).toBeNull();
	});

	it("passes once the list names a desktop child run", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(body(settings, [...unreached, desktop]), website),
		).toBeNull();
	});

	it("passes off WSL, where there is no desktop child", () => {
		onKernel("6.8.0-45-generic");
		expect(humanFault(body(settings, unreached), website)).toBeNull();
	});

	it("leaves a founder act's list alone", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(body("pay at the supplier's portal.", unreached), {
				...website,
				whose: "founder",
				surface: "none",
			}),
		).toBeNull();
	});

	it("passes a bot wall a Chrome child met", () => {
		onKernel(WSL_KERNEL);
		expect(
			humanFault(
				body("look up the dorm prices on the Bunkward site.", [
					"WebFetch: 403",
					"browse.py text: Cloudflare challenge",
					"Chrome child, 15 turns: Turnstile did not clear",
				]),
				website,
			),
		).toBeNull();
	});
});
