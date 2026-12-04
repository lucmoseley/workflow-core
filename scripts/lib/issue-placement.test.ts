// @vitest-environment node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoreContext } from "./core-contract.js";
import { runCore } from "./guard-core-testkit.ts";
import { decide } from "./issue-placement.js";
import { fakeKitContext } from "./kit-context-fake.ts";

const place = (command: string, promptId?: string) => {
	const asked: Record<string, unknown>[] = [];
	const decision = decide(
		command,
		fakeKitContext({
			input: { command },
			response: { stdout: "https://github.com/o/r/issues/7\n" },
			promptId,
			session: "sid",
			placeIssue: (payload: Record<string, unknown>) => {
				asked.push(payload);
				return "Place #7.";
			},
		}) as unknown as CoreContext & {
			placeIssue: (p: Record<string, unknown>) => string | null;
		},
	);
	return { decision, asked };
};

describe("place-new-issue — which calls it asks placement for", () => {
	it.each([
		["a bare create", 'gh issue create --title "x" --body "y"'],
		["a create after cd", "cd /tmp && gh issue create -t x -b y"],
		[
			"a double-quoted head inside bash -c",
			`bash -c '"gh" issue create -t x -b y'`,
		],
		[
			"a single-quoted head inside bash -c",
			`bash -c "'gh' issue create -t x -b y"`,
		],
		["a split head inside bash -c", `bash -c 'g""h issue create -t x -b y'`],
	])("asks on %s, passing the call's own payload", (_, command) => {
		const { decision, asked } = place(command, "p1");
		expect(decision).toEqual({ context: "Place #7." });
		expect(asked).toEqual([
			{
				tool_name: "Bash",
				tool_input: { command },
				tool_response: { stdout: "https://github.com/o/r/issues/7\n" },
				session_id: "sid",
				prompt_id: "p1",
			},
		]);
	});

	it.each([
		["a gh call that creates nothing", "gh issue view 7"],
		["a command that merely mentions it", "grep -r 'gh issue create' scripts/"],
		["no gh at all", "ls -la"],
	])("stays silent on %s", (_, command) => {
		expect(place(command)).toEqual({ decision: null, asked: [] });
	});

	it("omits prompt_id where the payload carries none", () => {
		expect(place("gh issue create -t x -b y").asked[0]).not.toHaveProperty(
			"prompt_id",
		);
	});
});

describe("place-new-issue — through the dispatch, to the real script", () => {
	let root: string;
	beforeEach(() => {
		root = fs.mkdtempSync(path.join(os.tmpdir(), "placement-"));
		vi.stubEnv("TMPDIR", root);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		fs.rmSync(root, { recursive: true, force: true });
	});

	it("returns the script's own advice as the call's context", () => {
		const { output } = runCore(
			"place-new-issue",
			{
				session_id: "sid",
				prompt_id: "p1",
				tool_name: "Bash",
				tool_input: { command: `bash -c '"gh" issue create -t x -b y'` },
				tool_response: {
					stdout: "Command running in background with ID: b1",
				},
			},
			{ root, event: "PostToolUse" },
		);
		expect(JSON.stringify(output)).toContain("backgrounded");
		expect(fs.existsSync(path.join(root, "place-new-issue.p1"))).toBe(true);
	});
});
