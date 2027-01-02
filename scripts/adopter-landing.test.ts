// @vitest-environment node

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
	adopt,
	push,
	pushQueue,
	runAdopterLander,
	write,
} from "./lib/adopter-landing-testkit.ts";
import { runEventCores } from "./lib/guard-core-testkit.ts";
import {
	commit,
	git,
	levelled,
	remote,
	remoteHeads,
	tmp,
	work,
} from "./lib/lander-testkit.ts";
import { buildBashPayload } from "./lib/pretool-guard-testkit.ts";
import { queueLogFile } from "./lib/queue-log.js";
import { readRuleText } from "./lib/rule-text.js";

const cores = (
	payload: Record<string, unknown>,
	event: "PreToolUse" | "PostToolUse" = "PreToolUse",
) => {
	vi.stubEnv("TMPDIR", tmp);
	return runEventCores(payload, { root: work, env: { TMPDIR: tmp }, event })
		.output;
};

const enqueued = () =>
	fs
		.readFileSync(queueLogFile(work), "utf8")
		.trim()
		.split("\n")
		.map((l) => JSON.parse(l))
		.filter((row) => row.event === "enqueue")
		.map((row) => [row.ref, row.sha]);

describe("an adopter with the local tester", () => {
	it("lands a session's queue ref on main through the local tester", async () => {
		const base = adopt([]);
		expect(
			JSON.parse(
				fs.readFileSync(
					path.join(work, ".claude", "workflow-core.json"),
					"utf8",
				),
			),
		).not.toHaveProperty("landingTester");
		const a = pushQueue("a", base, "", []);
		expect(enqueued()).toEqual([["refs/heads/queue/a", a]]);

		const { files, slot } = await runAdopterLander();

		expect(git(remote, "rev-parse", "main")).toBe(a);
		expect(remoteHeads()).not.toContain("refs/heads/queue/");
		expect(fs.readFileSync(files.ledger, "utf8")).toContain(a);
		expect(slot.log).toContain("hold");
		expect(fs.readFileSync(levelled(), "utf8")).toContain(work);
	});

	it("refuses a push to main through the pre-push hook and the publish guard", () => {
		const base = adopt([]);
		write("next.txt", "next");
		commit("next");

		const pushed = push("HEAD:main");

		expect(pushed.status).not.toBe(0);
		expect(pushed.stderr).toContain("the lander's green ledger holds neither");
		expect(git(remote, "rev-parse", "main")).toBe(base);
		const output = cores(buildBashPayload("git push origin HEAD:main"));
		expect(output?.permissionDecision).toBe("deny");
		expect(output?.permissionDecisionReason).toContain(
			readRuleText("branch-publish", work),
		);
	});
});
