// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFailOpenRecords } from "./guard-log-fixture.ts";
import { seenFrom } from "./lib/core-path-testkit.ts";
import {
	buildBashPayload,
	dispatchCoreOutput,
	guardDirs,
} from "./lib/pretool-guard-testkit.ts";
import { readRuleText } from "./lib/rule-text.js";

const CORE = "guard-issue-body";

let dir: string;
let config: string;

beforeEach(() => {
	({ dir, config } = guardDirs("issue-body-entry-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const emission = (
	command: string,
	{ env = {}, cwd = dir }: { env?: NodeJS.ProcessEnv; cwd?: string } = {},
) =>
	dispatchCoreOutput(
		CORE,
		{ ...buildBashPayload(command, "s1"), cwd },
		{ project: dir, config, cwd, env },
	);

describe("each exit", () => {
	it("refuses a body write as permissionDecision JSON on exit 0, splicing the stored rule", () => {
		const out = emission('gh issue edit 132 --body "new text"');
		expect(out.hookEventName).toBe("PreToolUse");
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toBe(
			`This writes an issue body whole, erasing any parallel session's edit: gh issue edit 132 --body "…"\n\n${seenFrom(dir, () => readRuleText("issue-body-clobber"))}`,
		);
		expect(readFailOpenRecords(config, dir)).toEqual([]);
	});

	it("refuses the same write inside a one-line bash -c script, the hook's if reaching past the wrapper (#6637)", () => {
		const out = emission('bash -c "gh issue edit 132 --body x"');
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"This writes an issue body whole, erasing any parallel session's edit: gh issue edit 132 --body x\n",
		);
	});

	it.each([
		"x=1 gh issue edit 5 --body new",
		"a[1]=1 gh issue edit 5 --body new",
		"x+=1 gh issue edit 5 --body new",
		"a[x[0]]=1 gh issue edit 5 --body new",
	])(
		"refuses a write behind an assignment, the hook's if reading past it (#6670): %j",
		(command) => {
			expect(emission(command).permissionDecision).toBe("deny");
		},
	);

	it("still refuses, naming the fragment, where the rule store cannot give it", () => {
		const out = emission('gh issue edit 132 --body "x"', {
			env: { WFC_RULES_DIR: fs.mkdtempSync(path.join(dir, "store-")) },
		});
		expect(out.permissionDecision).toBe("deny");
		expect(out.permissionDecisionReason).toContain(
			"docs/agents/rules/issue-body-clobber.txt",
		);
	});

	it("warns, as additionalContext on exit 0, on a PATCH whose fields it cannot read (mantahostels#103)", () => {
		const out = emission(
			"gh api --method PATCH repos/o/r/issues/96 --input payload.json",
		);
		expect(out.permissionDecision).toBeUndefined();
		expect(out.additionalContext).toContain(
			"This PATCHes an issue resource directly, and the guard cannot see whether it writes the body:",
		);
		expect(out.additionalContext).toContain(
			"If it writes a **Reached by:** line, that line also skips the helper's reach check",
		);
	});

	it("names the helper at the plugin root in an install, WFC_SCRIPT_ROOT standing in for one (#1248)", () => {
		const plugin = fs.mkdtempSync(path.join(dir, "plugin-"));
		fs.mkdirSync(path.join(plugin, "scripts"));
		fs.writeFileSync(path.join(plugin, "scripts", "issue-body.js"), "");
		const out = emission("gh api graphql --input payload.json", {
			env: { WFC_SCRIPT_ROOT: plugin },
		});
		expect(out.additionalContext).toContain(
			`  node ${plugin}/scripts/issue-body.js append <n> --text "…"`,
		);
		expect(out.additionalContext).toContain(
			"If it writes a **Reached by:** line, that line also skips the helper's reach check",
		);
	});

	it("says nothing about a comment or a field-only edit, and judges the command, not the cwd", () => {
		expect(emission('gh issue comment 96 --body "x"')).toBeNull();
		expect(emission("gh issue edit 96 --add-label kind:ticket")).toBeNull();
		const elsewhere = fs.mkdtempSync(path.join(dir, "elsewhere-"));
		expect(
			emission("gh issue edit 96 --body x", { cwd: elsewhere })
				.permissionDecision,
		).toBe("deny");
		expect(readFailOpenRecords(config, dir)).toEqual([]);
	});
});
