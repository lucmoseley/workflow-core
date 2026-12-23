// @vitest-environment node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshSandbox } from "./arbiter-testkit.ts";
import { defineTemplate, emptyRepoTemplate } from "./git-fixture.ts";
import { latchesAt, runCore, splitCheckout } from "./guard-core-testkit.ts";
import { fakeKitContext } from "./kit-context-fake.ts";
import { decide } from "./recurrence-checks.mts";
import { UPSTREAM_TRACKER } from "./workflow-core-config.js";

const emptyRepo = defineTemplate(emptyRepoTemplate);

let host: string;
let logs: string[];

beforeEach(() => {
	host = emptyRepo.instantiate(
		fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "recur-"))),
	);
	logs = [];
});

afterEach(() => {
	fs.rmSync(host, { recursive: true, force: true });
});

function declare(body: Record<string, unknown> | string) {
	fs.mkdirSync(path.join(host, ".claude"), { recursive: true });
	fs.writeFileSync(
		path.join(host, ".claude/workflow-core.json"),
		typeof body === "string" ? body : JSON.stringify(body),
	);
}

const addOrigin = () =>
	execFileSync("git", [
		"-C",
		host,
		"remote",
		"add",
		"origin",
		"git@github.com:owner/hostel.git",
	]);

function injected(
	skill = "diagnosing-bugs",
	session = "s1",
): string | undefined {
	const { output, logs: said } = runCore(
		"inject-recurrence-checks",
		{
			session_id: session,
			hook_event_name: "PreToolUse",
			tool_name: "Skill",
			tool_input: { skill },
		},
		{ root: host },
	);
	logs.push(...said);
	if (output === null) return;
	expect(output.permissionDecision).toBeUndefined();
	return output.additionalContext;
}

const RECURRENCE = "A FAULT BELIEVED FIXED MAY BE BACK";
const PREFIX =
	"Applies only if this fault, or one like it, was fixed or ticketed before; otherwise ignore.";

describe("the corpus in the text", () => {
	it("names a declared corpus tracker by tracker, in order", () => {
		declare({ corpus: ["z/last", "a/first", "m/middle"] });
		expect(injected()).toContain("(`z/last`, `a/first`, `m/middle`)");
	});

	it("falls back to the own tracker plus upstream where undeclared", () => {
		addOrigin();
		declare({});
		const text = injected();
		expect(text).toContain(`(\`owner/hostel\`, \`${UPSTREAM_TRACKER}\`)`);
		expect(text).not.toContain("`corpus`");
	});

	it("names the `corpus` key where no own tracker resolves", () => {
		declare({});
		const text = injected();
		expect(text).toContain(
			`(\`${UPSTREAM_TRACKER}\`; this repo's own is missing — declare \`corpus\` in \`.claude/workflow-core.json\`)`,
		);
	});

	it("names no missing own tracker where a rejected corpus falls back to own + upstream", () => {
		addOrigin();
		declare({ corpus: "owner/x" });
		const text = injected();
		expect(text).toContain(`(\`owner/hostel\`, \`${UPSTREAM_TRACKER}\`)`);
		expect(text).not.toContain("`corpus`");
	});

	it("names an unreadable config, and no tracker, and records it", () => {
		declare("{ nope");
		const text = injected();
		expect(text).toContain(
			"(none: `.claude/workflow-core.json` does not read — fix it so `corpus` resolves)",
		);
		expect(logs).toContain(
			"corpus route could not read the config — recurrence checks name no tracker",
		);
	});

	it("names the `corpus` key, and no tracker, where none resolves", () => {
		declare({ corpus: [] });
		const text = injected();
		expect(text).toContain(
			"(none resolves here — declare `corpus` in `.claude/workflow-core.json`)",
		);
		expect(text).not.toContain("@CORPUS@");
	});
});

describe("loading the `diagnosing-bugs` skill", () => {
	it("fires with the conditional prefix above the check text", () => {
		const text = injected();
		expect(text?.split("\n")[0]).toBe(PREFIX);
		expect(text).toContain(RECURRENCE);
	});

	it("fires on the namespace-qualified name", () => {
		expect(injected("workflow-core:diagnosing-bugs")).toContain(PREFIX);
	});

	it("is silent on a second load in the same session, and fires in another", () => {
		expect(injected()).toBeDefined();
		expect(injected("workflow-core:diagnosing-bugs")).toBeUndefined();
		expect(injected("diagnosing-bugs", "s2")).toBeDefined();
	});

	it.each([
		["code-review"],
		["diagnosing-bugs-extra"],
		["x:diagnosing-bugs:y"],
		["notdiagnosing-bugs"],
		["tdd"],
	])("is silent on %s", (skill) => {
		expect(injected(skill)).toBeUndefined();
	});

	it("puts the corpus where the fragment's @CORPUS@ stands, and a `$&` literally", () => {
		const d = decide(
			"diagnosing-bugs",
			fakeKitContext({
				told: () => false,
				ruleText: () => "before (@CORPUS@) after",
				corpus: () => ({ trackers: ["a/$&"], ownMissing: false }),
			}),
		);
		expect(d).toMatchObject({
			prelude: `${PREFIX}\nbefore (\`a/$&\`) after`,
		});
	});

	it("latches only once its text is out", () => {
		expect(injected("diagnosing-bugs", "s9")).toBeDefined();
		const marker = fs
			.readdirSync(path.join(host, ".claude"), { recursive: true })
			.map(String)
			.filter((f) => f.includes("warn.recurrence-checks"));
		expect(marker).toHaveLength(1);
	});

	it("stays unlatched where its fragment did not read", () => {
		const store = fs.mkdtempSync(path.join(host, "rules-"));
		vi.stubEnv("WFC_RULES_DIR", store);
		expect(injected()).toBeUndefined();
		vi.unstubAllEnvs();
		expect(logs).toContain(
			"recurrence-checks fragment unreadable — recurrence checks not injected",
		);
		expect(injected()).toContain(PREFIX);
	});
});

describe("a session in its own worktree (#4242)", () => {
	let at: { main: string; worktree: string };
	freshSandbox((sb) => {
		at = splitCheckout(path.join(sb.dir, "split"));
	});

	const fromWorktree = () =>
		runCore(
			"inject-recurrence-checks",
			{
				session_id: "s1",
				hook_event_name: "PreToolUse",
				tool_name: "Skill",
				tool_input: { skill: "diagnosing-bugs" },
			},
			{ root: at.main, worktree: at.worktree },
		).output?.additionalContext;

	it("names the main checkout's declared corpus and latches there", () => {
		fs.mkdirSync(path.join(at.main, ".claude"), { recursive: true });
		fs.writeFileSync(
			path.join(at.main, ".claude", "workflow-core.json"),
			JSON.stringify({ corpus: ["main/only"] }),
		);
		expect(fromWorktree()).toContain("`main/only`");
		expect(latchesAt(at.main)).not.toEqual([]);
		expect(latchesAt(at.worktree)).toEqual([]);
		expect(fromWorktree()).toBeUndefined();
	});
});
